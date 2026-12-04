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
  stub('bot/lifecycle.js', { setupLifecycle: options => { order.lifecycle = options; return { shutdown } } })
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
  const order = await runInit()
  assert.deepEqual([...order], ['tables', 'settings', 'listeners', 'login:token'])
  // Shutdown sends the logs waiting to be grouped.
  assert.equal(order.lifecycle.flushLogs, require('../src/bot/modules/webhooksender').flushQueued)
})

test('logger.fatal during startup goes to the bot\'s shutdown, and the bot does not log in', async () => {
  const order = await runInit({ fatalInTables: true })
  assert.deepEqual([...order], ['tables', 'shutdown:Fatal error'])
})

test('loading the module starts nothing', () => {
  const file = require.resolve('../src/bot/index.js')
  delete require.cache[file]
  const before = process.listenerCount('unhandledRejection')
  require(file)
  assert.equal(process.listenerCount('unhandledRejection'), before)
})

test('main() registers the error handlers and starts the bot', async () => {
  const saved = { ...process.env }
  Object.assign(process.env, env)
  delete process.env.SENTRY_URI
  global.logger = fakeLogger()
  global.webhook = { error () {} }
  const { order } = setupInit()
  const listeners = event => process.listeners(event).slice()
  const before = { rejection: listeners('unhandledRejection'), exception: listeners('uncaughtException') }
  try {
    require('../src/bot/index.js').main()
    for (let i = 0; i < 20 && !order.includes('login:token'); i++) await new Promise(resolve => setTimeout(resolve, 5))
  } finally {
    process.env = saved
    for (const event of ['unhandledRejection', 'uncaughtException']) {
      const key = event === 'unhandledRejection' ? 'rejection' : 'exception'
      for (const l of listeners(event)) if (!before[key].includes(l)) { order.push(`handler:${event}`); process.removeListener(event, l) }
    }
  }
  assert.ok(order.includes('login:token'))
  assert.ok(order.includes('handler:unhandledRejection'))
  assert.ok(order.includes('handler:uncaughtException'))
})

test('the root index.js starts the bot through main()', () => {
  const fs = require('node:fs')
  const os = require('node:os')
  const { execFileSync } = require('node:child_process')
  // An empty working directory, so dotenv finds no .env to load.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logger-index-'))
  const src = path.join(__dirname, '..', 'src')
  const preload = path.join(dir, 'preload.js')
  fs.writeFileSync(preload, `
    const stub = (f, exports) => { f = require.resolve(f); require.cache[f] = { id: f, filename: f, loaded: true, exports } }
    stub(${JSON.stringify(path.join(src, 'miscellaneous', 'webhooklogger.js'))}, {})
    stub(${JSON.stringify(path.join(src, 'bot', 'index.js'))}, { main: () => console.log('MAIN CALLED') })
  `)
  const env = { ...process.env }
  delete env.SENTRY_URI
  const out = execFileSync(process.execPath, ['-r', preload, path.join(__dirname, '..', 'index.js')], { cwd: dir, encoding: 'utf8', env })
  fs.rmSync(dir, { recursive: true, force: true })
  assert.match(out, /MAIN CALLED/)
})

test('Discord errors that are expected under load are not logged', () => {
  const { isIgnored } = require('../src/bot/index.js')
  assert.equal(isIgnored(Object.assign(new Error('Missing Permissions'), { code: 50013 })), true)
  assert.equal(isIgnored(Object.assign(new Error('Bad Gateway'), { status: 502 })), true)
  assert.equal(isIgnored(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })), true)
  // How undici (discord.js's HTTP client) reports a dropped connection.
  assert.equal(isIgnored(Object.assign(new Error('other side closed'), { name: 'SocketError', code: 'UND_ERR_SOCKET' })), true)
  assert.equal(isIgnored(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })), true)
  assert.equal(isIgnored(new Error('TypeError: x is undefined')), false)
  assert.equal(isIgnored(Object.assign(new Error('Unknown Channel'), { code: 10003, status: 404 })), false)
})
