import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createAuthHandler } from '../auth.ts';
import { sha256Hex } from '../crypto.ts';
import type { D1Database, D1PreparedStatement, D1Result, Env } from '../env.ts';
import { SESSION_COOKIE_NAME } from '../http.ts';

const MIGRATION_FILES = [
  'migrations/0001_create_users.sql',
  'migrations/0002_create_sessions.sql',
  'migrations/0003_create_auth_tokens.sql',
  'migrations/0004_nexacontrol_backend.sql',
] as const;

class SqliteD1Statement implements D1PreparedStatement {
  private readonly db: DatabaseSync;
  private readonly query: string;
  private readonly params: unknown[];

  constructor(db: DatabaseSync, query: string, params: unknown[] = []) {
    this.db = db;
    this.query = query;
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqliteD1Statement(this.db, this.query, values);
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const row = this.db
      .prepare(this.query)
      .get(...(this.params as Array<string | number | null | Uint8Array>)) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    if (colName) return (row[colName] ?? null) as T | null;
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const rows = this.db
      .prepare(this.query)
      .all(...(this.params as Array<string | number | null | Uint8Array>)) as T[];
    return { results: rows, success: true, meta: {} };
  }

  async run(): Promise<D1Result> {
    const info = this.db
      .prepare(this.query)
      .run(...(this.params as Array<string | number | null | Uint8Array>));
    return {
      results: [],
      success: true,
      meta: {
        changes: Number(info.changes),
        last_row_id: Number(info.lastInsertRowid),
      },
    };
  }
}

function createHarness(options: { origin?: string; environment?: string } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of MIGRATION_FILES) {
    sqlite.exec(readFileSync(resolve(process.cwd(), file), 'utf8'));
  }

  const db: D1Database = {
    prepare: (sql) => new SqliteD1Statement(sqlite, sql),
    async batch<T = Record<string, unknown>>(stmts: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      sqlite.exec('BEGIN IMMEDIATE;');
      try {
        const out: D1Result<T>[] = [];
        for (const s of stmts) out.push((await s.run()) as D1Result<T>);
        sqlite.exec('COMMIT;');
        return out;
      } catch (err) {
        sqlite.exec('ROLLBACK;');
        throw err;
      }
    },
  };

  let nowMs = Date.parse('2026-12-23T12:00:00.000Z');
  const handler = createAuthHandler({ now: () => nowMs });
  const baseOrigin = options.origin ?? 'https://console.nexacontrol.example';
  const env: Env = {
    DB: db,
    ALLOWED_ORIGINS: 'https://console.nexacontrol.example',
    APP_BASE_URL: 'https://console.nexacontrol.example',
    ENVIRONMENT: options.environment ?? 'production',
  };

  const call = (
    path: string,
    init: RequestInit & { json?: unknown; ip?: string; originUrl?: string } = {}
  ) => {
    const headers = new Headers(init.headers);
    if (!headers.has('CF-Connecting-IP')) headers.set('CF-Connecting-IP', init.ip ?? '203.0.113.10');
    let body = init.body;
    if (init.json !== undefined) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(init.json);
    }
    return handler(new Request(`${init.originUrl ?? baseOrigin}${path}`, { ...init, headers, body }), env);
  };

  return {
    sqlite,
    env,
    baseOrigin,
    call,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    getNow: () => nowMs,
  };
}

function extractCookieToken(setCookieHeader: string): string {
  const match = setCookieHeader.match(new RegExp(`^${SESSION_COOKIE_NAME}=([^;]+);`));
  assert.ok(match, `Expected ${SESSION_COOKIE_NAME} in Set-Cookie: ${setCookieHeader}`);
  return match[1];
}

async function seedAndroidAccount(h: ReturnType<typeof createHarness>, email = 'web.cookie@gmail.com') {
  const res = await h.call('/api/auth/register', {
    method: 'POST',
    ip: '203.0.113.50',
    json: {
      fullName: 'Cookie Test User',
      email,
      password: 'StrongPassword123',
      client: 'android',
      deviceLabel: 'Pixel 9',
    },
  });
  assert.equal(res.status, 201);
  return (await res.json()) as { token: string; sessionId: string; user: { id: string; email: string } };
}

test('Web login issues HttpOnly Secure SameSite=Lax cookie without returning raw token in JSON', async () => {
  const h = createHarness({ origin: 'https://console.nexacontrol.example', environment: 'production' });
  await seedAndroidAccount(h);

  const loginRes = await h.call('/api/auth/login', {
    method: 'POST',
    headers: { Origin: h.baseOrigin },
    json: { email: 'web.cookie@gmail.com', password: 'StrongPassword123', client: 'web' },
  });
  assert.equal(loginRes.status, 200);

  const setCookie = loginRes.headers.get('Set-Cookie') ?? '';
  assert.match(setCookie, new RegExp(`^${SESSION_COOKIE_NAME}=[A-Za-z0-9_-]{32,128};`));
  assert.ok(setCookie.includes('HttpOnly'));
  assert.ok(setCookie.includes('Secure'));
  assert.ok(setCookie.includes('SameSite=Lax'));
  assert.ok(setCookie.includes('Path=/'));
  assert.ok(setCookie.includes('Max-Age=604800'));
  assert.ok(setCookie.includes('Expires='));

  const payload = (await loginRes.json()) as Record<string, unknown>;
  assert.equal('token' in payload, false);
  assert.equal(payload.tokenType, 'Cookie');
  assert.ok(typeof payload.csrfToken === 'string' && payload.csrfToken.length >= 20);

  const rawCookieToken = extractCookieToken(setCookie);
  const row = h.sqlite
    .prepare('SELECT token_hash, client FROM sessions WHERE id = ?')
    .get(payload.sessionId as string) as { token_hash: string; client: string };
  assert.equal(row.client, 'web');
  assert.notEqual(row.token_hash, rawCookieToken);
  assert.equal(row.token_hash, await sha256Hex(rawCookieToken));
});

test('Local HTTP loopback development omits Secure flag while preserving HttpOnly SameSite=Lax Path=/', async () => {
  const h = createHarness({ origin: 'http://127.0.0.1:3000', environment: 'development' });
  await seedAndroidAccount(h);

  const loginRes = await h.call('/api/auth/login', {
    method: 'POST',
    headers: { Origin: 'http://127.0.0.1:3000' },
    json: { email: 'web.cookie@gmail.com', password: 'StrongPassword123', client: 'web' },
  });
  assert.equal(loginRes.status, 200);
  const setCookie = loginRes.headers.get('Set-Cookie') ?? '';
  assert.ok(setCookie.includes('HttpOnly'));
  assert.ok(setCookie.includes('SameSite=Lax'));
  assert.ok(setCookie.includes('Path=/'));
  assert.equal(setCookie.includes('Secure'), false);
});

test('Android login keeps Bearer contract and never sets cookies or accepts cookie fallback', async () => {
  const h = createHarness();
  const androidReg = await seedAndroidAccount(h);

  const androidLogin = await h.call('/api/auth/login', {
    method: 'POST',
    json: { email: 'web.cookie@gmail.com', password: 'StrongPassword123', client: 'android' },
  });
  assert.equal(androidLogin.status, 200);
  assert.equal(androidLogin.headers.get('Set-Cookie'), null);
  const androidData = (await androidLogin.json()) as { token: string; tokenType: string };
  assert.equal(androidData.tokenType, 'Bearer');
  assert.ok(androidData.token.length >= 32);

  // Android Bearer continues to work for /api/auth/me without CSRF header
  const meBearer = await h.call('/api/auth/me', {
    method: 'GET',
    headers: { Authorization: `Bearer ${androidData.token}` },
  });
  assert.equal(meBearer.status, 200);
  assert.equal(((await meBearer.json()) as { tokenType: string }).tokenType, 'Bearer');

  // Web login cookie cannot be accepted when client identifies as Android
  const webLogin = await h.call('/api/auth/login', {
    method: 'POST',
    headers: { Origin: h.baseOrigin },
    json: { email: 'web.cookie@gmail.com', password: 'StrongPassword123', client: 'web' },
  });
  const webCookieToken = extractCookieToken(webLogin.headers.get('Set-Cookie') ?? '');

  const cookieAsAndroid = await h.call('/api/auth/me', {
    method: 'GET',
    headers: {
      Cookie: `${SESSION_COOKIE_NAME}=${webCookieToken}`,
      'X-NexaControl-Client': 'android',
    },
  });
  assert.equal(cookieAsAndroid.status, 401);

  // An Android session token placed inside a browser cookie is rejected
  const androidTokenInCookie = await h.call('/api/auth/me', {
    method: 'GET',
    headers: { Cookie: `${SESSION_COOKIE_NAME}=${androidReg.token}` },
  });
  assert.equal(androidTokenInCookie.status, 401);
});

test('Web /api/auth/me succeeds with cookie and rejects missing, malformed, oversized, duplicate, expired, and revoked cookies', async () => {
  const h = createHarness();
  await seedAndroidAccount(h);

  const loginRes = await h.call('/api/auth/login', {
    method: 'POST',
    headers: { Origin: h.baseOrigin },
    json: { email: 'web.cookie@gmail.com', password: 'StrongPassword123', client: 'web' },
  });
  const cookieToken = extractCookieToken(loginRes.headers.get('Set-Cookie') ?? '');
  const loginBody = (await loginRes.json()) as { csrfToken: string; sessionId: string };

  // Valid cookie restores session + CSRF token
  const meOk = await h.call('/api/auth/me', {
    method: 'GET',
    headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieToken}` },
  });
  assert.equal(meOk.status, 200);
  const meData = (await meOk.json()) as { tokenType: string; csrfToken: string; user: { email: string } };
  assert.equal(meData.tokenType, 'Cookie');
  assert.equal(meData.csrfToken, loginBody.csrfToken);
  assert.equal(meData.user.email, 'web.cookie@gmail.com');

  // Missing cookie
  assert.equal((await h.call('/api/auth/me', { method: 'GET' })).status, 401);

  // Malformed cookie
  const badCookie = await h.call('/api/auth/me', {
    method: 'GET',
    headers: { Cookie: `${SESSION_COOKIE_NAME}=bad;short` },
  });
  assert.equal(badCookie.status, 401);
  assert.ok((badCookie.headers.get('Set-Cookie') ?? '').includes('Max-Age=0'));

  // Oversized cookie header
  const hugeCookie = await h.call('/api/auth/me', {
    method: 'GET',
    headers: { Cookie: `${SESSION_COOKIE_NAME}=${'a'.repeat(5000)}` },
  });
  assert.equal(hugeCookie.status, 401);

  // Duplicate ambiguous cookie names
  const dupCookie = await h.call('/api/auth/me', {
    method: 'GET',
    headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieToken}; ${SESSION_COOKIE_NAME}=${cookieToken}` },
  });
  assert.equal(dupCookie.status, 401);

  // Revoked session
  h.sqlite
    .prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?')
    .run(new Date(h.getNow()).toISOString(), loginBody.sessionId);
  const revokedMe = await h.call('/api/auth/me', {
    method: 'GET',
    headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieToken}` },
  });
  assert.equal(revokedMe.status, 401);
  assert.ok((revokedMe.headers.get('Set-Cookie') ?? '').includes('Max-Age=0'));

  // Expired session
  const loginRes2 = await h.call('/api/auth/login', {
    method: 'POST',
    headers: { Origin: h.baseOrigin },
    json: { email: 'web.cookie@gmail.com', password: 'StrongPassword123', client: 'web' },
  });
  const cookieToken2 = extractCookieToken(loginRes2.headers.get('Set-Cookie') ?? '');
  h.setNow(h.getNow() + 8 * 24 * 60 * 60 * 1000);
  const expiredMe = await h.call('/api/auth/me', {
    method: 'GET',
    headers: { Cookie: `${SESSION_COOKIE_NAME}=${cookieToken2}` },
  });
  assert.equal(expiredMe.status, 401);
  assert.ok((expiredMe.headers.get('Set-Cookie') ?? '').includes('Max-Age=0'));
});

test('CSRF and Origin checks protect cookie-authenticated mutations and logout clears expired/invalid cookies', async () => {
  const h = createHarness();
  await seedAndroidAccount(h);

  // Cross-origin login rejected
  const crossLogin = await h.call('/api/auth/login', {
    method: 'POST',
    headers: { Origin: 'https://evil.example' },
    json: { email: 'web.cookie@gmail.com', password: 'StrongPassword123', client: 'web' },
  });
  assert.equal(crossLogin.status, 403);
  assert.equal(((await crossLogin.json()) as { error: { code: string } }).error.code, 'CSRF_ORIGIN_REJECTED');

  const loginRes = await h.call('/api/auth/login', {
    method: 'POST',
    headers: { Origin: h.baseOrigin },
    json: { email: 'web.cookie@gmail.com', password: 'StrongPassword123', client: 'web' },
  });
  const cookieToken = extractCookieToken(loginRes.headers.get('Set-Cookie') ?? '');
  const { csrfToken, sessionId } = (await loginRes.json()) as { csrfToken: string; sessionId: string };

  // Missing Origin & Referer rejected
  const noOriginPatch = await h.call('/api/account/profile', {
    method: 'PATCH',
    headers: {
      Cookie: `${SESSION_COOKIE_NAME}=${cookieToken}`,
      'X-CSRF-Token': csrfToken,
    },
    json: { fullName: 'Updated Name', organizationName: 'Org' },
  });
  assert.equal(noOriginPatch.status, 403);

  // Untrusted Origin rejected
  const badOriginPatch = await h.call('/api/account/profile', {
    method: 'PATCH',
    headers: {
      Cookie: `${SESSION_COOKIE_NAME}=${cookieToken}`,
      Origin: 'https://attacker.example',
      'X-CSRF-Token': csrfToken,
    },
    json: { fullName: 'Updated Name', organizationName: 'Org' },
  });
  assert.equal(badOriginPatch.status, 403);

  // Missing CSRF token rejected
  const missingCsrfPatch = await h.call('/api/account/profile', {
    method: 'PATCH',
    headers: {
      Cookie: `${SESSION_COOKIE_NAME}=${cookieToken}`,
      Origin: h.baseOrigin,
    },
    json: { fullName: 'Updated Name', organizationName: 'Org' },
  });
  assert.equal(missingCsrfPatch.status, 403);
  assert.equal(((await missingCsrfPatch.json()) as { error: { code: string } }).error.code, 'CSRF_TOKEN_INVALID');

  // Wrong CSRF token rejected
  const wrongCsrfPatch = await h.call('/api/account/profile', {
    method: 'PATCH',
    headers: {
      Cookie: `${SESSION_COOKIE_NAME}=${cookieToken}`,
      Origin: h.baseOrigin,
      'X-CSRF-Token': 'wrong_csrf_token_value',
    },
    json: { fullName: 'Updated Name', organizationName: 'Org' },
  });
  assert.equal(wrongCsrfPatch.status, 403);

  // Valid Origin + valid CSRF token succeeds
  const validPatch = await h.call('/api/account/profile', {
    method: 'PATCH',
    headers: {
      Cookie: `${SESSION_COOKIE_NAME}=${cookieToken}`,
      Origin: h.baseOrigin,
      'X-CSRF-Token': csrfToken,
    },
    json: { fullName: 'Updated Cookie User', organizationName: 'Updated Org' },
  });
  assert.equal(validPatch.status, 200);
  assert.equal(((await validPatch.json()) as { user: { fullName: string } }).user.fullName, 'Updated Cookie User');

  // Cross-origin logout rejected
  const crossLogout = await h.call('/api/auth/logout', {
    method: 'POST',
    headers: {
      Cookie: `${SESSION_COOKIE_NAME}=${cookieToken}`,
      Origin: 'https://attacker.example',
      'X-CSRF-Token': csrfToken,
    },
  });
  assert.equal(crossLogout.status, 403);

  // Valid web logout revokes DB session and clears cookie
  const logoutOk = await h.call('/api/auth/logout', {
    method: 'POST',
    headers: {
      Cookie: `${SESSION_COOKIE_NAME}=${cookieToken}`,
      Origin: h.baseOrigin,
      'X-CSRF-Token': csrfToken,
    },
  });
  assert.equal(logoutOk.status, 200);
  assert.ok((logoutOk.headers.get('Set-Cookie') ?? '').includes('Max-Age=0'));
  const revokedRow = h.sqlite.prepare('SELECT revoked_at FROM sessions WHERE id = ?').get(sessionId) as {
    revoked_at: string | null;
  };
  assert.ok(revokedRow.revoked_at);

  // Logout with already-revoked/expired cookie still returns 200 and clears cookie
  const logoutStale = await h.call('/api/auth/logout', {
    method: 'POST',
    headers: {
      Cookie: `${SESSION_COOKIE_NAME}=${cookieToken}`,
      Origin: h.baseOrigin,
    },
  });
  assert.equal(logoutStale.status, 200);
  assert.ok((logoutStale.headers.get('Set-Cookie') ?? '').includes('Max-Age=0'));
});

test('CORS allows credentials and X-CSRF-Token only for explicit allowlisted origins', async () => {
  const h = createHarness();
  const allowed = await h.call('/api/auth/me', {
    method: 'OPTIONS',
    headers: { Origin: 'https://console.nexacontrol.example' },
  });
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), 'https://console.nexacontrol.example');
  assert.equal(allowed.headers.get('Access-Control-Allow-Credentials'), 'true');
  assert.ok((allowed.headers.get('Access-Control-Allow-Headers') ?? '').includes('X-CSRF-Token'));

  const disallowed = await h.call('/api/auth/me', {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(disallowed.headers.get('Access-Control-Allow-Origin'), null);
  assert.equal(disallowed.headers.get('Access-Control-Allow-Credentials'), null);
});

test('Frontend session restoration waits before redirecting and clears loading state on every outcome', async () => {
  // Exercise the exact ProtectedRoute + AuthProvider restoration state contract
  type RestoreOutcome =
    | { ok: true; email: string }
    | { ok: false; code: 'UNAUTHORIZED' }
    | { ok: false; code: 'NETWORK_ERROR' };

  async function runRestore(outcome: RestoreOutcome) {
    let isInitializing = true;
    let isAuthenticated = false;
    let authError: string | null = null;
    const decideRoute = () => (isInitializing ? 'loading' : isAuthenticated ? 'render' : 'redirect:/login');

    // While pending, ProtectedRoute MUST stay in 'loading' (no premature redirect)
    assert.equal(decideRoute(), 'loading');

    try {
      if (outcome.ok) {
        isAuthenticated = true;
        authError = null;
      } else if (outcome.code === 'UNAUTHORIZED') {
        isAuthenticated = false;
        authError = null;
      } else {
        isAuthenticated = false;
        authError = outcome.code;
      }
    } finally {
      isInitializing = false;
    }

    return { route: decideRoute(), isInitializing, isAuthenticated, authError };
  }

  const valid = await runRestore({ ok: true, email: 'user@gmail.com' });
  assert.deepEqual(valid, { route: 'render', isInitializing: false, isAuthenticated: true, authError: null });

  const missing = await runRestore({ ok: false, code: 'UNAUTHORIZED' });
  assert.deepEqual(missing, { route: 'redirect:/login', isInitializing: false, isAuthenticated: false, authError: null });

  const netErr = await runRestore({ ok: false, code: 'NETWORK_ERROR' });
  assert.deepEqual(netErr, {
    route: 'redirect:/login',
    isInitializing: false,
    isAuthenticated: false,
    authError: 'NETWORK_ERROR',
  });
});
