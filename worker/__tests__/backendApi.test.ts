import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { sha256Hex } from '../crypto.ts';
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

function createHarness(options: { apply0005?: boolean } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of MIGRATIONS_0001_TO_0004) {
    sqlite.exec(readFileSync(resolve(process.cwd(), file), 'utf8'));
  }
  if (options.apply0005 !== false) {
    sqlite.exec(readFileSync(resolve(process.cwd(), MIGRATION_0005), 'utf8'));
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

  // Only salted SHA-256 hash stored, never plaintext pairing code.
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

  // Fresh heartbeat + web disconnect sets status offline.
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
  assert.equal(((await webDisconnect.json()) as { status: string }).status, 'offline');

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
