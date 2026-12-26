import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { authService } from '../../src/services/authService.ts';
import { deviceService } from '../../src/services/deviceService.ts';
import {
  classifyPairingError,
  createPairingSubmissionGuard,
  formatCountdown,
  getRemainingValiditySeconds,
  normalizePairingHints,
  PAIRING_HINT_MAX_LENGTH,
  validatePairingCodeResponse,
} from '../../src/utils/pairingCode.ts';
import { createAuthHandler } from '../auth.ts';
import { createDevicesHandler } from '../devices.ts';
import type { D1Database, D1PreparedStatement, D1Result, Env } from '../env.ts';

const ORIGIN = 'https://console.nexacontrol.example';

function createTestD1(): { d1: D1Database; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of [
    'migrations/0001_create_users.sql',
    'migrations/0002_create_sessions.sql',
    'migrations/0003_create_auth_tokens.sql',
    'migrations/0004_nexacontrol_backend.sql',
    'migrations/0005_device_management.sql',
    'migrations/0006_device_commands.sql',
    'migrations/0007_command_dedupe_and_recovery.sql',
  ]) {
    sqlite.exec(fs.readFileSync(resolve(process.cwd(), file), 'utf8'));
  }

  const makeStmt = (query: string, params: unknown[] = []): D1PreparedStatement => ({
    bind(...values: unknown[]) {
      return makeStmt(query, values);
    },
    async first<T = Record<string, unknown>>(): Promise<T | null> {
      const row = sqlite
        .prepare(query)
        .get(...(params as Array<string | number | null | Uint8Array>));
      return (row ?? null) as T | null;
    },
    async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      const rows = sqlite
        .prepare(query)
        .all(...(params as Array<string | number | null | Uint8Array>)) as T[];
      return { results: rows, success: true, meta: {} };
    },
    async run(): Promise<D1Result> {
      const info = sqlite
        .prepare(query)
        .run(...(params as Array<string | number | null | Uint8Array>));
      return {
        results: [],
        success: true,
        meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
      };
    },
  });

  const d1: D1Database = {
    prepare(query: string) {
      return makeStmt(query);
    },
    async batch<T = Record<string, unknown>>(
      statements: D1PreparedStatement[]
    ): Promise<D1Result<T>[]> {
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

function createMockStorage() {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
      clear: () => {
        map.clear();
      },
    },
  };
}

function createBackendBridge(initialNowMs: number) {
  const { d1, sqlite } = createTestD1();
  const env: Env = {
    DB: d1,
    ALLOWED_ORIGINS: ORIGIN,
    APP_BASE_URL: ORIGIN,
    ENVIRONMENT: 'test',
  };
  let nowMs = initialNowMs;
  const authHandler = createAuthHandler({ now: () => nowMs });
  const deviceHandler = createDevicesHandler({ now: () => nowMs });

  const dispatch = async (req: Request): Promise<Response> => {
    const pathname = new URL(req.url).pathname;
    if (pathname.startsWith('/api/devices') || pathname.startsWith('/api/device/')) {
      const res = await deviceHandler(req, env);
      if (res) return res;
    }
    return authHandler(req, env);
  };

  return {
    sqlite,
    env,
    dispatch,
    setNow(ms: number) {
      nowMs = ms;
    },
  };
}

test('normalizePairingHints trims inputs, omits empties, and enforces 80-character maximum', () => {
  assert.deepEqual(normalizePairingHints(undefined), { ok: true, body: {} });
  assert.deepEqual(normalizePairingHints({ deviceNameHint: '   ', ownerLabelHint: '' }), {
    ok: true,
    body: {},
  });
  assert.deepEqual(
    normalizePairingHints({ deviceNameHint: '  Pixel 8 Support  ', ownerLabelHint: '  Ops  ' }),
    {
      ok: true,
      body: { deviceNameHint: 'Pixel 8 Support', ownerLabelHint: 'Ops' },
    }
  );

  const exact80 = 'A'.repeat(PAIRING_HINT_MAX_LENGTH);
  assert.deepEqual(normalizePairingHints({ deviceNameHint: exact80 }), {
    ok: true,
    body: { deviceNameHint: exact80 },
  });

  const tooLong = 'A'.repeat(PAIRING_HINT_MAX_LENGTH + 1);
  const resDevice = normalizePairingHints({ deviceNameHint: tooLong });
  assert.equal(resDevice.ok, false);
  if (!resDevice.ok) assert.equal(resDevice.code, 'VALIDATION_ERROR');

  const resOwner = normalizePairingHints({ ownerLabelHint: tooLong });
  assert.equal(resOwner.ok, false);
  if (!resOwner.ok) assert.equal(resOwner.code, 'VALIDATION_ERROR');
});

test('validatePairingCodeResponse strictly validates the 201 backend contract', () => {
  const valid = validatePairingCodeResponse({
    pairingId: 'pair_123',
    pairingCode: 'ABCD-EFGH-JKLM',
    expiresAt: '2026-12-25T14:00:00.000Z',
    ttlSeconds: 600,
  });
  assert.deepEqual(valid, {
    pairingId: 'pair_123',
    pairingCode: 'ABCD-EFGH-JKLM',
    expiresAt: '2026-12-25T14:00:00.000Z',
    ttlSeconds: 600,
  });

  assert.equal(validatePairingCodeResponse(null), null);
  assert.equal(validatePairingCodeResponse([]), null);
  assert.equal(validatePairingCodeResponse({ pairingId: '', pairingCode: 'X', expiresAt: '2026-12-25T14:00:00.000Z', ttlSeconds: 600 }), null);
  assert.equal(validatePairingCodeResponse({ pairingId: 'pair_1', pairingCode: '   ', expiresAt: '2026-12-25T14:00:00.000Z', ttlSeconds: 600 }), null);
  assert.equal(validatePairingCodeResponse({ pairingId: 'pair_1', pairingCode: 'ABCD', expiresAt: 'not-a-date', ttlSeconds: 600 }), null);
  assert.equal(validatePairingCodeResponse({ pairingId: 'pair_1', pairingCode: 'ABCD', expiresAt: '2026-12-25T14:00:00.000Z', ttlSeconds: 0 }), null);
  assert.equal(validatePairingCodeResponse({ pairingId: 'pair_1', pairingCode: 'ABCD', expiresAt: '2026-12-25T14:00:00.000Z', ttlSeconds: -10 }), null);
});

test('classifyPairingError maps every required error category explicitly', () => {
  assert.equal(classifyPairingError('UNAUTHORIZED'), 'unauthorized');
  assert.equal(classifyPairingError('HTTP_401'), 'unauthorized');
  assert.equal(classifyPairingError('CSRF_TOKEN_INVALID'), 'csrf');
  assert.equal(classifyPairingError('CSRF_ORIGIN_REJECTED'), 'csrf');
  assert.equal(classifyPairingError('RATE_LIMITED'), 'rateLimited');
  assert.equal(classifyPairingError('HTTP_429'), 'rateLimited');
  assert.equal(classifyPairingError('VALIDATION_ERROR'), 'validation');
  assert.equal(classifyPairingError('INVALID_JSON'), 'validation');
  assert.equal(classifyPairingError('HTTP_400'), 'validation');
  assert.equal(classifyPairingError('NETWORK_ERROR'), 'network');
  assert.equal(classifyPairingError('API_UNAVAILABLE'), 'unavailable');
  assert.equal(classifyPairingError('HTTP_503'), 'unavailable');
  assert.equal(classifyPairingError('PAIRING_CODE_ISSUE_FAILED'), 'unexpected');
  assert.equal(classifyPairingError('INVALID_PAIRING_RESPONSE'), 'unexpected');
  assert.equal(classifyPairingError(undefined), 'unexpected');
});

test('remaining validity countdown handles active, near-expiry, expired, and invalid timestamps', () => {
  const start = Date.parse('2026-12-25T14:00:00.000Z');
  const expiresAt = new Date(start + 600 * 1000).toISOString();

  assert.equal(getRemainingValiditySeconds(expiresAt, start), 600);
  assert.equal(formatCountdown(600), '10:00');
  assert.equal(getRemainingValiditySeconds(expiresAt, start + 1500), 599);
  assert.equal(formatCountdown(599), '09:59');
  assert.equal(getRemainingValiditySeconds(expiresAt, start + 600 * 1000), 0);
  assert.equal(getRemainingValiditySeconds(expiresAt, start + 650 * 1000), 0);
  assert.equal(formatCountdown(0), '00:00');
  assert.equal(getRemainingValiditySeconds('invalid-date', start), 0);
});

test('submission guard blocks duplicate concurrent requests and discards late responses after close/reset', async () => {
  const guard = createPairingSubmissionGuard();
  let calls = 0;
  let resolveFirst!: (val: string) => void;

  const firstPromise = guard.run(
    () =>
      new Promise<string>((resolve) => {
        calls += 1;
        resolveFirst = resolve;
      })
  );

  // Second concurrent submission must be ignored without invoking task
  const dupResult = await guard.run(async () => {
    calls += 1;
    return 'SECOND';
  });
  assert.equal(dupResult.ignored, true);
  assert.equal(calls, 1);
  assert.equal(guard.isInFlight(), true);

  resolveFirst('FIRST');
  const firstResult = await firstPromise;
  assert.deepEqual(firstResult, { ignored: false, value: 'FIRST' });
  assert.equal(guard.isInFlight(), false);

  // Simulate modal close while request is in flight -> late response must be discarded
  let resolveLate!: (val: string) => void;
  const latePromise = guard.run(
    () =>
      new Promise<string>((resolve) => {
        resolveLate = resolve;
      })
  );
  guard.reset();
  assert.equal(guard.isInFlight(), false);
  resolveLate('LATE_SECRET_CODE');
  const lateResult = await latePromise;
  assert.equal(lateResult.ignored, true);
  assert.equal(lateResult.value, undefined);

  // After reset, manual new submission works normally
  const retry = await guard.run(async () => 'RETRY_OK');
  assert.deepEqual(retry, { ignored: false, value: 'RETRY_OK' });
});

test('deviceService.createPairingCode enforces real cookie + CSRF Worker contract without storing or logging raw code', async () => {
  const startMs = Date.parse('2026-12-25T14:00:00.000Z');
  const backend = createBackendBridge(startMs);

  // Register Android owner first via real auth handler
  const regRes = await backend.dispatch(
    new Request(`${ORIGIN}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.50' },
      body: JSON.stringify({
        fullName: 'Owner Test',
        email: 'owner.pairing@gmail.com',
        password: 'StrongPassword123',
        client: 'android',
      }),
    })
  );
  assert.equal(regRes.status, 201);

  const originalFetch = globalThis.fetch;
  const origLocal = (globalThis as { localStorage?: unknown }).localStorage;
  const origSession = (globalThis as { sessionStorage?: unknown }).sessionStorage;
  const origConsoleLog = console.log;
  const origConsoleInfo = console.info;
  const origConsoleWarn = console.warn;
  const origConsoleError = console.error;

  const mockLocal = createMockStorage();
  const mockSession = createMockStorage();
  const consoleOutput: string[] = [];
  let cookieJar = '';
  const captured: {
    headers: Headers | null;
    body: string | null;
    credentials: RequestCredentials | undefined;
  } = {
    headers: null,
    body: null,
    credentials: undefined,
  };

  (globalThis as { localStorage?: unknown }).localStorage = mockLocal.storage;
  (globalThis as { sessionStorage?: unknown }).sessionStorage = mockSession.storage;
  const capture = (...args: unknown[]) => {
    consoleOutput.push(args.map((a) => String(a)).join(' '));
  };
  console.log = capture;
  console.info = capture;
  console.warn = capture;
  console.error = capture;

  globalThis.fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const fullUrl = urlStr.startsWith('http') ? urlStr : `${ORIGIN}${urlStr}`;
    const headers = new Headers(init?.headers);
    headers.set('Origin', ORIGIN);
    headers.set('CF-Connecting-IP', '203.0.113.51');
    if (cookieJar && init?.credentials === 'include') {
      headers.set('Cookie', cookieJar);
    }
    captured.headers = new Headers(headers);
    captured.body = typeof init?.body === 'string' ? init.body : null;
    captured.credentials = init?.credentials;

    const res = await backend.dispatch(
      new Request(fullUrl, {
        method: init?.method || 'GET',
        headers,
        body: init?.body,
      })
    );
    const setCookie = res.headers.get('Set-Cookie');
    if (setCookie) {
      cookieJar = setCookie.split(';')[0];
    }
    return res;
  };

  try {
    // 1. Unauthenticated request returns UNAUTHORIZED
    const unauth = await deviceService.createPairingCode();
    assert.equal(unauth.ok, false);
    assert.equal(unauth.error?.code, 'UNAUTHORIZED');
    assert.equal(captured.headers?.get('X-CSRF-Token'), null);

    // 2. Web cookie login populates in-memory CSRF token
    const login = await authService.login('owner.pairing@gmail.com', 'StrongPassword123');
    assert.equal(login.ok, true);
    assert.ok(authService.getCsrfToken());
    assert.ok(cookieJar.includes('='));

    // 3. Successful issuance sends exact X-CSRF-Token + credentials: include + trimmed hints
    const issued = await deviceService.createPairingCode({
      deviceNameHint: '  Pixel 9 Support  ',
      ownerLabelHint: '   ',
    });
    assert.equal(issued.ok, true);
    assert.ok(issued.data);
    assert.equal(captured.credentials, 'include');
    assert.equal(captured.headers?.get('X-CSRF-Token'), authService.getCsrfToken());
    assert.equal(captured.body, JSON.stringify({ deviceNameHint: 'Pixel 9 Support' }));
    assert.equal(issued.data.ttlSeconds, 600);
    assert.ok(issued.data.pairingId.length > 0);
    assert.ok(issued.data.pairingCode.length > 0);

    const rawCode = issued.data.pairingCode;

    // 4. Raw pairing code is never stored in DB (only hash) and no device is marked paired
    const pairingRowsDump = JSON.stringify(
      backend.sqlite.prepare('SELECT * FROM device_pairing_codes').all()
    );
    assert.ok(!pairingRowsDump.includes(rawCode));
    assert.equal(
      (backend.sqlite.prepare('SELECT COUNT(*) AS c FROM devices').get() as { c: number }).c,
      0
    );

    // 5. Raw pairing code is never persisted in storage or logged to console
    assert.equal(mockLocal.map.size, 0);
    assert.equal(mockSession.map.size, 0);
    assert.ok(!consoleOutput.join('\n').includes(rawCode));

    // 6. Client validation rejects >80-char hint without calling fetch
    let fetchCalledOnInvalid = false;
    const realBridgeFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      fetchCalledOnInvalid = true;
      return realBridgeFetch(input, init);
    };
    const tooLongRes = await deviceService.createPairingCode({
      deviceNameHint: 'X'.repeat(81),
    });
    assert.equal(tooLongRes.ok, false);
    assert.equal(tooLongRes.error?.code, 'VALIDATION_ERROR');
    assert.equal(fetchCalledOnInvalid, false);
    globalThis.fetch = realBridgeFetch;

    // 7. Missing/invalid CSRF token is rejected by real Worker with CSRF_TOKEN_INVALID
    const badCsrfRes = await backend.dispatch(
      new Request(`${ORIGIN}/api/devices/pairing-codes`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: ORIGIN,
          Cookie: cookieJar,
          'X-CSRF-Token': 'wrong-token',
        },
        body: '{}',
      })
    );
    assert.equal(badCsrfRes.status, 403);
    assert.equal(((await badCsrfRes.json()) as { error: { code: string } }).error.code, 'CSRF_TOKEN_INVALID');

    // 8. Rate limit (429 RATE_LIMITED) after 15 codes in the same window
    let lastCode: string | undefined;
    for (let i = 0; i < 16; i += 1) {
      const r = await deviceService.createPairingCode({});
      if (!r.ok) {
        lastCode = r.error?.code;
        break;
      }
    }
    assert.equal(lastCode, 'RATE_LIMITED');

    // 9. Logout clears in-memory CSRF token
    await authService.logout();
    assert.equal(authService.getCsrfToken(), null);
  } finally {
    globalThis.fetch = originalFetch;
    (globalThis as { localStorage?: unknown }).localStorage = origLocal;
    (globalThis as { sessionStorage?: unknown }).sessionStorage = origSession;
    console.log = origConsoleLog;
    console.info = origConsoleInfo;
    console.warn = origConsoleWarn;
    console.error = origConsoleError;
  }
});

test('deviceService.createPairingCode handles malformed 201 payloads, 400/500 responses, and network failures', async () => {
  const originalFetch = globalThis.fetch;
  try {
    // Malformed 201 JSON shape
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ pairingId: 'pair_x', ttlSeconds: 600 }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    const malformed = await deviceService.createPairingCode({});
    assert.equal(malformed.ok, false);
    assert.equal(malformed.error?.code, 'INVALID_PAIRING_RESPONSE');

    // 400 validation error
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: { code: 'INVALID_JSON', message: 'Invalid JSON' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      });
    const badJson = await deviceService.createPairingCode({});
    assert.equal(badJson.ok, false);
    assert.equal(classifyPairingError(badJson.error?.code), 'validation');

    // 500 server error
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ error: { code: 'PAIRING_CODE_ISSUE_FAILED', message: 'Failed' } }),
        { status: 500, headers: { 'content-type': 'application/json' } }
      );
    const serverErr = await deviceService.createPairingCode({});
    assert.equal(serverErr.ok, false);
    assert.equal(classifyPairingError(serverErr.error?.code), 'unexpected');

    // Network failure
    globalThis.fetch = async () => {
      throw new TypeError('Network down');
    };
    const netErr = await deviceService.createPairingCode({});
    assert.equal(netErr.ok, false);
    assert.equal(classifyPairingError(netErr.error?.code), 'network');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('pairing frontend modules never persist, log, or auto-issue pairing codes', () => {
  for (const rel of [
    'src/utils/pairingCode.ts',
    'src/components/devices/PairingCodeModal.tsx',
    'src/pages/dashboard/DevicesPage.tsx',
    'src/services/deviceService.ts',
  ]) {
    const content = fs.readFileSync(resolve(process.cwd(), rel), 'utf8');
    assert.doesNotMatch(content, /localStorage|sessionStorage|document\.cookie/);
    assert.doesNotMatch(content, /console\.(log|info|warn|error|debug)/);
  }
});
