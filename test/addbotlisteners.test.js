// The bot's real listener wiring: a ported server-log event whose log channel was deleted reaches the
// shared check, which clears the setting once Discord confirms.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { fakeLogger } = require('./helpers')

const stub = (relative, exports) => {
  const file = require.resolve(path.join(__dirname, '..', 'src', relative))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}

function wire ({ available }) {
  const dbCleared = []
  const handled = []
  const event = { on: 'guildBanAdd', settingsName: 'guildBanAdd', guildId: ban => ban.guild.id, handle: async () => handled.push(1) }
  stub('miscellaneous/listenerIndexer.js', () => ({ ported: [event], skipped: [] }))
  stub('db/interfaces/postgres/update.js', { clearEventByID: async (...args) => dbCleared.push(args) })
  stub('bot/utils/cacheGuild.js', async () => {})
  const redisDeleted = []
  global.redis = { del: async key => redisDeleted.push(key) }
  global.logger = fakeLogger()

  const eventLogs = { guildBanAdd: 'c1' }
  const client = new EventEmitter()
  client.user = { id: 'bot' }
  client.guilds = { cache: new Map([['g1', { id: 'g1', available }]]) }
  const fetches = []
  client.channels = { cache: new Map(), fetch: async id => { fetches.push(id); throw Object.assign(new Error('Unknown Channel'), { code: 10003 }) } }
  client.guildSettingsCache = {
    g1: {
      event_logs: eventLogs,
      eventIsDisabled: () => false,
      clearEventByID: id => { for (const k of Object.keys(eventLogs)) if (eventLogs[k] === id) eventLogs[k] = '' }
    }
  }
  global.bot = client
  require('../src/bot/modules/logChannels').botLogChannels.reset()
  // Loaded fresh, so it picks up this call's stubs.
  delete require.cache[require.resolve('../src/bot/utils/addbotlisteners')]
  require('../src/bot/utils/addbotlisteners')(client, global.logger)
  return { client, dbCleared, redisDeleted, eventLogs, handled, fetches }
}

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)) }

test('a server log for a deleted log channel clears the setting, through the real wiring', async () => {
  const { client, dbCleared, redisDeleted, eventLogs, handled } = wire({ available: true })
  client.emit('guildBanAdd', { guild: { id: 'g1' } })
  await settle()
  assert.deepEqual(dbCleared, [['g1', 'c1']])
  assert.deepEqual(redisDeleted, ['webhook-c1'])
  assert.equal(eventLogs.guildBanAdd, '')
  assert.deepEqual(handled, [])
})

test('while the server is unavailable, nothing is asked and the setting is kept', async () => {
  const { client, dbCleared, eventLogs, fetches, handled } = wire({ available: false })
  client.emit('guildBanAdd', { guild: { id: 'g1' } })
  await settle()
  assert.equal(fetches.length, 0)
  assert.deepEqual(handled, [])
  assert.deepEqual(dbCleared, [])
  assert.equal(eventLogs.guildBanAdd, 'c1')
})
