import { createActivityHandler } from './activity.ts';
import { createAuthHandler, type AuthHandlerOptions } from './auth.ts';
import { createBillingHandler } from './billing.ts';
import { createDevicesHandler } from './devices.ts';
import type { Env } from './env.ts';
import { errorResponse, handleOptions, jsonResponse } from './http.ts';

export interface WorkerHandlerOptions extends AuthHandlerOptions {}

export function createWorkerHandler(options: WorkerHandlerOptions = {}) {
  const handleAuth = createAuthHandler(options);
  const handleDevices = createDevicesHandler({ now: options.now });
  const handleActivity = createActivityHandler({ now: options.now });
  const handleBilling = createBillingHandler({ now: options.now });

  return async function fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (pathname === '/api/health') {
      if (request.method === 'OPTIONS') {
        return handleOptions(request, env);
      }
      if (request.method !== 'GET') {
        return errorResponse(
          request,
          env,
          405,
          'METHOD_NOT_ALLOWED',
          'Only GET is supported for /api/health.'
        );
      }
      if (!env.DB) {
        return jsonResponse(
          request,
          env,
          { ok: false, service: 'nexacontrol-api', database: 'unconfigured' },
          503
        );
      }
      try {
        await env.DB.prepare('SELECT 1 AS ok').first();
        return jsonResponse(
          request,
          env,
          { ok: true, service: 'nexacontrol-api', database: 'ok' },
          200
        );
      } catch {
        return jsonResponse(
          request,
          env,
          { ok: false, service: 'nexacontrol-api', database: 'unavailable' },
          503
        );
      }
    }

    if (url.pathname.startsWith('/api/')) {
      if (!env.DB) {
        return errorResponse(
          request,
          env,
          503,
          'DATABASE_NOT_CONFIGURED',
          'Database binding is not configured.'
        );
      }
      try {
        if (
          pathname === '/api/devices' ||
          pathname.startsWith('/api/devices/') ||
          pathname.startsWith('/api/device/')
        ) {
          return await handleDevices(request, env);
        }
        if (pathname === '/api/activity') {
          return await handleActivity(request, env);
        }
        if (pathname.startsWith('/api/billing/')) {
          return await handleBilling(request, env);
        }
        return await handleAuth(request, env);
      } catch {
        return errorResponse(
          request,
          env,
          500,
          'INTERNAL_ERROR',
          'An unexpected server error occurred.'
        );
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  };
}

const defaultFetch = createWorkerHandler();

export default {
  fetch: defaultFetch,
};
