const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { fakeLogger } = require('./helpers')

// Sentry is replaced, so even a regression that loads a real SENTRY_URI sends nothing.
require.cache[require.resolve('@sentry/node')] = {
  id: require.resolve('@sentry/node'),
  filename: require.resolve('@sentry/node'),
  loaded: true,
  exports: { init () {}, captureException () {}, captureMessage () {} }
}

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
  const pruner = { start: () => order.push('pruner:start'), stop: () => order.push('pruner:stop') }
  stub('db/clients/postgres.js', {})
  stub('db/messageBatcher.js', {})
  stub('db/messagePruner.js', { createPruner: opts => { order.prunerOptions = opts; return pruner } })
  stub('db/clients/redis.js', {})
  return { order, pruner }
}

const env = { BOT_TOKEN: 'token', AES_KEY: 'k', PGUSER: 'u', PGPASSWORD: 'p', PGHOST: 'h', PGDATABASE: 'd' }

// Sets the test environment (without SENTRY_URI) and returns a function that puts the old values back,
// key by key: process.env must stay Node's own object.
function useEnv () {
  const keys = [...Object.keys(env), 'SENTRY_URI']
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]))
  Object.assign(process.env, env)
  delete process.env.SENTRY_URI
  return () => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
}

async function runInit (options) {
  const restoreEnv = useEnv()
  global.logger = fakeLogger()
  global.webhook = { error () {} }
  const { order } = setupInit(options)
  const { init } = require('../src/bot/index.js')
  try {
    await init()
  } finally {
    restoreEnv()
  }
  return order
}

test('the bot prepares, registers listeners on its client, then logs in with BOT_TOKEN', async () => {
  const order = await runInit()
  assert.deepEqual([...order], ['tables', 'pruner:start', 'settings', 'listeners', 'login:token'])
  // Shutdown stops the retention pruner.
  assert.equal(typeof order.lifecycle.pruner.stop, 'function')
  assert.equal(order.prunerOptions.days, 2)
  // Shutdown sends the logs waiting to be grouped.
  assert.equal(order.lifecycle.flushLogs, require('../src/bot/modules/webhooksender').flushQueued)
  // The message store gets the timed DELETE retry and the shutdown step.
  assert.equal(order.lifecycle.messageStore, require('../src/bot/utils/storedMessages').botMessageStore())
  // Shutdown waits for edits being read and stored, then for the UPDATEs they queued.
  const messageUpdate = require('../src/bot/events/messageUpdate')
  const { updateMessageByID } = require('../src/db/interfaces/postgres/update')
  const real = [messageUpdate.settled, updateMessageByID.settled]
  const settles = []
  messageUpdate.settled = async () => { await new Promise(resolve => setImmediate(resolve)); settles.push('handler') }
  updateMessageByID.settled = async () => settles.push('updates')
  try {
    await order.lifecycle.settleEdits()
  } finally {
    [messageUpdate.settled, updateMessageByID.settled] = real
  }
  assert.deepEqual(settles, ['handler', 'updates'])
  // Shutdown cuts short the ban and invite-delete waits, and waits for those handlers.
  assert.equal(order.lifecycle.finishDelayed, require('../src/bot/modules/delayedWork').botDelayedWork().finish)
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
  const fs = require('node:fs')
  const os = require('node:os')
  const restoreEnv = useEnv()
  // main() loads .env from the working directory: use an empty one, so no real settings (such as a
  // SENTRY_URI) are picked up.
  const cwd = process.cwd()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logger-main-'))
  process.chdir(dir)
  global.logger = fakeLogger()
  global.webhook = { error () {} }
  const { order } = setupInit()
  const listeners = event => process.listeners(event).slice()
  const before = { unhandledRejection: listeners('unhandledRejection'), uncaughtException: listeners('uncaughtException') }
  const added = []
  let sentryUri
  try {
    require('../src/bot/index.js').main()
    for (let i = 0; i < 20 && !order.includes('login:token'); i++) await new Promise(resolve => setTimeout(resolve, 5))
    // Read before the environment is restored: main() must not have loaded a SENTRY_URI from a .env.
    sentryUri = process.env.SENTRY_URI
  } finally {
    process.chdir(cwd)
    fs.rmSync(dir, { recursive: true, force: true })
    restoreEnv()
    for (const event of Object.keys(before)) {
      for (const l of listeners(event)) {
        if (before[event].includes(l)) continue
        // Only the bot's own handlers count (a dependency may load Node's domain module, which adds one).
        if (l.toString().includes('isIgnored')) added.push(event)
        process.removeListener(event, l)
      }
    }
  }
  assert.equal(sentryUri, undefined)
  assert.ok(order.includes('login:token'))
  assert.deepEqual(added.sort(), ['uncaughtException', 'unhandledRejection'])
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
  const childEnv = { ...process.env }
  delete childEnv.SENTRY_URI
  let out
  try {
    out = execFileSync(process.execPath, ['-r', preload, path.join(__dirname, '..', 'index.js')], { cwd: dir, encoding: 'utf8', env: childEnv })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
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
