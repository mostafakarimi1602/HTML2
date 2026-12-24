-- Additive migration hardening device command queue de-duplication.
-- Preserves all existing tables, records, and constraints from migrations 0001-0006.
-- Do NOT modify or reset earlier migration files.

-- Prevent concurrent enqueue requests from inserting duplicate active commands
-- for the same device, owner, command type, and canonical payload.
CREATE UNIQUE INDEX IF NOT EXISTS idx_device_commands_active_unique
    ON device_commands(device_id, user_id, command_type, payload_json)
    WHERE status IN ('pending', 'delivered');
