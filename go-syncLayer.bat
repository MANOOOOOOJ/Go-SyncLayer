@echo off
setlocal EnableExtensions

rem ============================================================================
rem Go-SyncLayer - Local Development Launcher (Windows)
rem Starts Express 5 API + Socket.IO backend and React + Vite frontend in
rem separate terminal windows using existing workspace scripts and local .env.
rem
rem Usage:
rem   go-syncLayer.bat        Start backend & frontend, verify health, wait to stop
rem   go-syncLayer.bat stop   Stop running local backend & frontend processes
rem   go-syncLayer.bat check  Run prerequisite, safety, and port checks only
rem ============================================================================

set "APP_DIR=%~dp0"
if "%APP_DIR:~-1%"=="\" set "APP_DIR=%APP_DIR:~0,-1%"
cd /d "%APP_DIR%" || (
    echo [ERROR] Could not access project directory: "%APP_DIR%"
    goto :fail_nopause
)

set "MODE=%~1"
set "NO_PAUSE="
if /I "%~1"=="--no-pause" set "NO_PAUSE=1" & set "MODE="
if /I "%~2"=="--no-pause" set "NO_PAUSE=1"

set "API_PORT=4000"
set "WEB_PORT=5173"

set "WIN_BACKEND=Go-SyncLayer Backend"
set "WIN_FRONTEND=Go-SyncLayer Frontend"
set "PID_FILE=%TEMP%\go-synclayer-local-pids.txt"

if /I "%MODE%"=="stop" goto :stop_services

echo.
echo ============================================================================
echo   Go-SyncLayer Local Development Launcher
echo   Project: %APP_DIR%
echo ============================================================================
echo.

rem --- 1. Check Node.js and npm ---
where node >nul 2>&1 || (
    echo [ERROR] Node.js is not installed or not on PATH. Install Node.js 24 LTS first.
    goto :fail
)
where npm.cmd >nul 2>&1 || (
    echo [ERROR] npm.cmd is not installed or not on PATH.
    goto :fail
)

for /f "delims=" %%V in ('node -v') do set "NODE_VER=%%V"
for /f "delims=" %%V in ('npm.cmd -v') do set "NPM_VER=%%V"
echo [OK] Node.js %NODE_VER%  ^|  npm %NPM_VER%

rem --- 2. Check workspace dependencies and generated local artifacts ---
if not exist "%APP_DIR%\package.json" (
    echo [ERROR] Root package.json not found in "%APP_DIR%".
    goto :fail
)
if not exist "%APP_DIR%\node_modules" (
    echo [ERROR] node_modules not found. Run "npm.cmd install" first.
    goto :fail
)
if not exist "%APP_DIR%\shared\dist\index.js" (
    echo [ERROR] shared\dist\index.js not found. Run "npm.cmd run build -w @synclayer/shared" first.
    goto :fail
)
if not exist "%APP_DIR%\server\src\generated\prisma" (
    echo [ERROR] Prisma client not generated. Run "npm.cmd run prisma:generate" first.
    goto :fail
)
echo [OK] Dependencies, @synclayer/shared build, and Prisma client found.

rem --- 3. Safe local .env check (never prints secrets or connection strings) ---
if not exist "%APP_DIR%\.env" (
    echo [ERROR] Local .env file is missing. Copy .env.example to .env and configure your LOCAL dev database.
    echo         This launcher never creates or overwrites .env automatically.
    goto :fail
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$lines = Get-Content -LiteralPath '.env'; $kv = @{}; foreach ($raw in $lines) { $l = $raw.Trim(); if (-not $l -or $l.StartsWith('#')) { continue }; $i = $l.IndexOf('='); if ($i -gt 0) { $kv[$l.Substring(0,$i).Trim()] = $l.Substring($i+1).Trim().Trim([char]34).Trim([char]39) } }; $nodeEnv = ($kv['NODE_ENV'] + '').ToLower(); if ($nodeEnv -eq 'production') { Write-Output 'ENV_FAIL:NODE_ENV is set to production in local .env. Refusing to start.'; exit 2 }; if (-not $kv['DATABASE_URL']) { Write-Output 'ENV_FAIL:DATABASE_URL is missing in local .env.'; exit 2 }; foreach ($key in @('DATABASE_URL','DIRECT_URL')) { $val = $kv[$key]; if (-not $val) { continue }; try { $u = [System.Uri]$val } catch { Write-Output ('ENV_FAIL:' + $key + ' is not a valid URL.'); exit 2 }; if ($u.Scheme -ne 'postgresql' -and $u.Scheme -ne 'postgres') { Write-Output ('ENV_FAIL:' + $key + ' must use postgresql:// scheme.'); exit 2 }; $target = ($u.Host + $u.AbsolutePath).ToLower(); if ($target -match '(^|[-_./])(prod|production)([-_./]|$)|synclayer-prod') { Write-Output ('ENV_FAIL:' + $key + ' appears to target a PRODUCTION database. Refusing to start.'); exit 2 } }; if (-not $kv['JWT_ACCESS_SECRET'] -or -not $kv['JWT_REFRESH_SECRET']) { Write-Output 'ENV_FAIL:JWT_ACCESS_SECRET or JWT_REFRESH_SECRET is missing in local .env.'; exit 2 }; $p = $kv['PORT']; if ($p -and $p -match '^[0-9]+$') { Write-Output ('API_PORT=' + $p) } else { Write-Output 'API_PORT=4000' }; $co = $kv['CLIENT_ORIGIN']; if ($co) { try { $cu = [System.Uri]($co.Split(',')[0].Trim()); if ($cu.Host -eq 'localhost' -or $cu.Host -eq '127.0.0.1') { if ($cu.Port -gt 0) { Write-Output ('WEB_PORT=' + $cu.Port) } } } catch {} }; $du = [System.Uri]$kv['DATABASE_URL']; if ($du.Host -eq 'localhost' -or $du.Host -eq '127.0.0.1') { Write-Output 'DB_MODE=local-postgres' } elseif ($du.Host.ToLower().EndsWith('.neon.tech')) { Write-Output 'DB_MODE=neon-dev' } else { Write-Output 'DB_MODE=custom-dev' }; exit 0" > "%TEMP%\go-synclayer-env-check.txt" 2>&1
set "ENV_EXIT=%ERRORLEVEL%"

set "DB_MODE=unknown"
for /f "usebackq tokens=1,* delims==" %%A in ("%TEMP%\go-synclayer-env-check.txt") do (
    if "%%A"=="API_PORT" set "API_PORT=%%B"
    if "%%A"=="WEB_PORT" set "WEB_PORT=%%B"
    if "%%A"=="DB_MODE" set "DB_MODE=%%B"
)
if not "%ENV_EXIT%"=="0" (
    for /f "usebackq delims=" %%L in ("%TEMP%\go-synclayer-env-check.txt") do echo [ERROR] %%L
    del /q "%TEMP%\go-synclayer-env-check.txt" >nul 2>&1
    goto :fail
)
del /q "%TEMP%\go-synclayer-env-check.txt" >nul 2>&1
echo [OK] Local .env validated (secrets hidden; DB target: %DB_MODE%; API port: %API_PORT%; Web port: %WEB_PORT%).

rem --- 4. Check required ports are free ---
powershell -NoProfile -ExecutionPolicy Bypass -Command "$busy = @(); foreach ($port in @(%API_PORT%, %WEB_PORT%)) { $c = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $busy += ('Port ' + $port + ' is already in use by PID ' + $c.OwningProcess) } }; if ($busy.Count -gt 0) { $busy | ForEach-Object { Write-Output $_ }; exit 3 }; exit 0" > "%TEMP%\go-synclayer-port-check.txt" 2>&1
set "PORT_EXIT=%ERRORLEVEL%"
if not "%PORT_EXIT%"=="0" (
    for /f "usebackq delims=" %%L in ("%TEMP%\go-synclayer-port-check.txt") do echo [ERROR] %%L
    del /q "%TEMP%\go-synclayer-port-check.txt" >nul 2>&1
    echo         Run "go-syncLayer.bat stop" if an earlier Go-SyncLayer session is still running.
    goto :fail
)
del /q "%TEMP%\go-synclayer-port-check.txt" >nul 2>&1
echo [OK] Ports %API_PORT% and %WEB_PORT% are available.

if /I "%MODE%"=="check" (
    echo.
    echo [OK] All preflight checks passed. No services were started.
    goto :done_nopause
)

rem --- 5. Launch backend & frontend in separate windows (spaces-safe) ---
echo.
echo [INFO] Starting backend window  : %WIN_BACKEND% (%API_PORT%)
echo [INFO] Starting frontend window : %WIN_FRONTEND% (%WEB_PORT%)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$dir = $env:APP_DIR; $apiCmd = 'title ' + $env:WIN_BACKEND + ' (' + $env:API_PORT + ') && npm.cmd run dev:server'; $webCmd = 'title ' + $env:WIN_FRONTEND + ' (' + $env:WEB_PORT + ') && npm.cmd run dev:client'; $api = Start-Process -FilePath 'cmd.exe' -ArgumentList '/k', $apiCmd -WorkingDirectory $dir -PassThru; $web = Start-Process -FilePath 'cmd.exe' -ArgumentList '/k', $webCmd -WorkingDirectory $dir -PassThru; Set-Content -LiteralPath $env:PID_FILE -Value @($api.Id, $web.Id)"
if errorlevel 1 (
    echo [ERROR] Failed to launch backend or frontend terminal windows.
    goto :fail
)

rem --- 6. Wait for backend /api/health/ready (allows Neon dev cold wake) ---
echo [INFO] Waiting for backend readiness at http://127.0.0.1:%API_PORT%/api/health/ready ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$url = 'http://127.0.0.1:%API_PORT%/api/health/ready'; $deadline = (Get-Date).AddSeconds(60); while ((Get-Date) -lt $deadline) { try { $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5; if ($r.StatusCode -eq 200) { $j = $r.Content | ConvertFrom-Json; if ($j.ok -eq $true -and $j.data.database -eq 'up') { Write-Output 'READY_OK'; exit 0 } } } catch {}; Start-Sleep -Milliseconds 1000 }; try { $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5; Write-Output ('READY_FAIL_STATUS=' + $r.StatusCode + ' BODY=' + $r.Content) } catch { Write-Output ('READY_FAIL_ERR=' + $_.Exception.Message) }; exit 4" > "%TEMP%\go-synclayer-health.txt" 2>&1
set "HEALTH_EXIT=%ERRORLEVEL%"
if not "%HEALTH_EXIT%"=="0" (
    echo [ERROR] Backend did not report ready with database=up within 60 seconds.
    for /f "usebackq delims=" %%L in ("%TEMP%\go-synclayer-health.txt") do echo         %%L
    echo         Check the "%WIN_BACKEND% (%API_PORT%)" window for server logs.
    del /q "%TEMP%\go-synclayer-health.txt" >nul 2>&1
    call :do_stop_quiet
    goto :fail
)
del /q "%TEMP%\go-synclayer-health.txt" >nul 2>&1
echo [OK] Backend API ready and database connected (SELECT 1 succeeded).

rem --- 7. Verify Socket.IO availability (WebSocket 101 upgrade + polling check) ---
powershell -NoProfile -ExecutionPolicy Bypass -Command "$port = [int]$env:API_PORT; $wsOk = $false; try { $tcp = New-Object System.Net.Sockets.TcpClient('127.0.0.1', $port); $tcp.ReceiveTimeout = 4000; $stream = $tcp.GetStream(); $key = [Convert]::ToBase64String([Guid]::NewGuid().ToByteArray()); $req = 'GET /socket.io/?EIO=4&transport=websocket HTTP/1.1' + [char]13 + [char]10 + 'Host: 127.0.0.1:' + $port + [char]13 + [char]10 + 'Upgrade: websocket' + [char]13 + [char]10 + 'Connection: Upgrade' + [char]13 + [char]10 + 'Sec-WebSocket-Key: ' + $key + [char]13 + [char]10 + 'Sec-WebSocket-Version: 13' + [char]13 + [char]10 + [char]13 + [char]10; $bytes = [System.Text.Encoding]::ASCII.GetBytes($req); $stream.Write($bytes, 0, $bytes.Length); $buf = New-Object byte[] 256; $n = $stream.Read($buf, 0, $buf.Length); $resp = [System.Text.Encoding]::ASCII.GetString($buf, 0, $n); $tcp.Close(); if ($resp -match '^HTTP/1\.1 101 ') { $wsOk = $true } } catch {}; if (-not $wsOk) { Write-Output 'SIO_WS_FAIL'; exit 5 }; try { $r = Invoke-WebRequest -Uri ('http://127.0.0.1:' + $port + '/socket.io/?EIO=4&transport=polling') -UseBasicParsing -TimeoutSec 5; if ($r.StatusCode -eq 200 -and $r.Content.StartsWith('0{')) { Write-Output 'SIO_OK'; exit 0 }; Write-Output ('SIO_POLL_WARN=' + $r.StatusCode); exit 0 } catch { Write-Output 'SIO_POLL_WARN=404_OR_ERR'; exit 0 }" > "%TEMP%\go-synclayer-sio.txt" 2>&1
set "SIO_EXIT=%ERRORLEVEL%"
if not "%SIO_EXIT%"=="0" (
    echo [ERROR] Socket.IO WebSocket upgrade check failed.
    for /f "usebackq delims=" %%L in ("%TEMP%\go-synclayer-sio.txt") do echo         %%L
    del /q "%TEMP%\go-synclayer-sio.txt" >nul 2>&1
    call :do_stop_quiet
    goto :fail
)
set "SIO_RESULT="
for /f "usebackq delims=" %%L in ("%TEMP%\go-synclayer-sio.txt") do set "SIO_RESULT=%%L"
del /q "%TEMP%\go-synclayer-sio.txt" >nul 2>&1
if "%SIO_RESULT%"=="SIO_OK" (
    echo [OK] Socket.IO WebSocket ^(101^) and HTTP polling endpoints responding.
) else (
    echo [OK] Socket.IO WebSocket upgrade ^(101^) responding.
    echo [WARN] Socket.IO HTTP polling fallback unavailable ^(%SIO_RESULT%^). See server\src\index.ts listener order.
)

rem --- 8. Wait for Vite frontend and verify proxy connectivity to backend ---
echo [INFO] Waiting for frontend at http://localhost:%WEB_PORT% ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference = 'SilentlyContinue'; $port = [int]$env:WEB_PORT; $bases = @(('http://localhost:' + $port), ('http://[::1]:' + $port), ('http://127.0.0.1:' + $port)); $deadline = (Get-Date).AddSeconds(45); $feUp = $false; $lastErr = ''; while ((Get-Date) -lt $deadline) { foreach ($b in $bases) { try { $r1 = Invoke-WebRequest -Uri ($b + '/') -UseBasicParsing -TimeoutSec 4; if ($r1.StatusCode -eq 200) { $feUp = $true; $r2 = Invoke-WebRequest -Uri ($b + '/api/health/ready') -UseBasicParsing -TimeoutSec 5; if ($r2.StatusCode -eq 200) { Write-Output ('FE_URL=' + $b); exit 0 } } } catch { $lastErr = $_.Exception.Message } }; Start-Sleep -Milliseconds 1000 }; if (-not $feUp) { Write-Output ('FE_NOT_UP ' + $lastErr) } else { Write-Output ('FE_PROXY_FAIL ' + $lastErr) }; exit 6" > "%TEMP%\go-synclayer-fe.txt" 2>&1
set "FE_EXIT=%ERRORLEVEL%"
if not "%FE_EXIT%"=="0" (
    echo [ERROR] Frontend startup or frontend-to-backend proxy check failed.
    for /f "usebackq delims=" %%L in ("%TEMP%\go-synclayer-fe.txt") do echo         %%L
    echo         Check the "%WIN_FRONTEND% (%WEB_PORT%)" window for Vite logs.
    del /q "%TEMP%\go-synclayer-fe.txt" >nul 2>&1
    call :do_stop_quiet
    goto :fail
)
del /q "%TEMP%\go-synclayer-fe.txt" >nul 2>&1
echo [OK] Frontend running and proxying /api/health/ready to backend.

echo.
echo ============================================================================
echo   Go-SyncLayer is RUNNING
echo ----------------------------------------------------------------------------
echo   Frontend (React/Vite) : http://localhost:%WEB_PORT%
echo   Backend API           : http://localhost:%API_PORT%/api
echo   Health / Readiness    : http://localhost:%API_PORT%/api/health/ready
echo   Socket.IO Realtime    : http://localhost:%API_PORT%/socket.io/
echo   Database Mode         : %DB_MODE% (read from local .env; secrets hidden)
echo ----------------------------------------------------------------------------
echo   To stop both services cleanly:
echo     - Press any key in this window, OR
echo     - Run: go-syncLayer.bat stop
echo ============================================================================
echo.

if defined NO_PAUSE goto :done_nopause
pause >nul
goto :stop_services

:stop_services
echo [INFO] Stopping Go-SyncLayer local backend and frontend services...
call :do_stop_quiet
echo [OK] Local backend and frontend stopped.
if defined NO_PAUSE goto :done_nopause
if /I "%MODE%"=="stop" goto :done_nopause
pause >nul
goto :done_nopause

:do_stop_quiet
if exist "%PID_FILE%" (
    for /f "usebackq delims=" %%P in ("%PID_FILE%") do (
        if not "%%P"=="" taskkill /T /F /PID %%P >nul 2>&1
    )
    del /q "%PID_FILE%" >nul 2>&1
)
powershell -NoProfile -ExecutionPolicy Bypass -Command "foreach ($port in @([int]$env:API_PORT, [int]$env:WEB_PORT)) { $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue; foreach ($c in $conns) { if ($c.OwningProcess -gt 0) { taskkill /T /F /PID $c.OwningProcess 2>&1 | Out-Null } } }" >nul 2>&1
exit /b 0

:fail
echo.
echo [FAILED] Startup aborted. Review the message above.
if not defined NO_PAUSE pause
exit /b 1

:fail_nopause
exit /b 1

:done_nopause
exit /b 0
