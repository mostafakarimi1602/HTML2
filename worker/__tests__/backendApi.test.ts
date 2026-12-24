import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { isNotFoundApiError, isUnavailableApiError } from '../../src/services/apiClient.ts';
import { sha256Hex } from '../crypto.ts';
import {
  COMMAND_REDELIVERY_COOLDOWN_MS,
  COMMAND_TTL_MS,
  MAX_COMMANDS_PER_HEARTBEAT,
  MAX_DELIVERY_ATTEMPTS,
  enqueueDeviceCommand,
  mapCommandRow,
  parseStoredCommandPayload,
  type DeviceCommandRow,
} from '../deviceCommands.ts';
import { HEARTBEAT_ONLINE_WINDOW_MS, PAIRING_CODE_TTL_MS } from '../devices.ts';
import type { D1Database, D1PreparedStatement, D1Result, Env } from '../env.ts';
import { SESSION_COOKIE_NAME } from '../http.ts';
import { createWorkerHandler } from '../index.ts';

const MIGRATIONS_0001_TO_0004 = [
  'migrations/0001_create_users.sql',
  'migrations/0002_create_sessions.sql',
  'migrations/0003_create_auth_tokens.sql',
  'migrations/0004_nexacontrol_backend.sql',
] as const;

const MIGRATION_0005 = 'migrations/0005_device_management.sql';
const MIGRATION_0006 = 'migrations/0006_device_commands.sql';
const MIGRATION_0007 = 'migrations/0007_command_dedupe_and_recovery.sql';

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

function createHarness(
  options: { apply0005?: boolean; apply0006?: boolean; apply0007?: boolean } = {}
) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of MIGRATIONS_0001_TO_0004) {
    sqlite.exec(readFileSync(resolve(process.cwd(), file), 'utf8'));
  }
  if (options.apply0005 !== false) {
    sqlite.exec(readFileSync(resolve(process.cwd(), MIGRATION_0005), 'utf8'));
  }
  if (options.apply0005 !== false && options.apply0006 !== false) {
    sqlite.exec(readFileSync(resolve(process.cwd(), MIGRATION_0006), 'utf8'));
  }
  if (
    options.apply0005 !== false &&
    options.apply0006 !== false &&
    options.apply0007 !== false
  ) {
    sqlite.exec(readFileSync(resolve(process.cwd(), MIGRATION_0007), 'utf8'));
  }

  let batchHook:
    | ((
        stmts: D1PreparedStatement[],
        executeDefault: () => Promise<D1Result[]>
      ) => Promise<D1Result[]>)
    | null = null;

  let prepareHook:
    | ((sql: string, stmt: SqliteD1Statement) => D1PreparedStatement)
    | null = null;

  const db: D1Database = {
    prepare: (sql) => {
      const stmt = new SqliteD1Statement(sqlite, sql);
      return prepareHook ? prepareHook(sql, stmt) : stmt;
    },
    async batch<T = Record<string, unknown>>(stmts: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const executeDefault = async (): Promise<D1Result[]> => {
        sqlite.exec('BEGIN IMMEDIATE;');
        try {
          const out: D1Result[] = [];
          for (const s of stmts) out.push(await s.run());
          sqlite.exec('COMMIT;');
          return out;
        } catch (err) {
          sqlite.exec('ROLLBACK;');
          throw err;
        }
      };
      if (batchHook) {
        return (await batchHook(stmts, executeDefault)) as D1Result<T>[];
      }
      return (await executeDefault()) as D1Result<T>[];
    },
  };

  let nowMs = Date.parse('2026-12-24T12:00:00.000Z');
  const handler = createWorkerHandler({ now: () => nowMs });
  const baseOrigin = 'https://console.nexacontrol.example';
  const env: Env = {
    DB: db,
    ALLOWED_ORIGINS: baseOrigin,
    APP_BASE_URL: baseOrigin,
    ENVIRONMENT: 'production',
  };

  const call = (
    path: string,
    init: RequestInit & { json?: unknown; ip?: string; originUrl?: string } = {}
  ) => {
    const headers = new Headers(init.headers);
    if (!headers.has('CF-Connecting-IP')) headers.set('CF-Connecting-IP', init.ip ?? '203.0.113.50');
    let body = init.body;
    if (init.json !== undefined) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(init.json);
    }
    return handler(
      new Request(`${init.originUrl ?? baseOrigin}${path}`, { ...init, headers, body }),
      env
    );
  };

  return {
    sqlite,
    env,
    baseOrigin,
    call,
    getNow: () => nowMs,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    advanceMs: (delta: number) => {
      nowMs += delta;
    },
    setBatchHook: (
      hook:
        | ((
            stmts: D1PreparedStatement[],
            executeDefault: () => Promise<D1Result[]>
          ) => Promise<D1Result[]>)
        | null
    ) => {
      batchHook = hook;
    },
    setPrepareHook: (
      hook: ((sql: string, stmt: SqliteD1Statement) => D1PreparedStatement) | null
    ) => {
      prepareHook = hook;
    },
  };
}

function extractCookieValue(setCookieHeader: string): string {
  const match = setCookieHeader.match(new RegExp(`^${SESSION_COOKIE_NAME}=([^;]+);`));
  assert.ok(match, `Expected ${SESSION_COOKIE_NAME} in Set-Cookie: ${setCookieHeader}`);
  return match[1];
}

async function registerAndroidUser(
  h: ReturnType<typeof createHarness>,
  email: string,
  fullName: string,
  password = 'StrongPassword123'
) {
  const regRes = await h.call('/api/auth/register', {
    method: 'POST',
    json: {
      client: 'android',
      fullName,
      email,
      password,
      organizationName: `${fullName} Org`,
    },
  });
  assert.equal(regRes.status, 201);
  const regBody = (await regRes.json()) as { token: string; user: { id: string; email: string } };

  const webLoginRes = await h.call('/api/auth/login', {
    method: 'POST',
    headers: { Origin: h.baseOrigin },
    json: {
      client: 'web',
      email,
      password,
    },
  });
  assert.equal(webLoginRes.status, 200);
  const setCookie = webLoginRes.headers.get('Set-Cookie') || '';
  const cookieToken = extractCookieValue(setCookie);
  const webBody = (await webLoginRes.json()) as { csrfToken: string };

  return {
    userId: regBody.user.id,
    email,
    androidToken: regBody.token,
    cookieHeader: `${SESSION_COOKIE_NAME}=${cookieToken}`,
    csrfToken: webBody.csrfToken,
  };
}

async function pairDeviceForUser(
  h: ReturnType<typeof createHarness>,
  user: Awaited<ReturnType<typeof registerAndroidUser>>,
  overrides: { name?: string; model?: string } = {}
) {
  const issueRes = await h.call('/api/devices/pairing-codes', {
    method: 'POST',
    headers: {
      Origin: h.baseOrigin,
      Cookie: user.cookieHeader,
      'X-CSRF-Token': user.csrfToken,
    },
    json: {
      deviceNameHint: overrides.name ?? 'Pixel 8 Support',
      ownerLabelHint: 'Ops Desk',
    },
  });
  assert.equal(issueRes.status, 201);
  const issued = (await issueRes.json()) as {
    pairingId: string;
    pairingCode: string;
    expiresAt: string;
    ttlSeconds: number;
  };

  const pairRes = await h.call('/api/devices/pair', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${user.androidToken}`,
    },
    json: {
      pairingCode: issued.pairingCode,
      name: overrides.name ?? 'Pixel 8 Support',
      model: overrides.model ?? 'Pixel 8',
      manufacturer: 'Google',
      androidVersion: 'Android 15',
      appClientVersion: '1.2.0',
    },
  });
  assert.equal(pairRes.status, 201);
  const paired = (await pairRes.json()) as {
    device: {
      id: string;
      status: string;
      name: string;
      pairingCodeUsed: string;
      consentPolicy: {
        requirePromptPerSession: boolean;
        showPersistentNotification: boolean;
        allowUnattendedAccess: boolean;
      };
      capabilities: Record<string, { status: string; ownerConsentGranted: boolean }>;
    };
    deviceCredential: string;
    credentialType: string;
  };

  return { issued, paired };
}

test('migration 0005 preserves existing 0001-0004 records and enforces allow_unattended_access = 0 in DB', async () => {
  const h = createHarness({ apply0005: false });
  const user = await registerAndroidUser(h, 'existing.user@gmail.com', 'Existing User');

  const preUsers = h.sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
  const preSessions = h.sqlite.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number };
  const preAudits = h.sqlite.prepare('SELECT COUNT(*) AS c FROM audit_logs').get() as { c: number };
  assert.equal(preUsers.c, 1);
  assert.equal(preSessions.c, 2);
  assert.ok(preAudits.c >= 1);

  h.sqlite.exec(readFileSync(resolve(process.cwd(), MIGRATION_0005), 'utf8'));

  const postUsers = h.sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
  const postSessions = h.sqlite.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number };
  const postAudits = h.sqlite.prepare('SELECT COUNT(*) AS c FROM audit_logs').get() as { c: number };
  assert.equal(postUsers.c, preUsers.c);
  assert.equal(postSessions.c, preSessions.c);
  assert.equal(postAudits.c, preAudits.c);

  assert.throws(() => {
    h.sqlite
      .prepare(
        `INSERT INTO devices (
          id, user_id, name, model, manufacturer, android_version, app_client_version,
          paired_at, allow_unattended_access
        ) VALUES ('dev_bad', ?, 'Bad', 'M', 'G', '15', '1.0', '2026-12-24T12:00:00.000Z', 1)`
      )
      .run(user.userId);
  });

  // Pre-0005 user can still use new endpoints seamlessly.
  const listRes = await h.call('/api/devices', {
    headers: { Cookie: user.cookieHeader },
  });
  assert.equal(listRes.status, 200);
  assert.deepEqual(await listRes.json(), []);
});

test('protected endpoints enforce auth, expiration, revocation, Origin, and CSRF checks', async () => {
  const h = createHarness();
  const protectedGets = [
    '/api/devices',
    '/api/devices/dev_example',
    '/api/activity',
    '/api/billing/subscription',
    '/api/billing/invoices',
  ];

  for (const path of protectedGets) {
    const res = await h.call(path);
    assert.equal(res.status, 401, `GET ${path} should require auth`);
  }

  const unauthPost = await h.call('/api/devices/pairing-codes', { method: 'POST', json: {} });
  assert.equal(unauthPost.status, 401);

  const user = await registerAndroidUser(h, 'auth.guard@gmail.com', 'Auth Guard');

  // Missing CSRF rejected for cookie mutation.
  const noCsrf = await h.call('/api/devices/pairing-codes', {
    method: 'POST',
    headers: { Origin: h.baseOrigin, Cookie: user.cookieHeader },
    json: {},
  });
  assert.equal(noCsrf.status, 403);
  assert.equal(((await noCsrf.json()) as { error: { code: string } }).error.code, 'CSRF_TOKEN_INVALID');

  // Untrusted Origin rejected for cookie mutation.
  const badOrigin = await h.call('/api/devices/pairing-codes', {
    method: 'POST',
    headers: {
      Origin: 'https://evil.example',
      Cookie: user.cookieHeader,
      'X-CSRF-Token': user.csrfToken,
    },
    json: {},
  });
  assert.equal(badOrigin.status, 403);
  assert.equal(((await badOrigin.json()) as { error: { code: string } }).error.code, 'CSRF_ORIGIN_REJECTED');

  // Android Bearer works without CSRF header.
  const bearerList = await h.call('/api/devices', {
    headers: { Authorization: `Bearer ${user.androidToken}` },
  });
  assert.equal(bearerList.status, 200);

  // Logout revokes web cookie session.
  const logoutRes = await h.call('/api/auth/logout', {
    method: 'POST',
    headers: {
      Origin: h.baseOrigin,
      Cookie: user.cookieHeader,
      'X-CSRF-Token': user.csrfToken,
    },
  });
  assert.equal(logoutRes.status, 200);
  const afterLogout = await h.call('/api/devices', {
    headers: { Cookie: user.cookieHeader },
  });
  assert.equal(afterLogout.status, 401);

  // Expired Android session is rejected.
  h.advanceMs(8 * 24 * 60 * 60 * 1000);
  const expiredRes = await h.call('/api/activity', {
    headers: { Authorization: `Bearer ${user.androidToken}` },
  });
  assert.equal(expiredRes.status, 401);
});

test('pairing codes are single-use, hashed, Android-redeem-only, cross-account isolated, expiring, and rate-limited', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'alice.pair@gmail.com', 'Alice');
  const bob = await registerAndroidUser(h, 'bob.pair@gmail.com', 'Bob');

  const issueRes = await h.call('/api/devices/pairing-codes', {
    method: 'POST',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { deviceNameHint: 'Alice Pixel' },
  });
  assert.equal(issueRes.status, 201);
  const issued = (await issueRes.json()) as { pairingId: string; pairingCode: string };
  assert.match(issued.pairingCode, /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);

  // Only SHA-256 hash with fixed domain-separation prefix stored, never plaintext pairing code.
  const storedCode = h.sqlite
    .prepare('SELECT code_hash FROM device_pairing_codes WHERE id = ?')
    .get(issued.pairingId) as { code_hash: string };
  const expectedHash = await sha256Hex(`nexacontrol-pair-v1:${issued.pairingCode.replace(/-/g, '')}`);
  assert.equal(storedCode.code_hash, expectedHash);
  assert.notEqual(storedCode.code_hash, issued.pairingCode);

  // Web cookie session cannot redeem a pairing code.
  const webRedeem = await h.call('/api/devices/pair', {
    method: 'POST',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { pairingCode: issued.pairingCode },
  });
  assert.equal(webRedeem.status, 403);
  assert.equal(
    ((await webRedeem.json()) as { error: { code: string } }).error.code,
    'ANDROID_CLIENT_REQUIRED'
  );

  // Cross-account redemption fails with uniform INVALID_PAIRING_CODE error.
  const bobRedeem = await h.call('/api/devices/pair', {
    method: 'POST',
    headers: { Authorization: `Bearer ${bob.androidToken}` },
    json: { pairingCode: issued.pairingCode },
  });
  assert.equal(bobRedeem.status, 400);
  const bobBody = (await bobRedeem.json()) as { error: { code: string; message: string } };
  assert.equal(bobBody.error.code, 'INVALID_PAIRING_CODE');

  // Same uniform error for nonexistent code.
  const unknownRedeem = await h.call('/api/devices/pair', {
    method: 'POST',
    headers: { Authorization: `Bearer ${bob.androidToken}` },
    json: { pairingCode: 'AAAA-BBBB-CCCC' },
  });
  assert.equal(unknownRedeem.status, 400);
  const unknownBody = (await unknownRedeem.json()) as { error: { code: string; message: string } };
  assert.deepEqual(bobBody.error, unknownBody.error);

  // Valid Android redemption by Alice succeeds.
  const aliceRedeem = await h.call('/api/devices/pair', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.androidToken}` },
    json: {
      pairingCode: issued.pairingCode,
      model: 'Pixel 8 Pro',
      manufacturer: 'Google',
      androidVersion: 'Android 15',
      appClientVersion: '1.0.4',
    },
  });
  assert.equal(aliceRedeem.status, 201);
  const paired = (await aliceRedeem.json()) as {
    device: { id: string; status: string };
    deviceCredential: string;
    credentialType: string;
  };
  assert.equal(paired.credentialType, 'Device');
  assert.equal(paired.device.status, 'offline');
  assert.ok(paired.deviceCredential.length >= 32);

  // Device credential is stored only as a SHA-256 hash and never leaked by GET /api/devices.
  const storedDev = h.sqlite
    .prepare('SELECT credential_hash FROM devices WHERE id = ?')
    .get(paired.device.id) as { credential_hash: string };
  assert.equal(
    storedDev.credential_hash,
    await sha256Hex(`nexacontrol-devcred-v1:${paired.deviceCredential}`)
  );
  const listRes = await h.call('/api/devices', { headers: { Cookie: alice.cookieHeader } });
  const listText = await listRes.text();
  assert.equal(listText.includes(paired.deviceCredential), false);
  assert.equal(listText.includes(storedDev.credential_hash), false);

  // Reused pairing code is rejected.
  const reuseRes = await h.call('/api/devices/pair', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.androidToken}` },
    json: { pairingCode: issued.pairingCode },
  });
  assert.equal(reuseRes.status, 400);
  assert.equal(((await reuseRes.json()) as { error: { code: string } }).error.code, 'INVALID_PAIRING_CODE');

  // Expired pairing code is rejected.
  const issue2 = await h.call('/api/devices/pairing-codes', {
    method: 'POST',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: {},
  });
  const issued2 = (await issue2.json()) as { pairingCode: string };
  h.advanceMs(PAIRING_CODE_TTL_MS + 1000);
  const expiredRedeem = await h.call('/api/devices/pair', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.androidToken}` },
    json: { pairingCode: issued2.pairingCode },
  });
  assert.equal(expiredRedeem.status, 400);

  // Rate limit pairing code issuance (15 per 15 min window per user).
  let hitRateLimit = false;
  for (let i = 0; i < 16; i += 1) {
    const r = await h.call('/api/devices/pairing-codes', {
      method: 'POST',
      headers: {
        Origin: h.baseOrigin,
        Cookie: bob.cookieHeader,
        'X-CSRF-Token': bob.csrfToken,
      },
      json: {},
    });
    if (r.status === 429) {
      hitRateLimit = true;
      break;
    }
  }
  assert.equal(hitRateLimit, true);

  // Rate limit pairing redemption attempts.
  let hitRedeemLimit = false;
  for (let i = 0; i < 16; i += 1) {
    const r = await h.call('/api/devices/pair', {
      method: 'POST',
      ip: '198.51.100.77',
      headers: { Authorization: `Bearer ${bob.androidToken}` },
      json: { pairingCode: '2222-3333-4444' },
    });
    if (r.status === 429) {
      hitRedeemLimit = true;
      break;
    }
  }
  assert.equal(hitRedeemLimit, true);
});

test('device isolation, malformed IDs, heartbeat-derived status, consent gating, and unattended-access ban', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'alice.dev@gmail.com', 'Alice');
  const bob = await registerAndroidUser(h, 'bob.dev@gmail.com', 'Bob');
  const { paired } = await pairDeviceForUser(h, alice);
  const deviceId = paired.device.id;
  const deviceCred = paired.deviceCredential;

  // Cross-account access denied (404 so ownership isn't leaked).
  assert.equal(
    (await h.call(`/api/devices/${deviceId}`, { headers: { Cookie: bob.cookieHeader } })).status,
    404
  );
  assert.equal(
    (
      await h.call(`/api/devices/${deviceId}`, {
        method: 'DELETE',
        headers: {
          Origin: h.baseOrigin,
          Cookie: bob.cookieHeader,
          'X-CSRF-Token': bob.csrfToken,
        },
      })
    ).status,
    404
  );
  assert.equal(
    (
      await h.call(`/api/devices/${deviceId}/connection`, {
        method: 'POST',
        headers: {
          Origin: h.baseOrigin,
          Cookie: bob.cookieHeader,
          'X-CSRF-Token': bob.csrfToken,
        },
        json: { status: 'offline' },
      })
    ).status,
    404
  );
  assert.equal(
    (
      await h.call(`/api/devices/${deviceId}/policy`, {
        method: 'PATCH',
        headers: {
          Origin: h.baseOrigin,
          Cookie: bob.cookieHeader,
          'X-CSRF-Token': bob.csrfToken,
        },
        json: { requirePromptPerSession: true, showPersistentNotification: true },
      })
    ).status,
    404
  );
  assert.equal(
    (
      await h.call(`/api/devices/${deviceId}/capabilities/location`, {
        method: 'PATCH',
        headers: {
          Origin: h.baseOrigin,
          Cookie: bob.cookieHeader,
          'X-CSRF-Token': bob.csrfToken,
        },
        json: { grant: true },
      })
    ).status,
    404
  );

  // Malformed URL encoding and invalid IDs/capabilities return 400 (never 500).
  const badEncoded = await h.call('/api/devices/%E0%A4%A', {
    headers: { Cookie: alice.cookieHeader },
  });
  assert.equal(badEncoded.status, 400);
  const badCap = await h.call(`/api/devices/${deviceId}/capabilities/notReal`, {
    method: 'PATCH',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { grant: true },
  });
  assert.equal(badCap.status, 400);

  // Web cannot forge online status.
  const forgeOnline = await h.call(`/api/devices/${deviceId}/connection`, {
    method: 'POST',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { status: 'online' },
  });
  assert.equal(forgeOnline.status, 403);
  assert.equal(
    ((await forgeOnline.json()) as { error: { code: string } }).error.code,
    'ONLINE_STATUS_DEVICE_ONLY'
  );

  // Invalid device credential rejected.
  const badHb = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: 'Device invalid-short-token' },
    json: {},
  });
  assert.equal(badHb.status, 401);

  // Invalid battery level rejected.
  const badBattery = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${deviceCred}` },
    json: { batteryLevel: 150 },
  });
  assert.equal(badBattery.status, 400);

  // Authenticated heartbeat marks device online.
  const hbRes = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${deviceCred}` },
    json: { batteryLevel: 76, isCharging: true, connectionType: 'wifi', appClientVersion: '1.2.1' },
  });
  assert.equal(hbRes.status, 200);
  const devOnline = (await (
    await h.call(`/api/devices/${deviceId}`, { headers: { Cookie: alice.cookieHeader } })
  ).json()) as { status: string; batteryLevel: number; isCharging: boolean; connectionType: string };
  assert.equal(devOnline.status, 'online');
  assert.equal(devOnline.batteryLevel, 76);
  assert.equal(devOnline.isCharging, true);
  assert.equal(devOnline.connectionType, 'wifi');

  // Advancing past heartbeat window transitions derived status to offline.
  h.advanceMs(HEARTBEAT_ONLINE_WINDOW_MS + 1000);
  const devStale = (await (
    await h.call(`/api/devices/${deviceId}`, { headers: { Cookie: alice.cookieHeader } })
  ).json()) as { status: string };
  assert.equal(devStale.status, 'offline');

  // Fresh heartbeat + web disconnect queues DISCONNECT command without falsely marking offline.
  await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${deviceCred}` },
    json: {},
  });
  const webDisconnect = await h.call(`/api/devices/${deviceId}/connection`, {
    method: 'POST',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { status: 'offline' },
  });
  assert.equal(webDisconnect.status, 200);
  const webDisconnectBody = (await webDisconnect.json()) as {
    status: string;
    command: { id: string; commandType: string; status: string };
  };
  assert.equal(webDisconnectBody.status, 'online');
  assert.equal(webDisconnectBody.command.commandType, 'DISCONNECT');
  assert.equal(webDisconnectBody.command.status, 'pending');

  // Pending DISCONNECT must be delivered via heartbeat before acknowledgement.
  const discHb = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${deviceCred}` },
    json: {},
  });
  assert.equal(discHb.status, 200);
  const discHbBody = (await discHb.json()) as { commands: Array<{ id: string }> };
  assert.equal(discHbBody.commands.some((c) => c.id === webDisconnectBody.command.id), true);

  // Android acknowledges DISCONNECT execution -> device transitions to offline.
  const ackDisconnect = await h.call(`/api/device/commands/${webDisconnectBody.command.id}/ack`, {
    method: 'POST',
    headers: { Authorization: `Device ${deviceCred}` },
    json: {
      status: 'succeeded',
      commandType: 'DISCONNECT',
      result: { sessionStopped: true, resourcesReleased: true },
    },
  });
  assert.equal(ackDisconnect.status, 200);
  const ackDisconnectBody = (await ackDisconnect.json()) as {
    command: { status: string };
    device: { status: string };
  };
  assert.equal(ackDisconnectBody.command.status, 'succeeded');
  assert.equal(ackDisconnectBody.device.status, 'offline');

  // Web capability grant request keeps capability awaiting_permission until Android confirms.
  const reqCap = await h.call(`/api/devices/${deviceId}/capabilities/location`, {
    method: 'PATCH',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { grant: true },
  });
  assert.equal(reqCap.status, 200);
  const afterWebReq = (await reqCap.json()) as {
    capabilities: { location: { status: string; ownerConsentGranted: boolean } };
  };
  assert.equal(afterWebReq.capabilities.location.status, 'awaiting_permission');
  assert.equal(afterWebReq.capabilities.location.ownerConsentGranted, false);

  // Android device confirmation transitions capability to connected.
  const androidApprove = await h.call('/api/device/capabilities/location/consent', {
    method: 'POST',
    headers: { Authorization: `Device ${deviceCred}` },
    json: { granted: true },
  });
  assert.equal(androidApprove.status, 200);
  const afterApprove = (await androidApprove.json()) as {
    device: { capabilities: { location: { status: string; ownerConsentGranted: boolean } } };
  };
  assert.equal(afterApprove.device.capabilities.location.status, 'connected');
  assert.equal(afterApprove.device.capabilities.location.ownerConsentGranted, true);

  // Policy strictly bans allowUnattendedAccess: true.
  const banPolicy = await h.call(`/api/devices/${deviceId}/policy`, {
    method: 'PATCH',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: {
      requirePromptPerSession: true,
      showPersistentNotification: true,
      allowUnattendedAccess: true,
    },
  });
  assert.equal(banPolicy.status, 403);
  assert.equal(
    ((await banPolicy.json()) as { error: { code: string } }).error.code,
    'UNATTENDED_ACCESS_FORBIDDEN'
  );

  const okPolicy = await h.call(`/api/devices/${deviceId}/policy`, {
    method: 'PATCH',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: {
      requirePromptPerSession: false,
      showPersistentNotification: true,
    },
  });
  assert.equal(okPolicy.status, 200);
  const policyBody = (await okPolicy.json()) as {
    consentPolicy: {
      requirePromptPerSession: boolean;
      showPersistentNotification: boolean;
      allowUnattendedAccess: boolean;
    };
  };
  assert.equal(policyBody.consentPolicy.requirePromptPerSession, false);
  assert.equal(policyBody.consentPolicy.showPersistentNotification, true);
  assert.equal(policyBody.consentPolicy.allowUnattendedAccess, false);

  // Deleting device revokes device credential immediately.
  const delRes = await h.call(`/api/devices/${deviceId}`, {
    method: 'DELETE',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
  });
  assert.equal(delRes.status, 200);
  assert.deepEqual(await delRes.json(), []);

  assert.equal(
    (
      await h.call('/api/device/heartbeat', {
        method: 'POST',
        headers: { Authorization: `Device ${deviceCred}` },
        json: {},
      })
    ).status,
    401
  );
  assert.equal(
    (
      await h.call('/api/device/disconnect', {
        method: 'POST',
        headers: { Authorization: `Device ${deviceCred}` },
      })
    ).status,
    401
  );
  assert.equal(
    (
      await h.call('/api/device/capabilities/location/consent', {
        method: 'POST',
        headers: { Authorization: `Device ${deviceCred}` },
        json: { granted: true },
      })
    ).status,
    401
  );
});

test('activity endpoint enforces isolation, ordering, device join, empty state, and pagination/category validation', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'alice.act@gmail.com', 'Alice');
  const bob = await registerAndroidUser(h, 'bob.act@gmail.com', 'Bob');

  // Pair a device for Alice (creates pairing events linked to device).
  const { paired } = await pairDeviceForUser(h, alice, { name: 'Alice Galaxy' });

  // Verify Bob only sees his own account events (never Alice's device events).
  const bobEvents = (await (
    await h.call('/api/activity', { headers: { Cookie: bob.cookieHeader } })
  ).json()) as Array<{ titleKey: string; deviceId: string | null }>;
  assert.ok(bobEvents.every((e) => e.deviceId === null));
  assert.equal(
    bobEvents.some((e) => e.titleKey === 'devicePaired'),
    false
  );

  // Clear Bob's audit logs to verify empty history returns [] with zero fabricated events.
  h.sqlite.prepare('DELETE FROM audit_logs WHERE user_id = ?').run(bob.userId);
  const bobEmpty = (await (
    await h.call('/api/activity', { headers: { Cookie: bob.cookieHeader } })
  ).json()) as unknown[];
  assert.deepEqual(bobEmpty, []);

  // Alice's pairing event joins deviceName and is newest-first.
  const alicePairing = (await (
    await h.call('/api/activity?category=pairing&limit=10&offset=0', {
      headers: { Cookie: alice.cookieHeader },
    })
  ).json()) as Array<{
    titleKey: string;
    deviceId: string | null;
    deviceName: string | null;
    category: string;
    timestamp: string;
  }>;
  assert.equal(alicePairing.length, 2);
  assert.equal(alicePairing[0].titleKey, 'devicePaired');
  assert.equal(alicePairing[0].deviceId, paired.device.id);
  assert.equal(alicePairing[0].deviceName, 'Alice Galaxy');
  assert.ok(alicePairing.every((e) => e.category === 'pairing'));

  // Pagination limit & offset.
  const page1 = (await (
    await h.call('/api/activity?category=pairing&limit=1&offset=0', {
      headers: { Cookie: alice.cookieHeader },
    })
  ).json()) as Array<{ titleKey: string }>;
  const page2 = (await (
    await h.call('/api/activity?category=pairing&limit=1&offset=1', {
      headers: { Cookie: alice.cookieHeader },
    })
  ).json()) as Array<{ titleKey: string }>;
  assert.equal(page1[0].titleKey, 'devicePaired');
  assert.equal(page2[0].titleKey, 'pairingCodeIssued');

  // Invalid query parameters rejected.
  assert.equal(
    (await h.call('/api/activity?limit=0', { headers: { Cookie: alice.cookieHeader } })).status,
    400
  );
  assert.equal(
    (await h.call('/api/activity?limit=101', { headers: { Cookie: alice.cookieHeader } })).status,
    400
  );
  assert.equal(
    (await h.call('/api/activity?offset=-1', { headers: { Cookie: alice.cookieHeader } })).status,
    400
  );
  assert.equal(
    (await h.call('/api/activity?category=bogus', { headers: { Cookie: alice.cookieHeader } }))
      .status,
    400
  );
});

test('billing endpoints honestly return 503 BILLING_UNAVAILABLE with zero fabricated records', async () => {
  const h = createHarness();
  const user = await registerAndroidUser(h, 'billing.test@gmail.com', 'Billing User');

  const subRes = await h.call('/api/billing/subscription', {
    headers: { Cookie: user.cookieHeader },
  });
  assert.equal(subRes.status, 503);
  assert.equal(
    ((await subRes.json()) as { error: { code: string } }).error.code,
    'BILLING_UNAVAILABLE'
  );

  const invRes = await h.call('/api/billing/invoices', {
    headers: { Cookie: user.cookieHeader },
  });
  assert.equal(invRes.status, 503);
  assert.equal(
    ((await invRes.json()) as { error: { code: string } }).error.code,
    'BILLING_UNAVAILABLE'
  );

  // POST still enforces CSRF before returning honest 503.
  const noCsrfPost = await h.call('/api/billing/subscription', {
    method: 'POST',
    headers: { Origin: h.baseOrigin, Cookie: user.cookieHeader },
    json: { planId: 'pro', billingCycle: 'monthly' },
  });
  assert.equal(noCsrfPost.status, 403);

  const changeRes = await h.call('/api/billing/subscription', {
    method: 'POST',
    headers: {
      Origin: h.baseOrigin,
      Cookie: user.cookieHeader,
      'X-CSRF-Token': user.csrfToken,
    },
    json: { planId: 'pro', billingCycle: 'monthly' },
  });
  assert.equal(changeRes.status, 503);
  assert.equal(
    ((await changeRes.json()) as { error: { code: string } }).error.code,
    'BILLING_UNAVAILABLE'
  );
});

test('health endpoint reports ok through createWorkerHandler', async () => {
  const h = createHarness();
  const res = await h.call('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    ok: true,
    service: 'nexacontrol-api',
    database: 'ok',
  });
});

test('migration 0006 preserves existing 0001-0005 data and enforces command CHECK constraints', async () => {
  const h = createHarness({ apply0005: true, apply0006: false });
  const alice = await registerAndroidUser(h, 'upgrade.cmd@gmail.com', 'Upgrade User');
  const { paired } = await pairDeviceForUser(h, alice, { name: 'Pre-0006 Device' });

  const preUsers = (h.sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
  const preSessions = (h.sqlite.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c;
  const preDevices = (h.sqlite.prepare('SELECT COUNT(*) AS c FROM devices').get() as { c: number }).c;
  const preAudits = (h.sqlite.prepare('SELECT COUNT(*) AS c FROM audit_logs').get() as { c: number }).c;

  h.sqlite.exec(readFileSync(resolve(process.cwd(), MIGRATION_0006), 'utf8'));

  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c, preUsers);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c, preSessions);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM devices').get() as { c: number }).c, preDevices);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM audit_logs').get() as { c: number }).c, preAudits);

  // Reject invalid command_type.
  assert.throws(() => {
    h.sqlite
      .prepare(
        `INSERT INTO device_commands (
          id, device_id, user_id, command_type, payload_json, status,
          created_at, expires_at, updated_at
        ) VALUES ('cmd_bad_type', ?, ?, 'SHELL_EXEC', '{}', 'pending',
                  '2026-12-24T12:00:00.000Z', '2026-12-24T12:10:00.000Z', '2026-12-24T12:00:00.000Z')`
      )
      .run(paired.device.id, alice.userId);
  });

  // Reject invalid status.
  assert.throws(() => {
    h.sqlite
      .prepare(
        `INSERT INTO device_commands (
          id, device_id, user_id, command_type, payload_json, status,
          created_at, expires_at, updated_at
        ) VALUES ('cmd_bad_status', ?, ?, 'DISCONNECT', '{}', 'executing_forever',
                  '2026-12-24T12:00:00.000Z', '2026-12-24T12:10:00.000Z', '2026-12-24T12:00:00.000Z')`
      )
      .run(paired.device.id, alice.userId);
  });

  // Apply migration 0007 on top of 0006 and verify existing command row is preserved + unique index enforced.
  h.sqlite
    .prepare(
      `INSERT INTO device_commands (
        id, device_id, user_id, command_type, payload_json, status,
        created_at, expires_at, updated_at
      ) VALUES ('cmd_pre_0007', ?, ?, 'REQUEST_CAPABILITY', '{"capability":"location"}', 'pending',
                '2026-12-24T12:00:00.000Z', '2026-12-24T12:10:00.000Z', '2026-12-24T12:00:00.000Z')`
    )
    .run(paired.device.id, alice.userId);

  h.sqlite.exec(readFileSync(resolve(process.cwd(), MIGRATION_0007), 'utf8'));

  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c, preUsers);
  assert.equal((h.sqlite.prepare('SELECT COUNT(*) AS c FROM devices').get() as { c: number }).c, preDevices);
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM device_commands WHERE id = 'cmd_pre_0007'`).get() as { c: number }).c,
    1
  );

  // Partial unique index rejects duplicate active command row with the same tuple.
  assert.throws(() => {
    h.sqlite
      .prepare(
        `INSERT INTO device_commands (
          id, device_id, user_id, command_type, payload_json, status,
          created_at, expires_at, updated_at
        ) VALUES ('cmd_dup_0007', ?, ?, 'REQUEST_CAPABILITY', '{"capability":"location"}', 'delivered',
                  '2026-12-24T12:00:01.000Z', '2026-12-24T12:10:01.000Z', '2026-12-24T12:00:01.000Z')`
      )
      .run(paired.device.id, alice.userId);
  });
});

test('command queue enforces isolation, bounded idempotent heartbeat delivery, and offline pending state', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'alice.cmd@gmail.com', 'Alice');
  const bob = await registerAndroidUser(h, 'bob.cmd@gmail.com', 'Bob');
  const aliceDev = await pairDeviceForUser(h, alice, { name: 'Alice Phone' });
  const bobDev = await pairDeviceForUser(h, bob, { name: 'Bob Phone' });

  // User A cannot read command history of User B's device.
  const crossList = await h.call(`/api/devices/${bobDev.paired.device.id}/commands`, {
    headers: { Cookie: alice.cookieHeader },
  });
  assert.equal(crossList.status, 404);

  // Offline device: enqueue REQUEST_CAPABILITY, verify it stays pending & not connected.
  const reqLoc = await h.call(`/api/devices/${aliceDev.paired.device.id}/capabilities/location`, {
    method: 'PATCH',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { grant: true },
  });
  assert.equal(reqLoc.status, 200);
  const reqLocBody = (await reqLoc.json()) as {
    status: string;
    capabilities: { location: { status: string; ownerConsentGranted: boolean } };
    command: { id: string; commandType: string; status: string; payload: { capability: string } };
  };
  assert.equal(reqLocBody.status, 'offline');
  assert.equal(reqLocBody.capabilities.location.status, 'awaiting_permission');
  assert.equal(reqLocBody.capabilities.location.ownerConsentGranted, false);
  assert.equal(reqLocBody.command.commandType, 'REQUEST_CAPABILITY');
  assert.equal(reqLocBody.command.status, 'pending');
  assert.equal(reqLocBody.command.payload.capability, 'location');

  // Repeating the same active request de-duplicates instead of flooding the queue.
  const reqLocDup = await h.call(`/api/devices/${aliceDev.paired.device.id}/capabilities/location`, {
    method: 'PATCH',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { grant: true },
  });
  const reqLocDupBody = (await reqLocDup.json()) as { command: { id: string } };
  assert.equal(reqLocDupBody.command.id, reqLocBody.command.id);

  // Bob's device heartbeat must NEVER receive Alice's command.
  const bobHb = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${bobDev.paired.deviceCredential}` },
    json: {},
  });
  assert.equal(bobHb.status, 200);
  assert.deepEqual(((await bobHb.json()) as { commands: unknown[] }).commands, []);

  // Alice's concurrent heartbeats deliver the command once inside the cooldown window
  // and write exactly one commandDelivered audit log.
  const [hb1, hb2] = await Promise.all([
    h.call('/api/device/heartbeat', {
      method: 'POST',
      headers: { Authorization: `Device ${aliceDev.paired.deviceCredential}` },
      json: { batteryLevel: 82 },
    }),
    h.call('/api/device/heartbeat', {
      method: 'POST',
      headers: { Authorization: `Device ${aliceDev.paired.deviceCredential}` },
      json: { batteryLevel: 82 },
    }),
  ]);
  assert.equal(hb1.status, 200);
  assert.equal(hb2.status, 200);
  const hb1Body = (await hb1.json()) as {
    commands: Array<{ id: string; commandType: string }>;
  };
  const hb2Body = (await hb2.json()) as {
    commands: Array<{ id: string; commandType: string }>;
  };
  const deliveredPayloads = [...hb1Body.commands, ...hb2Body.commands];
  assert.equal(deliveredPayloads.length, 1);
  assert.equal(deliveredPayloads[0].id, reqLocBody.command.id);

  // Verify no sensitive fields leaked in heartbeat response.
  const hbText = JSON.stringify(deliveredPayloads[0]);
  assert.equal(hbText.includes('credential'), false);
  assert.equal(hbText.includes('token'), false);

  // Rapid repeat heartbeat inside the 30s cooldown does not re-send or bump attemptCount.
  h.advanceMs(5_000);
  const rapidHb = (await (
    await h.call('/api/device/heartbeat', {
      method: 'POST',
      headers: { Authorization: `Device ${aliceDev.paired.deviceCredential}` },
      json: {},
    })
  ).json()) as { commands: Array<{ id: string }> };
  assert.equal(rapidHb.commands.length, 0);

  // Delivery alone MUST NOT mark command succeeded or capability connected.
  const cmdAfterHb = (await (
    await h.call(`/api/devices/${aliceDev.paired.device.id}/commands/${reqLocBody.command.id}`, {
      headers: { Cookie: alice.cookieHeader },
    })
  ).json()) as { status: string; attemptCount: number; deliveredAt: string | null };
  assert.equal(cmdAfterHb.status, 'delivered');
  assert.equal(cmdAfterHb.attemptCount, 1);
  assert.ok(cmdAfterHb.deliveredAt);

  // Advancing past the cooldown re-delivers the same command ID (at-least-once) without duplicating audit.
  h.advanceMs(COMMAND_REDELIVERY_COOLDOWN_MS);
  const redeliveryHb = (await (
    await h.call('/api/device/heartbeat', {
      method: 'POST',
      headers: { Authorization: `Device ${aliceDev.paired.deviceCredential}` },
      json: {},
    })
  ).json()) as { commands: Array<{ id: string }> };
  assert.equal(redeliveryHb.commands.length, 1);
  assert.equal(redeliveryHb.commands[0].id, reqLocBody.command.id);

  const cmdAfterRedelivery = (await (
    await h.call(`/api/devices/${aliceDev.paired.device.id}/commands/${reqLocBody.command.id}`, {
      headers: { Cookie: alice.cookieHeader },
    })
  ).json()) as { attemptCount: number };
  assert.equal(cmdAfterRedelivery.attemptCount, 2);

  const deliveredAudits = (
    h.sqlite
      .prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandDelivered'`)
      .get(aliceDev.paired.device.id) as { c: number }
  ).c;
  assert.equal(deliveredAudits, 1);

  // Verify bounded delivery limit (MAX_COMMANDS_PER_HEARTBEAT = 10).
  const capKeys = [
    'screenMirroring',
    'camera',
    'contacts',
    'sms',
    'gallery',
    'files',
    'appNotifications',
  ];
  for (const key of capKeys) {
    await h.call(`/api/devices/${aliceDev.paired.device.id}/capabilities/${key}`, {
      method: 'PATCH',
      headers: {
        Origin: h.baseOrigin,
        Cookie: alice.cookieHeader,
        'X-CSRF-Token': alice.csrfToken,
      },
      json: { grant: true },
    });
    await h.call(`/api/devices/${aliceDev.paired.device.id}/capabilities/${key}`, {
      method: 'PATCH',
      headers: {
        Origin: h.baseOrigin,
        Cookie: alice.cookieHeader,
        'X-CSRF-Token': alice.csrfToken,
      },
      json: { grant: false },
    });
  }
  h.advanceMs(COMMAND_REDELIVERY_COOLDOWN_MS);
  const boundedHb = (await (
    await h.call('/api/device/heartbeat', {
      method: 'POST',
      headers: { Authorization: `Device ${aliceDev.paired.deviceCredential}` },
      json: {},
    })
  ).json()) as { commands: unknown[] };
  assert.equal(boundedHb.commands.length, MAX_COMMANDS_PER_HEARTBEAT);
});

test('command acknowledgements handle success, failure, idempotency, expiry, malformed payloads, revocation, and concurrency', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'alice.ack@gmail.com', 'Alice');
  const bob = await registerAndroidUser(h, 'bob.ack@gmail.com', 'Bob');
  const aliceDev = await pairDeviceForUser(h, alice, { name: 'Alice Handset' });
  const bobDev = await pairDeviceForUser(h, bob, { name: 'Bob Handset' });
  const devId = aliceDev.paired.device.id;
  const devCred = aliceDev.paired.deviceCredential;

  // Enqueue REQUEST_CAPABILITY(location)
  const reqRes = await h.call(`/api/devices/${devId}/capabilities/location`, {
    method: 'PATCH',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { grant: true },
  });
  const reqCmdId = ((await reqRes.json()) as { command: { id: string } }).command.id;

  // Bob's device cannot ack Alice's command.
  assert.equal(
    (
      await h.call(`/api/device/commands/${reqCmdId}/ack`, {
        method: 'POST',
        headers: { Authorization: `Device ${bobDev.paired.deviceCredential}` },
        json: {
          status: 'succeeded',
          result: { appConsentGranted: true, osPermissionGranted: true },
        },
      })
    ).status,
    404
  );

  // Body deviceId mismatch rejected.
  assert.equal(
    (
      await h.call(`/api/device/commands/${reqCmdId}/ack`, {
        method: 'POST',
        headers: { Authorization: `Device ${devCred}` },
        json: {
          deviceId: bobDev.paired.device.id,
          status: 'succeeded',
          result: { appConsentGranted: true, osPermissionGranted: true },
        },
      })
    ).status,
    400
  );

  // Malformed ack payloads rejected (wrong commandType, bad errorCode, missing result flags).
  assert.equal(
    (
      await h.call(`/api/device/commands/${reqCmdId}/ack`, {
        method: 'POST',
        headers: { Authorization: `Device ${devCred}` },
        json: {
          status: 'succeeded',
          commandType: 'DISCONNECT',
          result: { sessionStopped: true },
        },
      })
    ).status,
    400
  );
  assert.equal(
    (
      await h.call(`/api/device/commands/${reqCmdId}/ack`, {
        method: 'POST',
        headers: { Authorization: `Device ${devCred}` },
        json: { status: 'failed', errorCode: 'arbitrary bad code' },
      })
    ).status,
    400
  );
  assert.equal(
    (
      await h.call(`/api/device/commands/${reqCmdId}/ack`, {
        method: 'POST',
        headers: { Authorization: `Device ${devCred}` },
        json: { status: 'succeeded', result: { appConsentGranted: true } },
      })
    ).status,
    400
  );

  // Deliver REQUEST_CAPABILITY via heartbeat before acknowledging.
  const deliverReq = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {},
  });
  assert.equal(deliverReq.status, 200);
  const deliverReqBody = (await deliverReq.json()) as { commands: Array<{ id: string }> };
  assert.equal(deliverReqBody.commands.some((c) => c.id === reqCmdId), true);

  // Concurrent valid success acks: exact-once succeeded audit log and idempotent second response.
  const [ack1, ack2] = await Promise.all([
    h.call(`/api/device/commands/${reqCmdId}/ack`, {
      method: 'POST',
      headers: { Authorization: `Device ${devCred}` },
      json: {
        status: 'succeeded',
        commandType: 'REQUEST_CAPABILITY',
        result: { appConsentGranted: true, osPermissionGranted: true, sessionReady: true },
      },
    }),
    h.call(`/api/device/commands/${reqCmdId}/ack`, {
      method: 'POST',
      headers: { Authorization: `Device ${devCred}` },
      json: {
        status: 'succeeded',
        commandType: 'REQUEST_CAPABILITY',
        result: { appConsentGranted: true, osPermissionGranted: true, sessionReady: true },
      },
    }),
  ]);
  assert.equal(ack1.status, 200);
  assert.equal(ack2.status, 200);
  const ack1Body = (await ack1.json()) as {
    idempotent: boolean;
    command: { status: string };
    device: { capabilities: { location: { status: string; ownerConsentGranted: boolean } } };
  };
  const ack2Body = (await ack2.json()) as { idempotent: boolean; command: { status: string } };
  assert.equal(ack1Body.command.status, 'succeeded');
  assert.equal(ack2Body.command.status, 'succeeded');
  assert.equal([ack1Body.idempotent, ack2Body.idempotent].filter((v) => v === false).length, 1);
  assert.equal(ack1Body.device.capabilities.location.status, 'connected');
  assert.equal(ack1Body.device.capabilities.location.ownerConsentGranted, true);

  const succeededAudits = (
    h.sqlite
      .prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandSucceeded'`)
      .get(devId) as { c: number }
  ).c;
  assert.equal(succeededAudits, 1);

  // Revoke capability immediately clears backend authorization and queues REVOKE_CAPABILITY.
  const revokeRes = await h.call(`/api/devices/${devId}/capabilities/location`, {
    method: 'PATCH',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { grant: false },
  });
  const revokeBody = (await revokeRes.json()) as {
    capabilities: { location: { status: string; ownerConsentGranted: boolean } };
    command: { id: string; commandType: string; status: string };
  };
  assert.equal(revokeBody.capabilities.location.ownerConsentGranted, false);
  assert.equal(revokeBody.capabilities.location.status, 'awaiting_permission');
  assert.equal(revokeBody.command.commandType, 'REVOKE_CAPABILITY');
  assert.equal(revokeBody.command.status, 'pending');

  // Cannot claim REVOKE_CAPABILITY succeeded when operationStopped is false.
  assert.equal(
    (
      await h.call(`/api/device/commands/${revokeBody.command.id}/ack`, {
        method: 'POST',
        headers: { Authorization: `Device ${devCred}` },
        json: {
          status: 'succeeded',
          result: { operationStopped: false, osPermissionRevoked: false },
        },
      })
    ).status,
    400
  );

  // Deliver REVOKE_CAPABILITY via heartbeat before acknowledging failure.
  h.advanceMs(COMMAND_REDELIVERY_COOLDOWN_MS);
  const deliverRev = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {},
  });
  assert.equal(deliverRev.status, 200);
  assert.equal(
    ((await deliverRev.json()) as { commands: Array<{ id: string }> }).commands.some(
      (c) => c.id === revokeBody.command.id
    ),
    true
  );

  // Failure ack records failed status and safe errorCode.
  const failAck = await h.call(`/api/device/commands/${revokeBody.command.id}/ack`, {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: { status: 'failed', errorCode: 'RESOURCE_BUSY' },
  });
  assert.equal(failAck.status, 200);
  const failBody = (await failAck.json()) as { command: { status: string; errorCode: string } };
  assert.equal(failBody.command.status, 'failed');
  assert.equal(failBody.command.errorCode, 'RESOURCE_BUSY');

  // Offline DISCONNECT command expires after TTL and cannot be acked as succeeded.
  const discRes = await h.call(`/api/devices/${devId}/connection`, {
    method: 'POST',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { status: 'offline' },
  });
  const discCmdId = ((await discRes.json()) as { command: { id: string } }).command.id;
  h.advanceMs(COMMAND_TTL_MS + 1000);

  const expiredAck = await h.call(`/api/device/commands/${discCmdId}/ack`, {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: { status: 'succeeded', result: { sessionStopped: true } },
  });
  assert.equal(expiredAck.status, 409);
  assert.equal(((await expiredAck.json()) as { error: { code: string } }).error.code, 'COMMAND_EXPIRED');

  const expiredGet = (await (
    await h.call(`/api/devices/${devId}/commands/${discCmdId}`, {
      headers: { Cookie: alice.cookieHeader },
    })
  ).json()) as { status: string };
  assert.equal(expiredGet.status, 'expired');

  // Command list pagination and status filter validation.
  const filteredExpired = (await (
    await h.call(`/api/devices/${devId}/commands?status=expired&limit=5&offset=0`, {
      headers: { Cookie: alice.cookieHeader },
    })
  ).json()) as { commands: Array<{ id: string; status: string }>; hasMore: boolean };
  assert.equal(filteredExpired.commands.length, 1);
  assert.equal(filteredExpired.commands[0].id, discCmdId);
  assert.equal(filteredExpired.hasMore, false);
  assert.equal(
    (await h.call(`/api/devices/${devId}/commands?status=invalid`, { headers: { Cookie: alice.cookieHeader } })).status,
    400
  );

  // Removing device immediately revokes credential so ack returns 401.
  await h.call(`/api/devices/${devId}`, {
    method: 'DELETE',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
  });
  assert.equal(
    (
      await h.call(`/api/device/commands/${discCmdId}/ack`, {
        method: 'POST',
        headers: { Authorization: `Device ${devCred}` },
        json: { status: 'succeeded', result: { sessionStopped: true } },
      })
    ).status,
    401
  );
});

test('concurrent duplicate command enqueue returns single row and single commandQueued audit log', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'dup.enqueue@gmail.com', 'Alice');
  const { paired } = await pairDeviceForUser(h, alice);
  const devId = paired.device.id;

  const [r1, r2] = await Promise.all([
    h.call(`/api/devices/${devId}/capabilities/camera`, {
      method: 'PATCH',
      headers: {
        Origin: h.baseOrigin,
        Cookie: alice.cookieHeader,
        'X-CSRF-Token': alice.csrfToken,
      },
      json: { grant: true },
    }),
    h.call(`/api/devices/${devId}/capabilities/camera`, {
      method: 'PATCH',
      headers: {
        Origin: h.baseOrigin,
        Cookie: alice.cookieHeader,
        'X-CSRF-Token': alice.csrfToken,
      },
      json: { grant: true },
    }),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  const b1 = (await r1.json()) as { command: { id: string } };
  const b2 = (await r2.json()) as { command: { id: string } };
  assert.equal(b1.command.id, b2.command.id);

  const cmdCount = (
    h.sqlite
      .prepare(`SELECT COUNT(*) AS c FROM device_commands WHERE device_id = ? AND command_type = 'REQUEST_CAPABILITY'`)
      .get(devId) as { c: number }
  ).c;
  assert.equal(cmdCount, 1);

  const queuedAudits = (
    h.sqlite
      .prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandQueued'`)
      .get(devId) as { c: number }
  ).c;
  assert.equal(queuedAudits, 1);

  // Direct DB partial unique index also rejects a second active command with identical tuple.
  assert.throws(() => {
    h.sqlite
      .prepare(
        `INSERT INTO device_commands (
          id, device_id, user_id, command_type, payload_json, status,
          created_at, expires_at, updated_at
        ) VALUES ('cmd_direct_dup', ?, ?, 'REQUEST_CAPABILITY', '{"capability":"camera"}', 'pending',
                  '2026-12-24T12:00:00.000Z', '2026-12-24T12:10:00.000Z', '2026-12-24T12:00:00.000Z')`
      )
      .run(devId, alice.userId);
  });
});

test('concurrent pairing-code redemption allows exactly one device, 8 capabilities, and one audit log', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'race.pair@gmail.com', 'Alice');

  const issueRes = await h.call('/api/devices/pairing-codes', {
    method: 'POST',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { deviceNameHint: 'Race Pixel' },
  });
  assert.equal(issueRes.status, 201);
  const { pairingCode } = (await issueRes.json()) as { pairingCode: string };

  const [p1, p2] = await Promise.all([
    h.call('/api/devices/pair', {
      method: 'POST',
      headers: { Authorization: `Bearer ${alice.androidToken}` },
      json: { pairingCode, name: 'Race 1', model: 'Pixel 8', manufacturer: 'Google' },
    }),
    h.call('/api/devices/pair', {
      method: 'POST',
      headers: { Authorization: `Bearer ${alice.androidToken}` },
      json: { pairingCode, name: 'Race 2', model: 'Pixel 8', manufacturer: 'Google' },
    }),
  ]);

  const statuses = [p1.status, p2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 400]);

  const failResp = p1.status === 400 ? p1 : p2;
  const failText = await failResp.text();
  assert.equal(failText.includes('deviceCredential'), false);
  assert.match(failText, /INVALID_PAIRING_CODE/);

  const devicesCount = (h.sqlite.prepare('SELECT COUNT(*) AS c FROM devices WHERE user_id = ?').get(alice.userId) as { c: number }).c;
  const capsCount = (h.sqlite.prepare('SELECT COUNT(*) AS c FROM device_capabilities').get() as { c: number }).c;
  const pairedAudits = (
    h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE user_id = ? AND event_key = 'devicePaired'`).get(alice.userId) as { c: number }
  ).c;
  assert.equal(devicesCount, 1);
  assert.equal(capsCount, 8);
  assert.equal(pairedAudits, 1);
});

test('pairing batch zero-row audit via real SQLite RAISE(IGNORE) trigger rolls back completely and allows retry', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'pair.zero@gmail.com', 'Alice');

  const issueRes = await h.call('/api/devices/pairing-codes', {
    method: 'POST',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { deviceNameHint: 'Zero Row Pixel' },
  });
  const { pairingId, pairingCode } = (await issueRes.json()) as {
    pairingId: string;
    pairingCode: string;
  };

  // Real SQLite zero-row outcome on audit_logs (NOT a mocked meta.changes value).
  h.sqlite.exec(`
    CREATE TRIGGER block_pair_audit BEFORE INSERT ON audit_logs
    BEGIN
      SELECT RAISE(IGNORE);
    END;
  `);

  const pairRes = await h.call('/api/devices/pair', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.androidToken}` },
    json: { pairingCode, name: 'Zero Row Pixel', model: 'Pixel 8', manufacturer: 'Google' },
  });
  assert.equal(pairRes.status, 500);
  const text = await pairRes.text();
  assert.equal(text.includes('deviceCredential'), false);
  assert.match(text, /PAIRING_FAILED/);

  // Inspect actual persisted database state: FULL rollback occurred.
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM devices WHERE user_id = ?').get(alice.userId) as { c: number }).c,
    0
  );
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM device_capabilities').get() as { c: number }).c,
    0
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE user_id = ? AND event_key = 'devicePaired'`).get(alice.userId) as { c: number }).c,
    0
  );
  const codeAfterFail = h.sqlite
    .prepare('SELECT used_at, paired_device_id FROM device_pairing_codes WHERE id = ?')
    .get(pairingId) as { used_at: string | null; paired_device_id: string | null };
  assert.equal(codeAfterFail.used_at, null);
  assert.equal(codeAfterFail.paired_device_id, null);

  // Retry after transient audit failure recovers cleanly.
  h.sqlite.exec('DROP TRIGGER block_pair_audit;');
  const retryRes = await h.call('/api/devices/pair', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.androidToken}` },
    json: { pairingCode, name: 'Zero Row Pixel', model: 'Pixel 8', manufacturer: 'Google' },
  });
  assert.equal(retryRes.status, 201);
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM devices WHERE user_id = ?').get(alice.userId) as { c: number }).c,
    1
  );
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM device_capabilities').get() as { c: number }).c,
    8
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE user_id = ? AND event_key = 'devicePaired'`).get(alice.userId) as { c: number }).c,
    1
  );
});

test('pairing audit failure inside batch rolls back cleanly with no orphaned device and unused code', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'pair.rollback@gmail.com', 'Alice');

  const issueRes = await h.call('/api/devices/pairing-codes', {
    method: 'POST',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { deviceNameHint: 'Rollback Pixel' },
  });
  const { pairingId, pairingCode } = (await issueRes.json()) as {
    pairingId: string;
    pairingCode: string;
  };

  h.setPrepareHook((sql, stmt) => {
    if (sql.includes('INSERT INTO audit_logs') && sql.includes('devicePaired')) {
      return {
        bind: () => ({
          first: async () => null,
          all: async () => ({ results: [], success: true, meta: {} }),
          run: async () => {
            throw new Error('simulated audit insert failure');
          },
        }),
        first: async () => null,
        all: async () => ({ results: [], success: true, meta: {} }),
        run: async () => {
          throw new Error('simulated audit insert failure');
        },
      } as unknown as D1PreparedStatement;
    }
    return stmt;
  });

  const pairRes = await h.call('/api/devices/pair', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.androidToken}` },
    json: { pairingCode, name: 'Rollback Pixel', model: 'Pixel 8', manufacturer: 'Google' },
  });
  h.setPrepareHook(null);

  assert.equal(pairRes.status, 500);
  const text = await pairRes.text();
  assert.equal(text.includes('deviceCredential'), false);

  const devicesCount = (h.sqlite.prepare('SELECT COUNT(*) AS c FROM devices WHERE user_id = ?').get(alice.userId) as { c: number }).c;
  const codeRow = h.sqlite
    .prepare('SELECT used_at, paired_device_id FROM device_pairing_codes WHERE id = ?')
    .get(pairingId) as { used_at: string | null; paired_device_id: string | null };
  assert.equal(devicesCount, 0);
  assert.equal(codeRow.used_at, null);
  assert.equal(codeRow.paired_device_id, null);
});

test('device revocation racing with heartbeat update returns 401 and blocks delivery', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'race.hb@gmail.com', 'Alice');
  const { paired } = await pairDeviceForUser(h, alice);
  const devId = paired.device.id;
  const devCred = paired.deviceCredential;

  // Enqueue a pending command.
  const q = await h.call(`/api/devices/${devId}/capabilities/location`, {
    method: 'PATCH',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { grant: true },
  });
  const cmdId = ((await q.json()) as { command: { id: string } }).command.id;

  // Simulate device revocation happening right before the heartbeat UPDATE executes.
  h.setPrepareHook((sql, stmt) => {
    if (sql.includes('UPDATE devices') && sql.includes('last_heartbeat_at = ?')) {
      return {
        bind: (...args: unknown[]) => {
          const bound = stmt.bind(...args);
          return {
            first: bound.first.bind(bound),
            all: bound.all.bind(bound),
            run: async () => {
              h.sqlite
                .prepare('UPDATE devices SET revoked_at = ?, credential_hash = NULL WHERE id = ?')
                .run(new Date(h.getNow()).toISOString(), devId);
              return bound.run();
            },
          };
        },
        first: stmt.first.bind(stmt),
        all: stmt.all.bind(stmt),
        run: stmt.run.bind(stmt),
      } as unknown as D1PreparedStatement;
    }
    return stmt;
  });

  const hbRes = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: { batteryLevel: 65 },
  });
  h.setPrepareHook(null);

  assert.equal(hbRes.status, 401);
  assert.equal(((await hbRes.json()) as { error: { code: string } }).error.code, 'DEVICE_UNAUTHORIZED');

  const cmdRow = h.sqlite
    .prepare('SELECT status, attempt_count FROM device_commands WHERE id = ?')
    .get(cmdId) as { status: string; attempt_count: number };
  assert.equal(cmdRow.status, 'pending');
  assert.equal(cmdRow.attempt_count, 0);

  const deliveredAudits = (
    h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandDelivered'`).get(devId) as { c: number }
  ).c;
  assert.equal(deliveredAudits, 0);
});

test('device revocation racing with ACK returns 401 with zero side effects or completion audit', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'race.ack@gmail.com', 'Alice');
  const { paired } = await pairDeviceForUser(h, alice);
  const devId = paired.device.id;
  const devCred = paired.deviceCredential;

  const q = await h.call(`/api/devices/${devId}/capabilities/location`, {
    method: 'PATCH',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { grant: true },
  });
  const cmdId = ((await q.json()) as { command: { id: string } }).command.id;

  // Deliver first.
  const hb = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {},
  });
  assert.equal(hb.status, 200);

  // Revoke right before the ACK batch executes.
  h.setBatchHook(async (_stmts, executeDefault) => {
    h.sqlite
      .prepare('UPDATE devices SET revoked_at = ?, credential_hash = NULL WHERE id = ?')
      .run(new Date(h.getNow()).toISOString(), devId);
    return executeDefault();
  });

  const ackRes = await h.call(`/api/device/commands/${cmdId}/ack`, {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {
      status: 'succeeded',
      commandType: 'REQUEST_CAPABILITY',
      result: { appConsentGranted: true, osPermissionGranted: true },
    },
  });
  h.setBatchHook(null);

  assert.equal(ackRes.status, 401);
  assert.equal(((await ackRes.json()) as { error: { code: string } }).error.code, 'DEVICE_UNAUTHORIZED');

  const cmdRow = h.sqlite
    .prepare('SELECT status FROM device_commands WHERE id = ?')
    .get(cmdId) as { status: string };
  assert.equal(cmdRow.status, 'delivered');

  const capRow = h.sqlite
    .prepare(`SELECT status, owner_consent_granted FROM device_capabilities WHERE device_id = ? AND capability_key = 'location'`)
    .get(devId) as { status: string; owner_consent_granted: number };
  assert.equal(capRow.owner_consent_granted, 0);

  const completedAudits = (
    h.sqlite
      .prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key IN ('commandSucceeded', 'commandFailed')`)
      .get(devId) as { c: number }
  ).c;
  assert.equal(completedAudits, 0);
});

test('ACK strictly requires delivered status, supports idempotent replay, and rolls back batch failures cleanly', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'ack.state@gmail.com', 'Alice');
  const { paired } = await pairDeviceForUser(h, alice);
  const devId = paired.device.id;
  const devCred = paired.deviceCredential;

  const q = await h.call(`/api/devices/${devId}/capabilities/location`, {
    method: 'PATCH',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { grant: true },
  });
  const cmdId = ((await q.json()) as { command: { id: string } }).command.id;

  // Pending command ACK is rejected with 409 COMMAND_NOT_DELIVERED.
  const pendingAck = await h.call(`/api/device/commands/${cmdId}/ack`, {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {
      status: 'succeeded',
      commandType: 'REQUEST_CAPABILITY',
      result: { appConsentGranted: true, osPermissionGranted: true },
    },
  });
  assert.equal(pendingAck.status, 409);
  assert.equal(((await pendingAck.json()) as { error: { code: string } }).error.code, 'COMMAND_NOT_DELIVERED');

  // Deliver via heartbeat.
  const hb = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {},
  });
  assert.equal(hb.status, 200);

  // Simulated ACK batch failure throws and rolls back with no partial completion.
  h.setBatchHook(async () => {
    throw new Error('simulated ACK batch failure');
  });
  const failedBatchAck = await h.call(`/api/device/commands/${cmdId}/ack`, {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {
      status: 'succeeded',
      commandType: 'REQUEST_CAPABILITY',
      result: { appConsentGranted: true, osPermissionGranted: true },
    },
  });
  h.setBatchHook(null);
  assert.equal(failedBatchAck.status, 500);

  const afterFailRow = h.sqlite
    .prepare('SELECT status FROM device_commands WHERE id = ?')
    .get(cmdId) as { status: string };
  assert.equal(afterFailRow.status, 'delivered');

  // Valid ACK succeeds.
  const okAck = await h.call(`/api/device/commands/${cmdId}/ack`, {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {
      status: 'succeeded',
      commandType: 'REQUEST_CAPABILITY',
      result: { appConsentGranted: true, osPermissionGranted: true },
    },
  });
  assert.equal(okAck.status, 200);
  assert.equal(((await okAck.json()) as { idempotent: boolean }).idempotent, false);

  // Repeated ACK is idempotent and writes no extra audit logs.
  const replayAck = await h.call(`/api/device/commands/${cmdId}/ack`, {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {
      status: 'succeeded',
      commandType: 'REQUEST_CAPABILITY',
      result: { appConsentGranted: true, osPermissionGranted: true },
    },
  });
  assert.equal(replayAck.status, 200);
  assert.equal(((await replayAck.json()) as { idempotent: boolean }).idempotent, true);

  const succeededAudits = (
    h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandSucceeded'`).get(devId) as { c: number }
  ).c;
  assert.equal(succeededAudits, 1);
});

test('corrupted stored command payloads fail closed on parse, map, delivery, and ACK', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'bad.payload@gmail.com', 'Alice');
  const { paired } = await pairDeviceForUser(h, alice);
  const devId = paired.device.id;
  const devCred = paired.deviceCredential;

  assert.equal(parseStoredCommandPayload('REQUEST_CAPABILITY', '{bad json'), null);
  assert.equal(parseStoredCommandPayload('REQUEST_CAPABILITY', '{"capability":"shell"}'), null);
  assert.equal(parseStoredCommandPayload('DISCONNECT', '{"reason":"spoofed"}'), null);

  const rawSecretMarker = 'SECRET_CORRUPT_VALUE_991';
  const nowIso = new Date(h.getNow()).toISOString();
  const expIso = new Date(h.getNow() + COMMAND_TTL_MS).toISOString();

  h.sqlite
    .prepare(
      `INSERT INTO device_commands (
        id, device_id, user_id, command_type, payload_json, status,
        created_at, expires_at, updated_at
      ) VALUES ('cmd_corrupt_hb', ?, ?, 'REQUEST_CAPABILITY', ?, 'pending', ?, ?, ?)`
    )
    .run(devId, alice.userId, `{"bad":"${rawSecretMarker}"}`, nowIso, expIso, nowIso);

  h.sqlite
    .prepare(
      `INSERT INTO device_commands (
        id, device_id, user_id, command_type, payload_json, status,
        created_at, expires_at, delivered_at, attempt_count, updated_at
      ) VALUES ('cmd_corrupt_ack', ?, ?, 'DISCONNECT', '{"reason":"wrong"}', 'delivered', ?, ?, ?, 1, ?)`
    )
    .run(devId, alice.userId, nowIso, expIso, nowIso, nowIso);

  // mapCommandRow fails closed with payload: null, payloadInvalid: true.
  const dbRow = h.sqlite
    .prepare('SELECT * FROM device_commands WHERE id = ?')
    .get('cmd_corrupt_hb') as unknown as DeviceCommandRow;
  const mapped = mapCommandRow(dbRow);
  assert.equal(mapped.payload, null);
  assert.equal(mapped.payloadInvalid, true);

  // ACK on already-delivered corrupt command fails closed with 409 INVALID_COMMAND_STATE.
  const badAck = await h.call('/api/device/commands/cmd_corrupt_ack/ack', {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: { status: 'succeeded', result: { sessionStopped: true } },
  });
  assert.equal(badAck.status, 409);
  assert.equal(((await badAck.json()) as { error: { code: string } }).error.code, 'INVALID_COMMAND_STATE');

  // Heartbeat never delivers corrupt commands, marks them failed with INVALID_COMMAND_STATE,
  // and writes a safe diagnostic audit without raw payload content.
  const hb = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {},
  });
  assert.equal(hb.status, 200);
  const hbBody = (await hb.json()) as { commands: unknown[] };
  assert.deepEqual(hbBody.commands, []);

  const afterHbRow = h.sqlite
    .prepare('SELECT status, error_code FROM device_commands WHERE id = ?')
    .get('cmd_corrupt_hb') as { status: string; error_code: string | null };
  assert.equal(afterHbRow.status, 'failed');
  assert.equal(afterHbRow.error_code, 'INVALID_COMMAND_STATE');

  const auditRow = h.sqlite
    .prepare(`SELECT detail_text FROM audit_logs WHERE device_id = ? AND event_key = 'commandFailed' AND instr(detail_text, '(cmd_corrupt_hb)') > 0`)
    .get(devId) as { detail_text: string } | undefined;
  assert.ok(auditRow);
  assert.equal(auditRow.detail_text.includes(rawSecretMarker), false);
});

test('heartbeat respects cooldown, MAX_DELIVERY_ATTEMPTS cap, and TTL expiration', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'attempts.cap@gmail.com', 'Alice');
  const { paired } = await pairDeviceForUser(h, alice);
  const devId = paired.device.id;
  const devCred = paired.deviceCredential;

  const q = await h.call(`/api/devices/${devId}/capabilities/files`, {
    method: 'PATCH',
    headers: {
      Origin: h.baseOrigin,
      Cookie: alice.cookieHeader,
      'X-CSRF-Token': alice.csrfToken,
    },
    json: { grant: true },
  });
  const cmdId = ((await q.json()) as { command: { id: string } }).command.id;

  // Initial delivery (attempt 1).
  const firstHb = (await (
    await h.call('/api/device/heartbeat', {
      method: 'POST',
      headers: { Authorization: `Device ${devCred}` },
      json: {},
    })
  ).json()) as { commands: Array<{ id: string }> };
  assert.equal(firstHb.commands.length, 1);

  // Set attempt_count to MAX_DELIVERY_ATTEMPTS - 1 and advance past cooldown.
  h.sqlite.prepare('UPDATE device_commands SET attempt_count = ? WHERE id = ?').run(MAX_DELIVERY_ATTEMPTS - 1, cmdId);
  h.advanceMs(COMMAND_REDELIVERY_COOLDOWN_MS);

  const lastAllowedHb = (await (
    await h.call('/api/device/heartbeat', {
      method: 'POST',
      headers: { Authorization: `Device ${devCred}` },
      json: {},
    })
  ).json()) as { commands: Array<{ id: string }> };
  assert.equal(lastAllowedHb.commands.length, 1);

  // Next heartbeat after cooldown MUST NOT exceed MAX_DELIVERY_ATTEMPTS.
  h.advanceMs(COMMAND_REDELIVERY_COOLDOWN_MS);
  const cappedHb = (await (
    await h.call('/api/device/heartbeat', {
      method: 'POST',
      headers: { Authorization: `Device ${devCred}` },
      json: {},
    })
  ).json()) as { commands: Array<{ id: string }> };
  assert.equal(cappedHb.commands.length, 0);

  // Advance past TTL and verify single commandExpired transition + audit log.
  h.advanceMs(COMMAND_TTL_MS + 1000);
  await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {},
  });
  await h.call(`/api/devices/${devId}/commands/${cmdId}`, {
    headers: { Cookie: alice.cookieHeader },
  });

  const expiredRow = h.sqlite
    .prepare('SELECT status FROM device_commands WHERE id = ?')
    .get(cmdId) as { status: string };
  assert.equal(expiredRow.status, 'expired');

  const expiredAudits = (
    h.sqlite
      .prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandExpired' AND instr(detail_text, '(' || ? || ')') > 0`)
      .get(devId, cmdId) as { c: number }
  ).c;
  assert.equal(expiredAudits, 1);
});

test('optional ACK boolean fields stay omitted when unreported and preserve explicit true/false', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'opt.flags@gmail.com', 'Alice');
  const { paired } = await pairDeviceForUser(h, alice);
  const devId = paired.device.id;
  const devCred = paired.deviceCredential;

  // 1) REQUEST_CAPABILITY with omitted sessionReady
  const reqRes = await h.call(`/api/devices/${devId}/capabilities/location`, {
    method: 'PATCH',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { grant: true },
  });
  const reqId = ((await reqRes.json()) as { command: { id: string } }).command.id;
  await h.call('/api/device/heartbeat', { method: 'POST', headers: { Authorization: `Device ${devCred}` }, json: {} });
  const reqAck = (await (
    await h.call(`/api/device/commands/${reqId}/ack`, {
      method: 'POST',
      headers: { Authorization: `Device ${devCred}` },
      json: { status: 'succeeded', result: { appConsentGranted: true, osPermissionGranted: true } },
    })
  ).json()) as { command: { result: Record<string, unknown> } };
  assert.equal('sessionReady' in reqAck.command.result, false);

  // 2) REVOKE_CAPABILITY with omitted osPermissionRevoked
  const revOmitRes = await h.call(`/api/devices/${devId}/capabilities/location`, {
    method: 'PATCH',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { grant: false },
  });
  const revOmitId = ((await revOmitRes.json()) as { command: { id: string } }).command.id;
  await h.call('/api/device/heartbeat', { method: 'POST', headers: { Authorization: `Device ${devCred}` }, json: {} });
  const revOmitAck = (await (
    await h.call(`/api/device/commands/${revOmitId}/ack`, {
      method: 'POST',
      headers: { Authorization: `Device ${devCred}` },
      json: { status: 'succeeded', result: { operationStopped: true } },
    })
  ).json()) as { command: { result: Record<string, unknown> } };
  assert.equal('osPermissionRevoked' in revOmitAck.command.result, false);

  // 3) REVOKE_CAPABILITY with explicit false and DISCONNECT with explicit true
  const revFalseRes = await h.call(`/api/devices/${devId}/capabilities/camera`, {
    method: 'PATCH',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { grant: false },
  });
  const revFalseId = ((await revFalseRes.json()) as { command: { id: string } }).command.id;
  const discRes = await h.call(`/api/devices/${devId}/connection`, {
    method: 'POST',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { status: 'offline' },
  });
  const discId = ((await discRes.json()) as { command: { id: string } }).command.id;
  await h.call('/api/device/heartbeat', { method: 'POST', headers: { Authorization: `Device ${devCred}` }, json: {} });

  const revFalseAck = (await (
    await h.call(`/api/device/commands/${revFalseId}/ack`, {
      method: 'POST',
      headers: { Authorization: `Device ${devCred}` },
      json: { status: 'succeeded', result: { operationStopped: true, osPermissionRevoked: false } },
    })
  ).json()) as { command: { result: Record<string, unknown> } };
  assert.equal(revFalseAck.command.result.osPermissionRevoked, false);

  const discAck = (await (
    await h.call(`/api/device/commands/${discId}/ack`, {
      method: 'POST',
      headers: { Authorization: `Device ${devCred}` },
      json: { status: 'succeeded', result: { sessionStopped: true, resourcesReleased: true } },
    })
  ).json()) as { command: { result: Record<string, unknown> } };
  assert.equal(discAck.command.result.resourcesReleased, true);
});

test('frontend API error classification distinguishes 404 not-found from backend unavailable', () => {
  assert.equal(isUnavailableApiError('HTTP_404'), false);
  assert.equal(isUnavailableApiError('NOT_FOUND'), false);
  assert.equal(isUnavailableApiError('DEVICE_NOT_FOUND'), false);
  assert.equal(isUnavailableApiError('COMMAND_NOT_FOUND'), false);

  assert.equal(isUnavailableApiError('API_UNAVAILABLE'), true);
  assert.equal(isUnavailableApiError('BILLING_UNAVAILABLE'), true);
  assert.equal(isUnavailableApiError('HTTP_501'), true);
  assert.equal(isUnavailableApiError('ENDPOINT_UNAVAILABLE'), true);

  assert.equal(isNotFoundApiError('HTTP_404'), true);
  assert.equal(isNotFoundApiError('NOT_FOUND'), true);
  assert.equal(isNotFoundApiError('DEVICE_NOT_FOUND'), true);
  assert.equal(isNotFoundApiError('COMMAND_NOT_FOUND'), true);
  assert.equal(isNotFoundApiError('API_UNAVAILABLE'), false);
});

// ---------------------------------------------------------------------------
// Real-SQLite zero-row & transaction rollback regression tests
// Note: These tests run against Node 22 node:sqlite with a D1-compatible
// wrapper using real SQLite triggers (RAISE(IGNORE)) and missing/stale rows —
// NOT mocked meta.changes values — and inspect actual persisted DB state.
// ---------------------------------------------------------------------------

test('regression: ACK rolls back completely when mandatory capability side effect affects zero rows and retries cleanly', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'ack.sidefx@gmail.com', 'Alice');
  const { paired } = await pairDeviceForUser(h, alice);
  const devId = paired.device.id;
  const devCred = paired.deviceCredential;

  const q = await h.call(`/api/devices/${devId}/capabilities/location`, {
    method: 'PATCH',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { grant: true },
  });
  const cmdId = ((await q.json()) as { command: { id: string } }).command.id;
  await h.call('/api/device/heartbeat', { method: 'POST', headers: { Authorization: `Device ${devCred}` }, json: {} });

  // Install real SQLite trigger ignoring device_capabilities updates (zero rows, no SQL error).
  h.sqlite.exec(`
    CREATE TRIGGER block_cap_update BEFORE UPDATE ON device_capabilities
    BEGIN
      SELECT RAISE(IGNORE);
    END;
  `);

  const ackFail = await h.call(`/api/device/commands/${cmdId}/ack`, {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {
      status: 'succeeded',
      commandType: 'REQUEST_CAPABILITY',
      result: { appConsentGranted: true, osPermissionGranted: true },
    },
  });
  assert.equal(ackFail.status, 500);
  assert.equal(((await ackFail.json()) as { error: { code: string } }).error.code, 'COMMAND_ACK_FAILED');

  // Persisted DB state MUST NOT leave command terminal or write completion audit.
  const cmdRow = h.sqlite
    .prepare('SELECT status, completed_at FROM device_commands WHERE id = ?')
    .get(cmdId) as { status: string; completed_at: string | null };
  assert.equal(cmdRow.status, 'delivered');
  assert.equal(cmdRow.completed_at, null);

  const capRow = h.sqlite
    .prepare(`SELECT status, owner_consent_granted FROM device_capabilities WHERE device_id = ? AND capability_key = 'location'`)
    .get(devId) as { status: string; owner_consent_granted: number };
  assert.equal(capRow.status, 'awaiting_permission');
  assert.equal(capRow.owner_consent_granted, 0);

  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandSucceeded'`).get(devId) as { c: number }).c,
    0
  );

  // Also verify missing capability row rolls back ACK completely.
  h.sqlite.exec('DROP TRIGGER block_cap_update;');
  const savedCap = h.sqlite
    .prepare(`SELECT * FROM device_capabilities WHERE device_id = ? AND capability_key = 'location'`)
    .get(devId) as Record<string, unknown>;
  h.sqlite.prepare(`DELETE FROM device_capabilities WHERE device_id = ? AND capability_key = 'location'`).run(devId);

  const ackMissingRow = await h.call(`/api/device/commands/${cmdId}/ack`, {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {
      status: 'succeeded',
      commandType: 'REQUEST_CAPABILITY',
      result: { appConsentGranted: true, osPermissionGranted: true },
    },
  });
  assert.equal(ackMissingRow.status, 500);
  assert.equal(
    (h.sqlite.prepare('SELECT status FROM device_commands WHERE id = ?').get(cmdId) as { status: string }).status,
    'delivered'
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandSucceeded'`).get(devId) as { c: number }).c,
    0
  );

  // Restore capability row and retry ACK -> succeeds atomically (idempotent: false).
  h.sqlite
    .prepare(
      `INSERT INTO device_capabilities (
        device_id, capability_key, status, permission_name, owner_consent_granted,
        requires_live_session, pending_request_at, last_checked_at, note_key, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      savedCap.device_id as string,
      savedCap.capability_key as string,
      savedCap.status as string,
      savedCap.permission_name as string,
      savedCap.owner_consent_granted as number,
      savedCap.requires_live_session as number,
      savedCap.pending_request_at as string | null,
      savedCap.last_checked_at as string | null,
      savedCap.note_key as string,
      savedCap.updated_at as string
    );

  const retryAck = await h.call(`/api/device/commands/${cmdId}/ack`, {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {
      status: 'succeeded',
      commandType: 'REQUEST_CAPABILITY',
      result: { appConsentGranted: true, osPermissionGranted: true },
    },
  });
  assert.equal(retryAck.status, 200);
  const retryBody = (await retryAck.json()) as { idempotent: boolean; command: { status: string } };
  assert.equal(retryBody.idempotent, false);
  assert.equal(retryBody.command.status, 'succeeded');
  assert.equal(
    (h.sqlite.prepare(`SELECT owner_consent_granted FROM device_capabilities WHERE device_id = ? AND capability_key = 'location'`).get(devId) as { owner_consent_granted: number }).owner_consent_granted,
    1
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandSucceeded'`).get(devId) as { c: number }).c,
    1
  );
});

test('regression: ACK rolls back completely when mandatory audit_logs insert returns zero rows', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'ack.noaudit@gmail.com', 'Alice');
  const { paired } = await pairDeviceForUser(h, alice);
  const devId = paired.device.id;
  const devCred = paired.deviceCredential;

  const q = await h.call(`/api/devices/${devId}/capabilities/location`, {
    method: 'PATCH',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { grant: true },
  });
  const cmdId = ((await q.json()) as { command: { id: string } }).command.id;
  await h.call('/api/device/heartbeat', { method: 'POST', headers: { Authorization: `Device ${devCred}` }, json: {} });

  h.sqlite.exec(`
    CREATE TRIGGER block_ack_audit BEFORE INSERT ON audit_logs
    BEGIN
      SELECT RAISE(IGNORE);
    END;
  `);

  const failRes = await h.call(`/api/device/commands/${cmdId}/ack`, {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {
      status: 'succeeded',
      commandType: 'REQUEST_CAPABILITY',
      result: { appConsentGranted: true, osPermissionGranted: true },
    },
  });
  assert.equal(failRes.status, 500);

  // Command stays delivered, capability stays awaiting_permission, 0 completion audits.
  assert.equal(
    (h.sqlite.prepare('SELECT status FROM device_commands WHERE id = ?').get(cmdId) as { status: string }).status,
    'delivered'
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT status, owner_consent_granted FROM device_capabilities WHERE device_id = ? AND capability_key = 'location'`).get(devId) as { status: string; owner_consent_granted: number }).owner_consent_granted,
    0
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandSucceeded'`).get(devId) as { c: number }).c,
    0
  );

  // Retry succeeds cleanly once audit writes resume.
  h.sqlite.exec('DROP TRIGGER block_ack_audit;');
  const okRes = await h.call(`/api/device/commands/${cmdId}/ack`, {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {
      status: 'succeeded',
      commandType: 'REQUEST_CAPABILITY',
      result: { appConsentGranted: true, osPermissionGranted: true },
    },
  });
  assert.equal(okRes.status, 200);
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandSucceeded'`).get(devId) as { c: number }).c,
    1
  );
});

test('regression: enqueueDeviceCommand rolls back command row when mandatory commandQueued audit returns zero rows', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'enq.noaudit@gmail.com', 'Alice');
  const { paired } = await pairDeviceForUser(h, alice);
  const devId = paired.device.id;

  h.sqlite.exec(`
    CREATE TRIGGER block_enqueue_audit BEFORE INSERT ON audit_logs
    BEGIN
      SELECT RAISE(IGNORE);
    END;
  `);

  await assert.rejects(() =>
    enqueueDeviceCommand(h.env, {
      userId: alice.userId,
      deviceId: devId,
      deviceName: paired.device.name,
      commandType: 'DISCONNECT',
      payload: { reason: 'owner_requested' },
      actor: 'Alice',
      nowMs: h.getNow(),
      nowIso: new Date(h.getNow()).toISOString(),
    })
  );

  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM device_commands WHERE device_id = ?').get(devId) as { c: number }).c,
    0
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandQueued'`).get(devId) as { c: number }).c,
    0
  );

  // Retry succeeds cleanly after clearing trigger.
  h.sqlite.exec('DROP TRIGGER block_enqueue_audit;');
  const cmd = await enqueueDeviceCommand(h.env, {
    userId: alice.userId,
    deviceId: devId,
    deviceName: paired.device.name,
    commandType: 'DISCONNECT',
    payload: { reason: 'owner_requested' },
    actor: 'Alice',
    nowMs: h.getNow(),
    nowIso: new Date(h.getNow()).toISOString(),
  });
  assert.equal(cmd.status, 'pending');
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM device_commands WHERE device_id = ?').get(devId) as { c: number }).c,
    1
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandQueued'`).get(devId) as { c: number }).c,
    1
  );
});

test('regression: expiration rolls back when mandatory commandExpired audit returns zero rows and retries cleanly', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'exp.noaudit@gmail.com', 'Alice');
  const { paired } = await pairDeviceForUser(h, alice);
  const devId = paired.device.id;

  const q = await h.call(`/api/devices/${devId}/capabilities/camera`, {
    method: 'PATCH',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { grant: true },
  });
  const cmdId = ((await q.json()) as { command: { id: string } }).command.id;

  h.advanceMs(COMMAND_TTL_MS + 1000);
  h.sqlite.exec(`
    CREATE TRIGGER block_expire_audit BEFORE INSERT ON audit_logs
    BEGIN
      SELECT RAISE(IGNORE);
    END;
  `);

  const failGet = await h.call(`/api/devices/${devId}/commands/${cmdId}`, {
    headers: { Cookie: alice.cookieHeader },
  });
  assert.equal(failGet.status, 500);
  assert.equal(
    (h.sqlite.prepare('SELECT status FROM device_commands WHERE id = ?').get(cmdId) as { status: string }).status,
    'pending'
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandExpired'`).get(devId) as { c: number }).c,
    0
  );

  // Retry expires atomically with exactly one commandExpired audit.
  h.sqlite.exec('DROP TRIGGER block_expire_audit;');
  const okGet = await h.call(`/api/devices/${devId}/commands/${cmdId}`, {
    headers: { Cookie: alice.cookieHeader },
  });
  assert.equal(okGet.status, 200);
  assert.equal(((await okGet.json()) as { status: string }).status, 'expired');
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandExpired'`).get(devId) as { c: number }).c,
    1
  );
});

test('regression: delivery rolls back when mandatory commandDelivered audit returns zero rows and retries cleanly', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'del.noaudit@gmail.com', 'Alice');
  const { paired } = await pairDeviceForUser(h, alice);
  const devId = paired.device.id;
  const devCred = paired.deviceCredential;

  const q = await h.call(`/api/devices/${devId}/capabilities/files`, {
    method: 'PATCH',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { grant: true },
  });
  const cmdId = ((await q.json()) as { command: { id: string } }).command.id;

  h.sqlite.exec(`
    CREATE TRIGGER block_delivery_audit BEFORE INSERT ON audit_logs
    BEGIN
      SELECT RAISE(IGNORE);
    END;
  `);

  const failHb = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {},
  });
  assert.equal(failHb.status, 500);

  const cmdAfterFail = h.sqlite
    .prepare('SELECT status, delivered_at, attempt_count FROM device_commands WHERE id = ?')
    .get(cmdId) as { status: string; delivered_at: string | null; attempt_count: number };
  assert.equal(cmdAfterFail.status, 'pending');
  assert.equal(cmdAfterFail.delivered_at, null);
  assert.equal(cmdAfterFail.attempt_count, 0);
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandDelivered'`).get(devId) as { c: number }).c,
    0
  );

  // Retry delivers cleanly once audit writes succeed.
  h.sqlite.exec('DROP TRIGGER block_delivery_audit;');
  const okHb = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {},
  });
  assert.equal(okHb.status, 200);
  const okBody = (await okHb.json()) as { commands: Array<{ id: string }> };
  assert.equal(okBody.commands.length, 1);
  assert.equal(okBody.commands[0].id, cmdId);
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandDelivered'`).get(devId) as { c: number }).c,
    1
  );
});

test('regression: invalid-payload failure rolls back when mandatory diagnostic audit returns zero rows and retries cleanly', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'inv.noaudit@gmail.com', 'Alice');
  const { paired } = await pairDeviceForUser(h, alice);
  const devId = paired.device.id;
  const devCred = paired.deviceCredential;

  const nowIso = new Date(h.getNow()).toISOString();
  const expIso = new Date(h.getNow() + COMMAND_TTL_MS).toISOString();
  const secretMarker = 'RAW_CORRUPT_SECRET_7742';

  h.sqlite
    .prepare(
      `INSERT INTO device_commands (
        id, device_id, user_id, command_type, payload_json, status,
        created_at, expires_at, updated_at
      ) VALUES ('cmd_inv_rollback', ?, ?, 'REQUEST_CAPABILITY', ?, 'pending', ?, ?, ?)`
    )
    .run(devId, alice.userId, `{"bad":"${secretMarker}"}`, nowIso, expIso, nowIso);

  h.sqlite.exec(`
    CREATE TRIGGER block_inv_audit BEFORE INSERT ON audit_logs
    BEGIN
      SELECT RAISE(IGNORE);
    END;
  `);

  const failHb = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {},
  });
  assert.equal(failHb.status, 500);

  // Command stays pending (not delivered and not silently marked failed without audit).
  const rowAfterFail = h.sqlite
    .prepare('SELECT status, error_code FROM device_commands WHERE id = ?')
    .get('cmd_inv_rollback') as { status: string; error_code: string | null };
  assert.equal(rowAfterFail.status, 'pending');
  assert.equal(rowAfterFail.error_code, null);
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandFailed'`).get(devId) as { c: number }).c,
    0
  );

  // Retry after trigger drops marks failed safely without logging raw payload.
  h.sqlite.exec('DROP TRIGGER block_inv_audit;');
  const okHb = await h.call('/api/device/heartbeat', {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: {},
  });
  assert.equal(okHb.status, 200);
  assert.deepEqual(((await okHb.json()) as { commands: unknown[] }).commands, []);

  const rowAfterOk = h.sqlite
    .prepare('SELECT status, error_code FROM device_commands WHERE id = ?')
    .get('cmd_inv_rollback') as { status: string; error_code: string | null };
  assert.equal(rowAfterOk.status, 'failed');
  assert.equal(rowAfterOk.error_code, 'INVALID_COMMAND_STATE');

  const auditRow = h.sqlite
    .prepare(`SELECT detail_text FROM audit_logs WHERE device_id = ? AND event_key = 'commandFailed' AND instr(detail_text, '(cmd_inv_rollback)') > 0`)
    .get(devId) as { detail_text: string } | undefined;
  assert.ok(auditRow);
  assert.equal(auditRow.detail_text.includes(secretMarker), false);
});

test('regression: stale pairing record (used_at IS NOT NULL, paired_device_id IS NULL) cannot authorize device insertion', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'stale.pair@gmail.com', 'Alice');

  const issueRes = await h.call('/api/devices/pairing-codes', {
    method: 'POST',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { deviceNameHint: 'Stale Pixel' },
  });
  const { pairingId, pairingCode } = (await issueRes.json()) as {
    pairingId: string;
    pairingCode: string;
  };

  // Pre-populate stale/inconsistent state: used_at set, paired_device_id NULL.
  const staleUsedAt = new Date(h.getNow() - 5000).toISOString();
  h.sqlite
    .prepare('UPDATE device_pairing_codes SET used_at = ?, paired_device_id = NULL WHERE id = ?')
    .run(staleUsedAt, pairingId);

  const pairRes = await h.call('/api/devices/pair', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.androidToken}` },
    json: { pairingCode, name: 'Ghost Device', model: 'Pixel 8', manufacturer: 'Google' },
  });
  assert.equal(pairRes.status, 400);
  const text = await pairRes.text();
  assert.equal(text.includes('deviceCredential'), false);
  assert.match(text, /INVALID_PAIRING_CODE/);

  // Verify ZERO devices, ZERO capabilities, ZERO devicePaired audits, and stale row untouched.
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM devices WHERE user_id = ?').get(alice.userId) as { c: number }).c,
    0
  );
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM device_capabilities').get() as { c: number }).c,
    0
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE user_id = ? AND event_key = 'devicePaired'`).get(alice.userId) as { c: number }).c,
    0
  );
  const row = h.sqlite
    .prepare('SELECT used_at, paired_device_id FROM device_pairing_codes WHERE id = ?')
    .get(pairingId) as { used_at: string; paired_device_id: string | null };
  assert.equal(row.used_at, staleUsedAt);
  assert.equal(row.paired_device_id, null);
});

test('regression: pairing failure after device insert (pairing update or capability insert zero rows) rolls back cleanly', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'pair.midfail@gmail.com', 'Alice');

  const issueRes = await h.call('/api/devices/pairing-codes', {
    method: 'POST',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { deviceNameHint: 'MidFail Pixel' },
  });
  const { pairingId, pairingCode } = (await issueRes.json()) as {
    pairingId: string;
    pairingCode: string;
  };

  // Case A: pairing code UPDATE returns zero rows after device INSERT.
  h.sqlite.exec(`
    CREATE TRIGGER block_pair_update BEFORE UPDATE ON device_pairing_codes
    BEGIN
      SELECT RAISE(IGNORE);
    END;
  `);

  const failA = await h.call('/api/devices/pair', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.androidToken}` },
    json: { pairingCode, name: 'MidFail Pixel', model: 'Pixel 8', manufacturer: 'Google' },
  });
  assert.equal(failA.status, 500);
  assert.equal((await failA.text()).includes('deviceCredential'), false);
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM devices WHERE user_id = ?').get(alice.userId) as { c: number }).c,
    0
  );
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM device_capabilities').get() as { c: number }).c,
    0
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE user_id = ? AND event_key = 'devicePaired'`).get(alice.userId) as { c: number }).c,
    0
  );
  const codeAfterA = h.sqlite
    .prepare('SELECT used_at, paired_device_id FROM device_pairing_codes WHERE id = ?')
    .get(pairingId) as { used_at: string | null; paired_device_id: string | null };
  assert.equal(codeAfterA.used_at, null);
  assert.equal(codeAfterA.paired_device_id, null);

  // Case B: single capability INSERT returns zero rows (7/8 caps inserted).
  h.sqlite.exec('DROP TRIGGER block_pair_update;');
  h.sqlite.exec(`
    CREATE TRIGGER block_one_cap BEFORE INSERT ON device_capabilities
    WHEN NEW.capability_key = 'camera'
    BEGIN
      SELECT RAISE(IGNORE);
    END;
  `);

  const failB = await h.call('/api/devices/pair', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.androidToken}` },
    json: { pairingCode, name: 'MidFail Pixel', model: 'Pixel 8', manufacturer: 'Google' },
  });
  assert.equal(failB.status, 500);
  assert.equal((await failB.text()).includes('deviceCredential'), false);
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM devices WHERE user_id = ?').get(alice.userId) as { c: number }).c,
    0
  );
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM device_capabilities').get() as { c: number }).c,
    0
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE user_id = ? AND event_key = 'devicePaired'`).get(alice.userId) as { c: number }).c,
    0
  );
  const codeAfterB = h.sqlite
    .prepare('SELECT used_at, paired_device_id FROM device_pairing_codes WHERE id = ?')
    .get(pairingId) as { used_at: string | null; paired_device_id: string | null };
  assert.equal(codeAfterB.used_at, null);
  assert.equal(codeAfterB.paired_device_id, null);

  // Retry succeeds cleanly once triggers are removed.
  h.sqlite.exec('DROP TRIGGER block_one_cap;');
  const ok = await h.call('/api/devices/pair', {
    method: 'POST',
    headers: { Authorization: `Bearer ${alice.androidToken}` },
    json: { pairingCode, name: 'MidFail Pixel', model: 'Pixel 8', manufacturer: 'Google' },
  });
  assert.equal(ok.status, 201);
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM devices WHERE user_id = ?').get(alice.userId) as { c: number }).c,
    1
  );
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM device_capabilities').get() as { c: number }).c,
    8
  );
});

test('regression: owner capability request/revoke, device consent, disconnect, and removal are fully atomic on zero-row failures', async () => {
  const h = createHarness();
  const alice = await registerAndroidUser(h, 'cap.atomic@gmail.com', 'Alice');
  const { paired } = await pairDeviceForUser(h, alice);
  const devId = paired.device.id;
  const devCred = paired.deviceCredential;

  // 1) Owner capability PATCH when command enqueue returns zero rows (no capability mutation allowed!).
  h.sqlite.exec(`
    CREATE TRIGGER block_cmd_insert BEFORE INSERT ON device_commands
    BEGIN
      SELECT RAISE(IGNORE);
    END;
  `);

  const patchNoCmd = await h.call(`/api/devices/${devId}/capabilities/location`, {
    method: 'PATCH',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { grant: true },
  });
  assert.equal(patchNoCmd.status, 500);
  const capAfterNoCmd = h.sqlite
    .prepare(`SELECT status, owner_consent_granted, pending_request_at FROM device_capabilities WHERE device_id = ? AND capability_key = 'location'`)
    .get(devId) as { status: string; owner_consent_granted: number; pending_request_at: string | null };
  assert.equal(capAfterNoCmd.pending_request_at, null);
  assert.equal(capAfterNoCmd.owner_consent_granted, 0);
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM device_commands WHERE device_id = ?').get(devId) as { c: number }).c,
    0
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key IN ('commandQueued', 'permissionRequested')`).get(devId) as { c: number }).c,
    0
  );
  h.sqlite.exec('DROP TRIGGER block_cmd_insert;');

  // 2) Owner capability PATCH when audit insert returns zero rows (rolls back command + cap update!).
  h.sqlite.exec(`
    CREATE TRIGGER block_all_audits BEFORE INSERT ON audit_logs
    BEGIN
      SELECT RAISE(IGNORE);
    END;
  `);

  const patchNoAudit = await h.call(`/api/devices/${devId}/capabilities/location`, {
    method: 'PATCH',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { grant: true },
  });
  assert.equal(patchNoAudit.status, 500);
  const capAfterNoAudit = h.sqlite
    .prepare(`SELECT pending_request_at FROM device_capabilities WHERE device_id = ? AND capability_key = 'location'`)
    .get(devId) as { pending_request_at: string | null };
  assert.equal(capAfterNoAudit.pending_request_at, null);
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM device_commands WHERE device_id = ?').get(devId) as { c: number }).c,
    0
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key IN ('commandQueued', 'permissionRequested')`).get(devId) as { c: number }).c,
    0
  );

  // 3) Device-side consent POST when audit insert returns zero rows (rolls back capability update!).
  const consentNoAudit = await h.call('/api/device/capabilities/location/consent', {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: { granted: true },
  });
  assert.equal(consentNoAudit.status, 500);
  assert.equal(
    (h.sqlite.prepare(`SELECT owner_consent_granted FROM device_capabilities WHERE device_id = ? AND capability_key = 'location'`).get(devId) as { owner_consent_granted: number }).owner_consent_granted,
    0
  );

  // 4) Owner disconnect POST when audit insert returns zero rows (rolls back command insert!).
  const discNoAudit = await h.call(`/api/devices/${devId}/connection`, {
    method: 'POST',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { status: 'offline' },
  });
  assert.equal(discNoAudit.status, 500);
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM device_commands WHERE device_id = ?').get(devId) as { c: number }).c,
    0
  );

  // 5) Device removal DELETE when audit insert returns zero rows (rolls back device revocation!).
  const delNoAudit = await h.call(`/api/devices/${devId}`, {
    method: 'DELETE',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
  });
  assert.equal(delNoAudit.status, 500);
  const devStillActive = h.sqlite
    .prepare('SELECT revoked_at, credential_hash FROM devices WHERE id = ?')
    .get(devId) as { revoked_at: string | null; credential_hash: string | null };
  assert.equal(devStillActive.revoked_at, null);
  assert.ok(devStillActive.credential_hash);

  // Drop trigger and verify retries succeed cleanly.
  h.sqlite.exec('DROP TRIGGER block_all_audits;');

  const okPatch = await h.call(`/api/devices/${devId}/capabilities/location`, {
    method: 'PATCH',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { grant: true },
  });
  assert.equal(okPatch.status, 200);
  assert.equal(
    (h.sqlite.prepare('SELECT COUNT(*) AS c FROM device_commands WHERE device_id = ?').get(devId) as { c: number }).c,
    1
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'commandQueued'`).get(devId) as { c: number }).c,
    1
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'permissionRequested'`).get(devId) as { c: number }).c,
    1
  );

  const okConsent = await h.call('/api/device/capabilities/location/consent', {
    method: 'POST',
    headers: { Authorization: `Device ${devCred}` },
    json: { granted: true },
  });
  assert.equal(okConsent.status, 200);
  assert.equal(
    (h.sqlite.prepare(`SELECT owner_consent_granted FROM device_capabilities WHERE device_id = ? AND capability_key = 'location'`).get(devId) as { owner_consent_granted: number }).owner_consent_granted,
    1
  );
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'permissionGranted'`).get(devId) as { c: number }).c,
    1
  );

  const okDisc = await h.call(`/api/devices/${devId}/connection`, {
    method: 'POST',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
    json: { status: 'offline' },
  });
  assert.equal(okDisc.status, 200);
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'disconnectRequested'`).get(devId) as { c: number }).c,
    1
  );

  const okDel = await h.call(`/api/devices/${devId}`, {
    method: 'DELETE',
    headers: { Origin: h.baseOrigin, Cookie: alice.cookieHeader, 'X-CSRF-Token': alice.csrfToken },
  });
  assert.equal(okDel.status, 200);
  assert.equal(
    (h.sqlite.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE device_id = ? AND event_key = 'deviceRemoved'`).get(devId) as { c: number }).c,
    1
  );
});


