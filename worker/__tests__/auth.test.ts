import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createAuthHandler, type PasswordResetEmailPayload } from '../auth.ts';
import { sha256Hex } from '../crypto.ts';
import type { D1Database, D1PreparedStatement, D1Result, Env } from '../env.ts';
import workerEntry from '../index.ts';

const MIGRATION_FILES = [
  'migrations/0001_create_users.sql',
  'migrations/0002_create_sessions.sql',
  'migrations/0003_create_auth_tokens.sql',
  'migrations/0004_nexacontrol_backend.sql',
] as const;

function readMigration(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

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
    const stmt = this.db.prepare(this.query);
    const row = stmt.get(...(this.params as Array<string | number | null | Uint8Array>)) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    if (colName) return (row[colName] ?? null) as T | null;
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.db.prepare(this.query);
    const rows = stmt.all(...(this.params as Array<string | number | null | Uint8Array>)) as T[];
    return { results: rows, success: true, meta: {} };
  }

  async run(): Promise<D1Result> {
    const stmt = this.db.prepare(this.query);
    const info = stmt.run(...(this.params as Array<string | number | null | Uint8Array>));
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

function createTestD1(migrations: readonly string[] = MIGRATION_FILES): {
  d1: D1Database;
  sqlite: DatabaseSync;
} {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of migrations) {
    sqlite.exec(readMigration(file));
  }

  const d1: D1Database = {
    prepare(query: string): D1PreparedStatement {
      return new SqliteD1Statement(sqlite, query);
    },
    async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      sqlite.exec('BEGIN IMMEDIATE;');
      try {
        const results: D1Result<T>[] = [];
        for (const stmt of statements) {
          results.push((await stmt.run()) as D1Result<T>);
        }
        sqlite.exec('COMMIT;');
        return results;
      } catch (err) {
        sqlite.exec('ROLLBACK;');
        throw err;
      }
    },
  };

  return { d1, sqlite };
}

interface TestHarness {
  env: Env;
  sqlite: DatabaseSync;
  sentResets: PasswordResetEmailPayload[];
  setNow: (ms: number) => void;
  getNow: () => number;
  call: (path: string, init?: RequestInit & { ip?: string; json?: unknown }) => Promise<Response>;
}

function createHarness(): TestHarness {
  const { d1, sqlite } = createTestD1();
  let currentNow = Date.parse('2026-12-23T10:00:00.000Z');
  const sentResets: PasswordResetEmailPayload[] = [];
  const handler = createAuthHandler({
    now: () => currentNow,
    onPasswordResetEmail: async (payload) => {
      sentResets.push(payload);
    },
  });

  const env: Env = {
    DB: d1,
    ALLOWED_ORIGINS: 'https://console.nexacontrol.example',
    APP_BASE_URL: 'https://console.nexacontrol.example',
    ENVIRONMENT: 'test',
  };

  const call: TestHarness['call'] = async (path, init = {}) => {
    const headers = new Headers(init.headers);
    if (init.ip) {
      headers.set('CF-Connecting-IP', init.ip);
    } else if (!headers.has('CF-Connecting-IP')) {
      headers.set('CF-Connecting-IP', '203.0.113.10');
    }
    let body = init.body;
    if (init.json !== undefined) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(init.json);
    }
    const req = new Request(`https://api.nexacontrol.example${path}`, {
      ...init,
      headers,
      body,
    });
    return handler(req, env);
  };

  return {
    env,
    sqlite,
    sentResets,
    setNow: (ms) => {
      currentNow = ms;
    },
    getNow: () => currentNow,
    call,
  };
}

async function registerAndroidUser(
  h: TestHarness,
  overrides: Partial<{ fullName: string; email: string; password: string; ip: string; deviceLabel: string }> = {}
) {
  const email = overrides.email ?? 'sara.moradi@gmail.com';
  const password = overrides.password ?? 'SecurePass123';
  const res = await h.call('/api/auth/register', {
    method: 'POST',
    ip: overrides.ip ?? '203.0.113.20',
    json: {
      fullName: overrides.fullName ?? 'Sara Moradi',
      email,
      password,
      client: 'android',
      deviceLabel: overrides.deviceLabel ?? 'Pixel 9 Pro',
    },
  });
  const data = (await res.json()) as {
    token: string;
    sessionId: string;
    user: { id: string; email: string; fullName: string; registeredVia: string; isDemo: boolean };
    error?: { code: string; message: string };
  };
  return { res, data };
}

test('Android registration creates account with salted password hash and hashed session token', async () => {
  const h = createHarness();
  const { res, data } = await registerAndroidUser(h, {
    email: '  Sara.Moradi@GMAIL.com  ',
    password: 'MyStrongPassword99',
  });

  assert.equal(res.status, 201);
  assert.equal(data.user.email, 'sara.moradi@gmail.com');
  assert.equal(data.user.registeredVia, 'android');
  assert.equal(data.user.isDemo, false);
  assert.ok(typeof data.token === 'string' && data.token.length >= 32);

  // Confirm raw password is NOT stored in D1
  const userRow = h.sqlite
    .prepare('SELECT password_hash, password_salt, password_iterations, registered_via FROM users WHERE id = ?')
    .get(data.user.id) as {
    password_hash: string;
    password_salt: string;
    password_iterations: number;
    registered_via: string;
  };
  assert.ok(userRow);
  assert.notEqual(userRow.password_hash, 'MyStrongPassword99');
  assert.equal(userRow.password_hash.length, 64);
  assert.equal(userRow.password_salt.length, 32);
  assert.equal(userRow.password_iterations, 100_000);
  assert.equal(userRow.registered_via, 'android');

  // Confirm raw session token is NOT stored in D1; only SHA-256 hash is persisted
  const sessionRow = h.sqlite
    .prepare('SELECT token_hash FROM sessions WHERE id = ?')
    .get(data.sessionId) as { token_hash: string };
  assert.ok(sessionRow);
  assert.notEqual(sessionRow.token_hash, data.token);
  assert.equal(sessionRow.token_hash, await sha256Hex(data.token));
});

test('Registration rejects web clients and browser-origin headers', async () => {
  const h = createHarness();

  const webClient = await h.call('/api/auth/register', {
    method: 'POST',
    json: { fullName: 'Web User', email: 'web@gmail.com', password: 'Password123', client: 'web' },
  });
  assert.equal(webClient.status, 403);
  assert.equal(((await webClient.json()) as { error: { code: string } }).error.code, 'ANDROID_REGISTRATION_ONLY');

  const missingClient = await h.call('/api/auth/register', {
    method: 'POST',
    json: { fullName: 'Missing Client', email: 'missing@gmail.com', password: 'Password123' },
  });
  assert.equal(missingClient.status, 403);

  const browserOrigin = await h.call('/api/auth/register', {
    method: 'POST',
    headers: { Origin: 'https://console.nexacontrol.example' },
    json: { fullName: 'Origin User', email: 'origin@gmail.com', password: 'Password123', client: 'android' },
  });
  assert.equal(browserOrigin.status, 403);

  const fetchMeta = await h.call('/api/auth/register', {
    method: 'POST',
    headers: { 'Sec-Fetch-Site': 'same-origin' },
    json: { fullName: 'Fetch User', email: 'fetch@gmail.com', password: 'Password123', client: 'android' },
  });
  assert.equal(fetchMeta.status, 403);

  const headerMismatch = await h.call('/api/auth/register', {
    method: 'POST',
    headers: { 'X-NexaControl-Client': 'web' },
    json: { fullName: 'Mismatch User', email: 'mismatch@gmail.com', password: 'Password123', client: 'android' },
  });
  assert.equal(headerMismatch.status, 403);
});

test('Registration rejects invalid and non-@gmail.com email addresses', async () => {
  const h = createHarness();
  const invalidEmails = [
    'user@yahoo.com',
    'user@outlook.com',
    'user@sub.gmail.com',
    'user@notgmail.com',
    'user@gmail.com.evil.com',
    'not-an-email',
    '',
  ];

  for (const email of invalidEmails) {
    const res = await h.call('/api/auth/register', {
      method: 'POST',
      ip: `203.0.113.${100 + invalidEmails.indexOf(email)}`,
      json: { fullName: 'Test User', email, password: 'Password123', client: 'android' },
    });
    assert.equal(res.status, 400, `Expected 400 for ${email}`);
    const body = (await res.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'GMAIL_ONLY');
  }
});

test('Duplicate registration returns 409 case-insensitively', async () => {
  const h = createHarness();
  const first = await registerAndroidUser(h, { email: 'ali.reza@gmail.com' });
  assert.equal(first.res.status, 201);

  const dup = await registerAndroidUser(h, { email: 'ALI.REZA@gmail.com', ip: '203.0.113.21' });
  assert.equal(dup.res.status, 409);
  assert.equal(dup.data.error?.code, 'EMAIL_EXISTS');
});

test('Same Android-registered credentials work for both web and android login', async () => {
  const h = createHarness();
  await registerAndroidUser(h, { email: 'shared.user@gmail.com', password: 'SharedPassword7' });

  const webLogin = await h.call('/api/auth/login', {
    method: 'POST',
    json: { email: 'shared.user@gmail.com', password: 'SharedPassword7', client: 'web' },
  });
  assert.equal(webLogin.status, 200);
  const webSetCookie = webLogin.headers.get('Set-Cookie') || '';
  assert.ok(webSetCookie.includes('HttpOnly'));
  assert.ok(webSetCookie.includes('SameSite=Lax'));
  const webData = (await webLogin.json()) as {
    token?: string;
    tokenType: string;
    csrfToken?: string;
    user: { email: string };
  };
  assert.equal(webData.user.email, 'shared.user@gmail.com');
  assert.equal(webData.tokenType, 'Cookie');
  assert.equal(webData.token, undefined);
  assert.ok(typeof webData.csrfToken === 'string' && webData.csrfToken.length >= 20);

  const androidLogin = await h.call('/api/auth/login', {
    method: 'POST',
    json: { email: 'shared.user@gmail.com', password: 'SharedPassword7', client: 'android' },
  });
  assert.equal(androidLogin.status, 200);
  assert.equal(androidLogin.headers.get('Set-Cookie'), null);
  const androidData = (await androidLogin.json()) as { token: string; tokenType: string };
  assert.equal(androidData.tokenType, 'Bearer');
  assert.ok(androidData.token.length >= 32);

  const wrongPw = await h.call('/api/auth/login', {
    method: 'POST',
    json: { email: 'shared.user@gmail.com', password: 'WrongPassword1', client: 'web' },
  });
  assert.equal(wrongPw.status, 401);
  assert.equal(((await wrongPw.json()) as { error: { code: string } }).error.code, 'INVALID_CREDENTIALS');

  const unknownUser = await h.call('/api/auth/login', {
    method: 'POST',
    json: { email: 'nobody@gmail.com', password: 'WrongPassword1', client: 'web' },
  });
  assert.equal(unknownUser.status, 401);
  assert.equal(((await unknownUser.json()) as { error: { code: string } }).error.code, 'INVALID_CREDENTIALS');
});

test('GET /api/auth/me validates session, hides secrets, and rejects unauthorized/revoked/expired tokens', async () => {
  const h = createHarness();
  const { data: reg } = await registerAndroidUser(h, { email: 'me.check@gmail.com' });

  // Valid token
  const okRes = await h.call('/api/auth/me', {
    method: 'GET',
    headers: { Authorization: `Bearer ${reg.token}` },
  });
  assert.equal(okRes.status, 200);
  const rawText = await okRes.text();
  assert.ok(!rawText.includes('password_hash'));
  assert.ok(!rawText.includes('password_salt'));
  assert.ok(!rawText.includes('token_hash'));
  const me = JSON.parse(rawText) as { user: { email: string }; sessionId: string };
  assert.equal(me.user.email, 'me.check@gmail.com');
  assert.equal(me.sessionId, reg.sessionId);

  // Missing / invalid token
  assert.equal((await h.call('/api/auth/me', { method: 'GET' })).status, 401);
  assert.equal(
    (await h.call('/api/auth/me', { method: 'GET', headers: { Authorization: 'Bearer invalid_short' } })).status,
    401
  );
  assert.equal(
    (
      await h.call('/api/auth/me', {
        method: 'GET',
        headers: { Authorization: `Bearer ${'a'.repeat(43)}` },
      })
    ).status,
    401
  );

  // Logout revokes session
  const logoutRes = await h.call('/api/auth/logout', {
    method: 'POST',
    headers: { Authorization: `Bearer ${reg.token}` },
  });
  assert.equal(logoutRes.status, 200);

  const afterLogout = await h.call('/api/auth/me', {
    method: 'GET',
    headers: { Authorization: `Bearer ${reg.token}` },
  });
  assert.equal(afterLogout.status, 401);

  // Expired Android Bearer session rejected
  const loginRes = await h.call('/api/auth/login', {
    method: 'POST',
    json: { email: 'me.check@gmail.com', password: 'SecurePass123', client: 'android' },
  });
  const loginData = (await loginRes.json()) as { token: string };
  h.setNow(h.getNow() + 8 * 24 * 60 * 60 * 1000); // +8 days (> 7-day TTL)
  const expiredRes = await h.call('/api/auth/me', {
    method: 'GET',
    headers: { Authorization: `Bearer ${loginData.token}` },
  });
  assert.equal(expiredRes.status, 401);
});

test('Rate limiting returns 429 with Retry-After on excessive failed logins', async () => {
  const h = createHarness();
  await registerAndroidUser(h, { email: 'rate.limit@gmail.com', password: 'CorrectPassword1' });

  let lastStatus = 0;
  let retryAfter: string | null = null;
  for (let i = 0; i < 10; i += 1) {
    const res = await h.call('/api/auth/login', {
      method: 'POST',
      ip: '198.51.100.77',
      json: { email: 'rate.limit@gmail.com', password: 'BadPassword9', client: 'web' },
    });
    lastStatus = res.status;
    if (res.status === 429) {
      retryAfter = res.headers.get('Retry-After');
      break;
    }
  }
  assert.equal(lastStatus, 429);
  assert.ok(retryAfter && Number(retryAfter) > 0);
});

test('Password reset prevents enumeration, stores hashed single-use token, and revokes existing sessions', async () => {
  const h = createHarness();
  const { data: reg } = await registerAndroidUser(h, {
    email: 'reset.user@gmail.com',
    password: 'OldPassword123',
  });

  // Non-existing account gets same generic 200 and emits no email
  const missingRes = await h.call('/api/auth/forgot-password', {
    method: 'POST',
    json: { email: 'missing.user@gmail.com' },
  });
  assert.equal(missingRes.status, 200);
  const missingBody = (await missingRes.json()) as Record<string, unknown>;
  assert.equal(missingBody.queued, true);
  assert.equal('token' in missingBody, false);
  assert.equal(h.sentResets.length, 0);

  // Existing account gets generic 200, stores SHA-256 hash only, never returns raw token in HTTP body
  const existRes = await h.call('/api/auth/forgot-password', {
    method: 'POST',
    json: { email: 'reset.user@gmail.com' },
  });
  assert.equal(existRes.status, 200);
  const existBody = (await existRes.json()) as Record<string, unknown>;
  assert.equal(existBody.queued, true);
  assert.equal('token' in existBody, false);
  assert.equal(h.sentResets.length, 1);

  const resetToken = h.sentResets[0].token;
  const resetRow = h.sqlite
    .prepare('SELECT token_hash FROM password_reset_tokens WHERE user_id = ?')
    .get(reg.user.id) as { token_hash: string };
  assert.notEqual(resetRow.token_hash, resetToken);
  assert.equal(resetRow.token_hash, await sha256Hex(resetToken));

  // Complete reset with valid token
  const completeRes = await h.call('/api/auth/reset-password', {
    method: 'POST',
    json: { token: resetToken, newPassword: 'NewPassword456' },
  });
  assert.equal(completeRes.status, 200);

  // Reuse is blocked
  const reuseRes = await h.call('/api/auth/reset-password', {
    method: 'POST',
    json: { token: resetToken, newPassword: 'AnotherPassword789' },
  });
  assert.equal(reuseRes.status, 400);

  // Old session is revoked
  const oldSessionRes = await h.call('/api/auth/me', {
    method: 'GET',
    headers: { Authorization: `Bearer ${reg.token}` },
  });
  assert.equal(oldSessionRes.status, 401);

  // Old password rejected, new password accepted
  const oldPwLogin = await h.call('/api/auth/login', {
    method: 'POST',
    json: { email: 'reset.user@gmail.com', password: 'OldPassword123', client: 'web' },
  });
  assert.equal(oldPwLogin.status, 401);

  const newPwLogin = await h.call('/api/auth/login', {
    method: 'POST',
    json: { email: 'reset.user@gmail.com', password: 'NewPassword456', client: 'web' },
  });
  assert.equal(newPwLogin.status, 200);
});

test('Expired password reset token is rejected', async () => {
  const h = createHarness();
  await registerAndroidUser(h, { email: 'expire.reset@gmail.com', password: 'StartPassword1' });
  await h.call('/api/auth/forgot-password', {
    method: 'POST',
    json: { email: 'expire.reset@gmail.com' },
  });
  const resetToken = h.sentResets[0].token;

  h.setNow(h.getNow() + 31 * 60 * 1000); // +31 minutes (> 30-min expiry)
  const expired = await h.call('/api/auth/reset-password', {
    method: 'POST',
    json: { token: resetToken, newPassword: 'NextPassword2' },
  });
  assert.equal(expired.status, 400);
  assert.equal(((await expired.json()) as { error: { code: string } }).error.code, 'INVALID_RESET_TOKEN');
});

test('Per-user isolation prevents cross-account session access, revocation, or deletion', async () => {
  const h = createHarness();
  const userA = await registerAndroidUser(h, { email: 'user.a@gmail.com', ip: '203.0.113.31' });
  const userB = await registerAndroidUser(h, { email: 'user.b@gmail.com', ip: '203.0.113.32' });

  // User A lists only their own sessions
  const listA = await h.call('/api/account/sessions', {
    method: 'GET',
    headers: { Authorization: `Bearer ${userA.data.token}` },
  });
  assert.equal(listA.status, 200);
  const sessionsA = (await listA.json()) as Array<{ id: string }>;
  assert.equal(sessionsA.length, 1);
  assert.equal(sessionsA[0].id, userA.data.sessionId);

  // User A cannot revoke User B's session
  const crossRevoke = await h.call(`/api/account/sessions/${userB.data.sessionId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${userA.data.token}` },
  });
  assert.equal(crossRevoke.status, 404);

  // User B's session remains active
  const meB = await h.call('/api/auth/me', {
    method: 'GET',
    headers: { Authorization: `Bearer ${userB.data.token}` },
  });
  assert.equal(meB.status, 200);

  // Deleting User A does not affect User B
  const deleteA = await h.call('/api/account', {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${userA.data.token}` },
  });
  assert.equal(deleteA.status, 200);

  assert.equal(
    (
      await h.call('/api/auth/me', {
        method: 'GET',
        headers: { Authorization: `Bearer ${userA.data.token}` },
      })
    ).status,
    401
  );
  assert.equal(
    (
      await h.call('/api/auth/me', {
        method: 'GET',
        headers: { Authorization: `Bearer ${userB.data.token}` },
      })
    ).status,
    200
  );
});

test('CORS uses explicit allowlist and Worker entrypoint handles missing DB and unknown routes safely', async () => {
  const h = createHarness();

  const allowedCors = await h.call('/api/auth/me', {
    method: 'OPTIONS',
    headers: { Origin: 'https://console.nexacontrol.example' },
  });
  assert.equal(allowedCors.status, 204);
  assert.equal(allowedCors.headers.get('Access-Control-Allow-Origin'), 'https://console.nexacontrol.example');

  const blockedCors = await h.call('/api/auth/me', {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(blockedCors.headers.get('Access-Control-Allow-Origin'), null);

  const healthOk = await workerEntry.fetch(new Request('https://api.nexacontrol.example/api/health'), h.env);
  assert.equal(healthOk.status, 200);
  assert.deepEqual(await healthOk.json(), { ok: true, service: 'nexacontrol-api', database: 'ok' });

  const healthMissingDb = await workerEntry.fetch(
    new Request('https://api.nexacontrol.example/api/health'),
    { DB: undefined as unknown as D1Database }
  );
  assert.equal(healthMissingDb.status, 503);

  const missingDbRes = await workerEntry.fetch(
    new Request('https://api.nexacontrol.example/api/auth/me'),
    { DB: undefined as unknown as D1Database }
  );
  assert.equal(missingDbRes.status, 503);

  const unknownRoute = await workerEntry.fetch(
    new Request('https://api.nexacontrol.example/api/does-not-exist'),
    h.env
  );
  assert.equal(unknownRoute.status, 404);

  const assetRes = await workerEntry.fetch(new Request('https://api.nexacontrol.example/dashboard'), {
    ...h.env,
    ASSETS: {
      fetch: async () => new Response('<html>SPA</html>', { status: 200 }),
    },
  });
  assert.equal(assetRes.status, 200);
  assert.equal(await assetRes.text(), '<html>SPA</html>');
});

test('Upgrade compatibility: 0004 preserves existing 0001-0003 users, passwords, sessions, and tokens', async () => {
  // 1. Start from ONLY original migrations 0001-0003
  const { d1, sqlite } = createTestD1([
    'migrations/0001_create_users.sql',
    'migrations/0002_create_sessions.sql',
    'migrations/0003_create_auth_tokens.sql',
  ]);

  const legacyRawSessionToken = 'LegacySessionToken_1234567890abcdef1234567890';
  const legacySessionHash = await sha256Hex(legacyRawSessionToken);
  const legacyResetHash = await sha256Hex('LegacyResetToken_1234567890abcdef1234567890');
  const legacyVerifyHash = await sha256Hex('LegacyVerifyToken_1234567890abcdef1234567890');
  const createdAt = '2026-12-01T08:00:00.000Z';
  const expiresAt = '2026-12-30T08:00:00.000Z';

  // Seed legacy data exactly as 0001-0003 allowed
  sqlite
    .prepare(
      `INSERT INTO users (id, full_name, email, password_hash, email_verified, role, organization_name, two_factor_enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 'owner', ?, 1, ?, ?)`
    )
    .run('usr_legacy_001', 'Legacy Owner', 'legacy.owner@gmail.com', 'legacy_hash_preserved_abc', 'Legacy Org', createdAt, createdAt);

  sqlite
    .prepare(
      `INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, last_seen_at, revoked_at, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`
    )
    .run('sess_legacy_001', 'usr_legacy_001', legacySessionHash, createdAt, expiresAt, createdAt);

  sqlite
    .prepare(
      `INSERT INTO email_verifications (id, user_id, token_hash, created_at, expires_at, used_at)
       VALUES (?, ?, ?, ?, ?, NULL)`
    )
    .run('ver_legacy_001', 'usr_legacy_001', legacyVerifyHash, createdAt, expiresAt);

  sqlite
    .prepare(
      `INSERT INTO password_reset_tokens (id, user_id, token_hash, created_at, expires_at, used_at)
       VALUES (?, ?, ?, ?, ?, NULL)`
    )
    .run('rst_legacy_001', 'usr_legacy_001', legacyResetHash, createdAt, expiresAt);

  // 2. Apply additive 0004 migration on top of populated database
  sqlite.exec(readMigration('migrations/0004_nexacontrol_backend.sql'));

  // 3. Verify all legacy data remained intact with safe defaults on new columns
  const preservedUser = sqlite
    .prepare(
      'SELECT full_name, email, password_hash, email_verified, organization_name, two_factor_enabled, password_salt, password_iterations, registered_via FROM users WHERE id = ?'
    )
    .get('usr_legacy_001') as Record<string, unknown>;
  assert.equal(preservedUser.password_hash, 'legacy_hash_preserved_abc');
  assert.equal(preservedUser.email_verified, 1);
  assert.equal(preservedUser.two_factor_enabled, 1);
  assert.equal(preservedUser.password_salt, '');
  assert.equal(preservedUser.password_iterations, 100_000);
  assert.equal(preservedUser.registered_via, 'android');

  const preservedSession = sqlite
    .prepare('SELECT last_seen_at, user_agent, client, device_label, ip_masked FROM sessions WHERE id = ?')
    .get('sess_legacy_001') as Record<string, unknown>;
  assert.equal(preservedSession.last_seen_at, createdAt);
  assert.equal(preservedSession.user_agent, null);
  assert.equal(preservedSession.client, 'web');
  assert.equal(preservedSession.device_label, 'Web Browser');
  assert.equal(preservedSession.ip_masked, 'unknown');

  const verifyCount = sqlite.prepare('SELECT COUNT(*) AS c FROM email_verifications').get() as { c: number };
  assert.equal(verifyCount.c, 1);
  const resetCount = sqlite.prepare('SELECT COUNT(*) AS c FROM password_reset_tokens').get() as { c: number };
  assert.equal(resetCount.c, 1);

  // 4. Verify upgraded Worker can safely read legacy session & nullable user_agent
  const sentResets: PasswordResetEmailPayload[] = [];
  const handler = createAuthHandler({
    now: () => Date.parse('2026-12-23T10:00:00.000Z'),
    onPasswordResetEmail: async (payload) => {
      sentResets.push(payload);
    },
  });
  const env: Env = { DB: d1, APP_BASE_URL: 'https://console.nexacontrol.example' };

  const meRes = await handler(
    new Request('https://api.nexacontrol.example/api/auth/me', {
      method: 'GET',
      headers: { Authorization: `Bearer ${legacyRawSessionToken}` },
    }),
    env
  );
  assert.equal(meRes.status, 200);
  const meData = (await meRes.json()) as { user: { email: string; twoFactorEnabled: boolean } };
  assert.equal(meData.user.email, 'legacy.owner@gmail.com');
  assert.equal(meData.user.twoFactorEnabled, true);

  const sessionsRes = await handler(
    new Request('https://api.nexacontrol.example/api/account/sessions', {
      method: 'GET',
      headers: { Authorization: `Bearer ${legacyRawSessionToken}` },
    }),
    env
  );
  assert.equal(sessionsRes.status, 200);
  const sessions = (await sessionsRes.json()) as Array<{ id: string; browser: string; lastActiveAt: string }>;
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].id, 'sess_legacy_001');
  assert.equal(sessions[0].browser, 'Web Browser');

  // 5. Legacy unsalted row fails login safely with 401 (no crash) and can recover via reset-password
  const badLogin = await handler(
    new Request('https://api.nexacontrol.example/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.55' },
      body: JSON.stringify({ email: 'legacy.owner@gmail.com', password: 'SomePassword1', client: 'web' }),
    }),
    env
  );
  assert.equal(badLogin.status, 401);

  await handler(
    new Request('https://api.nexacontrol.example/api/auth/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.55' },
      body: JSON.stringify({ email: 'legacy.owner@gmail.com' }),
    }),
    env
  );
  assert.equal(sentResets.length, 1);

  const resetRes = await handler(
    new Request('https://api.nexacontrol.example/api/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.55' },
      body: JSON.stringify({ token: sentResets[0].token, newPassword: 'UpgradedPassword99' }),
    }),
    env
  );
  assert.equal(resetRes.status, 200);

  const upgradedLogin = await handler(
    new Request('https://api.nexacontrol.example/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.55' },
      body: JSON.stringify({ email: 'legacy.owner@gmail.com', password: 'UpgradedPassword99', client: 'web' }),
    }),
    env
  );
  assert.equal(upgradedLogin.status, 200);
});

test('Atomic registration creates exactly one user, one session, and one accountRegistered audit log', async () => {
  const h = createHarness();
  const { res, data } = await registerAndroidUser(h, {
    fullName: 'Nima Karimi',
    email: 'nima.atomic@gmail.com',
    password: 'StrongPassword123',
    deviceLabel: 'Samsung S24',
  });

  assert.equal(res.status, 201);
  assert.equal(data.user.email, 'nima.atomic@gmail.com');
  assert.equal(data.user.registeredVia, 'android');
  assert.equal((data as { tokenType?: string }).tokenType, 'Bearer');
  assert.ok(typeof (data as { issuedAt?: string }).issuedAt === 'string');
  assert.ok(typeof (data as { expiresAt?: string }).expiresAt === 'string');

  const userCount = h.sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
  const sessionCount = h.sqlite.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number };
  const auditCount = h.sqlite
    .prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE event_key = 'accountRegistered'")
    .get() as { c: number };

  assert.equal(userCount.c, 1);
  assert.equal(sessionCount.c, 1);
  assert.equal(auditCount.c, 1);

  const sessionRow = h.sqlite
    .prepare(
      `SELECT id, user_id, token_hash, client, device_label, ip_masked, user_agent, created_at, last_seen_at, expires_at, revoked_at
       FROM sessions WHERE id = ?`
    )
    .get(data.sessionId) as Record<string, unknown>;
  assert.ok(sessionRow);
  assert.equal(sessionRow.user_id, data.user.id);
  assert.equal(sessionRow.client, 'android');
  assert.equal(sessionRow.device_label, 'Samsung S24');
  assert.equal(sessionRow.token_hash, await sha256Hex(data.token));
  assert.equal(sessionRow.revoked_at, null);
  assert.equal(sessionRow.created_at, sessionRow.last_seen_at);
  assert.equal(sessionRow.created_at, (data as { issuedAt?: string }).issuedAt);
  assert.equal(sessionRow.expires_at, (data as { expiresAt?: string }).expiresAt);

  const auditRow = h.sqlite
    .prepare('SELECT user_id, category, severity, event_key, actor, detail_text FROM audit_logs')
    .get() as Record<string, unknown>;
  assert.equal(auditRow.user_id, data.user.id);
  assert.equal(auditRow.category, 'account');
  assert.equal(auditRow.severity, 'info');
  assert.equal(auditRow.event_key, 'accountRegistered');
  assert.equal(auditRow.actor, 'Nima Karimi');
  assert.ok(String(auditRow.detail_text).includes('nima.atomic@gmail.com'));
});

test('Atomic registration rolls back all three tables when a BEFORE INSERT trigger ignores session insert', async () => {
  const h = createHarness();
  h.sqlite.exec(`
    CREATE TRIGGER trg_ignore_session_insert
    BEFORE INSERT ON sessions
    BEGIN
      SELECT RAISE(IGNORE);
    END;
  `);

  const { res, data } = await registerAndroidUser(h, {
    email: 'ignore.session@gmail.com',
    password: 'StrongPassword123',
  });

  assert.equal(res.status, 500);
  assert.equal(data.error?.code, 'INTERNAL_ERROR');
  assert.equal(data.token, undefined);

  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c, 0);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c, 0);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM audit_logs').get() as { c: number }).c, 0);

  // Clean retry succeeds once the trigger is removed
  h.sqlite.exec('DROP TRIGGER trg_ignore_session_insert;');
  const retry = await registerAndroidUser(h, {
    email: 'ignore.session@gmail.com',
    password: 'StrongPassword123',
    ip: '203.0.113.22',
  });
  assert.equal(retry.res.status, 201);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c, 1);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c, 1);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM audit_logs').get() as { c: number }).c, 1);
});

test('Atomic registration rolls back all three tables when a BEFORE INSERT trigger ignores accountRegistered audit insert', async () => {
  const h = createHarness();
  h.sqlite.exec(`
    CREATE TRIGGER trg_ignore_register_audit
    BEFORE INSERT ON audit_logs
    WHEN NEW.event_key = 'accountRegistered'
    BEGIN
      SELECT RAISE(IGNORE);
    END;
  `);

  const { res, data } = await registerAndroidUser(h, {
    email: 'ignore.audit@gmail.com',
    password: 'StrongPassword123',
  });

  assert.equal(res.status, 500);
  assert.equal(data.error?.code, 'INTERNAL_ERROR');
  assert.equal(data.token, undefined);

  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c, 0);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c, 0);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM audit_logs').get() as { c: number }).c, 0);

  // Clean retry succeeds once the trigger is removed
  h.sqlite.exec('DROP TRIGGER trg_ignore_register_audit;');
  const retry = await registerAndroidUser(h, {
    email: 'ignore.audit@gmail.com',
    password: 'StrongPassword123',
    ip: '203.0.113.23',
  });
  assert.equal(retry.res.status, 201);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c, 1);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c, 1);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM audit_logs').get() as { c: number }).c, 1);
});

test('Atomic registration rolls back user and audit log when session INSERT throws a real SQLite error', async () => {
  const h = createHarness();
  h.sqlite.exec(`
    CREATE TRIGGER trg_abort_session_insert
    BEFORE INSERT ON sessions
    BEGIN
      SELECT RAISE(ABORT, 'simulated_session_insert_failure');
    END;
  `);

  const res = await h.call('/api/auth/register', {
    method: 'POST',
    ip: '203.0.113.24',
    json: {
      fullName: 'Abort Test',
      email: 'abort.session@gmail.com',
      password: 'StrongPassword123',
      client: 'android',
      deviceLabel: 'Pixel 8',
    },
  });

  const rawBody = await res.text();
  assert.equal(res.status, 500);
  assert.ok(!rawBody.includes('simulated_session_insert_failure'));
  assert.ok(!rawBody.includes('SQLITE'));
  const parsed = JSON.parse(rawBody) as { token?: string; error?: { code: string } };
  assert.equal(parsed.error?.code, 'INTERNAL_ERROR');
  assert.equal(parsed.token, undefined);

  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c, 0);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c, 0);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM audit_logs').get() as { c: number }).c, 0);
});

test('Atomic registration preserves existing account data untouched on duplicate email (409)', async () => {
  const h = createHarness();
  const first = await registerAndroidUser(h, {
    fullName: 'Original Owner',
    email: 'keep.original@gmail.com',
    password: 'OriginalPassword1',
    ip: '203.0.113.25',
  });
  assert.equal(first.res.status, 201);

  const beforeUser = h.sqlite
    .prepare('SELECT id, full_name, email, password_hash, password_salt, organization_name FROM users WHERE id = ?')
    .get(first.data.user.id) as Record<string, unknown>;

  const dup = await registerAndroidUser(h, {
    fullName: 'Overwrite Attempt',
    email: 'KEEP.ORIGINAL@gmail.com',
    password: 'DifferentPassword2',
    ip: '203.0.113.26',
  });
  assert.equal(dup.res.status, 409);
  assert.equal(dup.data.error?.code, 'EMAIL_EXISTS');
  assert.equal(dup.data.token, undefined);

  const afterUser = h.sqlite
    .prepare('SELECT id, full_name, email, password_hash, password_salt, organization_name FROM users WHERE id = ?')
    .get(first.data.user.id) as Record<string, unknown>;
  assert.deepEqual(afterUser, beforeUser);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c, 1);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c, 1);
  assert.equal(
    (h.sqlite.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE event_key = 'accountRegistered'").get() as { c: number }).c,
    1
  );
});

test('Concurrent duplicate registrations allow exactly one winner via DB UNIQUE constraint with zero orphan rows', async () => {
  const h = createHarness();
  // Note: node:sqlite (:memory:) serializes transactions in-process with BEGIN IMMEDIATE.
  // Because hashPassword() yields asynchronously between the email pre-check and env.DB.batch(),
  // Promise.all exercises the real TOCTOU race path against SQLite UNIQUE constraint rollback,
  // but does not replace distributed multi-isolate Cloudflare D1 staging concurrency verification.
  let batchCalls = 0;
  const origBatch = h.env.DB.batch.bind(h.env.DB);
  h.env.DB.batch = async (statements) => {
    batchCalls += 1;
    return origBatch(statements);
  };

  const [r1, r2] = await Promise.all([
    registerAndroidUser(h, {
      fullName: 'Race One',
      email: 'race.user@gmail.com',
      password: 'RacePassword1',
      ip: '203.0.113.30',
    }),
    registerAndroidUser(h, {
      fullName: 'Race Two',
      email: 'RACE.USER@gmail.com',
      password: 'RacePassword2',
      ip: '203.0.113.31',
    }),
  ]);

  assert.equal(batchCalls, 2);
  const statuses = [r1.res.status, r2.res.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409]);

  const loser = r1.res.status === 409 ? r1 : r2;
  assert.equal(loser.data.error?.code, 'EMAIL_EXISTS');
  assert.equal(loser.data.token, undefined);

  const winner = r1.res.status === 201 ? r1 : r2;
  assert.ok(typeof winner.data.token === 'string' && winner.data.token.length >= 32);

  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c, 1);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c, 1);
  assert.equal(
    (h.sqlite.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE event_key = 'accountRegistered'").get() as { c: number }).c,
    1
  );
  const sessionRow = h.sqlite.prepare('SELECT user_id, token_hash FROM sessions').get() as {
    user_id: string;
    token_hash: string;
  };
  assert.equal(sessionRow.user_id, winner.data.user.id);
  assert.equal(sessionRow.token_hash, await sha256Hex(winner.data.token));
});

test('Atomic registration returns raw token only in HTTP response and stores only its SHA-256 hash in D1', async () => {
  const h = createHarness();
  const { res, data } = await registerAndroidUser(h, {
    email: 'hash.only@gmail.com',
    password: 'HashOnlyPassword1',
    ip: '203.0.113.35',
  });

  assert.equal(res.status, 201);
  assert.ok(typeof data.token === 'string' && data.token.length >= 32);

  const expectedHash = await sha256Hex(data.token);
  const usersDump = JSON.stringify(h.sqlite.prepare('SELECT * FROM users').all());
  const sessionsDump = JSON.stringify(h.sqlite.prepare('SELECT * FROM sessions').all());
  const auditsDump = JSON.stringify(h.sqlite.prepare('SELECT * FROM audit_logs').all());

  assert.ok(!usersDump.includes(data.token));
  assert.ok(!sessionsDump.includes(data.token));
  assert.ok(!auditsDump.includes(data.token));
  assert.ok(sessionsDump.includes(expectedHash));
});
