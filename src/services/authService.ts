import { APP_CONFIG } from '../config/app';
import type { ActiveSessionItem, ApiResult, AuthSession, AuthUser } from '../types';
import { apiRequest, shouldUseMockAdapter } from './apiClient';
import { clearAllDemoData, createSeedSessions, readStorage, writeStorage } from './mockAdapters';

function buildSession(user: AuthUser): AuthSession {
  const now = new Date();
  const expires = new Date(now.getTime() + 7 * 86400000);
  return {
    user,
    tokenType: 'Bearer',
    sessionId: `sess_${crypto.randomUUID().slice(0, 8)}`,
    issuedAt: now.toISOString(),
    expiresAt: expires.toISOString(),
  };
}

export const authService = {
  getStoredSession(): AuthSession | null {
    try {
      const raw = localStorage.getItem(APP_CONFIG.storageKeys.session);
      if (!raw) return null;
      return JSON.parse(raw) as AuthSession;
    } catch {
      return null;
    }
  },

  async login(email: string, password: string): Promise<ApiResult<AuthSession>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<AuthSession>('/api/auth/login', {
        method: 'POST',
        body: { email, password },
      });
    }

    // NOTE: Passwords are never stored in localStorage or plaintext state.
    await new Promise((r) => setTimeout(r, 320));
    const displayName = email
      .split('@')[0]
      .replace(/[._-]+/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());

    const user: AuthUser = {
      id: `usr_${crypto.randomUUID().slice(0, 8)}`,
      fullName: displayName || 'NexaControl Admin',
      email: email.trim().toLowerCase(),
      emailVerified: true,
      role: 'owner',
      organizationName: 'NexaControl Demo Workspace',
      createdAt: new Date(Date.now() - 14 * 86400000).toISOString(),
      twoFactorEnabled: false,
      isDemo: true,
    };

    const session = buildSession(user);
    writeStorage(APP_CONFIG.storageKeys.session, session);
    return { ok: true, source: 'mock', data: session };
  },

  async register(input: {
    fullName: string;
    email: string;
    password: string;
  }): Promise<ApiResult<AuthSession>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<AuthSession>('/api/auth/register', {
        method: 'POST',
        body: input,
      });
    }

    // NOTE: Never persist input.password locally.
    await new Promise((r) => setTimeout(r, 360));
    const user: AuthUser = {
      id: `usr_${crypto.randomUUID().slice(0, 8)}`,
      fullName: input.fullName.trim(),
      email: input.email.trim().toLowerCase(),
      emailVerified: false,
      role: 'owner',
      organizationName: `${input.fullName.trim()}'s Workspace`,
      createdAt: new Date().toISOString(),
      twoFactorEnabled: false,
      isDemo: true,
    };

    const session = buildSession(user);
    writeStorage(APP_CONFIG.storageKeys.session, session);
    return { ok: true, source: 'mock', data: session };
  },

  async loginDemo(): Promise<ApiResult<AuthSession>> {
    const user: AuthUser = {
      id: 'usr_demo_owner',
      fullName: 'Armin Rahimi',
      email: 'armin.rahimi@nexacontrol.example',
      emailVerified: true,
      role: 'owner',
      organizationName: 'NexaControl Preview Ops',
      createdAt: new Date(Date.now() - 45 * 86400000).toISOString(),
      twoFactorEnabled: false,
      isDemo: true,
    };
    const session = buildSession(user);
    writeStorage(APP_CONFIG.storageKeys.session, session);
    return { ok: true, source: 'mock', data: session };
  },

  async requestPasswordReset(email: string): Promise<ApiResult<{ queued: true }>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<{ queued: true }>('/api/auth/forgot-password', {
        method: 'POST',
        body: { email },
      });
    }
    await new Promise((r) => setTimeout(r, 280));
    return { ok: true, source: 'mock', data: { queued: true } };
  },

  async verifyEmail(code: string): Promise<ApiResult<AuthSession>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<AuthSession>('/api/auth/verify-email', {
        method: 'POST',
        body: { code },
      });
    }
    await new Promise((r) => setTimeout(r, 250));
    if (code.trim() !== '123456') {
      return {
        ok: false,
        source: 'mock',
        error: { code: 'INVALID_CODE', message: 'Invalid verification code' },
      };
    }
    const existing = this.getStoredSession();
    if (!existing) {
      return {
        ok: false,
        source: 'mock',
        error: { code: 'NO_SESSION', message: 'No active session' },
      };
    }
    const updated: AuthSession = {
      ...existing,
      user: { ...existing.user, emailVerified: true },
    };
    writeStorage(APP_CONFIG.storageKeys.session, updated);
    return { ok: true, source: 'mock', data: updated };
  },

  async updateProfile(patch: {
    fullName: string;
    organizationName: string;
    twoFactorEnabled?: boolean;
  }): Promise<ApiResult<AuthSession>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<AuthSession>('/api/account/profile', {
        method: 'PATCH',
        body: patch,
      });
    }
    await new Promise((r) => setTimeout(r, 220));
    const existing = this.getStoredSession();
    if (!existing) {
      return {
        ok: false,
        source: 'mock',
        error: { code: 'NO_SESSION', message: 'Not authenticated' },
      };
    }
    const updated: AuthSession = {
      ...existing,
      user: {
        ...existing.user,
        fullName: patch.fullName.trim(),
        organizationName: patch.organizationName.trim(),
        twoFactorEnabled: patch.twoFactorEnabled ?? existing.user.twoFactorEnabled,
      },
    };
    writeStorage(APP_CONFIG.storageKeys.session, updated);
    return { ok: true, source: 'mock', data: updated };
  },

  async changePassword(_currentPassword: string, _newPassword: string): Promise<ApiResult<{ updated: true }>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<{ updated: true }>('/api/account/password', {
        method: 'POST',
        body: { currentPassword: _currentPassword, newPassword: _newPassword },
      });
    }
    await new Promise((r) => setTimeout(r, 260));
    return { ok: true, source: 'mock', data: { updated: true } };
  },

  async getActiveSessions(): Promise<ApiResult<ActiveSessionItem[]>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<ActiveSessionItem[]>('/api/account/sessions');
    }
    const sessions = readStorage<ActiveSessionItem[]>(APP_CONFIG.storageKeys.sessions, createSeedSessions);
    return { ok: true, source: 'mock', data: sessions };
  },

  async revokeSession(sessionId: string): Promise<ApiResult<ActiveSessionItem[]>> {
    if (!shouldUseMockAdapter()) {
      return apiRequest<ActiveSessionItem[]>(`/api/account/sessions/${sessionId}`, {
        method: 'DELETE',
      });
    }
    const sessions = readStorage<ActiveSessionItem[]>(APP_CONFIG.storageKeys.sessions, createSeedSessions);
    const next = sessions.filter((s) => s.id !== sessionId);
    writeStorage(APP_CONFIG.storageKeys.sessions, next);
    return { ok: true, source: 'mock', data: next };
  },

  async logout(): Promise<void> {
    if (!shouldUseMockAdapter()) {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    }
    try {
      localStorage.removeItem(APP_CONFIG.storageKeys.session);
    } catch {
      // Ignore
    }
  },

  async deleteAccount(): Promise<void> {
    if (!shouldUseMockAdapter()) {
      await apiRequest('/api/account', { method: 'DELETE' });
    }
    clearAllDemoData();
  },
};
