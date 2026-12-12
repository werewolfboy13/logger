const test = require('node:test')
const assert = require('node:assert/strict')

// The real logger calls Sentry, and generateDB loads the checkout's .env, which may set SENTRY_URI.
// Sentry is replaced first, so no test run sends a real event.
const sentryCalls = []
require.cache[require.resolve('@sentry/node')] = {
  id: require.resolve('@sentry/node'),
  filename: require.resolve('@sentry/node'),
  loaded: true,
  exports: {
    init: (...args) => sentryCalls.push(['init', ...args]),
    captureMessage: (...args) => sentryCalls.push(['captureMessage', ...args]),
    captureException: (...args) => sentryCalls.push(['captureException', ...args])
  }
}
const { poolConfig, ensureTables } = require('../src/miscellaneous/generateDB')

test('ensureTables creates messages, message_attachments, indexes, guilds, and Phase 1c columns', async () => {
  const queries = []
  await ensureTables({ query: async sql => queries.push(sql) })
  assert.equal(queries.length, 8)
  assert.match(queries[0], /CREATE TABLE IF NOT EXISTS messages\b/)
  assert.match(queries[1], /CREATE INDEX IF NOT EXISTS messages_ts_idx ON messages \(ts\)/)
  assert.match(queries[2], /CREATE TABLE IF NOT EXISTS message_attachments.*ON DELETE CASCADE/)
  assert.match(queries[3], /ALTER TABLE message_attachments ADD COLUMN IF NOT EXISTS att_index/)
  assert.match(queries[4], /CREATE UNIQUE INDEX IF NOT EXISTS message_attachments_msg_idx_uniq/)
  assert.match(queries[5], /CREATE TABLE IF NOT EXISTS guilds\b/)
  assert.match(queries[6], /ALTER TABLE guilds ADD COLUMN IF NOT EXISTS features JSONB/)
  assert.match(queries[7], /ALTER TABLE guilds ADD COLUMN IF NOT EXISTS ignored_users TEXT\[\]/)
})

test('table creation uses the configured database and port, and gives up on a silent host in 10 s', () => {
  const config = poolConfig({ PGUSER: 'u', PGPASSWORD: 'p', PGHOST: 'h', PGDATABASE: 'logs', PGPORT: '6543' })
  assert.equal(config.database, 'logs')
  assert.equal(config.port, 6543)
  assert.equal(config.connectionTimeoutMillis, 10000)
  assert.equal(poolConfig({}).database, 'logger')
  assert.equal(poolConfig({}).port, 5432)
})

test('logger.fatal shuts down through the bot (saving buffered messages) with exit code 1', () => {
  const logger = require('../src/miscellaneous/logger')
  const calls = []
  const realExit = process.exit
  const realLog = console.log
  global.shutdown = (reason, options) => calls.push([reason, options])
  process.exit = () => { throw new Error('process.exit must not be called while the bot can shut down') }
  console.log = () => {}
  try {
    logger.fatal('A guild settings doc is missing an ownerID!')
  } finally {
    process.exit = realExit
    console.log = realLog
    delete global.shutdown
  }
  assert.deepEqual(calls, [['Fatal error', { exitCode: 1 }]])
  assert.ok(sentryCalls.some(([name]) => name === 'captureMessage'), 'the stub, not the real Sentry, got the report')
})

const { startBot } = require('../src/bot/startup')
const { fakeLogger } = require('./helpers')

function startParts ({ login = async () => {} } = {}) {
  let started = false
  const logins = []
  const webhookErrors = []
  return {
    logins,
    webhookErrors,
    parts: {
      client: { login: async token => { logins.push(token); return login(token) } },
      token: 'token',
      shutdown: Object.assign(() => { started = true }, { started: () => started }),
      logger: fakeLogger(),
      webhook: { error: message => webhookErrors.push(message) }
    }
  }
}

test('startup prepares, then logs in', async () => {
  const { parts, logins } = startParts()
  const order = []
  await startBot({ ...parts, prepare: [async () => order.push('tables'), async () => order.push('settings')] })
  assert.deepEqual(order, ['tables', 'settings'])
  assert.deepEqual(logins, ['token'])
})

test('startup does not log in when a step started a shutdown (logger.fatal)', async () => {
  const { parts, logins } = startParts()
  // The step finishes later, as the real database steps do, so login must wait for it.
  const fatalLater = async () => { await new Promise(resolve => setImmediate(resolve)); parts.shutdown('Fatal error', { exitCode: 1 }) }
  let later = 0
  await startBot({ ...parts, prepare: [fatalLater, async () => { later++ }] })
  assert.deepEqual(logins, [])
  assert.equal(later, 0, 'the steps after it are skipped')
})

test('a refused login is logged with advice and does not end startup or shut down', async () => {
  const { parts, webhookErrors } = startParts({ login: async () => { throw new Error('Used disallowed intents') } })
  await startBot(parts)
  assert.equal(parts.shutdown.started(), false)
  assert.match(parts.logger.calls.error[0][0], /Used disallowed intents\. .*Message Content Intent.*stops within 5 minutes/)
  assert.match(webhookErrors[0], /Message Content Intent/)
})

test('a refused login message that ends in a full stop does not get a second one', async () => {
  const { parts } = startParts({ login: async () => { throw Object.assign(new Error('An invalid token was provided.'), { code: 'TokenInvalid' }) } })
  await startBot(parts)
  assert.match(parts.logger.calls.error[0][0], /provided\. The bot token/)
  assert.doesNotMatch(parts.logger.calls.error[0][0], /\.\./)
})
