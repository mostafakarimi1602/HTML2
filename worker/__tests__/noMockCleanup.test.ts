import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { APP_CONFIG } from '../../src/config/app.ts';
import { clearObsoleteLocalData } from '../../src/services/authService.ts';
import { deviceService } from '../../src/services/deviceService.ts';
import { billingService } from '../../src/services/billingService.ts';
import { en } from '../../src/translations/en.ts';
import { fa } from '../../src/translations/fa.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (/\.(ts|tsx|js|jsx|css|html)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function collectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      keys.push(...collectKeys(value as Record<string, unknown>, fullKey));
    } else {
      keys.push(fullKey);
    }
  }
  return keys.sort();
}

test('mockAdapters.ts is deleted and no forbidden demo artifacts remain in src/', () => {
  const mockPath = path.join(ROOT, 'src/services/mockAdapters.ts');
  assert.equal(fs.existsSync(mockPath), false, 'src/services/mockAdapters.ts must not exist');

  const forbidden = [
    'mockAdapters',
    'shouldUseMockAdapter',
    'VITE_USE_MOCK_ADAPTER',
    'useMockAdapter',
    'generatePairingCode',
    'registerSampleDevice',
    'SAMPLE_INVOICES',
    'createSeedDevices',
    'createSeedActivities',
    'createSeedSessions',
    'dev_pixel8_support',
    'NXC4-91PL',
    'demoBanner',
    'demoBadge',
    'demoData',
    'demoSignInButton',
    'addSampleDeviceBtn',
    'reconnectDemoBtn',
  ];

  const srcFiles = walkFiles(path.join(ROOT, 'src'));
  const hits: string[] = [];

  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT, file);
    for (const token of forbidden) {
      if (content.includes(token)) {
        hits.push(`${rel}: contains "${token}"`);
      }
    }
  }

  assert.deepEqual(hits, []);
});

test('deviceService never returns mock data when backend returns 404, 500, or network error', async () => {
  const originalFetch = globalThis.fetch;
  try {
    // 404 Not Found
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });

    const list404 = await deviceService.listDevices();
    assert.equal(list404.ok, false);
    assert.equal(list404.source, 'api');
    assert.equal(list404.data, undefined);

    const detail404 = await deviceService.getDevice('dev_pixel8_support');
    assert.equal(detail404.ok, false);
    assert.equal(detail404.source, 'api');
    assert.equal(detail404.data, undefined);

    const act404 = await deviceService.listActivities();
    assert.equal(act404.ok, false);
    assert.equal(act404.source, 'api');
    assert.equal(act404.data, undefined);

    // 500 Server Error
    globalThis.fetch = async () =>
      new Response('Internal Error', { status: 500, headers: { 'content-type': 'text/plain' } });

    const list500 = await deviceService.listDevices();
    assert.equal(list500.ok, false);
    assert.equal(list500.source, 'api');
    assert.equal(list500.error?.code, 'API_UNAVAILABLE');

    // Network Error
    globalThis.fetch = async () => {
      throw new TypeError('Failed to fetch');
    };

    const listNet = await deviceService.listDevices();
    assert.equal(listNet.ok, false);
    assert.equal(listNet.source, 'api');
    assert.equal(listNet.error?.code, 'NETWORK_ERROR');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('billingService never fabricates subscriptions, invoices, or successful payments', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });

    const sub = await billingService.getSubscription();
    assert.equal(sub.ok, false);
    assert.equal(sub.source, 'api');
    assert.equal(sub.data, undefined);

    const inv = await billingService.getInvoices();
    assert.equal(inv.ok, false);
    assert.equal(inv.source, 'api');
    assert.equal(inv.data, undefined);

    const upgrade = await billingService.changePlan('pro', 'monthly');
    assert.equal(upgrade.ok, false);
    assert.equal(upgrade.source, 'api');
    assert.equal(upgrade.error?.code, 'BILLING_UNAVAILABLE');
    assert.equal(upgrade.data, undefined);

    // Reference plans remain available for informational comparison
    const plans = billingService.getPlans();
    assert.equal(plans.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('clearObsoleteLocalData removes legacy demo keys while preserving theme, language, and preferences', () => {
  const createMockStorage = (initial: Record<string, string>) => {
    const map = new Map(Object.entries(initial));
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
      keys: () => Array.from(map.keys()),
    };
  };

  const origLocal = (globalThis as { localStorage?: unknown }).localStorage;
  const origSession = (globalThis as { sessionStorage?: unknown }).sessionStorage;

  const mockLocal = createMockStorage({
    [APP_CONFIG.storageKeys.theme]: 'dark',
    [APP_CONFIG.storageKeys.language]: 'fa',
    [APP_CONFIG.storageKeys.preferences]: '{"sidebar":true}',
    nexacontrol_demo_devices: '[]',
    nexacontrol_demo_activities: '[]',
    nexacontrol_demo_sessions: '[]',
    nexacontrol_demo_subscription: '{}',
    nexacontrol_session_meta: '{"token":"old"}',
  });
  const mockSession = createMockStorage({
    nexacontrol_session_meta: '{"token":"old"}',
    nexacontrol_demo_devices: '[]',
  });

  (globalThis as { localStorage?: unknown }).localStorage = mockLocal;
  (globalThis as { sessionStorage?: unknown }).sessionStorage = mockSession;

  try {
    clearObsoleteLocalData();
    assert.equal(mockLocal.getItem(APP_CONFIG.storageKeys.theme), 'dark');
    assert.equal(mockLocal.getItem(APP_CONFIG.storageKeys.language), 'fa');
    assert.equal(mockLocal.getItem(APP_CONFIG.storageKeys.preferences), '{"sidebar":true}');
    for (const key of APP_CONFIG.obsoleteStorageKeys) {
      assert.equal(mockLocal.getItem(key), null, `localStorage should remove ${key}`);
      assert.equal(mockSession.getItem(key), null, `sessionStorage should remove ${key}`);
    }
  } finally {
    (globalThis as { localStorage?: unknown }).localStorage = origLocal;
    (globalThis as { sessionStorage?: unknown }).sessionStorage = origSession;
  }
});

test('English and Persian translation schemas have identical keys', () => {
  assert.deepEqual(
    collectKeys(fa as unknown as Record<string, unknown>),
    collectKeys(en as unknown as Record<string, unknown>)
  );
});

test('wrangler.jsonc preserves existing worker name and confirmed D1 database ID', () => {
  const wrangler = fs.readFileSync(path.join(ROOT, 'wrangler.jsonc'), 'utf8');
  assert.match(wrangler, /nexacontrol-web/);
  assert.match(wrangler, /ca9d6d7e-e463-465d-8a50-be56c2ef1fd3/);
  assert.doesNotMatch(wrangler, /fa4edb1b-86a7-476a-91d2-f90a7d5cc57c/);
});
