import type { D1Database } from './env';

export interface RateLimitRule {
  bucketKey: string;
  maxRequests: number;
  windowMs: number;
  blockDurationMs: number;
}

export interface RateLimitOutcome {
  allowed: boolean;
  retryAfterSeconds: number;
}

interface RateLimitRow {
  count: number;
  window_started_at: number;
  blocked_until: number | null;
}

/**
 * D1-backed fixed-window rate limiter with temporary block support.
 * Safe across stateless Cloudflare Worker isolates sharing the same D1 database.
 */
export async function checkRateLimit(
  db: D1Database,
  rule: RateLimitRule,
  nowMs: number = Date.now()
): Promise<RateLimitOutcome> {
  const row = await db
    .prepare('SELECT count, window_started_at, blocked_until FROM rate_limits WHERE bucket_key = ?')
    .bind(rule.bucketKey)
    .first<RateLimitRow>();

  if (row && row.blocked_until && row.blocked_until > nowMs) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((row.blocked_until - nowMs) / 1000)),
    };
  }

  if (!row || nowMs - row.window_started_at >= rule.windowMs) {
    await db
      .prepare(
        `INSERT INTO rate_limits (bucket_key, count, window_started_at, blocked_until)
         VALUES (?, 1, ?, NULL)
         ON CONFLICT(bucket_key) DO UPDATE SET
           count = 1,
           window_started_at = excluded.window_started_at,
           blocked_until = NULL`
      )
      .bind(rule.bucketKey, nowMs)
      .run();

    return { allowed: true, retryAfterSeconds: 0 };
  }

  const nextCount = row.count + 1;
  if (nextCount > rule.maxRequests) {
    const blockedUntil = nowMs + rule.blockDurationMs;
    await db
      .prepare('UPDATE rate_limits SET count = ?, blocked_until = ? WHERE bucket_key = ?')
      .bind(nextCount, blockedUntil, rule.bucketKey)
      .run();

    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(rule.blockDurationMs / 1000)),
    };
  }

  await db
    .prepare('UPDATE rate_limits SET count = ? WHERE bucket_key = ?')
    .bind(nextCount, rule.bucketKey)
    .run();

  return { allowed: true, retryAfterSeconds: 0 };
}
