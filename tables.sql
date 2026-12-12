-- This connect DB statement should be updated with whatever PGDATABASE is
\connect logger
CREATE TABLE messages ( id TEXT PRIMARY KEY, author_id TEXT NOT NULL, content TEXT, attachment_b64 TEXT, ts TIMESTAMPTZ );
CREATE INDEX IF NOT EXISTS messages_ts_idx ON messages (ts);
CREATE TABLE IF NOT EXISTS message_attachments ( id SERIAL PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, att_index SMALLINT NOT NULL DEFAULT 0, filename TEXT NOT NULL, content_type TEXT NOT NULL, data BYTEA NOT NULL, UNIQUE (message_id, att_index) );
CREATE UNIQUE INDEX IF NOT EXISTS message_attachments_msg_idx_uniq ON message_attachments (message_id, att_index);
CREATE TABLE guilds ( id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, ignored_channels TEXT[], disabled_events TEXT[], event_logs JSON, log_bots BOOL, custom_settings JSON, features JSONB DEFAULT '{}'::jsonb, ignored_users TEXT[] DEFAULT '{}' );