import { APP_CONFIG } from '../config/app';
import type { ApiResult } from '../types';

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  token?: string;
}

/**
 * HTTP client prepared for future Cloudflare Workers REST endpoints.
 * When VITE_USE_MOCK_ADAPTER is false and VITE_API_BASE_URL is configured,
 * service modules route requests through this client.
 */
export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {}
): Promise<ApiResult<T>> {
  const baseUrl = APP_CONFIG.apiBaseUrl.replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;

  if (!baseUrl) {
    return {
      ok: false,
      source: 'api',
      error: {
        code: 'API_NOT_CONFIGURED',
        message: 'VITE_API_BASE_URL is not configured yet.',
      },
    };
  }

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`;
    }

    const response = await fetch(`${baseUrl}${normalizedPath}`, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      credentials: 'include',
    });

    const payload = (await response.json().catch(() => null)) as
      | (T & { error?: { code?: string; message?: string } })
      | null;

    if (!response.ok) {
      return {
        ok: false,
        source: 'api',
        error: {
          code: payload?.error?.code || `HTTP_${response.status}`,
          message: payload?.error?.message || response.statusText || 'Request failed',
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

export function shouldUseMockAdapter(): boolean {
  return APP_CONFIG.useMockAdapter || !APP_CONFIG.apiBaseUrl;
}
