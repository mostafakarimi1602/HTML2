-- Additive migration extending existing 0001-0003 NexaControl D1 schema.
-- Preserves all existing users, password hashes, sessions, email_verifications,
-- and password_reset_tokens without dropping, recreating, or resetting any table.

-- Extend users table with salted PBKDF2 metadata and registration channel.
-- Existing rows receive safe defaults and keep their original password_hash intact.
ALTER TABLE users ADD COLUMN password_salt TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN password_iterations INTEGER NOT NULL DEFAULT 100000;
ALTER TABLE users ADD COLUMN registered_via TEXT NOT NULL DEFAULT 'android'
    CHECK (registered_via IN ('android'));

-- Extend sessions table with client/device metadata (reusing existing last_seen_at and user_agent).
ALTER TABLE sessions ADD COLUMN client TEXT NOT NULL DEFAULT 'web'
    CHECK (client IN ('android', 'web'));
ALTER TABLE sessions ADD COLUMN device_label TEXT NOT NULL DEFAULT 'Web Browser';
ALTER TABLE sessions ADD COLUMN ip_masked TEXT NOT NULL DEFAULT 'unknown';

CREATE INDEX IF NOT EXISTS idx_sessions_user_active ON sessions(user_id, revoked_at, expires_at);

-- Add expiry index for existing password_reset_tokens table.
CREATE INDEX IF NOT EXISTS idx_password_reset_expires ON password_reset_tokens(expires_at);

-- New table: D1-backed rate limiting buckets for authentication endpoints.
CREATE TABLE IF NOT EXISTS rate_limits (
    bucket_key TEXT PRIMARY KEY,
    count INTEGER NOT NULL DEFAULT 0,
    window_started_at INTEGER NOT NULL,
    blocked_until INTEGER
);

-- New table: per-user authentication and security audit trail.
CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    category TEXT NOT NULL
        CHECK (category IN ('pairing', 'connection', 'permission', 'security', 'account', 'billing')),
    severity TEXT NOT NULL DEFAULT 'info'
        CHECK (severity IN ('info', 'warning', 'critical')),
    event_key TEXT NOT NULL,
    detail_text TEXT NOT NULL,
    actor TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created ON audit_logs(user_id, created_at DESC);
