-- Additive migration introducing a durable, owner-scoped device command queue.
-- Preserves all existing tables, records, and foreign key relationships from 0001-0005.

CREATE TABLE IF NOT EXISTS device_commands (
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    command_type TEXT NOT NULL
        CHECK (command_type IN ('REQUEST_CAPABILITY', 'REVOKE_CAPABILITY', 'DISCONNECT')),
    payload_json TEXT NOT NULL DEFAULT '{}'
        CHECK (length(payload_json) <= 1024),
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'delivered', 'succeeded', 'failed', 'expired')),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    delivered_at TEXT,
    acknowledged_at TEXT,
    completed_at TEXT,
    result_json TEXT
        CHECK (result_json IS NULL OR length(result_json) <= 1024),
    error_code TEXT
        CHECK (error_code IS NULL OR length(error_code) <= 64),
    attempt_count INTEGER NOT NULL DEFAULT 0
        CHECK (attempt_count >= 0),
    updated_at TEXT NOT NULL,
    FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_device_commands_device_pending
    ON device_commands(device_id, status, expires_at, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_device_commands_user_history
    ON device_commands(user_id, device_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_device_commands_expires
    ON device_commands(status, expires_at);
