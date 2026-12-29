import type { Request, RequestHandler } from 'express';
import type { ApiSuccess, SessionDTO, UserDTO } from '@synclayer/shared';
import {
  changeUserPassword,
  listUserSessions,
  loginUser,
  registerUser,
  revokeAllUserSessions,
  revokeCurrentSession,
  rotateRefreshToken,
  updateUserProfile,
} from '../services/auth.service.js';
import {
  disconnectRevokedSessions,
  disconnectRevokedUser,
} from '../socket/realtimeBus.js';
import { AppError } from '../utils/AppError.js';
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  clearAuthCookies,
  setAuthCookies,
} from '../utils/cookies.js';
import { verifyAccessToken } from '../utils/tokens.js';

function getClientMeta(req: Request) {
  return {
    userAgent: req.get('user-agent') ?? null,
    ipAddress: req.ip ?? null,
  };
}

export const registerController: RequestHandler = async (req, res) => {
  const tokens = await registerUser(req.body, getClientMeta(req));
  setAuthCookies(res, tokens.accessToken, tokens.refreshToken, tokens.refreshExpiresAt);

  const body: ApiSuccess<{ user: UserDTO }> = {
    ok: true,
    data: { user: tokens.user },
  };
  res.status(201).json(body);
};

export const loginController: RequestHandler = async (req, res) => {
  const tokens = await loginUser(req.body, getClientMeta(req));
  setAuthCookies(res, tokens.accessToken, tokens.refreshToken, tokens.refreshExpiresAt);

  const body: ApiSuccess<{ user: UserDTO }> = {
    ok: true,
    data: { user: tokens.user },
  };
  res.status(200).json(body);
};

export const refreshController: RequestHandler = async (req, res) => {
  const rawRefresh = req.cookies?.[REFRESH_COOKIE_NAME];
  if (typeof rawRefresh !== 'string' || !rawRefresh) {
    clearAuthCookies(res);
    throw new AppError(401, 'MISSING_REFRESH_TOKEN', 'No active refresh session found.');
  }

  try {
    const tokens = await rotateRefreshToken(rawRefresh, getClientMeta(req));
    setAuthCookies(res, tokens.accessToken, tokens.refreshToken, tokens.refreshExpiresAt);

    const body: ApiSuccess<{ user: UserDTO }> = {
      ok: true,
      data: { user: tokens.user },
    };
    res.status(200).json(body);
  } catch (error) {
    clearAuthCookies(res);
    throw error;
  }
};

export const logoutController: RequestHandler = async (req, res) => {
  const rawRefresh =
    typeof req.cookies?.[REFRESH_COOKIE_NAME] === 'string'
      ? req.cookies[REFRESH_COOKIE_NAME]
      : undefined;

  let accessSessionId: string | undefined;
  const rawAccess = req.cookies?.[ACCESS_COOKIE_NAME];
  if (typeof rawAccess === 'string' && rawAccess) {
    try {
      accessSessionId = verifyAccessToken(rawAccess).sessionId;
    } catch {
      // Expired or invalid access token — still revoke refresh cookie & clear cookies.
    }
  }

  const revokedSessionIds = await revokeCurrentSession(rawRefresh, accessSessionId);
  await disconnectRevokedSessions(revokedSessionIds, 'SESSION_REVOKED');
  clearAuthCookies(res);

  const body: ApiSuccess<{ loggedOut: true }> = {
    ok: true,
    data: { loggedOut: true },
  };
  res.status(200).json(body);
};

export const logoutAllController: RequestHandler = async (req, res) => {
  if (!req.auth) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  }
  const revokedCount = await revokeAllUserSessions(req.auth.userId);
  await disconnectRevokedUser(req.auth.userId, 'SESSION_REVOKED');
  clearAuthCookies(res);

  const body: ApiSuccess<{ revokedSessions: number }> = {
    ok: true,
    data: { revokedSessions: revokedCount },
  };
  res.status(200).json(body);
};

export const meController: RequestHandler = (req, res) => {
  if (!req.auth) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  }
  const body: ApiSuccess<{ user: UserDTO }> = {
    ok: true,
    data: { user: req.auth.user },
  };
  res.status(200).json(body);
};

export const updateMeController: RequestHandler = async (req, res) => {
  if (!req.auth) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  }
  const user = await updateUserProfile(req.auth.userId, req.body);
  const body: ApiSuccess<{ user: UserDTO }> = {
    ok: true,
    data: { user },
  };
  res.status(200).json(body);
};

export const changePasswordController: RequestHandler = async (req, res) => {
  if (!req.auth) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  }
  await changeUserPassword(req.auth.userId, req.body);
  await disconnectRevokedUser(req.auth.userId, 'PASSWORD_CHANGED');
  clearAuthCookies(res);

  const body: ApiSuccess<{ passwordChanged: true; reauthRequired: true }> = {
    ok: true,
    data: { passwordChanged: true, reauthRequired: true },
  };
  res.status(200).json(body);
};

export const listSessionsController: RequestHandler = async (req, res) => {
  if (!req.auth) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
  }
  const sessions = await listUserSessions(req.auth.userId, req.auth.sessionId);
  const body: ApiSuccess<{ sessions: SessionDTO[] }> = {
    ok: true,
    data: { sessions },
  };
  res.status(200).json(body);
};
