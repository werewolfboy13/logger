// The sender event files use (the module's default export), wired to its real webhook lookup, cache
// and grouping, with fakes for Redis, Postgres and Discord.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { Collection, PermissionFlagsBits, PermissionsBitField, Routes } = require('discord.js')
const { fakeLogger } = require('./helpers')

const stub = (relative, exports) => {
  const file = require.resolve(path.join(__dirname, '..', 'src', relative))
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}
const dbCleared = []
stub('db/interfaces/postgres/update.js', { clearEventByID: async (...args) => dbCleared.push(args) })
stub('bot/utils/cacheGuild.js', async () => {})
const send = require('../src/bot/modules/webhooksender')
const { botLogChannels } = require('../src/bot/modules/logChannels')

function setup ({ memberCount = 50, fetchWebhooks, channelCached = true, fetchChannel, available = true } = {}) {
  send.reset()
  botLogChannels.reset()
  dbCleared.length = 0
  const redis = new Map()
  const posts = []
  const created = []
  const eventLogs = { guildBanAdd: 'c1' }
  const channel = {
    id: 'c1',
    permissionsFor: () => new PermissionsBitField([PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.ViewAuditLog]),
    fetchWebhooks: fetchWebhooks ?? (async () => new Collection()),
    createWebhook: async options => { created.push(options); return { id: 'h1', token: 'tok1' } }
  }
  global.redis = {
    get: async key => redis.get(key) ?? null,
    set: async (key, value) => { redis.set(key, value) },
    del: async key => { redis.delete(key) }
  }
  global.logger = fakeLogger()
  global.bot = {
    user: { id: 'bot', username: 'Logger', tag: 'Logger#1234', displayAvatarURL: () => 'https://cdn/bot.png' },
    application: { id: 'bot' },
    guilds: { cache: new Map([['g1', { id: 'g1', available, memberCount, voiceStates: { cache: new Map() } }]]) },
    channels: {
      cache: new Map(channelCached ? [['c1', channel]] : []),
      fetch: async id => fetchChannel ? fetchChannel(id) : channel
    },
    guildSettingsCache: {
      g1: {
        getEventByName: name => eventLogs[name],
        eventIsDisabled: () => false,
        clearEventByID: id => { for (const k of Object.keys(eventLogs)) if (eventLogs[k] === id) eventLogs[k] = '' }
      }
    },
    rest: { post: async (route, options) => { posts.push({ route, options }) } }
  }
  return { redis, posts, created, eventLogs }
}
const pkg = { guildID: 'g1', eventName: 'guildBanAdd', embeds: [{ description: 'banned' }] }

test('the first log to a new log channel creates the webhook (with its avatar), caches it and is sent', async () => {
  const { redis, posts, created } = setup()
  await send(pkg)
  assert.equal(created.length, 1)
  assert.match(created[0].avatar, /^data:image\/png;base64,/)
  assert.equal(redis.get('webhook-c1'), 'h1|tok1')
  assert.deepEqual(posts.map(p => p.route), [Routes.webhook('h1', 'tok1')])
  await send(pkg)
  assert.equal(created.length, 1, 'the cached webhook is used the second time')
  assert.equal(posts.length, 2)
})

test('a deleted log channel (gone from the cache, Unknown Channel from Discord) is cleared everywhere', async () => {
  const { redis, posts, eventLogs } = setup({ channelCached: false, fetchChannel: async () => { throw Object.assign(new Error('Unknown Channel'), { code: 10003 }) } })
  redis.set('webhook-c1', 'h1|tok1')
  await send(pkg)
  assert.deepEqual(dbCleared, [['g1', 'c1']])
  assert.equal(eventLogs.guildBanAdd, '')
  assert.equal(redis.has('webhook-c1'), false)
  assert.equal(posts.length, 0)
})

test('while the server is unavailable, a log channel missing from the cache is not checked or cleared', async () => {
  let fetched = 0
  const { posts, eventLogs } = setup({ available: false, channelCached: false, fetchChannel: async () => { fetched++; throw Object.assign(new Error('Unknown Channel'), { code: 10003 }) } })
  await send(pkg)
  assert.equal(fetched, 0)
  assert.deepEqual(dbCleared, [])
  assert.equal(eventLogs.guildBanAdd, 'c1')
  assert.equal(posts.length, 0)
})

test('the webhook lookup clears a log channel Discord says is gone, too', async () => {
  const { posts, eventLogs } = setup({ fetchWebhooks: async () => { throw Object.assign(new Error('Unknown Channel'), { code: 10003 }) } })
  await send(pkg)
  assert.deepEqual(dbCleared, [['g1', 'c1']])
  assert.equal(eventLogs.guildBanAdd, '')
  assert.equal(posts.length, 0)
})

test('a busy server\'s logs are grouped, and flushQueued sends them', async () => {
  const { posts } = setup({ memberCount: 20000 })
  await send(pkg)
  await send(pkg)
  assert.equal(posts.length, 0)
  await send.flushQueued()
  assert.equal(posts.length, 1)
  assert.equal(posts[0].options.body.embeds.length, 2)
})

test('flushQueued before any log does nothing', async () => {
  send.reset()
  assert.equal(await send.flushQueued(), undefined)
})
