-- Sessions become the account's device list (docs/architecture/sync-engine.md).
-- Each session is one signed-in device: a public random `id` names it in the
-- list and in DELETE /v1/devices/:id (the token hash is the credential's
-- digest and never leaves the relay), the device's own name and platform
-- label it, and `last_seen_at` says when it last reached the relay — written
-- at most every 15 minutes per session, so it costs no write per request.
ALTER TABLE sessions ADD COLUMN id TEXT;
ALTER TABLE sessions ADD COLUMN device_name TEXT;
ALTER TABLE sessions ADD COLUMN device_platform TEXT;
ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;

-- Sessions from before this migration: an id each, last seen when created.
UPDATE sessions SET id = lower(hex(randomblob(16))) WHERE id IS NULL;
UPDATE sessions SET last_seen_at = created_at WHERE last_seen_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_sessions_id ON sessions (id);

-- A watch or billing ticket remembers the session that minted it, so signing
-- that device out also spends its tickets. Tickets minted before this
-- migration carry none and simply expire (60 s / 15 min).
ALTER TABLE watch_tickets ADD COLUMN session_id TEXT;
CREATE INDEX IF NOT EXISTS ix_watch_tickets_session ON watch_tickets (session_id);
