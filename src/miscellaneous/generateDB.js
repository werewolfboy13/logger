const { Pool } = require('pg')

require('dotenv').config()

function poolConfig (env) {
  return {
    user: env.PGUSER,
    host: env.PGHOST,
    database: env.PGDATABASE || 'logger',
    password: env.PGPASSWORD,
    port: env.PGPORT ? Number.parseInt(env.PGPORT, 10) : 5432,
    // Fail in 10 s, not after the operating system's TCP timeout, when the host drops packets.
    connectionTimeoutMillis: 10000
  }
}

// Creates the tables, columns and indexes if they do not exist.
async function ensureTables (pool) {
  await pool.query('CREATE TABLE IF NOT EXISTS messages ( id TEXT PRIMARY KEY, author_id TEXT NOT NULL, content TEXT, attachment_b64 TEXT, ts TIMESTAMPTZ )')
  await pool.query('CREATE INDEX IF NOT EXISTS messages_ts_idx ON messages (ts)')
  await pool.query('CREATE TABLE IF NOT EXISTS message_attachments ( id SERIAL PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, att_index SMALLINT NOT NULL DEFAULT 0, filename TEXT NOT NULL, content_type TEXT NOT NULL, data BYTEA NOT NULL, UNIQUE (message_id, att_index) )')
  await pool.query('ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS att_index SMALLINT NOT NULL DEFAULT 0')
  await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS message_attachments_msg_idx_uniq ON message_attachments (message_id, att_index)')
  await pool.query('CREATE TABLE IF NOT EXISTS guilds ( id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, ignored_channels TEXT[], disabled_events TEXT[], event_logs JSON, log_bots BOOL, custom_settings JSON )')
  await pool.query("ALTER TABLE guilds ADD COLUMN IF NOT EXISTS features JSONB DEFAULT '{}'::jsonb")
  await pool.query("ALTER TABLE guilds ADD COLUMN IF NOT EXISTS ignored_users TEXT[] DEFAULT '{}'")
}

// Creates the tables if they do not exist. Throws when the database cannot be reached or a statement
// fails, so the bot stops at startup instead of running without a database.
async function generateTables () {
  console.log('Trying to create tables if they don\'t already exist')
  const loggerDB = new Pool(poolConfig(process.env))
  loggerDB.on('error', e => {
    console.error('Postgres error while generating the database structure', e)
  })
  try {
    await ensureTables(loggerDB)
    console.log('Database tables are in place')
  } finally {
    await loggerDB.end()
  }
}

if (require.main === module) {
  generateTables()
    .then(() => process.exit(0))
    .catch(e => {
      console.error('generateTables failed', e)
      process.exit(1)
    })
}

module.exports.ensureTables = ensureTables
module.exports.generateTables = generateTables
module.exports.poolConfig = poolConfig
