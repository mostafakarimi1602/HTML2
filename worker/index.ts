import { handleAuthRequest } from './auth.ts';
import type { Env } from './env.ts';
import { errorResponse } from './http.ts';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      if (!env.DB) {
        return errorResponse(request, env, 503, 'DATABASE_NOT_CONFIGURED', 'Database binding is not configured.');
      }
      try {
        return await handleAuthRequest(request, env);
      } catch {
        return errorResponse(request, env, 500, 'INTERNAL_ERROR', 'An unexpected server error occurred.');
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  },
};
