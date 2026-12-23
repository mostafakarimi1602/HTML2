import { APP_CONFIG } from '../config/app';
import { AUTH_POLICY, isGmailAddress, normalizeEmail } from '../config/authPolicy';
import type { ActiveSessionItem, ApiResult, AuthSession } from '../types';
import { apiRequest } from './apiClient';
import { clearAllDemoData } from './mockAdapters';

// Browser session cookie is HttpOnly and never accessible to JavaScript.
// Only non-sensitive session metadata and the session-bound CSRF token live in memory.
let inMemoryCsrfToken: string | null = null;
let inMemorySession: AuthSession | null = null;

function clearLegacyStoredSession(): void {
  try {
    localStorage.removeItem(APP_CONFIG.storageKeys.session);
    sessionStorage.removeItem(APP_CONFIG.storageKeys.session);
  } catch {
    // Ignore storage access errors
  }
}

function setInMemorySession(session: AuthSession | null): void {
  inMemorySession = session;
  inMemoryCsrfToken = session?.csrfToken ?? null;
  clearLegacyStoredSession();
}

export const authService = {
  getSession(): AuthSession | null {
    return inMemorySession;
  },

  getCsrfToken(): string | null {
    return inMemoryCsrfToken;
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
      credentials: 'include',
    });

    if (result.ok && result.data) {
      setInMemorySession(result.data);
    }
    return result;
  },

  async getMe(): Promise<ApiResult<AuthSession>> {
    const result = await apiRequest<AuthSession>(AUTH_POLICY.endpoints.me, {
      method: 'GET',
      credentials: 'include',
    });

    if (result.ok && result.data) {
      setInMemorySession(result.data);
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
      credentials: 'include',
    });
  },

  async resetPassword(token: string, newPassword: string): Promise<ApiResult<{ updated: true }>> {
    return apiRequest<{ updated: true }>(AUTH_POLICY.endpoints.resetPassword, {
      method: 'POST',
      body: { token: token.trim(), newPassword },
      credentials: 'include',
    });
  },

  async updateProfile(patch: {
    fullName: string;
    organizationName: string;
    twoFactorEnabled?: boolean;
  }): Promise<ApiResult<AuthSession>> {
    const result = await apiRequest<AuthSession>(AUTH_POLICY.endpoints.profile, {
      method: 'PATCH',
      body: patch,
      credentials: 'include',
      csrfToken: inMemoryCsrfToken ?? undefined,
    });

    if (result.ok && result.data) {
      setInMemorySession(result.data);
    }
    return result;
  },

  async changePassword(
    currentPassword: string,
    newPassword: string
  ): Promise<ApiResult<{ updated: true }>> {
    return apiRequest<{ updated: true }>(AUTH_POLICY.endpoints.password, {
      method: 'POST',
      body: { currentPassword, newPassword },
      credentials: 'include',
      csrfToken: inMemoryCsrfToken ?? undefined,
    });
  },

  async getActiveSessions(): Promise<ApiResult<ActiveSessionItem[]>> {
    return apiRequest<ActiveSessionItem[]>(AUTH_POLICY.endpoints.sessions, {
      method: 'GET',
      credentials: 'include',
    });
  },

  async revokeSession(sessionId: string): Promise<ApiResult<ActiveSessionItem[]>> {
    return apiRequest<ActiveSessionItem[]>(
      `${AUTH_POLICY.endpoints.sessions}/${encodeURIComponent(sessionId)}`,
      {
        method: 'DELETE',
        credentials: 'include',
        csrfToken: inMemoryCsrfToken ?? undefined,
      }
    );
  },

  async logout(): Promise<void> {
    const csrf = inMemoryCsrfToken ?? undefined;
    try {
      await apiRequest(AUTH_POLICY.endpoints.logout, {
        method: 'POST',
        credentials: 'include',
        csrfToken: csrf,
      });
    } finally {
      setInMemorySession(null);
    }
  },

  async deleteAccount(): Promise<ApiResult<{ deleted: true }>> {
    const result = await apiRequest<{ deleted: true }>('/api/account', {
      method: 'DELETE',
      credentials: 'include',
      csrfToken: inMemoryCsrfToken ?? undefined,
    });

    if (result.ok) {
      setInMemorySession(null);
      clearAllDemoData();
    }
    return result;
  },
};
