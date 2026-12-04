const test = require('node:test')
const assert = require('node:assert/strict')
const { Events } = require('discord.js')
const { fakeLogger } = require('./helpers')

// ready.js loads the database modules, which need these to build (no connection is made).
process.env.AES_KEY = process.env.AES_KEY || 'test-key'

const PORTED = {
  'ready.js': Events.ClientReady,
  'shardReady.js': Events.ShardReady,
  'shardResume.js': Events.ShardResume,
  'shardDisconnect.js': Events.ShardDisconnect,
  'shardReconnecting.js': Events.ShardReconnecting,
  'invalidated.js': Events.Invalidated,
  'warn.js': Events.Warn,
  'error.js': Events.Error
}

const load = file => require(`../src/bot/events/${file}`)

test('the ported lifecycle events listen to the right discord.js events', () => {
  for (const [file, event] of Object.entries(PORTED)) {
    const mod = load(file)
    assert.equal(mod.on, event, file)
    assert.equal(typeof mod.handle, 'function', file)
  }
  assert.equal(load('ready.js').once, true)
})

test('the eris-only events are gone', () => {
  const fs = require('fs')
  const files = fs.readdirSync(require('path').join(__dirname, '..', 'src', 'bot', 'events'))
  for (const gone of ['shardPreReady.js', 'disconnect.js', 'debug.js']) {
    assert.ok(!files.includes(gone), gone)
  }
})

test('the ready presence shows the server count', () => {
  const p = load('ready.js').presenceFor(42)
  assert.equal(p.status, 'online')
  assert.equal(p.activities[0].name, 'Use /help | In 42 servers')
})

test('shard events log with discord.js argument order', async () => {
  global.logger = fakeLogger()
  global.webhook = { warn: () => {}, error: () => {}, generic: () => {} }
  await load('shardDisconnect.js').handle({ code: 4000 }, 2)
  assert.match(global.logger.calls.warn[0][0], /Shard 2 disconnected \(code 4000\)/)
  await load('shardResume.js').handle(1, 17)
  assert.match(global.logger.calls.info[0][0], /Shard 1 has resumed, replaying 17 events/)
})

test('an invalidated session exits 1 so the container restarts', async () => {
  global.logger = fakeLogger()
  global.webhook = { warn: () => {}, error: () => {}, generic: () => {} }
  const mod = load('invalidated.js')
  const exits = []
  const realExit = mod.exit
  mod.exit = code => exits.push(code)
  try {
    await mod.handle()
  } finally {
    mod.exit = realExit
  }
  assert.deepEqual(exits, [1])
})
