-- This connect DB statement should be updated with whatever PGDATABASE is
\connect logger
CREATE TABLE messages ( id TEXT PRIMARY KEY, author_id TEXT NOT NULL, content TEXT, attachment_b64 TEXT, ts TIMESTAMPTZ );
CREATE INDEX IF NOT EXISTS messages_ts_idx ON messages (ts);
CREATE TABLE guilds ( id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, ignored_channels TEXT[], disabled_events TEXT[], event_logs JSON, log_bots BOOL, custom_settings JSON );