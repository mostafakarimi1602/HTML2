-- Additive migration adding device management, capability consent tracking,
-- single-use pairing codes, and optional device linking on audit_logs.
-- Preserves all existing users, sessions, tokens, rate_limits, and audit_logs.

CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    model TEXT NOT NULL,
    manufacturer TEXT NOT NULL DEFAULT 'Unknown',
    android_version TEXT NOT NULL,
    app_client_version TEXT NOT NULL,
    owner_label TEXT NOT NULL DEFAULT '',
    pairing_code_ref TEXT NOT NULL DEFAULT '',
    credential_hash TEXT UNIQUE,
    paired_at TEXT NOT NULL,
    last_heartbeat_at TEXT,
    last_disconnected_at TEXT,
    battery_level INTEGER
        CHECK (battery_level IS NULL OR (battery_level >= 0 AND battery_level <= 100)),
    is_charging INTEGER
        CHECK (is_charging IS NULL OR is_charging IN (0, 1)),
    connection_type TEXT NOT NULL DEFAULT 'unknown'
        CHECK (connection_type IN ('wifi', 'cellular', 'unknown')),
    require_prompt_per_session INTEGER NOT NULL DEFAULT 1
        CHECK (require_prompt_per_session IN (0, 1)),
    show_persistent_notification INTEGER NOT NULL DEFAULT 1
        CHECK (show_persistent_notification IN (0, 1)),
    allow_unattended_access INTEGER NOT NULL DEFAULT 0
        CHECK (allow_unattended_access = 0),
    revoked_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_devices_user_active
    ON devices(user_id, revoked_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_devices_user_heartbeat
    ON devices(user_id, last_heartbeat_at DESC);
CREATE INDEX IF NOT EXISTS idx_devices_credential_hash
    ON devices(credential_hash);

CREATE TABLE IF NOT EXISTS device_capabilities (
    device_id TEXT NOT NULL,
    capability_key TEXT NOT NULL
        CHECK (capability_key IN (
            'screenMirroring',
            'location',
            'camera',
            'contacts',
            'sms',
            'gallery',
            'files',
            'appNotifications'
        )),
    status TEXT NOT NULL DEFAULT 'awaiting_permission'
        CHECK (status IN ('connected', 'awaiting_permission', 'unavailable')),
    permission_name TEXT NOT NULL,
    owner_consent_granted INTEGER NOT NULL DEFAULT 0
        CHECK (owner_consent_granted IN (0, 1)),
    requires_live_session INTEGER NOT NULL DEFAULT 0
        CHECK (requires_live_session IN (0, 1)),
    pending_request_at TEXT,
    last_checked_at TEXT,
    note_key TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (device_id, capability_key),
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS device_pairing_codes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    code_hash TEXT NOT NULL UNIQUE,
    device_name_hint TEXT NOT NULL DEFAULT '',
    owner_label_hint TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    revoked_at TEXT,
    paired_device_id TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (paired_device_id) REFERENCES devices(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_pairing_codes_user_active
    ON device_pairing_codes(user_id, used_at, expires_at);
CREATE INDEX IF NOT EXISTS idx_pairing_codes_expires
    ON device_pairing_codes(expires_at);

-- Extend existing audit_logs table with optional device reference so device
-- events reuse the single existing audit trail without duplicating tables.
ALTER TABLE audit_logs ADD COLUMN device_id TEXT REFERENCES devices(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_device
    ON audit_logs(user_id, device_id);
