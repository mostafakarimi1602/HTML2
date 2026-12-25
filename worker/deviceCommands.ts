import type {
  DeviceCapabilityKey,
  DeviceCommand,
  DeviceCommandPayload,
  DeviceCommandResult,
  DeviceCommandStatus,
  DeviceCommandType,
} from '../src/types/index.ts';
import { type AuditCategory } from './auth.ts';
import { generateId } from './crypto.ts';
import type { D1Database, D1PreparedStatement, Env } from './env.ts';

export const BATCH_ASSERT_ABORT_MARKER = '__batch_assert_abort__';

const BATCH_ASSERT_ROLE_CHECK_RE =
  /(?:^|:\s*)CHECK constraint failed:\s*role IN \('owner',\s*'admin'\)(?:\s*:\s*SQLITE_[A-Z_]+|\s*)$/i;

/**
 * Builds a D1/SQLite transaction-abort assertion statement for env.DB.batch().
 * When failureConditionSql evaluates to FALSE, 0 rows are inserted (no-op).
 * When failureConditionSql evaluates to TRUE, it keeps registered_via valid
 * ('android') and intentionally violates only the users.role CHECK constraint
 * (role IN ('owner', 'admin')), even if PRAGMA foreign_keys is OFF and
 * independent of any triggers on audit_logs, devices, device_capabilities,
 * or device_commands, forcing SQLite / D1 to roll back every earlier statement
 * in the same batch transaction.
 */
export function buildBatchRollbackAssertion(
  db: D1Database,
  failureConditionSql: string,
  bindings: unknown[],
  nowIso: string
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO users (
         id, full_name, email, password_hash, role, organization_name,
         created_at, updated_at, registered_via
       )
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE (${failureConditionSql})`
    )
    .bind(
      BATCH_ASSERT_ABORT_MARKER,
      'batch_assert_abort',
      `${BATCH_ASSERT_ABORT_MARKER}@invalid.local`,
      BATCH_ASSERT_ABORT_MARKER,
      BATCH_ASSERT_ABORT_MARKER,
      'batch_assert_abort',
      nowIso,
      nowIso,
      'android',
      ...bindings
    );
}

/**
 * Matches only the intentional users.role CHECK constraint violation raised by
 * buildBatchRollbackAssertion (including Cloudflare D1 error prefixes/suffixes),
 * so unrelated CHECK constraint failures are never masked as assertion aborts.
 */
export function isBatchInvariantAbortError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return BATCH_ASSERT_ROLE_CHECK_RE.test(message);
}

export function isUniqueConstraintError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed/i.test(message);
}

export type ModifiableCapabilityKey = Exclude<DeviceCapabilityKey, 'overview' | 'connectionSettings'>;

export const COMMAND_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const COMMAND_REDELIVERY_COOLDOWN_MS = 30 * 1000; // 30 seconds between re-deliveries
export const MAX_COMMANDS_PER_HEARTBEAT = 10;
export const MAX_DELIVERY_ATTEMPTS = 25; // Covers the full 10-min TTL at 30s cooldown with margin
export const DEFAULT_COMMAND_LIST_LIMIT = 30;
export const MAX_COMMAND_LIST_LIMIT = 100;
export const MAX_COMMAND_LIST_OFFSET = 10_000;

export const VALID_COMMAND_TYPES = new Set<DeviceCommandType>([
  'REQUEST_CAPABILITY',
  'REVOKE_CAPABILITY',
  'DISCONNECT',
]);

export const VALID_COMMAND_STATUSES = new Set<DeviceCommandStatus>([
  'pending',
  'delivered',
  'succeeded',
  'failed',
  'expired',
]);

export const ALLOWED_COMMAND_ERROR_CODES = new Set<string>([
  'PERMISSION_DENIED',
  'USER_CANCELLED',
  'UNSUPPORTED_BY_OS',
  'OPERATION_NOT_ACTIVE',
  'CAPABILITY_UNAVAILABLE',
  'RESOURCE_BUSY',
  'SESSION_NOT_FOUND',
  'SECURITY_POLICY_BLOCKED',
  'INVALID_COMMAND_STATE',
  'TIMEOUT',
  'INTERNAL_CLIENT_ERROR',
]);

const ALLOWED_CAPABILITIES = new Set<string>([
  'screenMirroring',
  'location',
  'camera',
  'contacts',
  'sms',
  'gallery',
  'files',
  'appNotifications',
]);

export interface DeviceCommandRow {
  id: string;
  device_id: string;
  user_id: string;
  command_type: DeviceCommandType;
  payload_json: string;
  status: DeviceCommandStatus;
  created_at: string;
  expires_at: string;
  delivered_at: string | null;
  acknowledged_at: string | null;
  completed_at: string | null;
  result_json: string | null;
  error_code: string | null;
  attempt_count: number;
  updated_at: string;
}

export interface HeartbeatCommandItem {
  id: string;
  commandType: DeviceCommandType;
  payload: DeviceCommandPayload;
  createdAt: string;
  expiresAt: string;
}

export function isValidCommandStatus(value: string): value is DeviceCommandStatus {
  return VALID_COMMAND_STATUSES.has(value as DeviceCommandStatus);
}

export function isValidCommandType(value: string): value is DeviceCommandType {
  return VALID_COMMAND_TYPES.has(value as DeviceCommandType);
}

function commandAuditCategory(commandType: DeviceCommandType): AuditCategory {
  return commandType === 'DISCONNECT' ? 'connection' : 'permission';
}

function parseSafeObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function parseStrictNonNegativeInt(raw: string | null, fallback: number): number | null {
  if (raw === null || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const num = Number(raw);
  if (!Number.isSafeInteger(num)) return null;
  return num;
}

export function buildSafePayload(
  commandType: DeviceCommandType,
  rawPayload: unknown
): DeviceCommandPayload | null {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return null;
  }
  const obj = rawPayload as Record<string, unknown>;
  if (commandType === 'REQUEST_CAPABILITY' || commandType === 'REVOKE_CAPABILITY') {
    if (typeof obj.capability !== 'string' || !ALLOWED_CAPABILITIES.has(obj.capability)) {
      return null;
    }
    return { capability: obj.capability as ModifiableCapabilityKey };
  }
  if (commandType === 'DISCONNECT') {
    if (obj.reason !== 'owner_requested') {
      return null;
    }
    return { reason: 'owner_requested' };
  }
  return null;
}

/**
 * Strictly parses a stored payload_json string from device_commands.
 * Fails closed: returns null whenever JSON is malformed or violates the command schema.
 */
export function parseStoredCommandPayload(
  commandType: DeviceCommandType,
  rawPayloadJson: string
): DeviceCommandPayload | null {
  const obj = parseSafeObject(rawPayloadJson);
  if (!obj) return null;
  return buildSafePayload(commandType, obj);
}

export function mapCommandRow(row: DeviceCommandRow): DeviceCommand {
  const safePayload = parseStoredCommandPayload(row.command_type, row.payload_json);
  const parsedResult = parseSafeObject(row.result_json) as DeviceCommandResult | null;

  return {
    id: row.id,
    deviceId: row.device_id,
    commandType: row.command_type,
    payload: safePayload,
    ...(safePayload === null ? { payloadInvalid: true } : {}),
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    deliveredAt: row.delivered_at,
    acknowledgedAt: row.acknowledged_at,
    completedAt: row.completed_at,
    result: parsedResult,
    errorCode: row.error_code,
    attemptCount: row.attempt_count,
    updatedAt: row.updated_at,
  };
}

/**
 * Marks expired pending/delivered commands as `expired` and writes at most one
 * `commandExpired` audit log per command atomically inside env.DB.batch.
 */
export async function expireStaleCommands(
  env: Env,
  scope: { deviceId: string; userId: string; deviceName: string },
  nowIso: string
): Promise<number> {
  const stale = await env.DB.prepare(
    `SELECT id, command_type
     FROM device_commands
     WHERE device_id = ? AND user_id = ?
       AND status IN ('pending', 'delivered')
       AND expires_at <= ?
     ORDER BY expires_at ASC
     LIMIT 50`
  )
    .bind(scope.deviceId, scope.userId, nowIso)
    .all<{ id: string; command_type: DeviceCommandType }>();

  let expiredCount = 0;
  for (const row of stale.results || []) {
    const auditId = generateId('aud');
    const results = await env.DB.batch([
      env.DB.prepare(
        `UPDATE device_commands
         SET status = 'expired', completed_at = ?, updated_at = ?
         WHERE id = ? AND device_id = ? AND user_id = ?
           AND status IN ('pending', 'delivered')
           AND expires_at <= ?`
      ).bind(nowIso, nowIso, row.id, scope.deviceId, scope.userId, nowIso),
      env.DB.prepare(
        `INSERT INTO audit_logs (
           id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
         )
         SELECT ?, ?, ?, ?, 'warning', 'commandExpired', ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM device_commands
           WHERE id = ? AND device_id = ? AND user_id = ? AND status = 'expired'
         )
         AND NOT EXISTS (
           SELECT 1 FROM audit_logs
           WHERE user_id = ? AND device_id = ? AND event_key = 'commandExpired'
             AND instr(detail_text, '(' || ? || ')') > 0
         )`
      ).bind(
        auditId,
        scope.userId,
        scope.deviceId,
        commandAuditCategory(row.command_type),
        `Command ${row.command_type} (${row.id}) expired without execution acknowledgement`,
        scope.deviceName,
        nowIso,
        row.id,
        scope.deviceId,
        scope.userId,
        scope.userId,
        scope.deviceId,
        row.id
      ),
      buildBatchRollbackAssertion(
        env.DB,
        `EXISTS (
           SELECT 1 FROM device_commands
           WHERE id = ? AND device_id = ? AND user_id = ? AND status = 'expired'
         )
         AND NOT EXISTS (
           SELECT 1 FROM audit_logs
           WHERE user_id = ? AND device_id = ? AND event_key = 'commandExpired'
             AND instr(detail_text, '(' || ? || ')') > 0
         )`,
        [row.id, scope.deviceId, scope.userId, scope.userId, scope.deviceId, row.id],
        nowIso
      ),
    ]);

    if ((results[0]?.meta?.changes ?? 0) === 1) {
      expiredCount += 1;
    }
  }

  return expiredCount;
}

export async function findActiveCommand(
  env: Env,
  input: {
    userId: string;
    deviceId: string;
    commandType: DeviceCommandType;
    payloadJson: string;
    nowIso: string;
  }
): Promise<DeviceCommandRow | null> {
  return env.DB.prepare(
    `SELECT * FROM device_commands
     WHERE device_id = ? AND user_id = ?
       AND command_type = ? AND payload_json = ?
       AND status IN ('pending', 'delivered')
       AND expires_at > ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT 1`
  )
    .bind(input.deviceId, input.userId, input.commandType, input.payloadJson, input.nowIso)
    .first<DeviceCommandRow>();
}

/**
 * Builds the conditional INSERT statements for a durable command and its mandatory
 * `commandQueued` audit log so callers can compose them into a larger atomic
 * env.DB.batch() transaction alongside capability updates and owner audit events.
 */
export function buildCommandEnqueueStatements(
  env: Env,
  input: {
    commandId: string;
    auditId: string;
    userId: string;
    deviceId: string;
    commandType: DeviceCommandType;
    payloadJson: string;
    actor: string;
    nowIso: string;
    expiresAt: string;
  }
): [D1PreparedStatement, D1PreparedStatement] {
  return [
    env.DB.prepare(
      `INSERT INTO device_commands (
        id, device_id, user_id, command_type, payload_json, status,
        created_at, expires_at, delivered_at, acknowledged_at, completed_at,
        result_json, error_code, attempt_count, updated_at
      )
      SELECT ?, ?, ?, ?, ?, 'pending', ?, ?, NULL, NULL, NULL, NULL, NULL, 0, ?
      WHERE EXISTS (
        SELECT 1 FROM devices
        WHERE id = ? AND user_id = ? AND revoked_at IS NULL
      )
      AND NOT EXISTS (
        SELECT 1 FROM device_commands
        WHERE device_id = ? AND user_id = ?
          AND command_type = ? AND payload_json = ?
          AND status IN ('pending', 'delivered')
          AND expires_at > ?
      )`
    ).bind(
      input.commandId,
      input.deviceId,
      input.userId,
      input.commandType,
      input.payloadJson,
      input.nowIso,
      input.expiresAt,
      input.nowIso,
      input.deviceId,
      input.userId,
      input.deviceId,
      input.userId,
      input.commandType,
      input.payloadJson,
      input.nowIso
    ),
    env.DB.prepare(
      `INSERT INTO audit_logs (
        id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
      )
      SELECT ?, ?, ?, ?, 'info', 'commandQueued', ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM device_commands
        WHERE id = ? AND device_id = ? AND user_id = ?
      )`
    ).bind(
      input.auditId,
      input.userId,
      input.deviceId,
      commandAuditCategory(input.commandType),
      `Queued ${input.commandType} command (${input.commandId})`,
      input.actor,
      input.nowIso,
      input.commandId,
      input.deviceId,
      input.userId
    ),
  ];
}

/**
 * Enqueues a validated durable command for an active (non-revoked) device.
 * Uses conditional SQL inside env.DB.batch plus migration 0007's partial unique
 * index so concurrent requests never create duplicate active commands or duplicate
 * `commandQueued` audit logs.
 */
export async function enqueueDeviceCommand(
  env: Env,
  input: {
    userId: string;
    deviceId: string;
    deviceName: string;
    commandType: DeviceCommandType;
    payload: DeviceCommandPayload;
    actor: string;
    nowMs: number;
    nowIso: string;
  }
): Promise<DeviceCommand> {
  const safePayload = buildSafePayload(input.commandType, input.payload);
  if (!safePayload) {
    throw new Error('INVALID_COMMAND_PAYLOAD');
  }

  const payloadJson = JSON.stringify(safePayload);

  await expireStaleCommands(
    env,
    { deviceId: input.deviceId, userId: input.userId, deviceName: input.deviceName },
    input.nowIso
  );

  const findExistingActive = () =>
    findActiveCommand(env, {
      userId: input.userId,
      deviceId: input.deviceId,
      commandType: input.commandType,
      payloadJson,
      nowIso: input.nowIso,
    });

  const existing = await findExistingActive();
  if (existing) {
    return mapCommandRow(existing);
  }

  const commandId = generateId('cmd');
  const auditId = generateId('aud');
  const expiresAt = new Date(input.nowMs + COMMAND_TTL_MS).toISOString();

  try {
    const [cmdInsert, auditInsert] = buildCommandEnqueueStatements(env, {
      commandId,
      auditId,
      userId: input.userId,
      deviceId: input.deviceId,
      commandType: input.commandType,
      payloadJson,
      actor: input.actor,
      nowIso: input.nowIso,
      expiresAt,
    });

    const batchResults = await env.DB.batch([
      cmdInsert,
      auditInsert,
      buildBatchRollbackAssertion(
        env.DB,
        `EXISTS (
           SELECT 1 FROM device_commands
           WHERE id = ? AND device_id = ? AND user_id = ?
         )
         AND NOT EXISTS (
           SELECT 1 FROM audit_logs
           WHERE id = ? AND user_id = ? AND device_id = ? AND event_key = 'commandQueued'
         )`,
        [commandId, input.deviceId, input.userId, auditId, input.userId, input.deviceId],
        input.nowIso
      ),
    ]);

    if ((batchResults[0]?.meta?.changes ?? 0) === 1) {
      if ((batchResults[1]?.meta?.changes ?? 0) !== 1) {
        throw new Error('COMMAND_AUDIT_INSERT_FAILED');
      }
      const inserted = await env.DB.prepare(
        `SELECT * FROM device_commands WHERE id = ? AND device_id = ? AND user_id = ?`
      )
        .bind(commandId, input.deviceId, input.userId)
        .first<DeviceCommandRow>();
      if (!inserted) {
        throw new Error('COMMAND_INSERT_FAILED');
      }
      return mapCommandRow(inserted);
    }
  } catch (err) {
    if (!isUniqueConstraintError(err)) {
      throw err;
    }
  }

  // Concurrent enqueue inserted the identical active command first — return it cleanly.
  const raceExisting = await findExistingActive();
  if (raceExisting) {
    return mapCommandRow(raceExisting);
  }

  // If no active command exists, check whether the device was concurrently revoked.
  const activeDevice = await env.DB.prepare(
    `SELECT id FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
  )
    .bind(input.deviceId, input.userId)
    .first<{ id: string }>();
  if (!activeDevice) {
    throw new Error('DEVICE_NOT_FOUND');
  }

  throw new Error('COMMAND_INSERT_FAILED');
}

/**
 * Atomically delivers up to MAX_COMMANDS_PER_HEARTBEAT active commands to an
 * active (non-revoked) authenticated device using at-least-once semantics:
 * - First transition pending -> delivered logs `commandDelivered` once atomically.
 * - Re-delivery only triggers after COMMAND_REDELIVERY_COOLDOWN_MS so frequent
 *   heartbeats do not prematurely exhaust MAX_DELIVERY_ATTEMPTS.
 * - Corrupted stored payloads fail closed: never synthesized or delivered;
 *   marked `failed` with `INVALID_COMMAND_STATE` and a safe diagnostic audit log.
 */
export async function deliverPendingCommands(
  env: Env,
  device: { id: string; userId: string; name: string },
  nowIso: string,
  nowMs: number = Date.parse(nowIso)
): Promise<HeartbeatCommandItem[]> {
  await expireStaleCommands(
    env,
    { deviceId: device.id, userId: device.userId, deviceName: device.name },
    nowIso
  );

  const redeliveryCutoffIso = new Date(nowMs - COMMAND_REDELIVERY_COOLDOWN_MS).toISOString();

  const candidates = await env.DB.prepare(
    `SELECT * FROM device_commands
     WHERE device_id = ? AND user_id = ?
       AND status IN ('pending', 'delivered')
       AND expires_at > ?
       AND attempt_count < ?
       AND EXISTS (
         SELECT 1 FROM devices
         WHERE id = ? AND user_id = ? AND revoked_at IS NULL
       )
     ORDER BY created_at ASC, rowid ASC
     LIMIT ?`
  )
    .bind(
      device.id,
      device.userId,
      nowIso,
      MAX_DELIVERY_ATTEMPTS,
      device.id,
      device.userId,
      MAX_COMMANDS_PER_HEARTBEAT
    )
    .all<DeviceCommandRow>();

  const delivered: HeartbeatCommandItem[] = [];

  for (const row of candidates.results || []) {
    const safePayload = parseStoredCommandPayload(row.command_type, row.payload_json);
    if (!safePayload) {
      // Fail closed: block delivery and mark the corrupted command failed safely
      // without exposing raw stored payload data or secrets.
      const auditId = generateId('aud');
      await env.DB.batch([
        env.DB.prepare(
          `UPDATE device_commands
           SET status = 'failed',
               error_code = 'INVALID_COMMAND_STATE',
               completed_at = ?,
               updated_at = ?
           WHERE id = ? AND device_id = ? AND user_id = ?
             AND status IN ('pending', 'delivered')
             AND EXISTS (
               SELECT 1 FROM devices
               WHERE id = ? AND user_id = ? AND revoked_at IS NULL
             )`
        ).bind(nowIso, nowIso, row.id, device.id, device.userId, device.id, device.userId),
        env.DB.prepare(
          `INSERT INTO audit_logs (
             id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
           )
           SELECT ?, ?, ?, ?, 'warning', 'commandFailed', ?, ?, ?
           WHERE EXISTS (
             SELECT 1 FROM device_commands
             WHERE id = ? AND device_id = ? AND user_id = ?
               AND status = 'failed' AND error_code = 'INVALID_COMMAND_STATE'
           )
           AND NOT EXISTS (
             SELECT 1 FROM audit_logs
             WHERE user_id = ? AND device_id = ? AND event_key = 'commandFailed'
               AND instr(detail_text, '(' || ? || ')') > 0
           )`
        ).bind(
          auditId,
          device.userId,
          device.id,
          commandAuditCategory(row.command_type),
          `Command ${row.command_type} (${row.id}) blocked due to invalid stored payload`,
          device.name,
          nowIso,
          row.id,
          device.id,
          device.userId,
          device.userId,
          device.id,
          row.id
        ),
        buildBatchRollbackAssertion(
          env.DB,
          `EXISTS (
             SELECT 1 FROM device_commands
             WHERE id = ? AND device_id = ? AND user_id = ?
               AND status = 'failed' AND error_code = 'INVALID_COMMAND_STATE'
           )
           AND NOT EXISTS (
             SELECT 1 FROM audit_logs
             WHERE user_id = ? AND device_id = ? AND event_key = 'commandFailed'
               AND instr(detail_text, '(' || ? || ')') > 0
           )`,
          [row.id, device.id, device.userId, device.userId, device.id, row.id],
          nowIso
        ),
      ]);
      continue;
    }

    // Step 1: Atomic first-time transition pending -> delivered with single audit log.
    const auditId = generateId('aud');
    const firstResults = await env.DB.batch([
      env.DB.prepare(
        `UPDATE device_commands
         SET status = 'delivered',
             delivered_at = ?,
             attempt_count = attempt_count + 1,
             updated_at = ?
         WHERE id = ? AND device_id = ? AND user_id = ?
           AND status = 'pending'
           AND expires_at > ?
           AND attempt_count < ?
           AND EXISTS (
             SELECT 1 FROM devices
             WHERE id = ? AND user_id = ? AND revoked_at IS NULL
           )`
      ).bind(
        nowIso,
        nowIso,
        row.id,
        device.id,
        device.userId,
        nowIso,
        MAX_DELIVERY_ATTEMPTS,
        device.id,
        device.userId
      ),
      env.DB.prepare(
        `INSERT INTO audit_logs (
           id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
         )
         SELECT ?, ?, ?, ?, 'info', 'commandDelivered', ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM device_commands
           WHERE id = ? AND device_id = ? AND user_id = ?
             AND status = 'delivered' AND attempt_count = 1
         )
         AND EXISTS (
           SELECT 1 FROM devices
           WHERE id = ? AND user_id = ? AND revoked_at IS NULL
         )
         AND NOT EXISTS (
           SELECT 1 FROM audit_logs
           WHERE user_id = ? AND device_id = ? AND event_key = 'commandDelivered'
             AND instr(detail_text, '(' || ? || ')') > 0
         )`
      ).bind(
        auditId,
        device.userId,
        device.id,
        commandAuditCategory(row.command_type),
        `Delivered ${row.command_type} command (${row.id}) to device heartbeat`,
        device.name,
        nowIso,
        row.id,
        device.id,
        device.userId,
        device.id,
        device.userId,
        device.userId,
        device.id,
        row.id
      ),
      buildBatchRollbackAssertion(
        env.DB,
        `EXISTS (
           SELECT 1 FROM device_commands
           WHERE id = ? AND device_id = ? AND user_id = ?
             AND status = 'delivered' AND attempt_count = 1
         )
         AND NOT EXISTS (
           SELECT 1 FROM audit_logs
           WHERE user_id = ? AND device_id = ? AND event_key = 'commandDelivered'
             AND instr(detail_text, '(' || ? || ')') > 0
         )`,
        [row.id, device.id, device.userId, device.userId, device.id, row.id],
        nowIso
      ),
    ]);

    let claimOk = false;
    if ((firstResults[0]?.meta?.changes ?? 0) === 1 && (firstResults[1]?.meta?.changes ?? 0) === 1) {
      claimOk = true;
    } else {
      // Step 2: At-least-once re-delivery only after the cooldown window has elapsed,
      // preventing frequent heartbeats or concurrent ticks from exhausting retry budget.
      const redelivery = await env.DB.prepare(
        `UPDATE device_commands
         SET attempt_count = attempt_count + 1,
             updated_at = ?
         WHERE id = ? AND device_id = ? AND user_id = ?
           AND status = 'delivered'
           AND expires_at > ?
           AND attempt_count < ?
           AND updated_at <= ?
           AND EXISTS (
             SELECT 1 FROM devices
             WHERE id = ? AND user_id = ? AND revoked_at IS NULL
           )`
      )
        .bind(
          nowIso,
          row.id,
          device.id,
          device.userId,
          nowIso,
          MAX_DELIVERY_ATTEMPTS,
          redeliveryCutoffIso,
          device.id,
          device.userId
        )
        .run();

      claimOk = (redelivery.meta?.changes ?? 0) === 1;
    }

    if (!claimOk) continue;

    delivered.push({
      id: row.id,
      commandType: row.command_type,
      payload: safePayload,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    });
  }

  return delivered;
}

export type AckValidationResult =
  | {
      ok: true;
      status: 'succeeded' | 'failed';
      result: DeviceCommandResult | null;
      errorCode: string | null;
    }
  | {
      ok: false;
      code: string;
      message: string;
    };

/**
 * Strictly validates an Android command acknowledgement payload against the
 * stored command type. Preserves omitted optional boolean fields as undefined
 * instead of silently coercing them to false.
 */
export function validateAckPayload(
  commandType: DeviceCommandType,
  body: Record<string, unknown>
): AckValidationResult {
  if (body.commandType !== undefined && body.commandType !== commandType) {
    return {
      ok: false,
      code: 'COMMAND_TYPE_MISMATCH',
      message: 'Acknowledgement commandType does not match the target command.',
    };
  }

  if (body.status !== 'succeeded' && body.status !== 'failed') {
    return {
      ok: false,
      code: 'INVALID_ACK_STATUS',
      message: 'status must be either "succeeded" or "failed".',
    };
  }

  if (body.status === 'failed') {
    if (
      typeof body.errorCode !== 'string' ||
      !ALLOWED_COMMAND_ERROR_CODES.has(body.errorCode)
    ) {
      return {
        ok: false,
        code: 'INVALID_ERROR_CODE',
        message: 'A valid allowlisted errorCode is required when status is "failed".',
      };
    }

    if (body.result !== undefined && body.result !== null) {
      if (typeof body.result !== 'object' || Array.isArray(body.result)) {
        return {
          ok: false,
          code: 'INVALID_ACK_RESULT',
          message: 'result must be a JSON object when provided.',
        };
      }
    }

    return {
      ok: true,
      status: 'failed',
      result: null,
      errorCode: body.errorCode,
    };
  }

  // status === 'succeeded'
  if (body.errorCode !== undefined && body.errorCode !== null) {
    return {
      ok: false,
      code: 'INVALID_ERROR_CODE',
      message: 'errorCode must be omitted or null when status is "succeeded".',
    };
  }

  if (!body.result || typeof body.result !== 'object' || Array.isArray(body.result)) {
    return {
      ok: false,
      code: 'INVALID_ACK_RESULT',
      message: 'A structured result object matching the command type is required when status is "succeeded".',
    };
  }

  const r = body.result as Record<string, unknown>;

  if (commandType === 'REQUEST_CAPABILITY') {
    if (typeof r.appConsentGranted !== 'boolean' || typeof r.osPermissionGranted !== 'boolean') {
      return {
        ok: false,
        code: 'INVALID_ACK_RESULT',
        message: 'REQUEST_CAPABILITY result requires boolean appConsentGranted and osPermissionGranted.',
      };
    }
    if (r.sessionReady !== undefined && typeof r.sessionReady !== 'boolean') {
      return {
        ok: false,
        code: 'INVALID_ACK_RESULT',
        message: 'sessionReady must be a boolean when provided.',
      };
    }
    const sanitized: DeviceCommandResult = {
      appConsentGranted: r.appConsentGranted,
      osPermissionGranted: r.osPermissionGranted,
      ...(r.sessionReady !== undefined ? { sessionReady: r.sessionReady } : {}),
    };
    return { ok: true, status: 'succeeded', result: sanitized, errorCode: null };
  }

  if (commandType === 'REVOKE_CAPABILITY') {
    if (typeof r.operationStopped !== 'boolean') {
      return {
        ok: false,
        code: 'INVALID_ACK_RESULT',
        message: 'REVOKE_CAPABILITY result requires boolean operationStopped.',
      };
    }
    if (!r.operationStopped) {
      return {
        ok: false,
        code: 'INVALID_ACK_RESULT',
        message: 'REVOKE_CAPABILITY cannot be acknowledged as succeeded unless operationStopped is true.',
      };
    }
    if (r.osPermissionRevoked !== undefined && typeof r.osPermissionRevoked !== 'boolean') {
      return {
        ok: false,
        code: 'INVALID_ACK_RESULT',
        message: 'osPermissionRevoked must be a boolean when provided.',
      };
    }
    const sanitized: DeviceCommandResult = {
      operationStopped: true,
      ...(r.osPermissionRevoked !== undefined
        ? { osPermissionRevoked: r.osPermissionRevoked }
        : {}),
    };
    return { ok: true, status: 'succeeded', result: sanitized, errorCode: null };
  }

  if (commandType === 'DISCONNECT') {
    if (typeof r.sessionStopped !== 'boolean') {
      return {
        ok: false,
        code: 'INVALID_ACK_RESULT',
        message: 'DISCONNECT result requires boolean sessionStopped.',
      };
    }
    if (!r.sessionStopped) {
      return {
        ok: false,
        code: 'INVALID_ACK_RESULT',
        message: 'DISCONNECT cannot be acknowledged as succeeded unless sessionStopped is true.',
      };
    }
    if (r.resourcesReleased !== undefined && typeof r.resourcesReleased !== 'boolean') {
      return {
        ok: false,
        code: 'INVALID_ACK_RESULT',
        message: 'resourcesReleased must be a boolean when provided.',
      };
    }
    const sanitized: DeviceCommandResult = {
      sessionStopped: true,
      ...(r.resourcesReleased !== undefined ? { resourcesReleased: r.resourcesReleased } : {}),
    };
    return { ok: true, status: 'succeeded', result: sanitized, errorCode: null };
  }

  return {
    ok: false,
    code: 'INVALID_COMMAND_TYPE',
    message: 'Unsupported command type.',
  };
}
