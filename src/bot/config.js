// The environment variables the bot cannot start without. Optional ones have defaults where they are
// read.
const REQUIRED_ENV = [
  'BOT_TOKEN',
  'AES_KEY',
  'PGUSER',
  'PGPASSWORD',
  'PGHOST',
  'PGDATABASE'
]

const DEFAULT_RETENTION_DAYS = 2
const MAX_RETENTION_DAYS = 36500
const DEFAULT_ARCHIVE_MAX_MESSAGES = 10000
const MAX_ARCHIVE_MESSAGES = 100000
const DEFAULT_IMAGE_LOG_MAX_BYTES = 8 * 1024 * 1024
const MIN_IMAGE_LOG_BYTES = 1024
const MAX_IMAGE_LOG_BYTES = 25 * 1024 * 1024

function parseBool (value, fallback) {
  if (value === undefined || value === null) return fallback
  const norm = String(value).trim().toLowerCase()
  if (!norm) return fallback
  if (norm === 'true' || norm === '1' || norm === 'yes') return true
  if (norm === 'false' || norm === '0' || norm === 'no') return false
  return fallback
}

function parseBoundedInt (raw, { name, fallback, min, max, logger }) {
  if (raw === undefined || raw === null) return fallback
  const trimmed = String(raw).trim()
  if (!trimmed) return fallback
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10)
    if (parsed >= min && parsed <= max) return parsed
  }
  logger?.warn?.(`Invalid ${name} (${trimmed}); using default ${fallback}.`)
  return fallback
}

// Returns the names of the required variables that are unset or empty.
function missingEnv (env) {
  return REQUIRED_ENV.filter(name => !env[name] || !String(env[name]).trim())
}

// Parses MESSAGE_RETENTION_DAYS as a positive integer number of days (default 2).
// Rejects 0, negatives, decimals and out-of-range values with a warning so a typo never deletes
// everything or disables pruning silently.
function retentionDays (env = process.env, logger) {
  const raw = env?.MESSAGE_RETENTION_DAYS
  if (raw === undefined || raw === null) return DEFAULT_RETENTION_DAYS
  const trimmed = String(raw).trim()
  if (!trimmed) return DEFAULT_RETENTION_DAYS
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10)
    if (parsed >= 1 && parsed <= MAX_RETENTION_DAYS) return parsed
  }
  logger?.warn?.(`Invalid MESSAGE_RETENTION_DAYS (${trimmed}); using default ${DEFAULT_RETENTION_DAYS} days.`)
  return DEFAULT_RETENTION_DAYS
}

// Parses CREATOR_IDS as a comma-separated list of Discord user IDs.
function creatorIds (env = process.env) {
  const raw = env?.CREATOR_IDS
  if (!raw) return new Set()
  return new Set(String(raw).split(',').map(id => id.trim()).filter(Boolean))
}

function isCreator (userId, env = process.env) {
  return Boolean(userId) && creatorIds(env).has(String(userId))
}

// Optional operator contact shown in /clearmydata and /help.
function ownerContact (env = process.env) {
  return String(env?.OWNER_CONTACT ?? '').trim()
}

// Hastebin-compatible paste server config. Unset or blank endpoint disables paste uploads.
function pasteConfig (env = process.env) {
  const endpoint = String(env?.PASTE_CREATE_ENDPOINT ?? '').trim()
  const token = String(env?.PASTE_CREATE_TOKEN ?? '').trim()
  const baseUrl = String(env?.PASTE_BASE_URL ?? '').trim().replace(/\/+$/, '')
  return { endpoint, token, baseUrl }
}

// Instance defaults for the per-server /features toggles.
function featureDefaults (env = process.env) {
  return {
    whoDeleted: parseBool(env?.DEFAULT_WHO_DELETED, true),
    ignoreUsers: parseBool(env?.DEFAULT_IGNORE_USERS, true),
    imageLogging: parseBool(env?.DEFAULT_IMAGE_LOGGING, false)
  }
}

// When true, image logging is forced off for every server regardless of per-server settings.
function isImageLoggingDisabled (env = process.env) {
  return parseBool(env?.DISABLE_IMAGE_LOGGING, false)
}

function archiveMaxMessages (env = process.env, logger) {
  return parseBoundedInt(env?.ARCHIVE_MAX_MESSAGES, {
    name: 'ARCHIVE_MAX_MESSAGES',
    fallback: DEFAULT_ARCHIVE_MAX_MESSAGES,
    min: 5,
    max: MAX_ARCHIVE_MESSAGES,
    logger
  })
}

function imageLogMaxBytes (env = process.env, logger) {
  return parseBoundedInt(env?.IMAGE_LOG_MAX_BYTES, {
    name: 'IMAGE_LOG_MAX_BYTES',
    fallback: DEFAULT_IMAGE_LOG_MAX_BYTES,
    min: MIN_IMAGE_LOG_BYTES,
    max: MAX_IMAGE_LOG_BYTES,
    logger
  })
}

module.exports = {
  REQUIRED_ENV,
  DEFAULT_RETENTION_DAYS,
  MAX_RETENTION_DAYS,
  DEFAULT_ARCHIVE_MAX_MESSAGES,
  DEFAULT_IMAGE_LOG_MAX_BYTES,
  missingEnv,
  retentionDays,
  creatorIds,
  isCreator,
  ownerContact,
  pasteConfig,
  featureDefaults,
  isImageLoggingDisabled,
  archiveMaxMessages,
  imageLogMaxBytes
}
