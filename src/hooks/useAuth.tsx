import { createContext, useContext, useState, type ReactNode } from 'react';
import { authService } from '../services/authService';
import { deviceService } from '../services/deviceService';
import type { AuthSession, AuthUser } from '../types';

interface AuthContextValue {
  session: AuthSession | null;
  user: AuthUser | null;
  isAuthenticated: boolean;
  login: (email: string, password: string) => Promise<boolean>;
  register: (fullName: string, email: string, password: string) => Promise<boolean>;
  loginDemo: () => Promise<void>;
  verifyEmail: (code: string) => Promise<boolean>;
  updateProfile: (patch: {
    fullName: string;
    organizationName: string;
    twoFactorEnabled?: boolean;
  }) => Promise<boolean>;
  logout: () => Promise<void>;
  deleteAccount: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(() => authService.getStoredSession());

  const login = async (email: string, password: string) => {
    const res = await authService.login(email, password);
    if (res.ok && res.data) {
      setSession(res.data);
      deviceService.logAccountEvent(
        'accountSignIn',
        `Signed in as ${res.data.user.email}`,
        'account',
        res.data.user.fullName
      );
      return true;
    }
    return false;
  };

  const register = async (fullName: string, email: string, password: string) => {
    const res = await authService.register({ fullName, email, password });
    if (res.ok && res.data) {
      setSession(res.data);
      deviceService.logAccountEvent(
        'accountSignIn',
        `Workspace created for ${res.data.user.email}`,
        'account',
        res.data.user.fullName
      );
      return true;
    }
    return false;
  };

  const loginDemo = async () => {
    const res = await authService.loginDemo();
    if (res.ok && res.data) {
      setSession(res.data);
      deviceService.logAccountEvent(
        'accountSignIn',
        'Demo preview workspace opened',
        'account',
        res.data.user.fullName
      );
    }
  };

  const verifyEmail = async (code: string) => {
    const res = await authService.verifyEmail(code);
    if (res.ok && res.data) {
      setSession(res.data);
      return true;
    }
    return false;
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
  };

  const deleteAccount = async () => {
    await authService.deleteAccount();
    setSession(null);
  };

  return (
    <AuthContext.Provider
      value={{
        session,
        user: session?.user ?? null,
        isAuthenticated: Boolean(session?.user),
        login,
        register,
        loginDemo,
        verifyEmail,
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
