const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { fakeLogger } = require('./helpers')

// Replaces the modules src/bot/index.js requires with fakes, so init() runs without a database,
// Redis or Discord.
function stub (relative, exports) {
  const file = require.resolve(path.join(__dirname, '..', 'src', relative))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}

function setupInit ({ tablesFail = false, fatalInTables = false } = {}) {
  const order = []
  const client = { login: async token => order.push(`login:${token}`) }
  let started = false
  const shutdown = Object.assign((reason, options) => { started = true; order.push(`shutdown:${reason}`) }, { started: () => started })
  stub('bot/client.js', { createClient: () => client })
  stub('bot/lifecycle.js', { setupLifecycle: () => ({ shutdown }) })
  stub('miscellaneous/generateDB.js', {
    generateTables: async () => {
      await new Promise(resolve => setImmediate(resolve))
      order.push('tables')
      if (fatalInTables) global.shutdown('Fatal error', { exitCode: 1 })
      if (tablesFail) throw new Error('db down')
    }
  })
  stub('bot/utils/cacheGuildSettings.js', async () => order.push('settings'))
  stub('bot/utils/addbotlisteners.js', c => order.push(c === client ? 'listeners' : 'listeners:wrong client'))
  stub('db/clients/postgres.js', {})
  stub('db/messageBatcher.js', {})
  stub('db/clients/redis.js', {})
  return { order }
}

const env = { BOT_TOKEN: 'token', AES_KEY: 'k', PGUSER: 'u', PGPASSWORD: 'p', PGHOST: 'h', PGDATABASE: 'd' }

async function runInit (options) {
  const saved = { ...process.env }
  Object.assign(process.env, env)
  delete process.env.SENTRY_URI
  global.logger = fakeLogger()
  global.webhook = { error () {} }
  const { order } = setupInit(options)
  const { init } = require('../src/bot/index.js')
  try {
    await init()
  } finally {
    process.env = saved
  }
  return order
}

test('the bot prepares, registers listeners on its client, then logs in with BOT_TOKEN', async () => {
  assert.deepEqual(await runInit(), ['tables', 'settings', 'listeners', 'login:token'])
})

test('logger.fatal during startup goes to the bot\'s shutdown, and the bot does not log in', async () => {
  const order = await runInit({ fatalInTables: true })
  assert.deepEqual(order, ['tables', 'shutdown:Fatal error'])
})

test('loading the module starts nothing; main() does', () => {
  const before = process.listenerCount('unhandledRejection')
  require('../src/bot/index.js')
  assert.equal(process.listenerCount('unhandledRejection'), before)
})

test('Discord errors that are expected under load are not logged', () => {
  const { isIgnored } = require('../src/bot/index.js')
  assert.equal(isIgnored(Object.assign(new Error('Missing Permissions'), { code: 50013 })), true)
  assert.equal(isIgnored(Object.assign(new Error('Bad Gateway'), { status: 502 })), true)
  assert.equal(isIgnored(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })), true)
  assert.equal(isIgnored(new Error('socket hang up')), true)
  assert.equal(isIgnored(new Error('TypeError: x is undefined')), false)
  assert.equal(isIgnored(Object.assign(new Error('Unknown Channel'), { code: 10003, status: 404 })), false)
})
