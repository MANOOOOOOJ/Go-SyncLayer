import type { UserDTO } from '@synclayer/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { setSessionExpiredHandler } from '../services/api';
import {
  fetchCurrentUser,
  loginAccount,
  logoutAccount,
  logoutAllSessions,
  registerAccount,
  updateCurrentUserProfile,
  type LoginPayload,
  type RegisterPayload,
  type UpdateProfilePayload,
} from '../services/authService';
import { postTabSyncMessage } from '../utils/tabSyncChannel';

export interface AuthContextValue {
  user: UserDTO | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  login: (payload: LoginPayload) => Promise<UserDTO>;
  register: (payload: RegisterPayload) => Promise<UserDTO>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  refreshUser: () => Promise<void>;
  updateProfile: (payload: UpdateProfilePayload) => Promise<UserDTO>;
  clearLocalUser: (redirectTo?: string) => void;
  redirectOverride: string | null;
  clearRedirectOverride: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserDTO | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [redirectOverride, setRedirectOverride] = useState<string | null>(null);

  const clearLocalUser = useCallback((redirectTo?: string) => {
    setRedirectOverride(redirectTo ?? null);
    setUser(null);
  }, []);

  const clearRedirectOverride = useCallback(() => {
    setRedirectOverride(null);
  }, []);

  useEffect(() => {
    setSessionExpiredHandler(() => clearLocalUser());
    return () => setSessionExpiredHandler(null);
  }, [clearLocalUser]);

  const refreshUser = useCallback(async () => {
    try {
      const current = await fetchCurrentUser();
      setUser(current);
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchCurrentUser(controller.signal)
      .then((current) => {
        if (!controller.signal.aborted) {
          setUser(current);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setUser(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      });

    return () => controller.abort();
  }, []);

  const login = useCallback(async (payload: LoginPayload) => {
    const loggedIn = await loginAccount(payload);
    setRedirectOverride(null);
    setUser(loggedIn);
    return loggedIn;
  }, []);

  const register = useCallback(async (payload: RegisterPayload) => {
    const registered = await registerAccount(payload);
    setRedirectOverride(null);
    setUser(registered);
    return registered;
  }, []);

  const logout = useCallback(async () => {
    try {
      await logoutAccount();
    } finally {
      postTabSyncMessage({ type: 'LOGOUT' });
      clearLocalUser('/login');
    }
  }, [clearLocalUser]);

  const logoutAll = useCallback(async () => {
    try {
      await logoutAllSessions();
    } finally {
      postTabSyncMessage({ type: 'LOGOUT' });
      clearLocalUser('/login');
    }
  }, [clearLocalUser]);

  const updateProfile = useCallback(async (payload: UpdateProfilePayload) => {
    const updated = await updateCurrentUserProfile(payload);
    setUser(updated);
    return updated;
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      isLoading,
      isAuthenticated: user !== null,
      login,
      register,
      logout,
      logoutAll,
      refreshUser,
      updateProfile,
      clearLocalUser,
      redirectOverride,
      clearRedirectOverride,
    }),
    [
      user,
      isLoading,
      login,
      register,
      logout,
      logoutAll,
      refreshUser,
      updateProfile,
      clearLocalUser,
      redirectOverride,
      clearRedirectOverride,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>');
  }
  return ctx;
}
