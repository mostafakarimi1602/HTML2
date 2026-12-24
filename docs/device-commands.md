# NexaControl Device Command Queue Contract

> **Scope note:** This document describes the website + Cloudflare Worker backend contract (`migrations/0006_device_commands.sql`, `migrations/0007_command_dedupe_and_recovery.sql`, `worker/deviceCommands.ts`, `worker/devices.ts`). Android command execution is **not** implemented by changes to this website repository and must be completed and verified in the separate Android application project.

## 1. Command Lifecycle

Every remote request from the web console creates a durable row in `device_commands` scoped to `(device_id, user_id)`:

```
pending -> delivered -> succeeded
                     -> failed
pending/delivered    -> failed   (INVALID_COMMAND_STATE when stored payload fails validation)
pending/delivered    -> expired
```

- **TTL (`COMMAND_TTL_MS`)**: 10 minutes from creation.
- **De-duplication**: Enqueuing an identical active (`pending` or `delivered`, non-expired) command with the same `(device_id, user_id, command_type, payload_json)` returns the existing row instead of duplicating work or audit logs. Both conditional SQL inside `env.DB.batch` and the additive partial unique index `idx_device_commands_active_unique` (`migrations/0007_command_dedupe_and_recovery.sql`) enforce this under concurrent requests.
- **Delivery != Execution**: Transitioning `pending -> delivered` on a heartbeat only records that the server handed the command to the authenticated phone. Only a valid `POST /api/device/commands/:id/ack` with `status: "succeeded"` sets `status = "succeeded"`.
- **Expiration**: Commands past `expires_at` are lazily transitioned to `expired` (with at most one `commandExpired` audit log via atomic `env.DB.batch` and `instr(detail_text, '(' || ? || ')') > 0` de-duplication) on heartbeat, command list/detail reads, enqueue, and acknowledgement attempts. Expired commands return `409 COMMAND_EXPIRED` and can never be executed.
- **Fail-Closed Invalid Stored Payloads**: Before any delivery or acknowledgement, stored `payload_json` is strictly validated via `parseStoredCommandPayload`. Malformed JSON or schema-violating payloads are **never** synthesized into default values and **never** delivered. On heartbeat, such rows are atomically marked `failed` with `error_code = 'INVALID_COMMAND_STATE'` and a safe diagnostic `commandFailed` audit event (without raw payload content or secrets). Owner read responses return `payload: null` and `payloadInvalid: true`.

## 2. Allowed Command Types & Payload Schemas

Arbitrary shell commands, scripts, and unvalidated JSON payloads are forbidden. Only three allowlisted command types exist:

| `commandType` | `payload` schema | Backend effect on creation |
| --- | --- | --- |
| `REQUEST_CAPABILITY` | `{ "capability": "<supported_key>" }` | Sets capability to `awaiting_permission`, `owner_consent_granted = 0`. Never marks `connected`. |
| `REVOKE_CAPABILITY` | `{ "capability": "<supported_key>" }` | Immediately clears backend authorization (`owner_consent_granted = 0`) and queues stop command for Android. |
| `DISCONNECT` | `{ "reason": "owner_requested" }` | Keeps `last_disconnected_at` unchanged until Android acknowledges execution (or stops heartbeating). |

Supported capability keys: `screenMirroring`, `location`, `camera`, `contacts`, `sms`, `gallery`, `files`, `appNotifications`.

## 3. Heartbeat Response Contract

`POST /api/device/heartbeat` requires `Authorization: Device <deviceCredential>`.

The heartbeat update itself verifies `(meta.changes === 1)` against `revoked_at IS NULL`; if the device was concurrently revoked, the Worker immediately returns `401 DEVICE_UNAUTHORIZED` without delivering any command or writing delivery audit logs.

```json
{
  "ok": true,
  "status": "online",
  "lastHeartbeatAt": "2026-12-24T12:00:00.000Z",
  "onlineWindowSeconds": 120,
  "consentPolicy": {
    "requirePromptPerSession": true,
    "showPersistentNotification": true,
    "allowUnattendedAccess": false
  },
  "commands": [
    {
      "id": "cmd_...",
      "commandType": "REQUEST_CAPABILITY",
      "payload": { "capability": "location" },
      "createdAt": "2026-12-24T11:59:30.000Z",
      "expiresAt": "2026-12-24T12:09:30.000Z"
    }
  ]
}
```

- **At-least-once delivery**: Commands may be delivered more than once if a heartbeat response drops or times out before the device acknowledges completion. The Android client must deduplicate and handle commands idempotently by `id`.
- Returns at most **10** active commands per heartbeat (`MAX_COMMANDS_PER_HEARTBEAT`), oldest first.
- **Re-delivery cooldown (`COMMAND_REDELIVERY_COOLDOWN_MS`)**: **30 seconds**. Rapid or concurrent heartbeats inside the cooldown window do not re-send already-delivered commands and do not burn retry budget.
- Caps delivery attempts at **25** per command (`MAX_DELIVERY_ATTEMPTS`), covering the full 10-minute TTL at the 30-second cooldown with margin.
- First delivery (`pending -> delivered`) and the single `commandDelivered` audit log run atomically inside `env.DB.batch` with active-device and `attempt_count = 1` guards so concurrent heartbeats log `commandDelivered` exactly once.
- Never includes credential hashes, pairing codes, raw invalid payloads, or user session tokens.

## 4. Acknowledgement Contract

`POST /api/device/commands/:id/ack` requires `Authorization: Device <deviceCredential>`.

Ownership is always derived from the authenticated device credential (`WHERE id = ? AND device_id = ? AND user_id = ?`). Any mismatched `deviceId` in the JSON body is rejected with `400 DEVICE_ID_MISMATCH`.

Acknowledgements are accepted **only** for commands currently in `status = "delivered"` (or idempotently for already completed `succeeded`/`failed` commands belonging to an active device). A `pending` command cannot be acknowledged before it has been delivered.

The command completion update, optional capability/device side effect update, and completion audit log (`commandSucceeded` / `commandFailed`) execute atomically inside a single `env.DB.batch`, each guarded by active-device checks and `instr(detail_text, '(' || ? || ')') > 0`. Every statement in the batch must report `meta.changes === 1`; otherwise the Worker returns `500 COMMAND_ACK_FAILED` without reporting partial success.

### Success acknowledgement
```json
{
  "status": "succeeded",
  "commandType": "DISCONNECT",
  "result": {
    "sessionStopped": true,
    "resourcesReleased": true
  }
}
```

Required and optional `result` fields per command type:
- `REQUEST_CAPABILITY`: `{ "appConsentGranted": boolean, "osPermissionGranted": boolean, "sessionReady"?: boolean }`
  - Backend only marks the capability `connected` (`owner_consent_granted = 1`) when **both** `appConsentGranted` and `osPermissionGranted` are `true`.
- `REVOKE_CAPABILITY`: `{ "operationStopped": true, "osPermissionRevoked"?: boolean }`
  - `operationStopped` must be `true` for success. Stopping app-level access does not automatically revoke an Android OS permission.
- `DISCONNECT`: `{ "sessionStopped": true, "resourcesReleased"?: boolean }`
  - `sessionStopped` must be `true` for success. Sets `devices.last_disconnected_at` so derived status becomes `offline`.

Optional boolean fields (`sessionReady`, `osPermissionRevoked`, `resourcesReleased`) are **preserved as omitted (`undefined`)** when the Android client does not report them, rather than being silently coerced to `false`. The dashboard displays explicit `true`, explicit `false`, and unreported states distinctly.

### Failure acknowledgement
```json
{
  "status": "failed",
  "errorCode": "USER_CANCELLED"
}
```

Allowed `errorCode` values: `PERMISSION_DENIED`, `USER_CANCELLED`, `UNSUPPORTED_BY_OS`, `OPERATION_NOT_ACTIVE`, `CAPABILITY_UNAVAILABLE`, `RESOURCE_BUSY`, `SESSION_NOT_FOUND`, `SECURITY_POLICY_BLOCKED`, `INVALID_COMMAND_STATE`, `TIMEOUT`, `INTERNAL_CLIENT_ERROR`.

### Responses
- `200 { ok: true, idempotent: false|true, command, device }` — repeated acknowledgements of an already-completed (`succeeded` or `failed`) command return `idempotent: true` with no duplicate audit entry or side effects.
- `401 DEVICE_UNAUTHORIZED` — invalid, missing, or concurrently revoked device credential.
- `409 COMMAND_NOT_DELIVERED` — command is still `pending` and has not yet been delivered via heartbeat.
- `409 COMMAND_EXPIRED` — command expired before execution acknowledgement.
- `409 INVALID_COMMAND_STATE` — command is in an unexpected state or its stored payload failed strict validation.
- `404 COMMAND_NOT_FOUND` — command does not exist or belongs to another device/user.
- `400` — malformed body, unknown status/error code, missing required result flags, or mismatched `commandType`/`deviceId`.
- `500 COMMAND_ACK_FAILED` — atomic acknowledgement batch did not persist expected side effects or audit log.

## 5. Owner Command Status Endpoints

- `GET /api/devices/:id/commands?limit=30&offset=0&status=all` — bounded pagination (`limit` 1–100, `offset` 0–10000), optional `status` filter, returns `{ commands, limit, offset, hasMore }`.
- `GET /api/devices/:id/commands/:commandId` — single command lookup scoped to the authenticated owner and device.

## 6. Offline Behavior

- When a device is offline, commands remain `pending` until the phone sends a heartbeat or the command expires (10 minutes).
- The web dashboard explicitly displays **Phone offline · not yet received** and never claims remote execution completed.

## 7. Pairing, Device Removal & Credential Revocation

- **Pairing atomicity (`POST /api/devices/pair`)**: Consuming the single-use pairing code, inserting the device row, linking `paired_device_id`, inserting all 8 capability rows, and writing the `devicePaired` audit log execute inside a single `env.DB.batch`. Every statement must report `meta.changes === 1`. If the pairing code was already consumed or expired, the Worker returns `400 INVALID_PAIRING_CODE`; if a subsequent batch step fails to persist, the device is disabled via compensating update (`revoked_at = nowIso, credential_hash = NULL`) and `500 PAIRING_FAILED` is returned without returning `deviceCredential`.
- **Credential & pairing code storage**: Pairing codes (`nexacontrol-pair-v1:`) and device credentials (`nexacontrol-devcred-v1:`) are stored as **SHA-256 hashes with fixed domain-separation prefixes** (not per-record random salts). Plaintext values are never stored or returned in listing endpoints.
- **Device removal (`DELETE /api/devices/:id`)**: Atomically sets `revoked_at`, clears `credential_hash = NULL`, and writes the `deviceRemoved` audit log inside a single `env.DB.batch`. Credentials are **never** kept alive to wait for an acknowledgement. Removing a device revokes that device's credential only — it does **not** sign out the owner's browser or Android account sessions.
- **Android responsibility**: When any device endpoint (`heartbeat`, `disconnect`, `consent`, or `commands/:id/ack`) returns `401 DEVICE_UNAUTHORIZED`, the Android app must immediately stop all active NexaControl operations and foreground services, clear its local device credential/session, and show the owner that the device was unpaired.

## 8. Android Client Responsibilities (Separate Repository)

1. Persist `deviceCredential` securely (Android Keystore-backed storage) and send it via `Authorization: Device <credential>`.
2. Poll `POST /api/device/heartbeat` periodically while paired and process each command idempotently by `id` (at-least-once delivery).
3. For `REQUEST_CAPABILITY`, display an explicit owner consent prompt and request the Android OS permission only after user action; report both flags honestly via `/ack`.
4. For `REVOKE_CAPABILITY`, immediately stop the active feature/service and release resources; only set `osPermissionRevoked: true` if verified through an official Android API. Omit `osPermissionRevoked` if unverifiable instead of sending `false`.
5. For `DISCONNECT`, stop active remote sessions and acknowledge via `/ack` (and/or call `POST /api/device/disconnect`).
6. Treat `401 DEVICE_UNAUTHORIZED` as immediate revocation and terminate local operations.

## 9. Security Boundaries

- Strict per-user and per-device SQL scoping on all command queries, deliveries, and acknowledgements.
- Cookie mutations require trusted `Origin` and session-bound `X-CSRF-Token`.
- Rate limits protect command creation (60/15m per user), heartbeat (120/min per IP), and acknowledgements (120/min per IP and per device).
- `allowUnattendedAccess` remains permanently `false` at both API and SQL `CHECK` constraint layers.
- App-level consent is distinct from Android OS runtime permission; client-reported flags (`osPermissionGranted`, `osPermissionRevoked`, `resourcesReleased`, `sessionReady`) are informational and not independent cryptographic proof of Android OS state.
- Atomic `env.DB.batch` writes protect command transitions, pairing, and device removal against partial persistence when a step fails.
