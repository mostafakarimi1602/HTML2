import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { authService } from '../services/authService';
import type { AuthSession, AuthUser } from '../types';

export interface AuthContextValue {
  session: AuthSession | null;
  user: AuthUser | null;
  isAuthenticated: boolean;
  isInitializing: boolean;
  authError: string | null;
  login: (email: string, password: string) => Promise<{ ok: boolean; errorCode?: string }>;
  refreshSession: () => Promise<boolean>;
  updateProfile: (patch: {
    fullName: string;
    organizationName: string;
    twoFactorEnabled?: boolean;
  }) => Promise<boolean>;
  logout: () => Promise<void>;
  deleteAccount: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(() => authService.getSession());
  const [isInitializing, setIsInitializing] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string | null>(null);

  const refreshSession = useCallback(async () => {
    try {
      const res = await authService.getMe();
      if (res.ok && res.data) {
        setSession(res.data);
        setAuthError(null);
        return true;
      }

      if (res.error?.code === 'UNAUTHORIZED') {
        setSession(null);
        setAuthError(null);
        return false;
      }

      setSession(null);
      setAuthError(res.error?.code ?? 'NETWORK_ERROR');
      return false;
    } catch {
      setSession(null);
      setAuthError('NETWORK_ERROR');
      return false;
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await refreshSession();
      } finally {
        if (active) {
          setIsInitializing(false);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [refreshSession]);

  const login = async (email: string, password: string) => {
    const res = await authService.login(email, password);
    if (res.ok && res.data) {
      setSession(res.data);
      setAuthError(null);
      return { ok: true };
    }
    return { ok: false, errorCode: res.error?.code };
  };

  const updateProfile = async (patch: {
    fullName: string;
    organizationName: string;
    twoFactorEnabled?: boolean;
  }) => {
    const res = await authService.updateProfile(patch);
    if (res.ok && res.data) {
      setSession(res.data);
      return true;
    }
    return false;
  };

  const logout = async () => {
    await authService.logout();
    setSession(null);
    setAuthError(null);
  };

  const deleteAccount = async () => {
    const res = await authService.deleteAccount();
    if (res.ok) {
      setSession(null);
      setAuthError(null);
      return true;
    }
    return false;
  };

  return (
    <AuthContext.Provider
      value={{
        session,
        user: session?.user ?? null,
        isAuthenticated: Boolean(session?.user),
        isInitializing,
        authError,
        login,
        refreshSession,
        updateProfile,
        logout,
        deleteAccount,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
