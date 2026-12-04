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
  'shardError.js': Events.ShardError,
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
  // invalidated: discord.js 14 never emits it; fatal closes arrive as shardDisconnect.
  for (const gone of ['shardPreReady.js', 'disconnect.js', 'debug.js', 'invalidated.js']) {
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

test('a disconnect that discord.js will not recover from says what to fix', async () => {
  global.logger = fakeLogger()
  const sent = []
  global.webhook = { warn: () => {}, error: m => sent.push(m), generic: () => {} }
  await load('shardDisconnect.js').handle({ code: 4014 }, 0)
  assert.match(global.logger.calls.error[0][0], /code 4014.*Message Content Intent/)
  assert.equal(sent.length, 1)
  assert.equal(global.logger.calls.warn.length, 0)
})

test('shard ready sets the real presence again (a fresh login shows the booting one)', async () => {
  global.logger = fakeLogger()
  global.webhook = { warn: () => {}, error: () => {}, generic: () => {} }
  const presences = []
  global.bot = { user: { setPresence: p => presences.push(p) }, guilds: { cache: { size: 7 } } }
  try {
    await load('shardReady.js').handle(0)
  } finally {
    delete global.bot
  }
  assert.equal(presences.length, 1)
  assert.equal(presences[0].activities[0].name, 'Use /help | In 7 servers')
  assert.equal(presences[0].shardId, 0, 'only the shard that became ready')
})
