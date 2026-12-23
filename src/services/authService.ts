import { APP_CONFIG } from '../config/app';
import { AUTH_POLICY, isGmailAddress, normalizeEmail } from '../config/authPolicy';
import type { ActiveSessionItem, ApiResult, AuthSession } from '../types';
import { apiRequest } from './apiClient';
import { clearAllDemoData } from './mockAdapters';

// Session Bearer token is kept strictly in memory (never written to localStorage).
let inMemoryToken: string | null = null;
let inMemorySession: AuthSession | null = null;

function clearLegacyStoredSession(): void {
  try {
    localStorage.removeItem(APP_CONFIG.storageKeys.session);
  } catch {
    // Ignore storage access errors
  }
}

function setInMemorySession(session: AuthSession | null): void {
  inMemorySession = session;
  if (session?.token) {
    inMemoryToken = session.token;
  } else if (!session) {
    inMemoryToken = null;
  }
  clearLegacyStoredSession();
}

export const authService = {
  getSession(): AuthSession | null {
    return inMemorySession;
  },

  getToken(): string | null {
    return inMemoryToken;
  },

  async login(email: string, password: string): Promise<ApiResult<AuthSession>> {
    const normalizedEmail = normalizeEmail(email);
    if (!isGmailAddress(normalizedEmail)) {
      return {
        ok: false,
        source: 'api',
        error: {
          code: 'GMAIL_ONLY',
          message: 'Only @gmail.com accounts registered via the Android app are accepted.',
        },
      };
    }

    const result = await apiRequest<AuthSession>(AUTH_POLICY.endpoints.login, {
      method: 'POST',
      body: { email: normalizedEmail, password, client: 'web' },
    });

    if (result.ok && result.data) {
      setInMemorySession(result.data);
    }
    return result;
  },

  async getMe(): Promise<ApiResult<AuthSession>> {
    if (!inMemoryToken) {
      return {
        ok: false,
        source: 'api',
        error: { code: 'UNAUTHORIZED', message: 'Not authenticated.' },
      };
    }

    const result = await apiRequest<AuthSession>(AUTH_POLICY.endpoints.me, {
      method: 'GET',
      token: inMemoryToken,
    });

    if (result.ok && result.data) {
      setInMemorySession({ ...result.data, token: inMemoryToken });
    } else if (result.error?.code === 'UNAUTHORIZED') {
      setInMemorySession(null);
    }
    return result;
  },

  async requestPasswordReset(email: string): Promise<ApiResult<{ queued: true; message?: string }>> {
    const normalizedEmail = normalizeEmail(email);
    if (!isGmailAddress(normalizedEmail)) {
      return {
        ok: false,
        source: 'api',
        error: {
          code: 'GMAIL_ONLY',
          message: 'Please enter a valid @gmail.com address.',
        },
      };
    }

    return apiRequest<{ queued: true; message?: string }>(AUTH_POLICY.endpoints.forgotPassword, {
      method: 'POST',
      body: { email: normalizedEmail },
    });
  },

  async resetPassword(token: string, newPassword: string): Promise<ApiResult<{ updated: true }>> {
    return apiRequest<{ updated: true }>(AUTH_POLICY.endpoints.resetPassword, {
      method: 'POST',
      body: { token: token.trim(), newPassword },
    });
  },

  async updateProfile(patch: {
    fullName: string;
    organizationName: string;
    twoFactorEnabled?: boolean;
  }): Promise<ApiResult<AuthSession>> {
    if (!inMemoryToken) {
      return {
        ok: false,
        source: 'api',
        error: { code: 'UNAUTHORIZED', message: 'Not authenticated.' },
      };
    }

    const result = await apiRequest<AuthSession>(AUTH_POLICY.endpoints.profile, {
      method: 'PATCH',
      body: patch,
      token: inMemoryToken,
    });

    if (result.ok && result.data) {
      setInMemorySession({ ...result.data, token: inMemoryToken });
    }
    return result;
  },

  async changePassword(
    currentPassword: string,
    newPassword: string
  ): Promise<ApiResult<{ updated: true }>> {
    if (!inMemoryToken) {
      return {
        ok: false,
        source: 'api',
        error: { code: 'UNAUTHORIZED', message: 'Not authenticated.' },
      };
    }

    return apiRequest<{ updated: true }>(AUTH_POLICY.endpoints.password, {
      method: 'POST',
      body: { currentPassword, newPassword },
      token: inMemoryToken,
    });
  },

  async getActiveSessions(): Promise<ApiResult<ActiveSessionItem[]>> {
    if (!inMemoryToken) {
      return {
        ok: false,
        source: 'api',
        error: { code: 'UNAUTHORIZED', message: 'Not authenticated.' },
      };
    }

    return apiRequest<ActiveSessionItem[]>(AUTH_POLICY.endpoints.sessions, {
      method: 'GET',
      token: inMemoryToken,
    });
  },

  async revokeSession(sessionId: string): Promise<ApiResult<ActiveSessionItem[]>> {
    if (!inMemoryToken) {
      return {
        ok: false,
        source: 'api',
        error: { code: 'UNAUTHORIZED', message: 'Not authenticated.' },
      };
    }

    return apiRequest<ActiveSessionItem[]>(
      `${AUTH_POLICY.endpoints.sessions}/${encodeURIComponent(sessionId)}`,
      {
        method: 'DELETE',
        token: inMemoryToken,
      }
    );
  },

  async logout(): Promise<void> {
    const token = inMemoryToken;
    setInMemorySession(null);
    if (token) {
      await apiRequest(AUTH_POLICY.endpoints.logout, {
        method: 'POST',
        token,
      });
    }
  },

  async deleteAccount(): Promise<ApiResult<{ deleted: true }>> {
    if (!inMemoryToken) {
      return {
        ok: false,
        source: 'api',
        error: { code: 'UNAUTHORIZED', message: 'Not authenticated.' },
      };
    }

    const result = await apiRequest<{ deleted: true }>('/api/account', {
      method: 'DELETE',
      token: inMemoryToken,
    });

    if (result.ok) {
      setInMemorySession(null);
      clearAllDemoData();
    }
    return result;
  },
};
