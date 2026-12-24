import { APP_CONFIG } from '../config/app';
import type { ApiResult } from '../types';

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  token?: string;
  csrfToken?: string;
  credentials?: RequestCredentials;
}

/**
 * HTTP client for NexaControl Cloudflare Workers REST endpoints.
 * When VITE_API_BASE_URL is empty, requests target the same origin (`/api/*`),
 * enabling HttpOnly cookie sessions through both Wrangler and the Vite dev proxy.
 */
export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {}
): Promise<ApiResult<T>> {
  const baseUrl = APP_CONFIG.apiBaseUrl.replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = `${baseUrl}${normalizedPath}`;

  try {
    const headers: Record<string, string> = {};
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`;
    }
    if (options.csrfToken) {
      headers['X-CSRF-Token'] = options.csrfToken;
    }

    const response = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      credentials: options.credentials ?? 'include',
      cache: 'no-store',
    });

    const contentType = response.headers.get('content-type') || '';
    const isJson = contentType.toLowerCase().includes('application/json');
    const payload = isJson
      ? ((await response.json().catch(() => null)) as
          | (T & { error?: { code?: string; message?: string } })
          | null)
      : null;

    if (!response.ok) {
      return {
        ok: false,
        source: 'api',
        error: {
          code: payload?.error?.code || (response.status >= 500 ? 'API_UNAVAILABLE' : `HTTP_${response.status}`),
          message: payload?.error?.message || response.statusText || 'Request failed',
        },
      };
    }

    if (!isJson || payload === null) {
      return {
        ok: false,
        source: 'api',
        error: {
          code: 'API_UNAVAILABLE',
          message: 'Authentication backend returned an unexpected response.',
        },
      };
    }

    return {
      ok: true,
      source: 'api',
      data: payload as T,
    };
  } catch (err) {
    return {
      ok: false,
      source: 'api',
      error: {
        code: 'NETWORK_ERROR',
        message: err instanceof Error ? err.message : 'Network error',
      },
    };
  }
}

export function isUnavailableApiError(code?: string): boolean {
  return (
    code === 'API_UNAVAILABLE' ||
    code === 'BILLING_UNAVAILABLE' ||
    code === 'ENDPOINT_UNAVAILABLE' ||
    code === 'HTTP_405' ||
    code === 'HTTP_501'
  );
}

export function isNotFoundApiError(code?: string): boolean {
  return (
    code === 'HTTP_404' ||
    code === 'NOT_FOUND' ||
    code === 'DEVICE_NOT_FOUND' ||
    code === 'COMMAND_NOT_FOUND'
  );
}
