import type { CookieOptions, Response } from 'express';
import { env } from '../config/env.js';
import { parseDurationToMs } from './crypto.js';

export const ACCESS_COOKIE_NAME = 'sl_access';
export const REFRESH_COOKIE_NAME = 'sl_refresh';

function baseCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
  };
}

export function setAuthCookies(
  res: Response,
  accessToken: string,
  refreshToken: string,
  refreshExpiresAt: Date,
): void {
  const accessMaxAge = parseDurationToMs(env.ACCESS_TOKEN_TTL, 15 * 60 * 1000);

  res.cookie(ACCESS_COOKIE_NAME, accessToken, {
    ...baseCookieOptions(),
    path: '/',
    maxAge: accessMaxAge,
  });

  // Scope the refresh token cookie exclusively to /api/auth endpoints.
  res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
    ...baseCookieOptions(),
    path: '/api/auth',
    expires: refreshExpiresAt,
  });
}

export function clearAuthCookies(res: Response): void {
  res.clearCookie(ACCESS_COOKIE_NAME, {
    ...baseCookieOptions(),
    path: '/',
  });
  res.clearCookie(REFRESH_COOKIE_NAME, {
    ...baseCookieOptions(),
    path: '/api/auth',
  });
}
