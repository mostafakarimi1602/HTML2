import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import {
  buildBatchRollbackAssertion,
  isBatchInvariantAbortError,
} from '../deviceCommands.ts';
import type { D1Database, D1PreparedStatement, D1Result } from '../env.ts';

function readMigration(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

function createUsersTestDb(): { d1: D1Database; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of [
    'migrations/0001_create_users.sql',
    'migrations/0002_create_sessions.sql',
    'migrations/0003_create_auth_tokens.sql',
    'migrations/0004_nexacontrol_backend.sql',
  ]) {
    sqlite.exec(readMigration(file));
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

test('isBatchInvariantAbortError matches exact users.role CHECK constraint error', () => {
  assert.equal(
    isBatchInvariantAbortError(new Error("CHECK constraint failed: role IN ('owner','admin')")),
    true
  );
  assert.equal(
    isBatchInvariantAbortError(new Error("CHECK constraint failed: role IN ('owner', 'admin')")),
    true
  );
});

test('isBatchInvariantAbortError matches users.role CHECK constraint error with D1 prefixes and suffixes', () => {
  assert.equal(
    isBatchInvariantAbortError(
      new Error("D1_ERROR: CHECK constraint failed: role IN ('owner','admin'): SQLITE_CONSTRAINT")
    ),
    true
  );
  assert.equal(
    isBatchInvariantAbortError(
      new Error("D1_ERROR: CHECK constraint failed: role IN ('owner', 'admin'): SQLITE_CONSTRAINT")
    ),
    true
  );
  assert.equal(
    isBatchInvariantAbortError(
      new Error("D1_ERROR: CHECK constraint failed: role IN ('owner','admin')")
    ),
    true
  );
  assert.equal(
    isBatchInvariantAbortError(
      new Error("SQLITE_CONSTRAINT_CHECK: CHECK constraint failed: role IN ('owner', 'admin')")
    ),
    true
  );
  assert.equal(
    isBatchInvariantAbortError(
      "D1_ERROR: CHECK constraint failed: role IN ('owner', 'admin'): SQLITE_CONSTRAINT_CHECK"
    ),
    true
  );
});

test('isBatchInvariantAbortError rejects registered_via CHECK constraint error', () => {
  assert.equal(
    isBatchInvariantAbortError(new Error("CHECK constraint failed: registered_via IN ('android')")),
    false
  );
  assert.equal(
    isBatchInvariantAbortError(
      new Error("D1_ERROR: CHECK constraint failed: registered_via IN ('android'): SQLITE_CONSTRAINT")
    ),
    false
  );
});

test('isBatchInvariantAbortError rejects CHECK constraint errors on other fields or expressions', () => {
  assert.equal(
    isBatchInvariantAbortError(new Error("CHECK constraint failed: client IN ('android', 'web')")),
    false
  );
  assert.equal(
    isBatchInvariantAbortError(
      new Error("CHECK constraint failed: severity IN ('info', 'warning', 'critical')")
    ),
    false
  );
  assert.equal(
    isBatchInvariantAbortError(
      new Error("CHECK constraint failed: category IN ('pairing', 'connection', 'permission', 'security', 'account', 'billing')")
    ),
    false
  );
  assert.equal(
    isBatchInvariantAbortError(
      new Error("CHECK constraint failed: role IN ('owner', 'admin', 'superadmin')")
    ),
    false
  );
  assert.equal(
    isBatchInvariantAbortError(
      new Error("CHECK constraint failed: role IN ('owner', 'admin') AND registered_via IN ('android')")
    ),
    false
  );
});

test('isBatchInvariantAbortError rejects generic CHECK constraint messages', () => {
  assert.equal(isBatchInvariantAbortError(new Error('CHECK constraint failed')), false);
  assert.equal(isBatchInvariantAbortError(new Error('D1_ERROR: CHECK constraint failed: SQLITE_CONSTRAINT')), false);
  assert.equal(isBatchInvariantAbortError(new Error('CHECK constraint failed: ')), false);
});

test('isBatchInvariantAbortError rejects UNIQUE constraint errors', () => {
  assert.equal(
    isBatchInvariantAbortError(new Error('UNIQUE constraint failed: users.email')),
    false
  );
  assert.equal(
    isBatchInvariantAbortError(
      new Error('D1_ERROR: UNIQUE constraint failed: sessions.token_hash: SQLITE_CONSTRAINT')
    ),
    false
  );
});

test('isBatchInvariantAbortError rejects locked database and unrelated errors', () => {
  assert.equal(isBatchInvariantAbortError(new Error('SQLITE_BUSY: database is locked')), false);
  assert.equal(isBatchInvariantAbortError(new Error('database is locked')), false);
  assert.equal(isBatchInvariantAbortError(new Error('FOREIGN KEY constraint failed')), false);
  assert.equal(isBatchInvariantAbortError(new Error('NOT NULL constraint failed: users.email')), false);
  assert.equal(isBatchInvariantAbortError(new Error('Network timeout')), false);
  assert.equal(isBatchInvariantAbortError(null), false);
  assert.equal(isBatchInvariantAbortError(''), false);
});

test('buildBatchRollbackAssertion violates only users.role CHECK constraint and is matched by isBatchInvariantAbortError', async () => {
  const { d1, sqlite } = createUsersTestDb();

  // When failureConditionSql is FALSE, assertion is a no-op
  const noopResults = await d1.batch([
    buildBatchRollbackAssertion(d1, '1 = 0', [], '2026-12-25T09:00:00.000Z'),
  ]);
  assert.equal(noopResults[0]?.meta?.changes, 0);
  assert.equal((sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c, 0);

  // When failureConditionSql is TRUE, real SQLite rejects specifically users.role (not registered_via)
  let caught: unknown;
  try {
    await d1.batch([
      buildBatchRollbackAssertion(d1, '1 = 1', [], '2026-12-25T09:00:00.000Z'),
    ]);
  } catch (err) {
    caught = err;
  }

  assert.ok(caught instanceof Error);
  assert.equal(isBatchInvariantAbortError(caught), true);
  assert.ok(!caught.message.includes('registered_via'));
  assert.ok(caught.message.includes("role IN ('owner', 'admin')"));
  assert.equal((sqlite.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c, 0);
});
