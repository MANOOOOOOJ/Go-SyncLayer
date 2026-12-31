import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectDatabase, getPrismaClient } from '../config/db.js';
import { env } from '../config/env.js';
import { ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME } from '../utils/cookies.js';
import {
  assertAllowedTestDatabase,
  createSyntheticTestEmail,
  getSyntheticTestPassword,
} from './helpers/testTargetGuard.js';

const hasLiveDb = env.isDatabaseConfigured && env.isAuthConfigured;
const describeDb = hasLiveDb ? describe : describe.skip;

function extractCookieValue(setCookies: string[] | undefined, name: string): string | null {
  if (!setCookies) return null;
  for (const header of setCookies) {
    if (header.startsWith(`${name}=`)) {
      return header.split(';')[0]!.slice(name.length + 1);
    }
  }
  return null;
}

describeDb('Auth API integration tests (real PostgreSQL)', () => {
  const app = createApp();
  const createdEmails: string[] = [];
  let guardPassed = false;

  function uniqueEmail(): string {
    const email = createSyntheticTestEmail('phase4-test');
    createdEmails.push(email);
    return email;
  }

  beforeAll(() => {
    assertAllowedTestDatabase();
    guardPassed = true;
  });

  afterAll(async () => {
    if (!guardPassed) return;
    if (createdEmails.length > 0) {
      const db = getPrismaClient();
      await db.user.deleteMany({
        where: { email: { in: createdEmails } },
      });
    }
    await disconnectDatabase();
  });

  it(
    'completes full lifecycle: register, duplicate guard, login, /me, DB revocation check, refresh reuse detection, profile update, password change revoking ALL sessions, logout, and CSRF check',
    async () => {
      const email = uniqueEmail();
      const initialPassword = getSyntheticTestPassword('primary');
      const rotatedPassword = getSyntheticTestPassword('rotated');
      const wrongPassword = getSyntheticTestPassword('wrong');

      // 1. CORS & CSRF defense-in-depth block cross-origin state-changing requests
      const corsDenied = await request(app)
        .post('/api/auth/register')
        .set('Origin', 'https://attacker.example')
        .send({ name: 'Test', email, password: initialPassword });
      expect(corsDenied.status).toBe(403);
      expect(corsDenied.body.error.code).toBe('CORS_ORIGIN_DENIED');

      const csrfDenied = await request(app)
        .post('/api/auth/register')
        .set('Referer', 'https://attacker.example/phish')
        .send({ name: 'Test', email, password: initialPassword });
      expect(csrfDenied.status).toBe(403);
      expect(csrfDenied.body.error.code).toBe('CSRF_ORIGIN_DENIED');

      // 2. Register sets HttpOnly cookies and never leaks passwordHash
      const regRes = await request(app)
        .post('/api/auth/register')
        .send({ name: 'Phase Four User', email, password: initialPassword });
      expect(regRes.status).toBe(201);
      expect(regRes.body.ok).toBe(true);
      expect(regRes.body.data.user.email).toBe(email);
      expect(regRes.body.data.user.passwordHash).toBeUndefined();

      const regSetCookies = regRes.headers['set-cookie'] as unknown as string[];
      expect(regSetCookies.some((c) => c.startsWith(`${ACCESS_COOKIE_NAME}=`) && c.includes('HttpOnly'))).toBe(true);
      expect(regSetCookies.some((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`) && c.includes('HttpOnly') && c.includes('Path=/api/auth'))).toBe(true);

      const access1 = extractCookieValue(regSetCookies, ACCESS_COOKIE_NAME)!;
      const refresh1 = extractCookieValue(regSetCookies, REFRESH_COOKIE_NAME)!;

      // DB stores bcrypt hash, never plaintext
      const db = getPrismaClient();
      const userRow = await db.user.findUnique({ where: { email } });
      expect(userRow).not.toBeNull();
      expect(userRow!.passwordHash).not.toBe(initialPassword);
      expect(userRow!.passwordHash.startsWith('$2')).toBe(true);

      // 3. Duplicate registration rejected with 409
      const dupRes = await request(app)
        .post('/api/auth/register')
        .send({ name: 'Duplicate', email, password: initialPassword });
      expect(dupRes.status).toBe(409);
      expect(dupRes.body.error.code).toBe('EMAIL_IN_USE');

      // 4. Generic 401 on wrong password & unknown email
      const badPass = await request(app)
        .post('/api/auth/login')
        .send({ email, password: wrongPassword });
      const badUser = await request(app)
        .post('/api/auth/login')
        .send({ email: createSyntheticTestEmail('missing'), password: initialPassword });
      expect(badPass.status).toBe(401);
      expect(badUser.status).toBe(401);
      expect(badPass.body.error.code).toBe('INVALID_CREDENTIALS');
      expect(badUser.body.error.code).toBe('INVALID_CREDENTIALS');

      // 5. /api/auth/me requires auth and returns DTO when valid
      const unauthMe = await request(app).get('/api/auth/me');
      expect(unauthMe.status).toBe(401);

      const authMe = await request(app)
        .get('/api/auth/me')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${access1}`);
      expect(authMe.status).toBe(200);
      expect(authMe.body.data.user.email).toBe(email);
      expect(authMe.body.data.user.passwordHash).toBeUndefined();

      // 6. Atomic refresh rotation: refresh1 -> refresh2
      const rotRes = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', `${REFRESH_COOKIE_NAME}=${refresh1}`);
      expect(rotRes.status).toBe(200);
      const rotCookies = rotRes.headers['set-cookie'] as unknown as string[];
      const access2 = extractCookieValue(rotCookies, ACCESS_COOKIE_NAME)!;
      const refresh2 = extractCookieValue(rotCookies, REFRESH_COOKIE_NAME)!;
      expect(refresh2).not.toBe(refresh1);

      // 7. Per-request session revocation check: old access1 fails immediately even though JWT is valid
      const revokedMe = await request(app)
        .get('/api/auth/me')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${access1}`);
      expect(revokedMe.status).toBe(401);
      expect(revokedMe.body.error.code).toBe('SESSION_REVOKED');

      // 8. Replay detection: reusing refresh1 revokes the ENTIRE family (including refresh2!)
      const replayRes = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', `${REFRESH_COOKIE_NAME}=${refresh1}`);
      expect(replayRes.status).toBe(401);
      expect(replayRes.body.error.code).toBe('REFRESH_TOKEN_REUSED');

      const familyDeadRes = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', `${REFRESH_COOKIE_NAME}=${refresh2}`);
      expect(familyDeadRes.status).toBe(401);
      expect(familyDeadRes.body.error.code).toBe('REFRESH_TOKEN_REUSED');

      const familyAccessDead = await request(app)
        .get('/api/auth/me')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${access2}`);
      expect(familyAccessDead.status).toBe(401);

      // 9. Fresh login -> test profile update & invalid avatar URL rejection
      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email, password: initialPassword });
      expect(loginRes.status).toBe(200);
      const loginCookies = loginRes.headers['set-cookie'] as unknown as string[];
      const access3 = extractCookieValue(loginCookies, ACCESS_COOKIE_NAME)!;
      const refresh3 = extractCookieValue(loginCookies, REFRESH_COOKIE_NAME)!;

      // Second independent session to verify password change revokes ALL sessions
      const secondLoginRes = await request(app)
        .post('/api/auth/login')
        .send({ email, password: initialPassword });
      const secondAccess = extractCookieValue(
        secondLoginRes.headers['set-cookie'] as unknown as string[],
        ACCESS_COOKIE_NAME,
      )!;

      const badAvatar = await request(app)
        .patch('/api/auth/me')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${access3}`)
        .send({ avatarUrl: 'javascript:alert(1)' });
      expect(badAvatar.status).toBe(400);

      const updateRes = await request(app)
        .patch('/api/auth/me')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${access3}`)
        .send({ name: 'Updated Name', jobTitle: 'CS Student', bio: 'Building SyncLayer' });
      expect(updateRes.status).toBe(200);
      expect(updateRes.body.data.user.name).toBe('Updated Name');
      expect(updateRes.body.data.user.jobTitle).toBe('CS Student');

      // 10. Sessions endpoint lists both active sessions
      const sessionsRes = await request(app)
        .get('/api/auth/sessions')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${access3}`);
      expect(sessionsRes.status).toBe(200);
      expect(sessionsRes.body.data.sessions.length).toBeGreaterThanOrEqual(2);
      expect(sessionsRes.body.data.sessions.some((s: { isCurrent: boolean }) => s.isCurrent)).toBe(true);

      // 11. Change password rejects wrong current password, then revokes ALL sessions incl. current
      const badPwChange = await request(app)
        .post('/api/auth/change-password')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${access3}`)
        .send({ currentPassword: wrongPassword, newPassword: rotatedPassword });
      expect(badPwChange.status).toBe(401);

      const okPwChange = await request(app)
        .post('/api/auth/change-password')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${access3}`)
        .send({ currentPassword: initialPassword, newPassword: rotatedPassword });
      expect(okPwChange.status).toBe(200);
      expect(okPwChange.body.data.reauthRequired).toBe(true);

      // BOTH current session (access3/refresh3) AND second session are dead!
      expect(
        (await request(app).get('/api/auth/me').set('Cookie', `${ACCESS_COOKIE_NAME}=${access3}`)).status,
      ).toBe(401);
      expect(
        (await request(app).get('/api/auth/me').set('Cookie', `${ACCESS_COOKIE_NAME}=${secondAccess}`)).status,
      ).toBe(401);
      expect(
        (await request(app).post('/api/auth/refresh').set('Cookie', `${REFRESH_COOKIE_NAME}=${refresh3}`)).status,
      ).toBe(401);

      // Old password fails; new password succeeds
      expect(
        (await request(app).post('/api/auth/login').send({ email, password: initialPassword })).status,
      ).toBe(401);
      const relogin = await request(app)
        .post('/api/auth/login')
        .send({ email, password: rotatedPassword });
      expect(relogin.status).toBe(200);
      const reloginCookies = relogin.headers['set-cookie'] as unknown as string[];
      const access4 = extractCookieValue(reloginCookies, ACCESS_COOKIE_NAME)!;
      const refresh4 = extractCookieValue(reloginCookies, REFRESH_COOKIE_NAME)!;

      // 12. Concurrent double-refresh race test: only one succeeds, collision triggers full family revocation
      const [rRaceA, rRaceB] = await Promise.all([
        request(app).post('/api/auth/refresh').set('Cookie', `${REFRESH_COOKIE_NAME}=${refresh4}`),
        request(app).post('/api/auth/refresh').set('Cookie', `${REFRESH_COOKIE_NAME}=${refresh4}`),
      ]);
      const statuses = [rRaceA.status, rRaceB.status].sort();
      expect(statuses).toEqual([200, 401]);
      const winner = rRaceA.status === 200 ? rRaceA : rRaceB;
      const loser = rRaceA.status === 401 ? rRaceA : rRaceB;
      expect(loser.body.error.code).toBe('REFRESH_TOKEN_REUSED');

      // Winner's newly issued access & refresh tokens MUST also be revoked after the race
      const winnerCookies = winner.headers['set-cookie'] as unknown as string[];
      const winnerAccess = extractCookieValue(winnerCookies, ACCESS_COOKIE_NAME)!;
      const winnerRefresh = extractCookieValue(winnerCookies, REFRESH_COOKIE_NAME)!;
      const winnerMe = await request(app)
        .get('/api/auth/me')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${winnerAccess}`);
      expect(winnerMe.status).toBe(401);
      expect(winnerMe.body.error.code).toBe('SESSION_REVOKED');
      const winnerRefreshRes = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', `${REFRESH_COOKIE_NAME}=${winnerRefresh}`);
      expect(winnerRefreshRes.status).toBe(401);
      expect(winnerRefreshRes.body.error.code).toBe('REFRESH_TOKEN_REUSED');

      // 13. Logout revokes session & clears cookies (re-login once since race revoked family)
      const finalLogin = await request(app)
        .post('/api/auth/login')
        .send({ email, password: rotatedPassword });
      const finalCookies = finalLogin.headers['set-cookie'] as unknown as string[];
      const access5 = extractCookieValue(finalCookies, ACCESS_COOKIE_NAME)!;
      const refresh5 = extractCookieValue(finalCookies, REFRESH_COOKIE_NAME)!;

      const logoutRes = await request(app)
        .post('/api/auth/logout')
        .set('Cookie', `${ACCESS_COOKIE_NAME}=${access5}; ${REFRESH_COOKIE_NAME}=${refresh5}`);
      expect(logoutRes.status).toBe(200);
      expect(
        (await request(app).get('/api/auth/me').set('Cookie', `${ACCESS_COOKIE_NAME}=${access5}`)).status,
      ).toBe(401);
    },
    60_000,
  );
});
