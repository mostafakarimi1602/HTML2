import type { ActivityEvent } from '../src/types/index.ts';
import { authenticateRequest, type AuditCategory } from './auth.ts';
import type { Env } from './env.ts';
import { errorResponse, handleOptions, jsonResponse } from './http.ts';

const VALID_CATEGORIES = new Set<AuditCategory>([
  'pairing',
  'connection',
  'permission',
  'security',
  'account',
  'billing',
]);

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_OFFSET = 10_000;

interface ActivityRow {
  id: string;
  device_id: string | null;
  device_name: string | null;
  category: AuditCategory;
  severity: 'info' | 'warning' | 'critical';
  event_key: string;
  detail_text: string;
  actor: string;
  created_at: string;
}

export interface ActivityHandlerOptions {
  now?: () => number;
}

function parseStrictNonNegativeInt(raw: string | null, fallback: number): number | null {
  if (raw === null || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const num = Number(raw);
  if (!Number.isSafeInteger(num)) return null;
  return num;
}

export function createActivityHandler(options: ActivityHandlerOptions = {}) {
  const getNow = options.now ?? (() => Date.now());

  return async function handleActivityRequest(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return handleOptions(request, env);
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method !== 'GET' || pathname !== '/api/activity') {
      return errorResponse(request, env, 404, 'NOT_FOUND', 'API endpoint not found.');
    }

    const auth = await authenticateRequest(request, env, getNow());
    if (!auth) {
      return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session is required.');
    }

    const limit = parseStrictNonNegativeInt(url.searchParams.get('limit'), DEFAULT_LIMIT);
    if (limit === null || limit < 1 || limit > MAX_LIMIT) {
      return errorResponse(
        request,
        env,
        400,
        'INVALID_PAGINATION',
        `limit must be an integer between 1 and ${MAX_LIMIT}.`
      );
    }

    const offset = parseStrictNonNegativeInt(url.searchParams.get('offset'), 0);
    if (offset === null || offset < 0 || offset > MAX_OFFSET) {
      return errorResponse(
        request,
        env,
        400,
        'INVALID_PAGINATION',
        `offset must be an integer between 0 and ${MAX_OFFSET}.`
      );
    }

    const categoryParam = url.searchParams.get('category')?.trim() || '';
    if (categoryParam && categoryParam !== 'all' && !VALID_CATEGORIES.has(categoryParam as AuditCategory)) {
      return errorResponse(request, env, 400, 'INVALID_CATEGORY', 'Unsupported activity category filter.');
    }

    const userId = auth.row.session_user_id;
    const result =
      categoryParam && categoryParam !== 'all'
        ? await env.DB.prepare(
            `SELECT a.id, a.device_id, d.name AS device_name, a.category, a.severity,
                    a.event_key, a.detail_text, a.actor, a.created_at
             FROM audit_logs a
             LEFT JOIN devices d ON d.id = a.device_id AND d.user_id = a.user_id
             WHERE a.user_id = ? AND a.category = ?
             ORDER BY a.created_at DESC, a.rowid DESC
             LIMIT ? OFFSET ?`
          )
            .bind(userId, categoryParam, limit, offset)
            .all<ActivityRow>()
        : await env.DB.prepare(
            `SELECT a.id, a.device_id, d.name AS device_name, a.category, a.severity,
                    a.event_key, a.detail_text, a.actor, a.created_at
             FROM audit_logs a
             LEFT JOIN devices d ON d.id = a.device_id AND d.user_id = a.user_id
             WHERE a.user_id = ?
             ORDER BY a.created_at DESC, a.rowid DESC
             LIMIT ? OFFSET ?`
          )
            .bind(userId, limit, offset)
            .all<ActivityRow>();

    const events: ActivityEvent[] = (result.results || []).map((row) => ({
      id: row.id,
      deviceId: row.device_id ?? null,
      deviceName: row.device_name ?? null,
      category: row.category,
      severity: row.severity,
      titleKey: row.event_key,
      detailText: row.detail_text,
      actor: row.actor,
      timestamp: row.created_at,
    }));

    return jsonResponse(request, env, events, 200);
  };
}

export const handleActivityRequest = createActivityHandler();
