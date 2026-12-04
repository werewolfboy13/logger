const test = require('node:test')
const assert = require('node:assert/strict')
const { poolConfig } = require('../src/miscellaneous/generateDB')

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
  await startBot({ ...parts, prepare: [async () => parts.shutdown('Fatal error', { exitCode: 1 })] })
  assert.deepEqual(logins, [])
})

test('a refused login is logged with advice and does not end startup or shut down', async () => {
  const { parts, webhookErrors } = startParts({ login: async () => { throw new Error('Used disallowed intents') } })
  await startBot(parts)
  assert.equal(parts.shutdown.started(), false)
  assert.match(parts.logger.calls.error[0][0], /Used disallowed intents.*Message Content Intent.*stops in 5 minutes/)
  assert.match(webhookErrors[0], /Message Content Intent/)
})
