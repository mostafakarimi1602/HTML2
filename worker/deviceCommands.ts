import type {
  DeviceCapabilityKey,
  DeviceCommand,
  DeviceCommandPayload,
  DeviceCommandResult,
  DeviceCommandStatus,
  DeviceCommandType,
} from '../src/types/index.ts';
import { writeAuditLog, type AuditCategory } from './auth.ts';
import { generateId } from './crypto.ts';
import type { Env } from './env.ts';

export type ModifiableCapabilityKey = Exclude<DeviceCapabilityKey, 'overview' | 'connectionSettings'>;

export const COMMAND_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const MAX_COMMANDS_PER_HEARTBEAT = 10;
export const MAX_DELIVERY_ATTEMPTS = 20;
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
    return { reason: 'owner_requested' };
  }
  return null;
}

export function mapCommandRow(row: DeviceCommandRow): DeviceCommand {
  const rawPayload = parseSafeObject(row.payload_json);
  const safePayload =
    buildSafePayload(row.command_type, rawPayload) ??
    (row.command_type === 'DISCONNECT'
      ? { reason: 'owner_requested' }
      : { capability: 'location' });

  const parsedResult = parseSafeObject(row.result_json) as DeviceCommandResult | null;

  return {
    id: row.id,
    deviceId: row.device_id,
    commandType: row.command_type,
    payload: safePayload,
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
 * Marks expired pending/delivered commands as `expired` and writes exactly one
 * audit log per transition using a conditional UPDATE.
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
    const res = await env.DB.prepare(
      `UPDATE device_commands
       SET status = 'expired', completed_at = ?, updated_at = ?
       WHERE id = ? AND device_id = ? AND user_id = ?
         AND status IN ('pending', 'delivered')
         AND expires_at <= ?`
    )
      .bind(nowIso, nowIso, row.id, scope.deviceId, scope.userId, nowIso)
      .run();

    if ((res.meta?.changes ?? 0) === 1) {
      expiredCount += 1;
      await writeAuditLog(
        env,
        scope.userId,
        commandAuditCategory(row.command_type),
        'warning',
        'commandExpired',
        `Command ${row.command_type} (${row.id}) expired without execution acknowledgement`,
        scope.deviceName,
        nowIso,
        scope.deviceId
      );
    }
  }

  return expiredCount;
}

/**
 * Enqueues a validated durable command for the target device.
 * If an identical active (pending/delivered, non-expired) command already exists,
 * returns it without creating a duplicate row or audit event.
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

  // De-duplicate active identical commands so repeated clicks or retries never flood the queue.
  const existing = await env.DB.prepare(
    `SELECT * FROM device_commands
     WHERE device_id = ? AND user_id = ?
       AND command_type = ? AND payload_json = ?
       AND status IN ('pending', 'delivered')
       AND expires_at > ?
     ORDER BY created_at DESC
     LIMIT 1`
  )
    .bind(input.deviceId, input.userId, input.commandType, payloadJson, input.nowIso)
    .first<DeviceCommandRow>();

  if (existing) {
    return mapCommandRow(existing);
  }

  const commandId = generateId('cmd');
  const expiresAt = new Date(input.nowMs + COMMAND_TTL_MS).toISOString();

  await env.DB.prepare(
    `INSERT INTO device_commands (
      id, device_id, user_id, command_type, payload_json, status,
      created_at, expires_at, delivered_at, acknowledged_at, completed_at,
      result_json, error_code, attempt_count, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, NULL, NULL, NULL, NULL, NULL, 0, ?)`
  )
    .bind(
      commandId,
      input.deviceId,
      input.userId,
      input.commandType,
      payloadJson,
      input.nowIso,
      expiresAt,
      input.nowIso
    )
    .run();

  await writeAuditLog(
    env,
    input.userId,
    commandAuditCategory(input.commandType),
    'info',
    'commandQueued',
    `Queued ${input.commandType} command (${commandId})`,
    input.actor,
    input.nowIso,
    input.deviceId
  );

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

/**
 * Atomically delivers up to MAX_COMMANDS_PER_HEARTBEAT active commands to the
 * authenticated device. Never marks commands succeeded and logs first delivery
 * exactly once even under concurrent heartbeats.
 */
export async function deliverPendingCommands(
  env: Env,
  device: { id: string; userId: string; name: string },
  nowIso: string
): Promise<HeartbeatCommandItem[]> {
  await expireStaleCommands(
    env,
    { deviceId: device.id, userId: device.userId, deviceName: device.name },
    nowIso
  );

  const candidates = await env.DB.prepare(
    `SELECT * FROM device_commands
     WHERE device_id = ? AND user_id = ?
       AND status IN ('pending', 'delivered')
       AND expires_at > ?
       AND attempt_count < ?
     ORDER BY created_at ASC, rowid ASC
     LIMIT ?`
  )
    .bind(device.id, device.userId, nowIso, MAX_DELIVERY_ATTEMPTS, MAX_COMMANDS_PER_HEARTBEAT)
    .all<DeviceCommandRow>();

  const delivered: HeartbeatCommandItem[] = [];

  for (const row of candidates.results || []) {
    // Step 1: Try atomic first-time transition pending -> delivered.
    const firstDelivery = await env.DB.prepare(
      `UPDATE device_commands
       SET status = 'delivered',
           delivered_at = ?,
           attempt_count = attempt_count + 1,
           updated_at = ?
       WHERE id = ? AND device_id = ? AND user_id = ?
         AND status = 'pending'
         AND expires_at > ?
         AND attempt_count < ?`
    )
      .bind(nowIso, nowIso, row.id, device.id, device.userId, nowIso, MAX_DELIVERY_ATTEMPTS)
      .run();

    let claimOk = false;
    if ((firstDelivery.meta?.changes ?? 0) === 1) {
      claimOk = true;
      await writeAuditLog(
        env,
        device.userId,
        commandAuditCategory(row.command_type),
        'info',
        'commandDelivered',
        `Delivered ${row.command_type} command (${row.id}) to device heartbeat`,
        device.name,
        nowIso,
        device.id
      );
    } else {
      // Step 2: Idempotent re-delivery for already-delivered, still-active commands.
      const redelivery = await env.DB.prepare(
        `UPDATE device_commands
         SET attempt_count = attempt_count + 1,
             updated_at = ?
         WHERE id = ? AND device_id = ? AND user_id = ?
           AND status = 'delivered'
           AND expires_at > ?
           AND attempt_count < ?`
      )
        .bind(nowIso, row.id, device.id, device.userId, nowIso, MAX_DELIVERY_ATTEMPTS)
        .run();

      claimOk = (redelivery.meta?.changes ?? 0) === 1;
    }

    if (!claimOk) continue;

    const mapped = mapCommandRow(row);
    delivered.push({
      id: mapped.id,
      commandType: mapped.commandType,
      payload: mapped.payload,
      createdAt: mapped.createdAt,
      expiresAt: mapped.expiresAt,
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
 * stored command type. Rejects unknown keys/values, mismatched commandType,
 * arbitrary error codes, or success claims that lack required confirmation flags.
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

    // Optional structured result on failure must still be a plain object if provided.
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
      osPermissionRevoked: r.osPermissionRevoked === true,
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
