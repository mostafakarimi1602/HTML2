import type {
  CapabilityState,
  CapabilityStatus,
  DeviceCapabilityKey,
  DeviceOnlineStatus,
  ManagedDevice,
} from '../src/types/index.ts';
import { authenticateRequest, requireCsrf } from './auth.ts';
import { generateId, generateOpaqueToken, sha256Hex } from './crypto.ts';
import type { Env } from './env.ts';
import {
  errorResponse,
  getClientIp,
  handleOptions,
  jsonResponse,
  readJsonBody,
} from './http.ts';
import {
  COMMAND_TTL_MS,
  DEFAULT_COMMAND_LIST_LIMIT,
  MAX_COMMAND_LIST_LIMIT,
  MAX_COMMAND_LIST_OFFSET,
  buildBatchRollbackAssertion,
  buildCommandEnqueueStatements,
  deliverPendingCommands,
  expireStaleCommands,
  findActiveCommand,
  isBatchInvariantAbortError,
  isUniqueConstraintError,
  isValidCommandStatus,
  mapCommandRow,
  parseStoredCommandPayload,
  parseStrictNonNegativeInt,
  validateAckPayload,
  type DeviceCommandRow,
} from './deviceCommands.ts';
import { checkRateLimit } from './rateLimit.ts';

export type ModifiableCapability = Exclude<DeviceCapabilityKey, 'overview' | 'connectionSettings'>;

export const HEARTBEAT_ONLINE_WINDOW_MS = 2 * 60 * 1000; // 2 minutes
export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_BLOCK_MS = 15 * 60 * 1000;
const ID_REGEX = /^[A-Za-z0-9_-]{4,128}$/;
const DEVICE_CREDENTIAL_REGEX = /^[A-Za-z0-9_-]{32,256}$/;
const PAIRING_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // 32 chars (unbiased 5-bit indexing)
const PAIRING_CODE_LENGTH = 12;

interface CapabilitySpec {
  permissionName: string;
  requiresLiveSession: boolean;
  awaitNoteKey: string;
  readyNoteKey: string;
  unavailableNoteKey: string;
}

export const CAPABILITY_SPECS: Record<ModifiableCapability, CapabilitySpec> = {
  screenMirroring: {
    permissionName: 'MediaProjection',
    requiresLiveSession: true,
    awaitNoteKey: 'screen_awaiting',
    readyNoteKey: 'screen_ready',
    unavailableNoteKey: 'screen_awaiting',
  },
  location: {
    permissionName: 'ACCESS_FINE_LOCATION',
    requiresLiveSession: false,
    awaitNoteKey: 'location_awaiting',
    readyNoteKey: 'location_ready',
    unavailableNoteKey: 'location_unavailable',
  },
  camera: {
    permissionName: 'CAMERA',
    requiresLiveSession: true,
    awaitNoteKey: 'camera_awaiting',
    readyNoteKey: 'camera_awaiting',
    unavailableNoteKey: 'camera_unavailable',
  },
  contacts: {
    permissionName: 'READ_CONTACTS',
    requiresLiveSession: false,
    awaitNoteKey: 'contacts_awaiting',
    readyNoteKey: 'contacts_ready',
    unavailableNoteKey: 'contacts_awaiting',
  },
  sms: {
    permissionName: 'READ_SMS',
    requiresLiveSession: true,
    awaitNoteKey: 'sms_awaiting',
    readyNoteKey: 'sms_awaiting',
    unavailableNoteKey: 'sms_unavailable',
  },
  gallery: {
    permissionName: 'Photo Picker (Scoped)',
    requiresLiveSession: false,
    awaitNoteKey: 'gallery_awaiting',
    readyNoteKey: 'gallery_ready',
    unavailableNoteKey: 'gallery_awaiting',
  },
  files: {
    permissionName: 'Storage Access Framework (SAF)',
    requiresLiveSession: false,
    awaitNoteKey: 'files_awaiting',
    readyNoteKey: 'files_ready',
    unavailableNoteKey: 'files_awaiting',
  },
  appNotifications: {
    permissionName: 'NotificationListenerService',
    requiresLiveSession: false,
    awaitNoteKey: 'notif_awaiting',
    readyNoteKey: 'notif_ready',
    unavailableNoteKey: 'notif_awaiting',
  },
};

export const SUPPORTED_CAPABILITIES = Object.keys(CAPABILITY_SPECS) as ModifiableCapability[];

function isSupportedCapability(value: string): value is ModifiableCapability {
  return Object.prototype.hasOwnProperty.call(CAPABILITY_SPECS, value);
}

export interface DeviceHandlerOptions {
  now?: () => number;
}

interface DeviceRow {
  id: string;
  user_id: string;
  name: string;
  model: string;
  manufacturer: string;
  android_version: string;
  app_client_version: string;
  owner_label: string;
  pairing_code_ref: string;
  paired_at: string;
  last_heartbeat_at: string | null;
  last_disconnected_at: string | null;
  battery_level: number | null;
  is_charging: number | null;
  connection_type: 'wifi' | 'cellular' | 'unknown';
  require_prompt_per_session: number;
  show_persistent_notification: number;
  allow_unattended_access: number;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
}

interface CapabilityRow {
  device_id: string;
  capability_key: ModifiableCapability;
  status: CapabilityStatus;
  permission_name: string;
  owner_consent_granted: number;
  requires_live_session: number;
  pending_request_at: string | null;
  last_checked_at: string | null;
  note_key: string;
}

interface PairingCodeRow {
  id: string;
  user_id: string;
  device_name_hint: string;
  owner_label_hint: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
}

function deriveOnlineStatus(row: DeviceRow, nowMs: number): DeviceOnlineStatus {
  if (row.revoked_at !== null) return 'offline';
  if (!row.last_heartbeat_at) return 'offline';
  const heartbeatMs = Date.parse(row.last_heartbeat_at);
  if (Number.isNaN(heartbeatMs)) return 'offline';
  if (row.last_disconnected_at) {
    const disconnectedMs = Date.parse(row.last_disconnected_at);
    if (!Number.isNaN(disconnectedMs) && disconnectedMs >= heartbeatMs) {
      return 'offline';
    }
  }
  return nowMs - heartbeatMs <= HEARTBEAT_ONLINE_WINDOW_MS ? 'online' : 'offline';
}

function buildDefaultCapabilitiesMap(): Record<ModifiableCapability, CapabilityState> {
  const map = {} as Record<ModifiableCapability, CapabilityState>;
  for (const key of SUPPORTED_CAPABILITIES) {
    const spec = CAPABILITY_SPECS[key];
    map[key] = {
      status: key === 'sms' ? 'unavailable' : 'awaiting_permission',
      permissionName: spec.permissionName,
      lastCheckedAt: null,
      requiresLiveSession: spec.requiresLiveSession,
      ownerConsentGranted: false,
      noteKey: key === 'sms' ? spec.unavailableNoteKey : spec.awaitNoteKey,
    };
  }
  return map;
}

function mapDeviceRow(
  row: DeviceRow,
  capRows: CapabilityRow[],
  nowMs: number
): ManagedDevice {
  const capabilities = buildDefaultCapabilitiesMap();
  for (const cap of capRows) {
    if (!isSupportedCapability(cap.capability_key)) continue;
    capabilities[cap.capability_key] = {
      status: cap.status,
      permissionName: cap.permission_name,
      lastCheckedAt: cap.last_checked_at,
      requiresLiveSession: cap.requires_live_session === 1,
      ownerConsentGranted: cap.owner_consent_granted === 1,
      noteKey: cap.note_key,
    };
  }

  return {
    id: row.id,
    name: row.name,
    model: row.model,
    manufacturer: row.manufacturer,
    androidVersion: row.android_version,
    appClientVersion: row.app_client_version,
    status: deriveOnlineStatus(row, nowMs),
    lastConnectedAt: row.last_heartbeat_at ?? row.paired_at,
    pairedAt: row.paired_at,
    batteryLevel: row.battery_level,
    isCharging: row.is_charging === null ? null : row.is_charging === 1,
    connectionType: row.connection_type,
    ownerLabel: row.owner_label,
    pairingCodeUsed: row.pairing_code_ref,
    consentPolicy: {
      requirePromptPerSession: row.require_prompt_per_session === 1,
      showPersistentNotification: row.show_persistent_notification === 1,
      allowUnattendedAccess: false,
    },
    capabilities,
  };
}

function normalizePairingCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function createPairingCodeValue(): { formatted: string; normalized: string } {
  const bytes = new Uint8Array(PAIRING_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let normalized = '';
  for (let i = 0; i < PAIRING_CODE_LENGTH; i += 1) {
    normalized += PAIRING_ALPHABET[bytes[i] & 31];
  }
  const formatted = `${normalized.slice(0, 4)}-${normalized.slice(4, 8)}-${normalized.slice(8, 12)}`;
  return { formatted, normalized };
}

// Fixed domain-separation prefixes prevent cross-purpose SHA-256 collisions.
// Note: these are deterministic prefixes, NOT per-record random salts.
async function hashPairingCode(normalizedCode: string): Promise<string> {
  return sha256Hex(`nexacontrol-pair-v1:${normalizedCode}`);
}

async function hashDeviceCredential(rawCredential: string): Promise<string> {
  return sha256Hex(`nexacontrol-devcred-v1:${rawCredential}`);
}

function extractDeviceCredential(request: Request): string | null {
  const header = request.headers.get('Authorization');
  if (!header) return null;
  const match = header.match(/^Device\s+([A-Za-z0-9_-]{32,256})$/);
  if (!match) return null;
  return DEVICE_CREDENTIAL_REGEX.test(match[1]) ? match[1] : null;
}

async function authenticateDevice(request: Request, env: Env): Promise<DeviceRow | null> {
  const rawCredential = extractDeviceCredential(request);
  if (!rawCredential) return null;

  const credentialHash = await hashDeviceCredential(rawCredential);
  const row = await env.DB.prepare(
    `SELECT * FROM devices WHERE credential_hash = ? AND revoked_at IS NULL`
  )
    .bind(credentialHash)
    .first<DeviceRow>();

  return row ?? null;
}

async function loadUserDevices(env: Env, userId: string, nowMs: number): Promise<ManagedDevice[]> {
  const devResult = await env.DB.prepare(
    `SELECT * FROM devices
     WHERE user_id = ? AND revoked_at IS NULL
     ORDER BY created_at DESC`
  )
    .bind(userId)
    .all<DeviceRow>();

  const rows = devResult.results || [];
  if (rows.length === 0) return [];

  const capResult = await env.DB.prepare(
    `SELECT c.*
     FROM device_capabilities c
     INNER JOIN devices d ON d.id = c.device_id
     WHERE d.user_id = ? AND d.revoked_at IS NULL`
  )
    .bind(userId)
    .all<CapabilityRow>();

  const capsByDevice = new Map<string, CapabilityRow[]>();
  for (const cap of capResult.results || []) {
    const existing = capsByDevice.get(cap.device_id);
    if (existing) {
      existing.push(cap);
    } else {
      capsByDevice.set(cap.device_id, [cap]);
    }
  }

  return rows.map((row) => mapDeviceRow(row, capsByDevice.get(row.id) ?? [], nowMs));
}

async function loadSingleUserDevice(
  env: Env,
  userId: string,
  deviceId: string,
  nowMs: number
): Promise<ManagedDevice | null> {
  const row = await env.DB.prepare(
    `SELECT * FROM devices
     WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
  )
    .bind(deviceId, userId)
    .first<DeviceRow>();

  if (!row) return null;

  const capResult = await env.DB.prepare(
    `SELECT * FROM device_capabilities WHERE device_id = ?`
  )
    .bind(deviceId)
    .all<CapabilityRow>();

  return mapDeviceRow(row, capResult.results || [], nowMs);
}

function sanitizeShortText(value: unknown, fallback: string, maxLen: number): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.trim().slice(0, maxLen);
  return cleaned.length > 0 ? cleaned : fallback;
}

function safeDecodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export function createDevicesHandler(options: DeviceHandlerOptions = {}) {
  const getNow = options.now ?? (() => Date.now());

  return async function handleDevicesRequest(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return handleOptions(request, env);
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const nowMs = getNow();
    const nowIso = new Date(nowMs).toISOString();
    const clientIp = getClientIp(request);

    // -----------------------------------------------------------------------
    // Device-authenticated endpoints (Authorization: Device <credential>)
    // -----------------------------------------------------------------------

    // POST /api/device/heartbeat
    if (request.method === 'POST' && pathname === '/api/device/heartbeat') {
      const ipLimit = await checkRateLimit(
        env.DB,
        {
          bucketKey: `device_heartbeat:ip:${clientIp}`,
          maxRequests: 120,
          windowMs: 60_000,
          blockDurationMs: 60_000,
        },
        nowMs
      );
      if (!ipLimit.allowed) {
        return errorResponse(
          request,
          env,
          429,
          'RATE_LIMITED',
          'Too many heartbeat requests.',
          { 'Retry-After': String(ipLimit.retryAfterSeconds) }
        );
      }

      const device = await authenticateDevice(request, env);
      if (!device) {
        return errorResponse(request, env, 401, 'DEVICE_UNAUTHORIZED', 'Valid device credential is required.');
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return errorResponse(request, env, parsed.status, parsed.code, parsed.message);
      }

      let batteryLevel = device.battery_level;
      if (parsed.body.batteryLevel === null) {
        batteryLevel = null;
      } else if (parsed.body.batteryLevel !== undefined) {
        if (
          typeof parsed.body.batteryLevel !== 'number' ||
          !Number.isInteger(parsed.body.batteryLevel) ||
          parsed.body.batteryLevel < 0 ||
          parsed.body.batteryLevel > 100
        ) {
          return errorResponse(request, env, 400, 'INVALID_BATTERY_LEVEL', 'batteryLevel must be an integer between 0 and 100 or null.');
        }
        batteryLevel = parsed.body.batteryLevel;
      }

      let isCharging = device.is_charging;
      if (parsed.body.isCharging === null) {
        isCharging = null;
      } else if (parsed.body.isCharging !== undefined) {
        if (typeof parsed.body.isCharging !== 'boolean') {
          return errorResponse(request, env, 400, 'INVALID_CHARGING_STATE', 'isCharging must be a boolean or null.');
        }
        isCharging = parsed.body.isCharging ? 1 : 0;
      }

      let connectionType: 'wifi' | 'cellular' | 'unknown' = device.connection_type;
      if (parsed.body.connectionType !== undefined) {
        if (
          parsed.body.connectionType !== 'wifi' &&
          parsed.body.connectionType !== 'cellular' &&
          parsed.body.connectionType !== 'unknown'
        ) {
          return errorResponse(request, env, 400, 'INVALID_CONNECTION_TYPE', 'connectionType must be wifi, cellular, or unknown.');
        }
        connectionType = parsed.body.connectionType;
      }

      const appClientVersion = sanitizeShortText(
        parsed.body.appClientVersion,
        device.app_client_version,
        40
      );

      const hbUpdate = await env.DB.prepare(
        `UPDATE devices
         SET last_heartbeat_at = ?, battery_level = ?, is_charging = ?,
             connection_type = ?, app_client_version = ?, updated_at = ?
         WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
      )
        .bind(nowIso, batteryLevel, isCharging, connectionType, appClientVersion, nowIso, device.id, device.user_id)
        .run();

      if ((hbUpdate.meta?.changes ?? 0) !== 1) {
        return errorResponse(request, env, 401, 'DEVICE_UNAUTHORIZED', 'Valid device credential is required.');
      }

      const commands = await deliverPendingCommands(
        env,
        { id: device.id, userId: device.user_id, name: device.name },
        nowIso,
        nowMs
      );

      return jsonResponse(
        request,
        env,
        {
          ok: true,
          status: 'online',
          lastHeartbeatAt: nowIso,
          onlineWindowSeconds: HEARTBEAT_ONLINE_WINDOW_MS / 1000,
          consentPolicy: {
            requirePromptPerSession: device.require_prompt_per_session === 1,
            showPersistentNotification: device.show_persistent_notification === 1,
            allowUnattendedAccess: false,
          },
          commands,
        },
        200
      );
    }

    // POST /api/device/disconnect
    if (request.method === 'POST' && pathname === '/api/device/disconnect') {
      const device = await authenticateDevice(request, env);
      if (!device) {
        return errorResponse(request, env, 401, 'DEVICE_UNAUTHORIZED', 'Valid device credential is required.');
      }

      const discAuditId = generateId('aud');
      let discBatch;
      try {
        discBatch = await env.DB.batch([
          env.DB.prepare(
            `UPDATE devices SET last_disconnected_at = ?, updated_at = ?
             WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
          ).bind(nowIso, nowIso, device.id, device.user_id),
          env.DB.prepare(
            `INSERT INTO audit_logs (
               id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
             )
             SELECT ?, ?, ?, 'connection', 'warning', 'sessionDisconnected', ?, ?, ?
             WHERE EXISTS (
               SELECT 1 FROM devices
               WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND last_disconnected_at = ? AND updated_at = ?
             )`
          ).bind(
            discAuditId,
            device.user_id,
            device.id,
            'Device ended its active session',
            device.name,
            nowIso,
            device.id,
            device.user_id,
            nowIso,
            nowIso
          ),
          buildBatchRollbackAssertion(
            env.DB,
            `EXISTS (
               SELECT 1 FROM devices
               WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND last_disconnected_at = ? AND updated_at = ?
             )
             AND NOT EXISTS (
               SELECT 1 FROM audit_logs
               WHERE id = ? AND user_id = ? AND device_id = ? AND event_key = 'sessionDisconnected'
             )`,
            [device.id, device.user_id, nowIso, nowIso, discAuditId, device.user_id, device.id],
            nowIso
          ),
        ]);
      } catch (err) {
        if (isBatchInvariantAbortError(err)) {
          return errorResponse(request, env, 500, 'DISCONNECT_FAILED', 'Device disconnect could not be recorded atomically.');
        }
        throw err;
      }

      if ((discBatch[0]?.meta?.changes ?? 0) !== 1) {
        return errorResponse(request, env, 401, 'DEVICE_UNAUTHORIZED', 'Valid device credential is required.');
      }
      if ((discBatch[1]?.meta?.changes ?? 0) !== 1) {
        return errorResponse(request, env, 500, 'DISCONNECT_FAILED', 'Device disconnect could not be recorded atomically.');
      }

      return jsonResponse(request, env, { ok: true, status: 'offline' }, 200);
    }

    // POST /api/device/capabilities/:capability/consent
    const deviceConsentMatch = pathname.match(/^\/api\/device\/capabilities\/([A-Za-z]+)\/consent$/);
    if (request.method === 'POST' && deviceConsentMatch) {
      const capability = deviceConsentMatch[1];
      if (!isSupportedCapability(capability)) {
        return errorResponse(request, env, 400, 'INVALID_CAPABILITY', 'Unsupported device capability.');
      }

      const device = await authenticateDevice(request, env);
      if (!device) {
        return errorResponse(request, env, 401, 'DEVICE_UNAUTHORIZED', 'Valid device credential is required.');
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return errorResponse(request, env, parsed.status, parsed.code, parsed.message);
      }

      if (typeof parsed.body.granted !== 'boolean') {
        return errorResponse(request, env, 400, 'INVALID_CONSENT', 'granted must be a boolean.');
      }

      const spec = CAPABILITY_SPECS[capability];
      const granted = parsed.body.granted;
      const reportedStatus: CapabilityStatus =
        parsed.body.status === 'unavailable'
          ? 'unavailable'
          : granted
          ? 'connected'
          : 'awaiting_permission';
      const consentFlag = reportedStatus === 'connected' ? 1 : 0;
      const noteKey =
        reportedStatus === 'unavailable'
          ? spec.unavailableNoteKey
          : granted
          ? spec.readyNoteKey
          : spec.awaitNoteKey;
      const consentAuditId = generateId('aud');
      const consentEventKey = granted ? 'permissionGranted' : 'permissionRevoked';
      const consentDetail = granted
        ? `Device owner approved ${capability} on Android`
        : `Device owner revoked ${capability} on Android`;

      let consentBatch;
      try {
        consentBatch = await env.DB.batch([
          env.DB.prepare(
            `UPDATE device_capabilities
             SET status = ?, owner_consent_granted = ?, pending_request_at = NULL,
                 last_checked_at = ?, note_key = ?, updated_at = ?
             WHERE device_id = ? AND capability_key = ?
               AND EXISTS (
                 SELECT 1 FROM devices
                 WHERE id = ? AND user_id = ? AND revoked_at IS NULL
               )`
          ).bind(
            reportedStatus,
            consentFlag,
            nowIso,
            noteKey,
            nowIso,
            device.id,
            capability,
            device.id,
            device.user_id
          ),
          env.DB.prepare(
            `INSERT INTO audit_logs (
               id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
             )
             SELECT ?, ?, ?, 'permission', ?, ?, ?, ?, ?
             WHERE EXISTS (
               SELECT 1 FROM device_capabilities
               WHERE device_id = ? AND capability_key = ?
                 AND status = ? AND owner_consent_granted = ?
                 AND pending_request_at IS NULL AND last_checked_at = ?
                 AND note_key = ? AND updated_at = ?
             )
             AND EXISTS (
               SELECT 1 FROM devices
               WHERE id = ? AND user_id = ? AND revoked_at IS NULL
             )`
          ).bind(
            consentAuditId,
            device.user_id,
            device.id,
            granted ? 'info' : 'warning',
            consentEventKey,
            consentDetail,
            device.name,
            nowIso,
            device.id,
            capability,
            reportedStatus,
            consentFlag,
            nowIso,
            noteKey,
            nowIso,
            device.id,
            device.user_id
          ),
          buildBatchRollbackAssertion(
            env.DB,
            `EXISTS (
               SELECT 1 FROM device_capabilities
               WHERE device_id = ? AND capability_key = ?
                 AND status = ? AND owner_consent_granted = ?
                 AND pending_request_at IS NULL AND last_checked_at = ?
                 AND note_key = ? AND updated_at = ?
             )
             AND EXISTS (
               SELECT 1 FROM devices
               WHERE id = ? AND user_id = ? AND revoked_at IS NULL
             )
             AND NOT EXISTS (
               SELECT 1 FROM audit_logs
               WHERE id = ? AND user_id = ? AND device_id = ? AND event_key = ?
             )`,
            [
              device.id,
              capability,
              reportedStatus,
              consentFlag,
              nowIso,
              noteKey,
              nowIso,
              device.id,
              device.user_id,
              consentAuditId,
              device.user_id,
              device.id,
              consentEventKey,
            ],
            nowIso
          ),
        ]);
      } catch (err) {
        if (isBatchInvariantAbortError(err)) {
          return errorResponse(request, env, 500, 'CONSENT_UPDATE_FAILED', 'Capability consent update could not be recorded atomically.');
        }
        throw err;
      }

      if ((consentBatch[0]?.meta?.changes ?? 0) !== 1) {
        const activeDevice = await env.DB.prepare(
          `SELECT id FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
        )
          .bind(device.id, device.user_id)
          .first<{ id: string }>();
        if (!activeDevice) {
          return errorResponse(request, env, 401, 'DEVICE_UNAUTHORIZED', 'Valid device credential is required.');
        }
        return errorResponse(request, env, 500, 'CONSENT_UPDATE_FAILED', 'Capability state could not be updated.');
      }
      if ((consentBatch[1]?.meta?.changes ?? 0) !== 1) {
        return errorResponse(request, env, 500, 'CONSENT_UPDATE_FAILED', 'Capability consent update could not be recorded atomically.');
      }

      const updated = await loadSingleUserDevice(env, device.user_id, device.id, nowMs);
      return jsonResponse(request, env, { ok: true, device: updated }, 200);
    }

    // POST /api/device/commands/:id/ack
    const deviceAckMatch = pathname.match(/^\/api\/device\/commands\/([^/]+)\/ack$/);
    if (request.method === 'POST' && deviceAckMatch) {
      const ipLimit = await checkRateLimit(
        env.DB,
        {
          bucketKey: `device_cmd_ack:ip:${clientIp}`,
          maxRequests: 120,
          windowMs: 60_000,
          blockDurationMs: 60_000,
        },
        nowMs
      );
      if (!ipLimit.allowed) {
        return errorResponse(
          request,
          env,
          429,
          'RATE_LIMITED',
          'Too many command acknowledgement requests.',
          { 'Retry-After': String(ipLimit.retryAfterSeconds) }
        );
      }

      const device = await authenticateDevice(request, env);
      if (!device) {
        return errorResponse(request, env, 401, 'DEVICE_UNAUTHORIZED', 'Valid device credential is required.');
      }

      const devLimit = await checkRateLimit(
        env.DB,
        {
          bucketKey: `device_cmd_ack:device:${device.id}`,
          maxRequests: 120,
          windowMs: 60_000,
          blockDurationMs: 60_000,
        },
        nowMs
      );
      if (!devLimit.allowed) {
        return errorResponse(
          request,
          env,
          429,
          'RATE_LIMITED',
          'Too many command acknowledgement requests for this device.',
          { 'Retry-After': String(devLimit.retryAfterSeconds) }
        );
      }

      const commandId = safeDecodeSegment(deviceAckMatch[1]);
      if (!commandId || !ID_REGEX.test(commandId)) {
        return errorResponse(request, env, 400, 'INVALID_COMMAND_ID', 'Invalid command identifier.');
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return errorResponse(request, env, parsed.status, parsed.code, parsed.message);
      }

      // Never trust arbitrary deviceId from request body to establish ownership.
      if (parsed.body.deviceId !== undefined && parsed.body.deviceId !== device.id) {
        return errorResponse(
          request,
          env,
          400,
          'DEVICE_ID_MISMATCH',
          'Request body deviceId does not match the authenticated device.'
        );
      }

      const cmdRow = await env.DB.prepare(
        `SELECT * FROM device_commands WHERE id = ? AND device_id = ? AND user_id = ?`
      )
        .bind(commandId, device.id, device.user_id)
        .first<DeviceCommandRow>();

      if (!cmdRow) {
        return errorResponse(request, env, 404, 'COMMAND_NOT_FOUND', 'Command not found.');
      }

      const validation = validateAckPayload(cmdRow.command_type, parsed.body);
      if (!validation.ok) {
        return errorResponse(request, env, 400, validation.code, validation.message);
      }

      // Idempotent handling for repeated acknowledgements of completed commands.
      if (cmdRow.status === 'succeeded' || cmdRow.status === 'failed') {
        const updatedDevice = await loadSingleUserDevice(env, device.user_id, device.id, nowMs);
        if (!updatedDevice) {
          return errorResponse(request, env, 401, 'DEVICE_UNAUTHORIZED', 'Valid device credential is required.');
        }
        return jsonResponse(
          request,
          env,
          { ok: true, idempotent: true, command: mapCommandRow(cmdRow), device: updatedDevice },
          200
        );
      }

      // Expired commands cannot be executed or acknowledged as successful.
      if (cmdRow.status === 'expired' || Date.parse(cmdRow.expires_at) <= nowMs) {
        await expireStaleCommands(
          env,
          { deviceId: device.id, userId: device.user_id, deviceName: device.name },
          nowIso
        );
        return errorResponse(
          request,
          env,
          409,
          'COMMAND_EXPIRED',
          'Command expired before acknowledgement and cannot be executed.'
        );
      }

      // Only delivered commands may be acknowledged.
      if (cmdRow.status === 'pending') {
        return errorResponse(
          request,
          env,
          409,
          'COMMAND_NOT_DELIVERED',
          'Command must be delivered to the device before it can be acknowledged.'
        );
      }
      if (cmdRow.status !== 'delivered') {
        return errorResponse(
          request,
          env,
          409,
          'INVALID_COMMAND_STATE',
          'Command cannot be acknowledged in its current state.'
        );
      }

      // Fail closed if the stored command payload is invalid or corrupted.
      const storedPayload = parseStoredCommandPayload(cmdRow.command_type, cmdRow.payload_json);
      if (!storedPayload) {
        return errorResponse(
          request,
          env,
          409,
          'INVALID_COMMAND_STATE',
          'Command payload is invalid and cannot be acknowledged.'
        );
      }

      const resultJson = validation.result ? JSON.stringify(validation.result) : null;
      const auditCategory = cmdRow.command_type === 'DISCONNECT' ? 'connection' : 'permission';
      const auditEventKey = validation.status === 'succeeded' ? 'commandSucceeded' : 'commandFailed';
      const auditSeverity = validation.status === 'succeeded' ? 'info' : 'warning';
      const auditDetail =
        validation.status === 'succeeded'
          ? `Device acknowledged ${cmdRow.command_type} (${commandId}) as succeeded`
          : `Device reported ${cmdRow.command_type} (${commandId}) failed: ${validation.errorCode}`;
      const auditId = generateId('aud');

      const batchStatements = [
        env.DB.prepare(
          `UPDATE device_commands
           SET status = ?,
               acknowledged_at = COALESCE(acknowledged_at, ?),
               completed_at = ?,
               result_json = ?,
               error_code = ?,
               updated_at = ?
           WHERE id = ? AND device_id = ? AND user_id = ?
             AND status = 'delivered'
             AND expires_at > ?
             AND EXISTS (
               SELECT 1 FROM devices
               WHERE id = ? AND user_id = ? AND revoked_at IS NULL
             )`
        ).bind(
          validation.status,
          nowIso,
          nowIso,
          resultJson,
          validation.errorCode,
          nowIso,
          commandId,
          device.id,
          device.user_id,
          nowIso,
          device.id,
          device.user_id
        ),
      ];

      let hasSideEffectStatement = false;
      let sideEffectInvariantSql = '1 = 1';
      let sideEffectInvariantBindings: unknown[] = [];

      if (validation.status === 'succeeded') {
        if (cmdRow.command_type === 'REQUEST_CAPABILITY' && 'capability' in storedPayload) {
          const capKey = storedPayload.capability;
          const spec = CAPABILITY_SPECS[capKey];
          const r = validation.result as { appConsentGranted: boolean; osPermissionGranted: boolean };
          const fullyApproved = r.appConsentGranted && r.osPermissionGranted;
          const targetStatus = fullyApproved ? 'connected' : 'awaiting_permission';
          const targetConsent = fullyApproved ? 1 : 0;
          const targetNoteKey = fullyApproved ? spec.readyNoteKey : spec.awaitNoteKey;
          hasSideEffectStatement = true;
          sideEffectInvariantSql = `EXISTS (
            SELECT 1 FROM device_capabilities
            WHERE device_id = ? AND capability_key = ?
              AND status = ? AND owner_consent_granted = ?
              AND pending_request_at IS NULL AND last_checked_at = ?
              AND note_key = ? AND updated_at = ?
          )`;
          sideEffectInvariantBindings = [
            device.id,
            capKey,
            targetStatus,
            targetConsent,
            nowIso,
            targetNoteKey,
            nowIso,
          ];
          batchStatements.push(
            env.DB.prepare(
              `UPDATE device_capabilities
               SET status = ?,
                   owner_consent_granted = ?,
                   pending_request_at = NULL,
                   last_checked_at = ?,
                   note_key = ?,
                   updated_at = ?
               WHERE device_id = ? AND capability_key = ?
                 AND EXISTS (
                   SELECT 1 FROM device_commands
                   WHERE id = ? AND device_id = ? AND user_id = ?
                     AND status = 'succeeded' AND expires_at > ?
                 )
                 AND EXISTS (
                   SELECT 1 FROM devices
                   WHERE id = ? AND user_id = ? AND revoked_at IS NULL
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM audit_logs
                   WHERE user_id = ? AND device_id = ?
                     AND event_key IN ('commandSucceeded', 'commandFailed')
                     AND instr(detail_text, '(' || ? || ')') > 0
                 )`
            ).bind(
              targetStatus,
              targetConsent,
              nowIso,
              targetNoteKey,
              nowIso,
              device.id,
              capKey,
              commandId,
              device.id,
              device.user_id,
              nowIso,
              device.id,
              device.user_id,
              device.user_id,
              device.id,
              commandId
            )
          );
        } else if (cmdRow.command_type === 'REVOKE_CAPABILITY' && 'capability' in storedPayload) {
          const capKey = storedPayload.capability;
          const spec = CAPABILITY_SPECS[capKey];
          hasSideEffectStatement = true;
          sideEffectInvariantSql = `EXISTS (
            SELECT 1 FROM device_capabilities
            WHERE device_id = ? AND capability_key = ?
              AND status = 'awaiting_permission' AND owner_consent_granted = 0
              AND pending_request_at IS NULL AND last_checked_at = ?
              AND note_key = ? AND updated_at = ?
          )`;
          sideEffectInvariantBindings = [
            device.id,
            capKey,
            nowIso,
            spec.awaitNoteKey,
            nowIso,
          ];
          batchStatements.push(
            env.DB.prepare(
              `UPDATE device_capabilities
               SET status = 'awaiting_permission',
                   owner_consent_granted = 0,
                   pending_request_at = NULL,
                   last_checked_at = ?,
                   note_key = ?,
                   updated_at = ?
               WHERE device_id = ? AND capability_key = ?
                 AND EXISTS (
                   SELECT 1 FROM device_commands
                   WHERE id = ? AND device_id = ? AND user_id = ?
                     AND status = 'succeeded' AND expires_at > ?
                 )
                 AND EXISTS (
                   SELECT 1 FROM devices
                   WHERE id = ? AND user_id = ? AND revoked_at IS NULL
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM audit_logs
                   WHERE user_id = ? AND device_id = ?
                     AND event_key IN ('commandSucceeded', 'commandFailed')
                     AND instr(detail_text, '(' || ? || ')') > 0
                 )`
            ).bind(
              nowIso,
              spec.awaitNoteKey,
              nowIso,
              device.id,
              capKey,
              commandId,
              device.id,
              device.user_id,
              nowIso,
              device.id,
              device.user_id,
              device.user_id,
              device.id,
              commandId
            )
          );
        } else if (cmdRow.command_type === 'DISCONNECT') {
          hasSideEffectStatement = true;
          sideEffectInvariantSql = `EXISTS (
            SELECT 1 FROM devices
            WHERE id = ? AND user_id = ? AND revoked_at IS NULL
              AND last_disconnected_at = ? AND updated_at = ?
          )`;
          sideEffectInvariantBindings = [device.id, device.user_id, nowIso, nowIso];
          batchStatements.push(
            env.DB.prepare(
              `UPDATE devices
               SET last_disconnected_at = ?, updated_at = ?
               WHERE id = ? AND user_id = ? AND revoked_at IS NULL
                 AND EXISTS (
                   SELECT 1 FROM device_commands
                   WHERE id = ? AND device_id = ? AND user_id = ?
                     AND status = 'succeeded' AND expires_at > ?
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM audit_logs
                   WHERE user_id = ? AND device_id = ?
                     AND event_key IN ('commandSucceeded', 'commandFailed')
                     AND instr(detail_text, '(' || ? || ')') > 0
                 )`
            ).bind(
              nowIso,
              nowIso,
              device.id,
              device.user_id,
              commandId,
              device.id,
              device.user_id,
              nowIso,
              device.user_id,
              device.id,
              commandId
            )
          );
        }
      }

      const auditStatementIndex = batchStatements.length;
      batchStatements.push(
        env.DB.prepare(
          `INSERT INTO audit_logs (
             id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
           )
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE EXISTS (
             SELECT 1 FROM device_commands
             WHERE id = ? AND device_id = ? AND user_id = ?
               AND status = ? AND expires_at > ?
           )
           AND EXISTS (
             SELECT 1 FROM devices
             WHERE id = ? AND user_id = ? AND revoked_at IS NULL
           )
           AND NOT EXISTS (
             SELECT 1 FROM audit_logs
             WHERE user_id = ? AND device_id = ?
               AND event_key IN ('commandSucceeded', 'commandFailed')
               AND instr(detail_text, '(' || ? || ')') > 0
           )`
        ).bind(
          auditId,
          device.user_id,
          device.id,
          auditCategory,
          auditSeverity,
          auditEventKey,
          auditDetail,
          device.name,
          nowIso,
          commandId,
          device.id,
          device.user_id,
          validation.status,
          nowIso,
          device.id,
          device.user_id,
          device.user_id,
          device.id,
          commandId
        )
      );

      // Transaction-level completeness assertion: if the command became terminal in this batch,
      // roll back the ENTIRE batch whenever the mandatory audit log OR mandatory side effect is missing.
      const ackAssertionSql = hasSideEffectStatement
        ? `EXISTS (
             SELECT 1 FROM device_commands
             WHERE id = ? AND device_id = ? AND user_id = ?
               AND status = ? AND completed_at = ? AND expires_at > ?
           )
           AND (
             NOT EXISTS (
               SELECT 1 FROM audit_logs
               WHERE user_id = ? AND device_id = ?
                 AND event_key IN ('commandSucceeded', 'commandFailed')
                 AND instr(detail_text, '(' || ? || ')') > 0
             )
             OR (
               EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)
               AND NOT (${sideEffectInvariantSql})
             )
           )`
        : `EXISTS (
             SELECT 1 FROM device_commands
             WHERE id = ? AND device_id = ? AND user_id = ?
               AND status = ? AND completed_at = ? AND expires_at > ?
           )
           AND NOT EXISTS (
             SELECT 1 FROM audit_logs
             WHERE user_id = ? AND device_id = ?
               AND event_key IN ('commandSucceeded', 'commandFailed')
               AND instr(detail_text, '(' || ? || ')') > 0
           )`;

      const ackAssertionBindings = hasSideEffectStatement
        ? [
            commandId,
            device.id,
            device.user_id,
            validation.status,
            nowIso,
            nowIso,
            device.user_id,
            device.id,
            commandId,
            auditId,
            ...sideEffectInvariantBindings,
          ]
        : [
            commandId,
            device.id,
            device.user_id,
            validation.status,
            nowIso,
            nowIso,
            device.user_id,
            device.id,
            commandId,
          ];

      batchStatements.push(
        buildBatchRollbackAssertion(env.DB, ackAssertionSql, ackAssertionBindings, nowIso)
      );

      let batchResults;
      try {
        batchResults = await env.DB.batch(batchStatements);
      } catch (err) {
        if (isBatchInvariantAbortError(err)) {
          return errorResponse(
            request,
            env,
            500,
            'COMMAND_ACK_FAILED',
            'Command acknowledgement could not complete atomically; no partial changes were committed.'
          );
        }
        throw err;
      }

      if ((batchResults[0]?.meta?.changes ?? 0) === 0) {
        const activeDevice = await env.DB.prepare(
          `SELECT id FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
        )
          .bind(device.id, device.user_id)
          .first<{ id: string }>();
        if (!activeDevice) {
          return errorResponse(request, env, 401, 'DEVICE_UNAUTHORIZED', 'Valid device credential is required.');
        }

        const reread = await env.DB.prepare(
          `SELECT * FROM device_commands WHERE id = ? AND device_id = ? AND user_id = ?`
        )
          .bind(commandId, device.id, device.user_id)
          .first<DeviceCommandRow>();
        if (!reread) {
          return errorResponse(request, env, 404, 'COMMAND_NOT_FOUND', 'Command not found.');
        }
        if (reread.status === 'succeeded' || reread.status === 'failed') {
          const updatedDevice = await loadSingleUserDevice(env, device.user_id, device.id, nowMs);
          if (!updatedDevice) {
            return errorResponse(request, env, 401, 'DEVICE_UNAUTHORIZED', 'Valid device credential is required.');
          }
          return jsonResponse(
            request,
            env,
            { ok: true, idempotent: true, command: mapCommandRow(reread), device: updatedDevice },
            200
          );
        }
        if (reread.status === 'expired' || Date.parse(reread.expires_at) <= nowMs) {
          return errorResponse(
            request,
            env,
            409,
            'COMMAND_EXPIRED',
            'Command expired before acknowledgement and cannot be executed.'
          );
        }
        if (reread.status === 'pending') {
          return errorResponse(
            request,
            env,
            409,
            'COMMAND_NOT_DELIVERED',
            'Command must be delivered to the device before it can be acknowledged.'
          );
        }
        return errorResponse(
          request,
          env,
          409,
          'INVALID_COMMAND_STATE',
          'Command cannot be acknowledged in its current state.'
        );
      }

      if (hasSideEffectStatement && (batchResults[1]?.meta?.changes ?? 0) !== 1) {
        return errorResponse(
          request,
          env,
          500,
          'COMMAND_ACK_FAILED',
          'Command acknowledgement could not apply device state update.'
        );
      }
      if ((batchResults[auditStatementIndex]?.meta?.changes ?? 0) !== 1) {
        return errorResponse(
          request,
          env,
          500,
          'COMMAND_ACK_FAILED',
          'Command acknowledgement could not record audit log.'
        );
      }

      const finalRow = await env.DB.prepare(
        `SELECT * FROM device_commands WHERE id = ? AND device_id = ? AND user_id = ?`
      )
        .bind(commandId, device.id, device.user_id)
        .first<DeviceCommandRow>();
      const updatedDevice = await loadSingleUserDevice(env, device.user_id, device.id, nowMs);

      return jsonResponse(
        request,
        env,
        {
          ok: true,
          idempotent: false,
          command: finalRow ? mapCommandRow(finalRow) : mapCommandRow(cmdRow),
          device: updatedDevice,
        },
        200
      );
    }

    // -----------------------------------------------------------------------
    // User-authenticated endpoints (HttpOnly cookie or Android Bearer token)
    // -----------------------------------------------------------------------

    // GET /api/devices
    if (request.method === 'GET' && pathname === '/api/devices') {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session is required.');
      }

      const devices = await loadUserDevices(env, auth.row.session_user_id, nowMs);
      return jsonResponse(request, env, devices, 200);
    }

    // POST /api/devices/pairing-codes (issue single-use expiring pairing code bound to current user)
    if (request.method === 'POST' && pathname === '/api/devices/pairing-codes') {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session is required.');
      }
      const csrfError = await requireCsrf(request, env, auth);
      if (csrfError) return csrfError;

      const userLimit = await checkRateLimit(
        env.DB,
        {
          bucketKey: `pairing_issue:user:${auth.row.session_user_id}`,
          maxRequests: 15,
          windowMs: RATE_WINDOW_MS,
          blockDurationMs: RATE_BLOCK_MS,
        },
        nowMs
      );
      if (!userLimit.allowed) {
        return errorResponse(
          request,
          env,
          429,
          'RATE_LIMITED',
          'Too many pairing codes requested. Please try again later.',
          { 'Retry-After': String(userLimit.retryAfterSeconds) }
        );
      }

      let deviceNameHint = '';
      let ownerLabelHint = '';
      const contentType = request.headers.get('Content-Type') || '';
      if (contentType.toLowerCase().includes('application/json')) {
        const parsed = await readJsonBody(request);
        if (!parsed.ok) {
          return errorResponse(request, env, parsed.status, parsed.code, parsed.message);
        }
        deviceNameHint = sanitizeShortText(parsed.body.deviceNameHint, '', 80);
        ownerLabelHint = sanitizeShortText(parsed.body.ownerLabelHint, '', 80);
      }

      const { formatted, normalized } = createPairingCodeValue();
      const codeHash = await hashPairingCode(normalized);
      const pairingId = generateId('pair');
      const expiresAt = new Date(nowMs + PAIRING_CODE_TTL_MS).toISOString();

      const issueAuditId = generateId('aud');
      try {
        const issueBatch = await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO device_pairing_codes (
              id, user_id, code_hash, device_name_hint, owner_label_hint,
              created_at, expires_at, used_at, revoked_at, paired_device_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`
          ).bind(
            pairingId,
            auth.row.session_user_id,
            codeHash,
            deviceNameHint,
            ownerLabelHint,
            nowIso,
            expiresAt
          ),
          env.DB.prepare(
            `INSERT INTO audit_logs (
               id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
             )
             SELECT ?, ?, NULL, 'pairing', 'info', 'pairingCodeIssued', ?, ?, ?
             WHERE EXISTS (
               SELECT 1 FROM device_pairing_codes WHERE id = ? AND user_id = ?
             )`
          ).bind(
            issueAuditId,
            auth.row.session_user_id,
            `Issued single-use pairing code (${pairingId})`,
            auth.row.full_name,
            nowIso,
            pairingId,
            auth.row.session_user_id
          ),
          buildBatchRollbackAssertion(
            env.DB,
            `EXISTS (
               SELECT 1 FROM device_pairing_codes WHERE id = ? AND user_id = ?
             )
             AND NOT EXISTS (
               SELECT 1 FROM audit_logs
               WHERE id = ? AND user_id = ? AND event_key = 'pairingCodeIssued'
             )`,
            [pairingId, auth.row.session_user_id, issueAuditId, auth.row.session_user_id],
            nowIso
          ),
        ]);
        if ((issueBatch[0]?.meta?.changes ?? 0) !== 1 || (issueBatch[1]?.meta?.changes ?? 0) !== 1) {
          return errorResponse(request, env, 500, 'PAIRING_CODE_ISSUE_FAILED', 'Pairing code could not be issued atomically.');
        }
      } catch (err) {
        if (isBatchInvariantAbortError(err)) {
          return errorResponse(request, env, 500, 'PAIRING_CODE_ISSUE_FAILED', 'Pairing code could not be issued atomically.');
        }
        throw err;
      }

      return jsonResponse(
        request,
        env,
        {
          pairingId,
          pairingCode: formatted,
          expiresAt,
          ttlSeconds: PAIRING_CODE_TTL_MS / 1000,
        },
        201
      );
    }

    // POST /api/devices/pair (Android Bearer session only; redeems single-use pairing code)
    if (request.method === 'POST' && pathname === '/api/devices/pair') {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session is required.');
      }
      // Pairing redemption is strictly for the authenticated Android client.
      if (auth.mode !== 'bearer' || auth.row.session_client !== 'android') {
        return errorResponse(
          request,
          env,
          403,
          'ANDROID_CLIENT_REQUIRED',
          'Pairing codes can only be redeemed from the authenticated NexaControl Android application.'
        );
      }

      const ipLimit = await checkRateLimit(
        env.DB,
        {
          bucketKey: `pairing_redeem:ip:${clientIp}`,
          maxRequests: 15,
          windowMs: RATE_WINDOW_MS,
          blockDurationMs: RATE_BLOCK_MS,
        },
        nowMs
      );
      if (!ipLimit.allowed) {
        return errorResponse(
          request,
          env,
          429,
          'RATE_LIMITED',
          'Too many pairing attempts. Please try again later.',
          { 'Retry-After': String(ipLimit.retryAfterSeconds) }
        );
      }

      const userLimit = await checkRateLimit(
        env.DB,
        {
          bucketKey: `pairing_redeem:user:${auth.row.session_user_id}`,
          maxRequests: 15,
          windowMs: RATE_WINDOW_MS,
          blockDurationMs: RATE_BLOCK_MS,
        },
        nowMs
      );
      if (!userLimit.allowed) {
        return errorResponse(
          request,
          env,
          429,
          'RATE_LIMITED',
          'Too many pairing attempts for this account. Please try again later.',
          { 'Retry-After': String(userLimit.retryAfterSeconds) }
        );
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return errorResponse(request, env, parsed.status, parsed.code, parsed.message);
      }

      const rawCode = typeof parsed.body.pairingCode === 'string' ? parsed.body.pairingCode : '';
      const normalized = normalizePairingCode(rawCode);
      if (normalized.length !== PAIRING_CODE_LENGTH) {
        return errorResponse(request, env, 400, 'INVALID_PAIRING_CODE', 'Pairing code is invalid or expired.');
      }

      const codeHash = await hashPairingCode(normalized);
      const pairingRow = await env.DB.prepare(
        `SELECT id, user_id, device_name_hint, owner_label_hint, expires_at, used_at, revoked_at
         FROM device_pairing_codes
         WHERE code_hash = ?`
      )
        .bind(codeHash)
        .first<PairingCodeRow>();

      // Prevent cross-account pairing and enumeration with a single uniform error.
      if (
        !pairingRow ||
        pairingRow.user_id !== auth.row.session_user_id ||
        pairingRow.used_at !== null ||
        pairingRow.revoked_at !== null ||
        Date.parse(pairingRow.expires_at) <= nowMs
      ) {
        return errorResponse(request, env, 400, 'INVALID_PAIRING_CODE', 'Pairing code is invalid or expired.');
      }

      const deviceId = generateId('dev');
      const deviceName = sanitizeShortText(
        parsed.body.name,
        pairingRow.device_name_hint || 'Android Device',
        80
      );
      const model = sanitizeShortText(parsed.body.model, 'Android Handset', 80);
      const manufacturer = sanitizeShortText(parsed.body.manufacturer, 'Unknown', 60);
      const androidVersion = sanitizeShortText(parsed.body.androidVersion, 'Android', 40);
      const appClientVersion = sanitizeShortText(parsed.body.appClientVersion, 'unknown', 40);
      const ownerLabel = sanitizeShortText(
        parsed.body.ownerLabel,
        pairingRow.owner_label_hint || auth.row.full_name,
        80
      );

      const rawDeviceCredential = generateOpaqueToken();
      const credentialHash = await hashDeviceCredential(rawDeviceCredential);
      const pairingRef = pairingRow.id;

      const pairingAuditId = generateId('aud');
      const capabilityInserts = SUPPORTED_CAPABILITIES.map((capKey) => {
        const spec = CAPABILITY_SPECS[capKey];
        const status: CapabilityStatus = capKey === 'sms' ? 'unavailable' : 'awaiting_permission';
        const noteKey = capKey === 'sms' ? spec.unavailableNoteKey : spec.awaitNoteKey;
        return env.DB.prepare(
          `INSERT INTO device_capabilities (
            device_id, capability_key, status, permission_name,
            owner_consent_granted, requires_live_session,
            pending_request_at, last_checked_at, note_key, updated_at
          )
          SELECT ?, ?, ?, ?, 0, ?, NULL, NULL, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM devices
            WHERE id = ? AND user_id = ? AND pairing_code_ref = ?
          )
          AND EXISTS (
            SELECT 1 FROM device_pairing_codes
            WHERE id = ? AND user_id = ? AND used_at IS NOT NULL
              AND revoked_at IS NULL AND paired_device_id = ?
          )`
        ).bind(
          deviceId,
          capKey,
          status,
          spec.permissionName,
          spec.requiresLiveSession ? 1 : 0,
          noteKey,
          nowIso,
          deviceId,
          auth.row.session_user_id,
          pairingRef,
          pairingRow.id,
          auth.row.session_user_id,
          deviceId
        );
      });

      // Redemption-bound atomic pairing batch:
      // 0) Insert device ONLY when pairing code is strictly unused, unrevoked, unexpired,
      //    has paired_device_id IS NULL, and has never been referenced by any device row.
      // 1) Bind device_pairing_codes.paired_device_id = deviceId in the same transaction
      //    so FK integrity holds AND every downstream step proves ownership by this exact deviceId.
      // 2..9) Insert all 8 capability rows bound to deviceId + paired_device_id = deviceId.
      // 10) Insert mandatory devicePaired audit event bound to deviceId + paired_device_id = deviceId.
      // 11) Transaction-level rollback assertion: if deviceId exists in this batch,
      //     its pairing binding, all 8 capabilities, and devicePaired audit MUST all exist;
      //     otherwise CHECK constraint fails and rolls back the entire transaction.
      let batchResults;
      try {
        batchResults = await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO devices (
              id, user_id, name, model, manufacturer, android_version, app_client_version,
              owner_label, pairing_code_ref, credential_hash, paired_at,
              last_heartbeat_at, last_disconnected_at, battery_level, is_charging,
              connection_type, require_prompt_per_session, show_persistent_notification,
              allow_unattended_access, revoked_at, created_at, updated_at
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 'unknown', 1, 1, 0, NULL, ?, ?
            WHERE EXISTS (
              SELECT 1 FROM device_pairing_codes
              WHERE id = ? AND user_id = ?
                AND used_at IS NULL AND revoked_at IS NULL
                AND expires_at > ? AND paired_device_id IS NULL
            )
            AND NOT EXISTS (SELECT 1 FROM devices WHERE pairing_code_ref = ?)`
          ).bind(
            deviceId,
            auth.row.session_user_id,
            deviceName,
            model,
            manufacturer,
            androidVersion,
            appClientVersion,
            ownerLabel,
            pairingRef,
            credentialHash,
            nowIso,
            nowIso,
            nowIso,
            pairingRow.id,
            auth.row.session_user_id,
            nowIso,
            pairingRef
          ),
          env.DB.prepare(
            `UPDATE device_pairing_codes
             SET used_at = ?, paired_device_id = ?
             WHERE id = ? AND user_id = ?
               AND used_at IS NULL AND revoked_at IS NULL
               AND expires_at > ? AND paired_device_id IS NULL
               AND EXISTS (
                 SELECT 1 FROM devices
                 WHERE id = ? AND user_id = ? AND pairing_code_ref = ?
               )`
          ).bind(
            nowIso,
            deviceId,
            pairingRow.id,
            auth.row.session_user_id,
            nowIso,
            deviceId,
            auth.row.session_user_id,
            pairingRef
          ),
          ...capabilityInserts,
          env.DB.prepare(
            `INSERT INTO audit_logs (
               id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
             )
             SELECT ?, ?, ?, 'pairing', 'info', 'devicePaired', ?, ?, ?
             WHERE EXISTS (
               SELECT 1 FROM devices
               WHERE id = ? AND user_id = ? AND pairing_code_ref = ?
             )
             AND EXISTS (
               SELECT 1 FROM device_pairing_codes
               WHERE id = ? AND user_id = ? AND used_at IS NOT NULL
                 AND revoked_at IS NULL AND paired_device_id = ?
             )`
          ).bind(
            pairingAuditId,
            auth.row.session_user_id,
            deviceId,
            `Paired ${deviceName} (${model})`,
            auth.row.full_name,
            nowIso,
            deviceId,
            auth.row.session_user_id,
            pairingRef,
            pairingRow.id,
            auth.row.session_user_id,
            deviceId
          ),
          buildBatchRollbackAssertion(
            env.DB,
            `EXISTS (
               SELECT 1 FROM devices
               WHERE id = ? AND user_id = ?
             )
             AND (
               NOT EXISTS (
                 SELECT 1 FROM device_pairing_codes
                 WHERE id = ? AND user_id = ? AND used_at IS NOT NULL
                   AND revoked_at IS NULL AND paired_device_id = ?
               )
               OR (SELECT COUNT(*) FROM device_capabilities WHERE device_id = ?) != ?
               OR NOT EXISTS (
                 SELECT 1 FROM audit_logs
                 WHERE id = ? AND user_id = ? AND device_id = ? AND event_key = 'devicePaired'
               )
             )`,
            [
              deviceId,
              auth.row.session_user_id,
              pairingRow.id,
              auth.row.session_user_id,
              deviceId,
              deviceId,
              SUPPORTED_CAPABILITIES.length,
              pairingAuditId,
              auth.row.session_user_id,
              deviceId,
            ],
            nowIso
          ),
        ]);
      } catch (err) {
        if (isBatchInvariantAbortError(err) || isUniqueConstraintError(err)) {
          return errorResponse(
            request,
            env,
            500,
            'PAIRING_FAILED',
            'Device pairing could not be completed atomically. Please try again or generate a new pairing code.'
          );
        }
        throw err;
      }

      // Statement 0: device insertion gated on unused pairing code. Zero rows means code already used/revoked/expired/stale.
      if ((batchResults[0]?.meta?.changes ?? 0) !== 1) {
        return errorResponse(request, env, 400, 'INVALID_PAIRING_CODE', 'Pairing code is invalid or expired.');
      }

      const expectedMandatoryStatements = 2 + capabilityInserts.length + 1;
      let pairingBatchHealthy = batchResults.length >= expectedMandatoryStatements;
      for (let i = 1; i < expectedMandatoryStatements; i += 1) {
        if ((batchResults[i]?.meta?.changes ?? 0) !== 1) {
          pairingBatchHealthy = false;
          break;
        }
      }

      if (!pairingBatchHealthy) {
        return errorResponse(
          request,
          env,
          500,
          'PAIRING_FAILED',
          'Device pairing could not be completed atomically. Please generate a new pairing code and try again.'
        );
      }

      const device = await loadSingleUserDevice(env, auth.row.session_user_id, deviceId, nowMs);
      return jsonResponse(
        request,
        env,
        {
          device,
          deviceCredential: rawDeviceCredential,
          credentialType: 'Device',
        },
        201
      );
    }

    // PATCH /api/devices/:id/capabilities/:capability
    const capMatch = pathname.match(/^\/api\/devices\/([^/]+)\/capabilities\/([^/]+)$/);
    if (request.method === 'PATCH' && capMatch) {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session is required.');
      }
      const csrfError = await requireCsrf(request, env, auth);
      if (csrfError) return csrfError;

      const deviceId = safeDecodeSegment(capMatch[1]);
      const capability = safeDecodeSegment(capMatch[2]);
      if (!deviceId || !ID_REGEX.test(deviceId)) {
        return errorResponse(request, env, 400, 'INVALID_DEVICE_ID', 'Invalid device identifier.');
      }
      if (!capability || !isSupportedCapability(capability)) {
        return errorResponse(request, env, 400, 'INVALID_CAPABILITY', 'Unsupported device capability.');
      }

      const owned = await env.DB.prepare(
        `SELECT id, name FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
      )
        .bind(deviceId, auth.row.session_user_id)
        .first<{ id: string; name: string }>();
      if (!owned) {
        return errorResponse(request, env, 404, 'DEVICE_NOT_FOUND', 'Device not found.');
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return errorResponse(request, env, parsed.status, parsed.code, parsed.message);
      }

      if (typeof parsed.body.grant !== 'boolean') {
        return errorResponse(request, env, 400, 'INVALID_CONSENT_ACTION', 'grant must be a boolean.');
      }

      const cmdLimit = await checkRateLimit(
        env.DB,
        {
          bucketKey: `command_create:user:${auth.row.session_user_id}`,
          maxRequests: 60,
          windowMs: RATE_WINDOW_MS,
          blockDurationMs: RATE_BLOCK_MS,
        },
        nowMs
      );
      if (!cmdLimit.allowed) {
        return errorResponse(
          request,
          env,
          429,
          'RATE_LIMITED',
          'Too many command requests. Please wait before trying again.',
          { 'Retry-After': String(cmdLimit.retryAfterSeconds) }
        );
      }

      const spec = CAPABILITY_SPECS[capability];
      const isGrantRequest = parsed.body.grant;
      const commandType = isGrantRequest ? 'REQUEST_CAPABILITY' : 'REVOKE_CAPABILITY';
      const payloadJson = JSON.stringify({ capability });
      const ownerEventKey = isGrantRequest ? 'permissionRequested' : 'permissionRevoked';
      const ownerSeverity = isGrantRequest ? 'info' : 'warning';

      await expireStaleCommands(
        env,
        { deviceId, userId: auth.row.session_user_id, deviceName: owned.name },
        nowIso
      );

      let commandRow: DeviceCommandRow | null = null;
      const applyExistingCommandBatch = async (existing: DeviceCommandRow): Promise<boolean> => {
        const permAuditId = generateId('aud');
        const ownerDetail = isGrantRequest
          ? `Requested ${capability} permission (awaiting Android confirmation)`
          : `Revoked ${capability} backend authorization and queued REVOKE_CAPABILITY (${existing.id})`;

        const capUpdateSql = isGrantRequest
          ? `UPDATE device_capabilities
             SET status = 'awaiting_permission',
                 owner_consent_granted = 0,
                 pending_request_at = ?,
                 note_key = ?,
                 updated_at = ?
             WHERE device_id = ? AND capability_key = ?
               AND EXISTS (
                 SELECT 1 FROM devices
                 WHERE id = ? AND user_id = ? AND revoked_at IS NULL
               )
               AND EXISTS (
                 SELECT 1 FROM device_commands
                 WHERE id = ? AND device_id = ? AND user_id = ?
                   AND status IN ('pending', 'delivered') AND expires_at > ?
               )`
          : `UPDATE device_capabilities
             SET status = 'awaiting_permission',
                 owner_consent_granted = 0,
                 pending_request_at = NULL,
                 last_checked_at = ?,
                 note_key = ?,
                 updated_at = ?
             WHERE device_id = ? AND capability_key = ?
               AND EXISTS (
                 SELECT 1 FROM devices
                 WHERE id = ? AND user_id = ? AND revoked_at IS NULL
               )
               AND EXISTS (
                 SELECT 1 FROM device_commands
                 WHERE id = ? AND device_id = ? AND user_id = ?
                   AND status IN ('pending', 'delivered') AND expires_at > ?
               )`;

        const existingCapCheckSql = isGrantRequest
          ? `EXISTS (
               SELECT 1 FROM device_capabilities
               WHERE device_id = ? AND capability_key = ?
                 AND status = 'awaiting_permission' AND owner_consent_granted = 0
                 AND pending_request_at = ? AND note_key = ? AND updated_at = ?
             )`
          : `EXISTS (
               SELECT 1 FROM device_capabilities
               WHERE device_id = ? AND capability_key = ?
                 AND status = 'awaiting_permission' AND owner_consent_granted = 0
                 AND pending_request_at IS NULL AND last_checked_at = ?
                 AND note_key = ? AND updated_at = ?
             )`;

        const capCheckBindings = [deviceId, capability, nowIso, spec.awaitNoteKey, nowIso];

        const batch = await env.DB.batch([
          env.DB.prepare(capUpdateSql).bind(
            nowIso,
            spec.awaitNoteKey,
            nowIso,
            deviceId,
            capability,
            deviceId,
            auth.row.session_user_id,
            existing.id,
            deviceId,
            auth.row.session_user_id,
            nowIso
          ),
          env.DB.prepare(
            `INSERT INTO audit_logs (
               id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
             )
             SELECT ?, ?, ?, 'permission', ?, ?, ?, ?, ?
             WHERE ${existingCapCheckSql}
               AND EXISTS (
                 SELECT 1 FROM devices
                 WHERE id = ? AND user_id = ? AND revoked_at IS NULL
               )
               AND EXISTS (
                 SELECT 1 FROM device_commands
                 WHERE id = ? AND device_id = ? AND user_id = ?
                   AND status IN ('pending', 'delivered') AND expires_at > ?
               )`
          ).bind(
            permAuditId,
            auth.row.session_user_id,
            deviceId,
            ownerSeverity,
            ownerEventKey,
            ownerDetail,
            auth.row.full_name,
            nowIso,
            ...capCheckBindings,
            deviceId,
            auth.row.session_user_id,
            existing.id,
            deviceId,
            auth.row.session_user_id,
            nowIso
          ),
          buildBatchRollbackAssertion(
            env.DB,
            `EXISTS (
               SELECT 1 FROM device_commands
               WHERE id = ? AND device_id = ? AND user_id = ?
                 AND status IN ('pending', 'delivered') AND expires_at > ?
             )
             AND ${existingCapCheckSql}
             AND NOT EXISTS (
               SELECT 1 FROM audit_logs
               WHERE id = ? AND user_id = ? AND device_id = ? AND event_key = ?
             )`,
            [
              existing.id,
              deviceId,
              auth.row.session_user_id,
              nowIso,
              ...capCheckBindings,
              permAuditId,
              auth.row.session_user_id,
              deviceId,
              ownerEventKey,
            ],
            nowIso
          ),
        ]);

        return (batch[0]?.meta?.changes ?? 0) === 1 && (batch[1]?.meta?.changes ?? 0) === 1;
      };

      try {
        // Attempt atomic single-batch command creation + capability update + both mandatory audit events.
        const existingBefore = await findActiveCommand(env, {
          userId: auth.row.session_user_id,
          deviceId,
          commandType,
          payloadJson,
          nowIso,
        });

        if (existingBefore) {
          const ok = await applyExistingCommandBatch(existingBefore);
          if (ok) {
            commandRow = existingBefore;
          }
        }

        if (!commandRow) {
          const commandId = generateId('cmd');
          const cmdAuditId = generateId('aud');
          const permAuditId = generateId('aud');
          const expiresAt = new Date(nowMs + COMMAND_TTL_MS).toISOString();
          const ownerDetail = isGrantRequest
            ? `Requested ${capability} permission (awaiting Android confirmation)`
            : `Revoked ${capability} backend authorization and queued REVOKE_CAPABILITY (${commandId})`;

          const [cmdInsert, cmdQueuedAuditInsert] = buildCommandEnqueueStatements(env, {
            commandId,
            auditId: cmdAuditId,
            userId: auth.row.session_user_id,
            deviceId,
            commandType,
            payloadJson,
            actor: auth.row.full_name,
            nowIso,
            expiresAt,
          });

          const capUpdateSql = isGrantRequest
            ? `UPDATE device_capabilities
               SET status = 'awaiting_permission',
                   owner_consent_granted = 0,
                   pending_request_at = ?,
                   note_key = ?,
                   updated_at = ?
               WHERE device_id = ? AND capability_key = ?
                 AND EXISTS (
                   SELECT 1 FROM devices
                   WHERE id = ? AND user_id = ? AND revoked_at IS NULL
                 )
                 AND EXISTS (
                   SELECT 1 FROM device_commands
                   WHERE id = ? AND device_id = ? AND user_id = ?
                 )`
            : `UPDATE device_capabilities
               SET status = 'awaiting_permission',
                   owner_consent_granted = 0,
                   pending_request_at = NULL,
                   last_checked_at = ?,
                   note_key = ?,
                   updated_at = ?
               WHERE device_id = ? AND capability_key = ?
                 AND EXISTS (
                   SELECT 1 FROM devices
                   WHERE id = ? AND user_id = ? AND revoked_at IS NULL
                 )
                 AND EXISTS (
                   SELECT 1 FROM device_commands
                   WHERE id = ? AND device_id = ? AND user_id = ?
                 )`;

          const capCheckSql = isGrantRequest
            ? `EXISTS (
                 SELECT 1 FROM device_capabilities
                 WHERE device_id = ? AND capability_key = ?
                   AND status = 'awaiting_permission' AND owner_consent_granted = 0
                   AND pending_request_at = ? AND note_key = ? AND updated_at = ?
               )`
            : `EXISTS (
                 SELECT 1 FROM device_capabilities
                 WHERE device_id = ? AND capability_key = ?
                   AND status = 'awaiting_permission' AND owner_consent_granted = 0
                   AND pending_request_at IS NULL AND last_checked_at = ?
                   AND note_key = ? AND updated_at = ?
               )`;
          const capCheckBindings = [deviceId, capability, nowIso, spec.awaitNoteKey, nowIso];

          try {
            const batchResults = await env.DB.batch([
              cmdInsert,
              env.DB.prepare(capUpdateSql).bind(
                nowIso,
                spec.awaitNoteKey,
                nowIso,
                deviceId,
                capability,
                deviceId,
                auth.row.session_user_id,
                commandId,
                deviceId,
                auth.row.session_user_id
              ),
              cmdQueuedAuditInsert,
              env.DB.prepare(
                `INSERT INTO audit_logs (
                   id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
                 )
                 SELECT ?, ?, ?, 'permission', ?, ?, ?, ?, ?
                 WHERE EXISTS (
                   SELECT 1 FROM device_commands
                   WHERE id = ? AND device_id = ? AND user_id = ?
                 )
                 AND EXISTS (
                   SELECT 1 FROM devices
                   WHERE id = ? AND user_id = ? AND revoked_at IS NULL
                 )`
              ).bind(
                permAuditId,
                auth.row.session_user_id,
                deviceId,
                ownerSeverity,
                ownerEventKey,
                ownerDetail,
                auth.row.full_name,
                nowIso,
                commandId,
                deviceId,
                auth.row.session_user_id,
                deviceId,
                auth.row.session_user_id
              ),
              buildBatchRollbackAssertion(
                env.DB,
                `EXISTS (
                   SELECT 1 FROM device_commands
                   WHERE id = ? AND device_id = ? AND user_id = ?
                 )
                 AND (
                   NOT (${capCheckSql})
                   OR NOT EXISTS (
                     SELECT 1 FROM audit_logs
                     WHERE id = ? AND user_id = ? AND device_id = ? AND event_key = 'commandQueued'
                   )
                   OR NOT EXISTS (
                     SELECT 1 FROM audit_logs
                     WHERE id = ? AND user_id = ? AND device_id = ? AND event_key = ?
                   )
                 )`,
                [
                  commandId,
                  deviceId,
                  auth.row.session_user_id,
                  ...capCheckBindings,
                  cmdAuditId,
                  auth.row.session_user_id,
                  deviceId,
                  permAuditId,
                  auth.row.session_user_id,
                  deviceId,
                  ownerEventKey,
                ],
                nowIso
              ),
            ]);

            if ((batchResults[0]?.meta?.changes ?? 0) === 1) {
              if (
                (batchResults[1]?.meta?.changes ?? 0) !== 1 ||
                (batchResults[2]?.meta?.changes ?? 0) !== 1 ||
                (batchResults[3]?.meta?.changes ?? 0) !== 1
              ) {
                return errorResponse(
                  request,
                  env,
                  500,
                  'CAPABILITY_UPDATE_FAILED',
                  'Capability change could not be completed atomically.'
                );
              }
              commandRow = await env.DB.prepare(
                `SELECT * FROM device_commands WHERE id = ? AND device_id = ? AND user_id = ?`
              )
                .bind(commandId, deviceId, auth.row.session_user_id)
                .first<DeviceCommandRow>();
            }
          } catch (err) {
            if (!isUniqueConstraintError(err)) {
              throw err;
            }
          }
        }

        if (!commandRow) {
          const raceExisting = await findActiveCommand(env, {
            userId: auth.row.session_user_id,
            deviceId,
            commandType,
            payloadJson,
            nowIso,
          });
          if (raceExisting) {
            const ok = await applyExistingCommandBatch(raceExisting);
            if (!ok) {
              const activeDevice = await env.DB.prepare(
                `SELECT id FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
              )
                .bind(deviceId, auth.row.session_user_id)
                .first<{ id: string }>();
              if (!activeDevice) {
                return errorResponse(request, env, 404, 'DEVICE_NOT_FOUND', 'Device not found.');
              }
              return errorResponse(
                request,
                env,
                500,
                'CAPABILITY_UPDATE_FAILED',
                'Capability change could not be completed atomically.'
              );
            }
            commandRow = raceExisting;
          } else {
            const activeDevice = await env.DB.prepare(
              `SELECT id FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
            )
              .bind(deviceId, auth.row.session_user_id)
              .first<{ id: string }>();
            if (!activeDevice) {
              return errorResponse(request, env, 404, 'DEVICE_NOT_FOUND', 'Device not found.');
            }
            return errorResponse(
              request,
              env,
              500,
              'CAPABILITY_UPDATE_FAILED',
              'Capability change could not be completed atomically.'
            );
          }
        }
      } catch (err) {
        if (isBatchInvariantAbortError(err)) {
          return errorResponse(
            request,
            env,
            500,
            'CAPABILITY_UPDATE_FAILED',
            'Capability change could not be completed atomically; no partial changes were committed.'
          );
        }
        throw err;
      }

      const command = mapCommandRow(commandRow);
      const updated = await loadSingleUserDevice(env, auth.row.session_user_id, deviceId, nowMs);
      return jsonResponse(request, env, { ...updated, command }, 200);
    }

    // PATCH /api/devices/:id/policy
    const policyMatch = pathname.match(/^\/api\/devices\/([^/]+)\/policy$/);
    if (request.method === 'PATCH' && policyMatch) {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session is required.');
      }
      const csrfError = await requireCsrf(request, env, auth);
      if (csrfError) return csrfError;

      const deviceId = safeDecodeSegment(policyMatch[1]);
      if (!deviceId || !ID_REGEX.test(deviceId)) {
        return errorResponse(request, env, 400, 'INVALID_DEVICE_ID', 'Invalid device identifier.');
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return errorResponse(request, env, parsed.status, parsed.code, parsed.message);
      }

      if (parsed.body.allowUnattendedAccess === true) {
        return errorResponse(
          request,
          env,
          403,
          'UNATTENDED_ACCESS_FORBIDDEN',
          'Unattended access is permanently disabled by NexaControl security policy.'
        );
      }
      if (
        typeof parsed.body.requirePromptPerSession !== 'boolean' ||
        typeof parsed.body.showPersistentNotification !== 'boolean'
      ) {
        return errorResponse(
          request,
          env,
          400,
          'INVALID_POLICY',
          'requirePromptPerSession and showPersistentNotification must be booleans.'
        );
      }

      const owned = await env.DB.prepare(
        `SELECT id FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
      )
        .bind(deviceId, auth.row.session_user_id)
        .first<{ id: string }>();
      if (!owned) {
        return errorResponse(request, env, 404, 'DEVICE_NOT_FOUND', 'Device not found.');
      }

      const reqPrompt = parsed.body.requirePromptPerSession ? 1 : 0;
      const showNotif = parsed.body.showPersistentNotification ? 1 : 0;
      const policyAuditId = generateId('aud');
      let policyBatch;
      try {
        policyBatch = await env.DB.batch([
          env.DB.prepare(
            `UPDATE devices
             SET require_prompt_per_session = ?,
                 show_persistent_notification = ?,
                 allow_unattended_access = 0,
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
          ).bind(reqPrompt, showNotif, nowIso, deviceId, auth.row.session_user_id),
          env.DB.prepare(
            `INSERT INTO audit_logs (
               id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
             )
             SELECT ?, ?, ?, 'security', 'info', 'policyUpdated', ?, ?, ?
             WHERE EXISTS (
               SELECT 1 FROM devices
               WHERE id = ? AND user_id = ? AND revoked_at IS NULL
                 AND require_prompt_per_session = ? AND show_persistent_notification = ?
                 AND allow_unattended_access = 0 AND updated_at = ?
             )`
          ).bind(
            policyAuditId,
            auth.row.session_user_id,
            deviceId,
            'Updated device consent policy (unattended access remains disabled)',
            auth.row.full_name,
            nowIso,
            deviceId,
            auth.row.session_user_id,
            reqPrompt,
            showNotif,
            nowIso
          ),
          buildBatchRollbackAssertion(
            env.DB,
            `EXISTS (
               SELECT 1 FROM devices
               WHERE id = ? AND user_id = ? AND revoked_at IS NULL
                 AND require_prompt_per_session = ? AND show_persistent_notification = ?
                 AND allow_unattended_access = 0 AND updated_at = ?
             )
             AND NOT EXISTS (
               SELECT 1 FROM audit_logs
               WHERE id = ? AND user_id = ? AND device_id = ? AND event_key = 'policyUpdated'
             )`,
            [
              deviceId,
              auth.row.session_user_id,
              reqPrompt,
              showNotif,
              nowIso,
              policyAuditId,
              auth.row.session_user_id,
              deviceId,
            ],
            nowIso
          ),
        ]);
      } catch (err) {
        if (isBatchInvariantAbortError(err)) {
          return errorResponse(request, env, 500, 'POLICY_UPDATE_FAILED', 'Device policy update could not be recorded atomically.');
        }
        throw err;
      }

      if ((policyBatch[0]?.meta?.changes ?? 0) !== 1) {
        return errorResponse(request, env, 404, 'DEVICE_NOT_FOUND', 'Device not found.');
      }
      if ((policyBatch[1]?.meta?.changes ?? 0) !== 1) {
        return errorResponse(request, env, 500, 'POLICY_UPDATE_FAILED', 'Device policy update could not be recorded atomically.');
      }

      const updated = await loadSingleUserDevice(env, auth.row.session_user_id, deviceId, nowMs);
      return jsonResponse(request, env, updated, 200);
    }

    // POST /api/devices/:id/connection (web cannot forge online status; may only disconnect)
    const connMatch = pathname.match(/^\/api\/devices\/([^/]+)\/connection$/);
    if (request.method === 'POST' && connMatch) {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session is required.');
      }
      const csrfError = await requireCsrf(request, env, auth);
      if (csrfError) return csrfError;

      const deviceId = safeDecodeSegment(connMatch[1]);
      if (!deviceId || !ID_REGEX.test(deviceId)) {
        return errorResponse(request, env, 400, 'INVALID_DEVICE_ID', 'Invalid device identifier.');
      }

      const parsed = await readJsonBody(request);
      if (!parsed.ok) {
        return errorResponse(request, env, parsed.status, parsed.code, parsed.message);
      }

      if (parsed.body.status === 'online') {
        return errorResponse(
          request,
          env,
          403,
          'ONLINE_STATUS_DEVICE_ONLY',
          'Device online status is derived exclusively from authenticated device heartbeats and cannot be set by the web console.'
        );
      }
      if (parsed.body.status !== 'offline' && parsed.body.status !== 'disconnect') {
        return errorResponse(
          request,
          env,
          400,
          'INVALID_CONNECTION_ACTION',
          'Only disconnect (status: "offline") is permitted from the web console.'
        );
      }

      const owned = await env.DB.prepare(
        `SELECT id, name FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
      )
        .bind(deviceId, auth.row.session_user_id)
        .first<{ id: string; name: string }>();
      if (!owned) {
        return errorResponse(request, env, 404, 'DEVICE_NOT_FOUND', 'Device not found.');
      }

      const cmdLimit = await checkRateLimit(
        env.DB,
        {
          bucketKey: `command_create:user:${auth.row.session_user_id}`,
          maxRequests: 60,
          windowMs: RATE_WINDOW_MS,
          blockDurationMs: RATE_BLOCK_MS,
        },
        nowMs
      );
      if (!cmdLimit.allowed) {
        return errorResponse(
          request,
          env,
          429,
          'RATE_LIMITED',
          'Too many command requests. Please wait before trying again.',
          { 'Retry-After': String(cmdLimit.retryAfterSeconds) }
        );
      }

      // Queue DISCONNECT command + both mandatory audit events atomically without falsely
      // marking the phone disconnected before Android acknowledges execution (or stops heartbeating).
      const discPayloadJson = JSON.stringify({ reason: 'owner_requested' });
      await expireStaleCommands(
        env,
        { deviceId, userId: auth.row.session_user_id, deviceName: owned.name },
        nowIso
      );

      let discCommandRow: DeviceCommandRow | null = await findActiveCommand(env, {
        userId: auth.row.session_user_id,
        deviceId,
        commandType: 'DISCONNECT',
        payloadJson: discPayloadJson,
        nowIso,
      });

      try {
        if (discCommandRow) {
          const reqAuditId = generateId('aud');
          const dupDiscBatch = await env.DB.batch([
            env.DB.prepare(
              `INSERT INTO audit_logs (
                 id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
               )
               SELECT ?, ?, ?, 'connection', 'warning', 'disconnectRequested', ?, ?, ?
               WHERE EXISTS (
                 SELECT 1 FROM devices
                 WHERE id = ? AND user_id = ? AND revoked_at IS NULL
               )
               AND EXISTS (
                 SELECT 1 FROM device_commands
                 WHERE id = ? AND device_id = ? AND user_id = ?
                   AND status IN ('pending', 'delivered') AND expires_at > ?
               )`
            ).bind(
              reqAuditId,
              auth.row.session_user_id,
              deviceId,
              `Owner requested disconnect via command (${discCommandRow.id}); awaiting Android acknowledgement`,
              auth.row.full_name,
              nowIso,
              deviceId,
              auth.row.session_user_id,
              discCommandRow.id,
              deviceId,
              auth.row.session_user_id,
              nowIso
            ),
            buildBatchRollbackAssertion(
              env.DB,
              `EXISTS (
                 SELECT 1 FROM devices
                 WHERE id = ? AND user_id = ? AND revoked_at IS NULL
               )
               AND EXISTS (
                 SELECT 1 FROM device_commands
                 WHERE id = ? AND device_id = ? AND user_id = ?
                   AND status IN ('pending', 'delivered') AND expires_at > ?
               )
               AND NOT EXISTS (
                 SELECT 1 FROM audit_logs
                 WHERE id = ? AND user_id = ? AND device_id = ? AND event_key = 'disconnectRequested'
               )`,
              [
                deviceId,
                auth.row.session_user_id,
                discCommandRow.id,
                deviceId,
                auth.row.session_user_id,
                nowIso,
                reqAuditId,
                auth.row.session_user_id,
                deviceId,
              ],
              nowIso
            ),
          ]);
          if ((dupDiscBatch[0]?.meta?.changes ?? 0) !== 1) {
            discCommandRow = null;
          }
        }

        if (!discCommandRow) {
          const commandId = generateId('cmd');
          const cmdAuditId = generateId('aud');
          const reqAuditId = generateId('aud');
          const expiresAt = new Date(nowMs + COMMAND_TTL_MS).toISOString();
          const [cmdInsert, cmdQueuedAudit] = buildCommandEnqueueStatements(env, {
            commandId,
            auditId: cmdAuditId,
            userId: auth.row.session_user_id,
            deviceId,
            commandType: 'DISCONNECT',
            payloadJson: discPayloadJson,
            actor: auth.row.full_name,
            nowIso,
            expiresAt,
          });

          try {
            const discBatch = await env.DB.batch([
              cmdInsert,
              cmdQueuedAudit,
              env.DB.prepare(
                `INSERT INTO audit_logs (
                   id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
                 )
                 SELECT ?, ?, ?, 'connection', 'warning', 'disconnectRequested', ?, ?, ?
                 WHERE EXISTS (
                   SELECT 1 FROM device_commands
                   WHERE id = ? AND device_id = ? AND user_id = ?
                 )
                 AND EXISTS (
                   SELECT 1 FROM devices
                   WHERE id = ? AND user_id = ? AND revoked_at IS NULL
                 )`
              ).bind(
                reqAuditId,
                auth.row.session_user_id,
                deviceId,
                `Owner requested disconnect via command (${commandId}); awaiting Android acknowledgement`,
                auth.row.full_name,
                nowIso,
                commandId,
                deviceId,
                auth.row.session_user_id,
                deviceId,
                auth.row.session_user_id
              ),
              buildBatchRollbackAssertion(
                env.DB,
                `EXISTS (
                   SELECT 1 FROM device_commands
                   WHERE id = ? AND device_id = ? AND user_id = ?
                 )
                 AND (
                   NOT EXISTS (
                     SELECT 1 FROM audit_logs
                     WHERE id = ? AND user_id = ? AND device_id = ? AND event_key = 'commandQueued'
                   )
                   OR NOT EXISTS (
                     SELECT 1 FROM audit_logs
                     WHERE id = ? AND user_id = ? AND device_id = ? AND event_key = 'disconnectRequested'
                   )
                 )`,
                [
                  commandId,
                  deviceId,
                  auth.row.session_user_id,
                  cmdAuditId,
                  auth.row.session_user_id,
                  deviceId,
                  reqAuditId,
                  auth.row.session_user_id,
                  deviceId,
                ],
                nowIso
              ),
            ]);
            if ((discBatch[0]?.meta?.changes ?? 0) === 1) {
              discCommandRow = await env.DB.prepare(
                `SELECT * FROM device_commands WHERE id = ? AND device_id = ? AND user_id = ?`
              )
                .bind(commandId, deviceId, auth.row.session_user_id)
                .first<DeviceCommandRow>();
            }
          } catch (err) {
            if (!isUniqueConstraintError(err)) {
              throw err;
            }
          }
        }

        if (!discCommandRow) {
          const raceExisting = await findActiveCommand(env, {
            userId: auth.row.session_user_id,
            deviceId,
            commandType: 'DISCONNECT',
            payloadJson: discPayloadJson,
            nowIso,
          });
          if (raceExisting) {
            discCommandRow = raceExisting;
          } else {
            const activeDevice = await env.DB.prepare(
              `SELECT id FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
            )
              .bind(deviceId, auth.row.session_user_id)
              .first<{ id: string }>();
            if (!activeDevice) {
              return errorResponse(request, env, 404, 'DEVICE_NOT_FOUND', 'Device not found.');
            }
            return errorResponse(
              request,
              env,
              500,
              'DISCONNECT_REQUEST_FAILED',
              'Disconnect request could not be queued atomically.'
            );
          }
        }
      } catch (err) {
        if (isBatchInvariantAbortError(err)) {
          return errorResponse(
            request,
            env,
            500,
            'DISCONNECT_REQUEST_FAILED',
            'Disconnect request could not be queued atomically; no partial changes were committed.'
          );
        }
        throw err;
      }

      const command = mapCommandRow(discCommandRow);
      const updated = await loadSingleUserDevice(env, auth.row.session_user_id, deviceId, nowMs);
      return jsonResponse(request, env, { ...updated, command }, 200);
    }

    // GET /api/devices/:id/commands
    const cmdListMatch = pathname.match(/^\/api\/devices\/([^/]+)\/commands$/);
    if (request.method === 'GET' && cmdListMatch) {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session is required.');
      }

      const deviceId = safeDecodeSegment(cmdListMatch[1]);
      if (!deviceId || !ID_REGEX.test(deviceId)) {
        return errorResponse(request, env, 400, 'INVALID_DEVICE_ID', 'Invalid device identifier.');
      }

      const owned = await env.DB.prepare(
        `SELECT id, name FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
      )
        .bind(deviceId, auth.row.session_user_id)
        .first<{ id: string; name: string }>();
      if (!owned) {
        return errorResponse(request, env, 404, 'DEVICE_NOT_FOUND', 'Device not found.');
      }

      const limit = parseStrictNonNegativeInt(
        url.searchParams.get('limit'),
        DEFAULT_COMMAND_LIST_LIMIT
      );
      if (limit === null || limit < 1 || limit > MAX_COMMAND_LIST_LIMIT) {
        return errorResponse(
          request,
          env,
          400,
          'INVALID_PAGINATION',
          `limit must be an integer between 1 and ${MAX_COMMAND_LIST_LIMIT}.`
        );
      }

      const offset = parseStrictNonNegativeInt(url.searchParams.get('offset'), 0);
      if (offset === null || offset < 0 || offset > MAX_COMMAND_LIST_OFFSET) {
        return errorResponse(
          request,
          env,
          400,
          'INVALID_PAGINATION',
          `offset must be an integer between 0 and ${MAX_COMMAND_LIST_OFFSET}.`
        );
      }

      const statusParam = url.searchParams.get('status')?.trim() || '';
      if (statusParam && statusParam !== 'all' && !isValidCommandStatus(statusParam)) {
        return errorResponse(request, env, 400, 'INVALID_STATUS', 'Unsupported command status filter.');
      }

      await expireStaleCommands(
        env,
        { deviceId, userId: auth.row.session_user_id, deviceName: owned.name },
        nowIso
      );

      const queryLimit = limit + 1;
      const rows =
        statusParam && statusParam !== 'all'
          ? await env.DB.prepare(
              `SELECT * FROM device_commands
               WHERE device_id = ? AND user_id = ? AND status = ?
               ORDER BY created_at DESC, rowid DESC
               LIMIT ? OFFSET ?`
            )
              .bind(deviceId, auth.row.session_user_id, statusParam, queryLimit, offset)
              .all<DeviceCommandRow>()
          : await env.DB.prepare(
              `SELECT * FROM device_commands
               WHERE device_id = ? AND user_id = ?
               ORDER BY created_at DESC, rowid DESC
               LIMIT ? OFFSET ?`
            )
              .bind(deviceId, auth.row.session_user_id, queryLimit, offset)
              .all<DeviceCommandRow>();

      const allRows = rows.results || [];
      const hasMore = allRows.length > limit;
      const commands = allRows.slice(0, limit).map(mapCommandRow);

      return jsonResponse(request, env, { commands, limit, offset, hasMore }, 200);
    }

    // GET /api/devices/:id/commands/:commandId
    const singleCmdMatch = pathname.match(/^\/api\/devices\/([^/]+)\/commands\/([^/]+)$/);
    if (request.method === 'GET' && singleCmdMatch) {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session is required.');
      }

      const deviceId = safeDecodeSegment(singleCmdMatch[1]);
      const commandId = safeDecodeSegment(singleCmdMatch[2]);
      if (!deviceId || !ID_REGEX.test(deviceId)) {
        return errorResponse(request, env, 400, 'INVALID_DEVICE_ID', 'Invalid device identifier.');
      }
      if (!commandId || !ID_REGEX.test(commandId)) {
        return errorResponse(request, env, 400, 'INVALID_COMMAND_ID', 'Invalid command identifier.');
      }

      const owned = await env.DB.prepare(
        `SELECT id, name FROM devices WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
      )
        .bind(deviceId, auth.row.session_user_id)
        .first<{ id: string; name: string }>();
      if (!owned) {
        return errorResponse(request, env, 404, 'DEVICE_NOT_FOUND', 'Device not found.');
      }

      await expireStaleCommands(
        env,
        { deviceId, userId: auth.row.session_user_id, deviceName: owned.name },
        nowIso
      );

      const cmdRow = await env.DB.prepare(
        `SELECT * FROM device_commands WHERE id = ? AND device_id = ? AND user_id = ?`
      )
        .bind(commandId, deviceId, auth.row.session_user_id)
        .first<DeviceCommandRow>();
      if (!cmdRow) {
        return errorResponse(request, env, 404, 'COMMAND_NOT_FOUND', 'Command not found.');
      }

      return jsonResponse(request, env, mapCommandRow(cmdRow), 200);
    }

    // GET /api/devices/:id and DELETE /api/devices/:id
    const singleMatch = pathname.match(/^\/api\/devices\/([^/]+)$/);
    if (singleMatch && (request.method === 'GET' || request.method === 'DELETE')) {
      const auth = await authenticateRequest(request, env, nowMs);
      if (!auth) {
        return errorResponse(request, env, 401, 'UNAUTHORIZED', 'Valid session is required.');
      }

      const deviceId = safeDecodeSegment(singleMatch[1]);
      if (!deviceId || !ID_REGEX.test(deviceId)) {
        return errorResponse(request, env, 400, 'INVALID_DEVICE_ID', 'Invalid device identifier.');
      }

      if (request.method === 'GET') {
        const device = await loadSingleUserDevice(env, auth.row.session_user_id, deviceId, nowMs);
        if (!device) {
          return errorResponse(request, env, 404, 'DEVICE_NOT_FOUND', 'Device not found.');
        }
        return jsonResponse(request, env, device, 200);
      }

      const csrfError = await requireCsrf(request, env, auth);
      if (csrfError) return csrfError;

      const removeAuditId = generateId('aud');
      let deleteBatch;
      try {
        deleteBatch = await env.DB.batch([
          env.DB.prepare(
            `UPDATE devices
             SET revoked_at = ?, credential_hash = NULL, last_disconnected_at = ?, updated_at = ?
             WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
          ).bind(nowIso, nowIso, nowIso, deviceId, auth.row.session_user_id),
          env.DB.prepare(
            `INSERT INTO audit_logs (
               id, user_id, device_id, category, severity, event_key, detail_text, actor, created_at
             )
             SELECT ?, ?, ?, 'pairing', 'warning', 'deviceRemoved', ?, ?, ?
             WHERE EXISTS (
               SELECT 1 FROM devices
               WHERE id = ? AND user_id = ? AND revoked_at = ?
             )`
          ).bind(
            removeAuditId,
            auth.row.session_user_id,
            deviceId,
            'Device removed and device credential revoked',
            auth.row.full_name,
            nowIso,
            deviceId,
            auth.row.session_user_id,
            nowIso
          ),
          buildBatchRollbackAssertion(
            env.DB,
            `EXISTS (
               SELECT 1 FROM devices
               WHERE id = ? AND user_id = ? AND revoked_at = ?
             )
             AND NOT EXISTS (
               SELECT 1 FROM audit_logs
               WHERE id = ? AND user_id = ? AND device_id = ? AND event_key = 'deviceRemoved'
             )`,
            [
              deviceId,
              auth.row.session_user_id,
              nowIso,
              removeAuditId,
              auth.row.session_user_id,
              deviceId,
            ],
            nowIso
          ),
        ]);
      } catch (err) {
        if (isBatchInvariantAbortError(err)) {
          return errorResponse(request, env, 500, 'DEVICE_REMOVE_FAILED', 'Device removal could not be audited atomically.');
        }
        throw err;
      }

      if ((deleteBatch[0]?.meta?.changes ?? 0) === 0) {
        return errorResponse(request, env, 404, 'DEVICE_NOT_FOUND', 'Device not found.');
      }
      if ((deleteBatch[1]?.meta?.changes ?? 0) !== 1) {
        return errorResponse(request, env, 500, 'DEVICE_REMOVE_FAILED', 'Device removal could not be audited.');
      }

      const remaining = await loadUserDevices(env, auth.row.session_user_id, nowMs);
      return jsonResponse(request, env, remaining, 200);
    }

    return errorResponse(request, env, 404, 'NOT_FOUND', 'API endpoint not found.');
  };
}

export const handleDevicesRequest = createDevicesHandler();
