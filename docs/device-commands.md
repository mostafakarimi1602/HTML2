# NexaControl Device Command Queue Contract

> **Scope note:** This document describes the website + Cloudflare Worker backend contract (`migrations/0006_device_commands.sql`, `worker/deviceCommands.ts`, `worker/devices.ts`). Android command execution is **not** implemented by changes to this website repository and must be completed and verified in the separate Android application project.

## 1. Command Lifecycle

Every remote request from the web console creates a durable row in `device_commands` scoped to `(device_id, user_id)`:

```
pending -> delivered -> succeeded
                     -> failed
pending/delivered    -> expired
```

- **TTL (`COMMAND_TTL_MS`)**: 10 minutes from creation.
- **De-duplication**: Enqueuing an identical active (`pending` or `delivered`, non-expired) command with the same `(device_id, user_id, command_type, payload_json)` returns the existing row instead of duplicating work.
- **Delivery != Execution**: Transitioning `pending -> delivered` on a heartbeat only records that the server handed the command to the authenticated phone. Only a valid `POST /api/device/commands/:id/ack` with `status: "succeeded"` sets `status = "succeeded"`.
- **Expiration**: Commands past `expires_at` are lazily transitioned to `expired` (with a single `commandExpired` audit log via conditional `UPDATE`) on heartbeat, command list/detail reads, enqueue, and acknowledgement attempts. Expired commands return `409 COMMAND_EXPIRED` and can never be executed.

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

- Returns at most **10** active commands per heartbeat (`MAX_COMMANDS_PER_HEARTBEAT`), oldest first.
- Caps idempotent re-delivery attempts at **20** per command (`MAX_DELIVERY_ATTEMPTS`).
- First delivery (`pending -> delivered`) uses a conditional `UPDATE` so concurrent heartbeats log `commandDelivered` exactly once.
- Never includes credential hashes, pairing codes, or user session tokens.

## 4. Acknowledgement Contract

`POST /api/device/commands/:id/ack` requires `Authorization: Device <deviceCredential>`.

Ownership is always derived from the authenticated device credential (`WHERE id = ? AND device_id = ? AND user_id = ?`). Any mismatched `deviceId` in the JSON body is rejected with `400 DEVICE_ID_MISMATCH`.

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

Required `result` fields per command type:
- `REQUEST_CAPABILITY`: `{ "appConsentGranted": boolean, "osPermissionGranted": boolean, "sessionReady"?: boolean }`
  - Backend only marks the capability `connected` (`owner_consent_granted = 1`) when **both** `appConsentGranted` and `osPermissionGranted` are `true`.
- `REVOKE_CAPABILITY`: `{ "operationStopped": true, "osPermissionRevoked"?: boolean }`
  - `operationStopped` must be `true` for success. Stopping app-level access does not automatically revoke an Android OS permission; `osPermissionRevoked` defaults to `false` unless verified by Android.
- `DISCONNECT`: `{ "sessionStopped": true, "resourcesReleased"?: boolean }`
  - `sessionStopped` must be `true` for success. Sets `devices.last_disconnected_at` so derived status becomes `offline`.

### Failure acknowledgement
```json
{
  "status": "failed",
  "errorCode": "USER_CANCELLED"
}
```

Allowed `errorCode` values: `PERMISSION_DENIED`, `USER_CANCELLED`, `UNSUPPORTED_BY_OS`, `OPERATION_NOT_ACTIVE`, `CAPABILITY_UNAVAILABLE`, `RESOURCE_BUSY`, `SESSION_NOT_FOUND`, `SECURITY_POLICY_BLOCKED`, `INVALID_COMMAND_STATE`, `TIMEOUT`, `INTERNAL_CLIENT_ERROR`.

### Responses
- `200 { ok: true, idempotent: false|true, command, device }` — repeated acknowledgements of an already-completed command return `idempotent: true` with no duplicate audit entry or side effects.
- `409 COMMAND_EXPIRED` — command expired before execution acknowledgement.
- `404 COMMAND_NOT_FOUND` — command does not exist or belongs to another device/user.
- `400` — malformed body, unknown status/error code, missing result flags, or mismatched `commandType`/`deviceId`.

## 5. Owner Command Status Endpoints

- `GET /api/devices/:id/commands?limit=30&offset=0&status=all` — bounded pagination (`limit` 1–100, `offset` 0–10000), optional `status` filter, returns `{ commands, limit, offset, hasMore }`.
- `GET /api/devices/:id/commands/:commandId` — single command lookup scoped to the authenticated owner and device.

## 6. Offline Behavior

- When a device is offline, commands remain `pending` until the phone sends a heartbeat or the command expires (10 minutes).
- The web dashboard explicitly displays **Phone offline · not yet received** and never claims remote execution completed.

## 7. Device Removal & Credential Revocation

- `DELETE /api/devices/:id` immediately sets `revoked_at` and clears `credential_hash = NULL`. Credentials are **never** kept alive to wait for an acknowledgement.
- **Android responsibility**: When any device endpoint (`heartbeat`, `disconnect`, `consent`, or `commands/:id/ack`) returns `401 DEVICE_UNAUTHORIZED`, the Android app must immediately stop all active NexaControl operations and foreground services, clear its local device credential/session, and show the owner that the device was unpaired.

## 8. Android Client Responsibilities (Separate Repository)

1. Persist `deviceCredential` securely (Android Keystore-backed storage) and send it via `Authorization: Device <credential>`.
2. Poll `POST /api/device/heartbeat` periodically while paired and process each command idempotently by `id`.
3. For `REQUEST_CAPABILITY`, display an explicit owner consent prompt and request the Android OS permission only after user action; report both flags honestly via `/ack`.
4. For `REVOKE_CAPABILITY`, immediately stop the active feature/service and release resources; only set `osPermissionRevoked: true` if verified through an official Android API.
5. For `DISCONNECT`, stop active remote sessions and acknowledge via `/ack` (and/or call `POST /api/device/disconnect`).
6. Treat `401 DEVICE_UNAUTHORIZED` as immediate revocation and terminate local operations.

## 9. Security Boundaries

- Strict per-user and per-device SQL scoping on all command queries, deliveries, and acknowledgements.
- Cookie mutations require trusted `Origin` and session-bound `X-CSRF-Token`.
- Rate limits protect command creation (60/15m per user), heartbeat (120/min per IP), and acknowledgements (120/min per IP and per device).
- `allowUnattendedAccess` remains permanently `false` at both API and SQL `CHECK` constraint layers.
- A client-reported permission flag is informational and not independent cryptographic proof of Android OS state.
