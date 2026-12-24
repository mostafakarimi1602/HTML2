import { authenticateRequest, requireCsrf } from './auth.ts';
import type { Env } from './env.ts';
import { errorResponse, handleOptions } from './http.ts';

export interface BillingHandlerOptions {
  now?: () => number;
}

/**
 * Honest billing API handler.
 * Online checkout, payment provider integration, and subscription activation
 * are not configured. No subscriptions, invoices, or payments are ever fabricated.
 */
export function createBillingHandler(options: BillingHandlerOptions = {}) {
  const getNow = options.now ?? (() => Date.now());

  return async function handleBillingRequest(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return handleOptions(request, env);
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'GET' && pathname === '/api/billing/subscription') {
      const auth = await authenticateRequest(request, env, getNow());
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session is required.');
      }

      return errorResponse(
        request,
        env,
        503,
        'BILLING_UNAVAILABLE',
        'Online subscriptions and billing are not yet enabled on this deployment.'
      );
    }

    if (request.method === 'GET' && pathname === '/api/billing/invoices') {
      const auth = await authenticateRequest(request, env, getNow());
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session is required.');
      }

      return errorResponse(
        request,
        env,
        503,
        'BILLING_UNAVAILABLE',
        'Invoice history is not yet enabled because no payment provider is configured.'
      );
    }

    if (request.method === 'POST' && pathname === '/api/billing/subscription') {
      const auth = await authenticateRequest(request, env, getNow());
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session is required.');
      }
      const csrfError = await requireCsrf(request, env, auth);
      if (csrfError) return csrfError;

      return errorResponse(
        request,
        env,
        503,
        'BILLING_UNAVAILABLE',
        'Paid plans cannot be activated without verified payment confirmation.'
      );
    }

    return errorResponse(request, env, 404, 'NOT_FOUND', 'API endpoint not found.');
  };
}

export const handleBillingRequest = createBillingHandler();
