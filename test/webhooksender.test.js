const test = require('node:test')
const assert = require('node:assert/strict')
const util = require('node:util')
const { DiscordAPIError, HTTPError, PermissionFlagsBits, PermissionsBitField, Routes } = require('discord.js')
const { createSender, isBusy, parseHook } = require('../src/bot/modules/webhooksender')
const { fakeLogger } = require('./helpers')

const ALL = [PermissionFlagsBits.ManageWebhooks, PermissionFlagsBits.ViewAuditLog]
const settingsWith = (eventLogs, disabled = []) => ({
  getEventByName: name => eventLogs[name],
  eventIsDisabled: name => disabled.includes(name),
  clearEventByID: id => { for (const k of Object.keys(eventLogs)) if (eventLogs[k] === id) eventLogs[k] = '' }
})
// A real REST error, as @discordjs/rest throws it. Its url holds the webhook token.
const apiError = (code, status = 404) => new DiscordAPIError({ code, message: 'Unknown Webhook' }, code, status, 'POST', 'https://discord.com/api/v10/webhooks/h1/SECRET-TOKEN', { files: undefined, body: {} })

function setup ({ settings = settingsWith({ guildBanAdd: 'c1' }), cached = 'h1|tok', perms = ALL, channelExists = true, post, guild = {}, confirmed = null } = {}) {
  const posts = []
  const calls = { cacheGuild: [], ensure: [], deleted: [], queued: [], stats: [], confirmed: [] }
  const channel = { id: 'c1', permissionsFor: () => new PermissionsBitField(perms) }
  const client = {
    user: { id: 'bot', username: 'Logger', tag: 'Logger#1234', displayAvatarURL: () => 'https://cdn/bot.png' },
    guilds: { cache: new Map([['g1', { id: 'g1', memberCount: 50, voiceStates: { cache: new Map() }, ...guild }]]) },
    channels: { cache: new Map(channelExists ? [['c1', channel]] : []) },
    guildSettingsCache: settings ? { g1: settings } : {},
    rest: {
      post: async (route, options) => {
        posts.push({ route, options })
        if (post) await post(posts.length)
      }
    }
  }
  let hookCache = cached
  const send = createSender({
    client,
    webhookCache: {
      getWebhook: async () => hookCache,
      deleteWebhook: async id => { calls.deleted.push(id); hookCache = null }
    },
    ensureWebhook: async (g, c) => { calls.ensure.push([g.id, c.id]); return { id: 'h2', token: 'tok2' } },
    confirmLogChannel: async (g, id) => { calls.confirmed.push([g.id, id]); return confirmed === 'exists' ? channel : null },
    cacheGuild: async id => { calls.cacheGuild.push(id); client.guildSettingsCache[id] = settingsWith({ guildBanAdd: 'c1' }) },
    logger: fakeLogger(),
    stats: { incrementGuild: id => calls.stats.push(['guild', id]), incrementEvent: e => calls.stats.push(['event', e]), incrementMisc: m => calls.stats.push(['misc', m]) },
    bulkQueue: (hook, embeds, ctx) => calls.queued.push({ hook, embeds, ctx })
  })
  return { send, posts, calls, client }
}
const pkg = (extra = {}) => ({ guildID: 'g1', eventName: 'guildBanAdd', embeds: [{ description: 'banned' }], ...extra })

test('a log goes to the event\'s log channel webhook, in Discord\'s own field names', async () => {
  const { send, posts } = setup()
  await send(pkg())
  assert.equal(posts.length, 1)
  assert.equal(posts[0].route, Routes.webhook('h1', 'tok'))
  assert.equal(posts[0].options.auth, false)
  const body = posts[0].options.body
  assert.deepEqual(Object.keys(body).sort(), ['allowed_mentions', 'avatar_url', 'embeds', 'username'])
  assert.deepEqual(body.allowed_mentions, { parse: [] })
  assert.equal(body.username, 'Logger')
  assert.equal(body.avatar_url, 'https://cdn/bot.png')
  const [embed] = body.embeds
  assert.equal(embed.color, 3553599)
  assert.deepEqual(embed.footer, { text: 'Logger#1234', icon_url: 'https://cdn/bot.png' })
  assert.match(embed.timestamp, /^\d{4}-\d\d-\d\dT/)
})

test('the caller\'s embeds are not changed, and set colours, footers and noFooter are kept', async () => {
  const { send, posts } = setup()
  const embeds = [{ description: 'a', color: 1, timestamp: '2020-01-01T00:00:00.000Z' }, { description: 'b' }]
  await send(pkg({ embeds, noFooter: true }))
  assert.deepEqual(embeds, [{ description: 'a', color: 1, timestamp: '2020-01-01T00:00:00.000Z' }, { description: 'b' }])
  const sent = posts[0].options.body.embeds
  assert.equal(sent[0].color, 1)
  assert.equal(sent[0].footer, undefined)
  assert.equal(sent[0].timestamp, '2020-01-01T00:00:00.000Z')
  assert.equal(sent[1].color, 3553599)
})

test('nothing is sent when the event has no log channel or is disabled', async () => {
  for (const settings of [settingsWith({ guildBanAdd: '' }), settingsWith({ guildBanAdd: 'c1' }, ['guildBanAdd'])]) {
    const { send, posts } = setup({ settings })
    await send(pkg())
    assert.equal(posts.length, 0)
  }
})

test('a log channel missing from the cache is checked with Discord, and skipped if gone', async () => {
  const { send, posts, calls } = setup({ channelExists: false })
  await send(pkg())
  assert.deepEqual(calls.confirmed, [['g1', 'c1']])
  assert.equal(posts.length, 0)
  assert.equal(calls.ensure.length, 0)
})

test('a log channel that exists after all (a stale cache) gets the log', async () => {
  const { send, posts } = setup({ channelExists: false, confirmed: 'exists' })
  await send(pkg())
  assert.equal(posts.length, 1)
})

test('nothing is sent without Manage Webhooks and View Audit Log in the log channel', async () => {
  for (const perms of [[PermissionFlagsBits.ManageWebhooks], [PermissionFlagsBits.ViewAuditLog]]) {
    const { send, posts } = setup({ perms })
    await send(pkg())
    assert.equal(posts.length, 0)
  }
})

test('without a cached webhook one is looked up, and the log is still sent', async () => {
  const { send, posts, calls } = setup({ cached: null })
  await send(pkg())
  assert.deepEqual(calls.ensure, [['g1', 'c1']])
  assert.equal(posts[0].route, Routes.webhook('h2', 'tok2'))
})

test('a server whose settings are not cached yet is cached, and the log is still sent', async () => {
  const { send, posts, calls } = setup({ settings: null })
  await send(pkg())
  assert.deepEqual(calls.cacheGuild, ['g1'])
  assert.equal(posts.length, 1)
})

test('logs for servers the bot is not in, or without a guild ID or embeds, are dropped', async () => {
  const { send, posts } = setup()
  await send(pkg({ guildID: 'other' }))
  await send(pkg({ guildID: undefined }))
  await send(pkg({ embeds: [] }))
  assert.equal(posts.length, 0)
})

test('a deleted webhook is replaced and the log sent again, once', async () => {
  const { send, posts, calls } = setup({ post: n => { if (n === 1) throw apiError(10015) } })
  await send(pkg())
  assert.deepEqual(calls.deleted, ['c1'])
  assert.deepEqual(calls.ensure, [['g1', 'c1']])
  assert.deepEqual(posts.map(p => p.route), [Routes.webhook('h1', 'tok'), Routes.webhook('h2', 'tok2')])
})

test('a replacement webhook that is also unknown is not retried in a loop', async () => {
  const { send, posts } = setup({ post: () => { throw apiError(10015) } })
  await send(pkg())
  assert.equal(posts.length, 2)
})

test('warnings never contain the webhook token', async () => {
  const logger = fakeLogger()
  const dropped = Object.assign(new Error('other side closed'), { name: 'SocketError', code: 'UND_ERR_SOCKET' })
  for (const error of [apiError(50035, 400), new HTTPError(503, 'Service Unavailable', 'POST', 'https://discord.com/api/v10/webhooks/h1/SECRET-TOKEN', { body: {} }), dropped]) {
    const { client } = setup()
    const send = createSender({
      client: { ...client, rest: { post: async () => { throw error } } },
      webhookCache: { getWebhook: async () => 'h1|SECRET-TOKEN', deleteWebhook: async () => {} },
      ensureWebhook: async () => null,
      confirmLogChannel: async () => null,
      cacheGuild: async () => {},
      logger,
      stats: { incrementGuild () {}, incrementEvent () {}, incrementMisc () {} },
      bulkQueue: () => {}
    })
    await send(pkg())
  }
  assert.equal(logger.calls.warn.length, 3)
  // util.format is how console.log (the real logger) prints its arguments, error objects included.
  for (const args of logger.calls.warn) assert.doesNotMatch(util.format(...args), /SECRET-TOKEN/)
  assert.match(logger.calls.warn[0][0], /refused/)
  assert.match(logger.calls.warn[1][0], /could not be reached/)
  assert.match(logger.calls.warn[2][0], /could not be reached/, 'a dropped connection is not a refusal')
})

test('very busy servers have their logs grouped', async () => {
  const { send, posts, calls } = setup({ guild: { memberCount: 20000 } })
  await send(pkg())
  assert.equal(posts.length, 0)
  assert.equal(calls.queued.length, 1)
  assert.deepEqual(calls.queued[0].hook, { id: 'h1', token: 'tok' })
  assert.equal(isBusy({ memberCount: 10, voiceStates: { cache: { size: 100 } } }), true)
  assert.equal(isBusy({ memberCount: 9999, voiceStates: { cache: { size: 99 } } }), false)
})

test('sent logs are counted', async () => {
  const { send, calls } = setup()
  await send(pkg())
  assert.deepEqual(calls.stats, [['guild', 'g1'], ['event', 'guildBanAdd'], ['misc', 'fetchAuditLogs']])
})

test('a cached webhook is id|token', () => {
  assert.deepEqual(parseHook('1|abc'), { id: '1', token: 'abc' })
  assert.equal(parseHook(null), null)
  assert.equal(parseHook('broken'), null)
})

test('a log with files sends them along, and is never grouped', async () => {
  const { send, posts, calls } = setup({ guild: { memberCount: 20000 } })
  const files = [{ name: 'deleted-messages.txt', data: Buffer.from('x') }]
  await send(pkg({ files }))
  assert.equal(calls.queued.length, 0)
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0].options.files, files)
})

test('a log without files sends no files field', async () => {
  const { send, posts } = setup()
  await send(pkg())
  assert.equal('files' in posts[0].options, false)
})

test('shutdown waits for sends already running, and after it nothing is queued', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { send, posts, calls } = setup({ guild: { memberCount: 20000 }, post: () => gate })
  const { send: direct, posts: directPosts } = setup({ post: () => gate })
  const running = direct(pkg())
  await new Promise(resolve => setImmediate(resolve))
  let flushed = false
  const flushing = direct.flushQueued().then(() => { flushed = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(flushed, false, 'still waiting for the running send')
  release()
  await flushing
  await running
  assert.equal(directPosts.length, 1)

  await send.flushQueued()
  await send(pkg())
  assert.equal(calls.queued.length, 0, 'not queued after shutdown began')
  assert.equal(posts.length, 1)
})

test('shutdown waits for a grouped delivery that is already posting', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { client } = setup()
  client.guilds.cache.get('g1').memberCount = 20000
  const posts = []
  client.rest.post = async route => { posts.push(route); await gate }
  const sender = createSender({
    client,
    webhookCache: { getWebhook: async () => 'h1|tok', deleteWebhook: async () => {} },
    ensureWebhook: async () => null,
    confirmLogChannel: async () => null,
    cacheGuild: async () => {},
    logger: fakeLogger(),
    stats: { incrementGuild () {}, incrementEvent () {}, incrementMisc () {} }
  })
  await sender(pkg()) // queued (busy server), with the real queue
  let flushed = false
  const flushing = sender.flushQueued().then(() => { flushed = true })
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(posts.length, 1, 'the queue was sent')
  assert.equal(flushed, false, 'and shutdown waits for that post')
  release()
  await flushing
  assert.equal(flushed, true)
})

test('shutdown waits for a grouped delivery its timer already started', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const timers = []
  const { client } = setup()
  client.guilds.cache.get('g1').memberCount = 20000
  const posts = []
  client.rest.post = async route => { posts.push(route); await gate }
  const sender = createSender({
    client,
    webhookCache: { getWebhook: async () => 'h1|tok', deleteWebhook: async () => {} },
    ensureWebhook: async () => null,
    confirmLogChannel: async () => null,
    cacheGuild: async () => {},
    logger: fakeLogger(),
    stats: { incrementGuild () {}, incrementEvent () {}, incrementMisc () {} },
    bulkQueueOptions: { setTimer: fn => { timers.push(fn); return {} }, clearTimer () {} }
  })
  await sender(pkg())
  timers[0]() // the 5 s timer fires: the delivery starts and hangs
  assert.equal(posts.length, 1)
  let flushed = false
  const flushing = sender.flushQueued().then(() => { flushed = true })
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(flushed, false)
  release()
  await flushing
})

test('prepare() runs only once the log can be delivered, and what it adds is sent', async () => {
  const prepared = []
  const prepare = async p => { prepared.push(p.eventName); p.files = [{ name: 'a.txt', data: Buffer.from('x') }] }
  for (const options of [{ channelExists: false }, { perms: [PermissionFlagsBits.ViewAuditLog] }, { settings: settingsWith({}) }, { settings: settingsWith({ guildBanAdd: 'c1' }, ['guildBanAdd']) }]) {
    const { send, posts } = setup(options)
    await send(pkg({ prepare }))
    assert.deepEqual(posts, [], Object.keys(options).join())
  }
  assert.deepEqual(prepared, [])

  const { send, posts } = setup()
  await send(pkg({ prepare }))
  assert.deepEqual(prepared, ['guildBanAdd'])
  assert.equal(posts.length, 1)
  assert.equal(posts[0].options.files[0].name, 'a.txt')
})

test('without a webhook (none cached, none can be made), prepare() is not run', async () => {
  const channel = { id: 'c1', permissionsFor: () => new PermissionsBitField(ALL) }
  const posts = []
  const send = createSender({
    client: {
      user: { id: 'bot', username: 'L', tag: 'L#1', displayAvatarURL: () => '' },
      guilds: { cache: new Map([['g1', { id: 'g1', memberCount: 5, voiceStates: { cache: new Map() } }]]) },
      channels: { cache: new Map([['c1', channel]]) },
      guildSettingsCache: { g1: { getEventByName: () => 'c1', eventIsDisabled: () => false } },
      rest: { post: async (...a) => posts.push(a) }
    },
    webhookCache: { getWebhook: async () => null, deleteWebhook: async () => {} },
    ensureWebhook: async () => null,
    confirmLogChannel: async () => null,
    cacheGuild: async () => {},
    logger: fakeLogger(),
    stats: { incrementGuild () {}, incrementEvent () {}, incrementMisc () {} }
  })
  let prepared = 0
  await send({ guildID: 'g1', eventName: 'messageDeleteBulk', embeds: [{ description: 'x' }], prepare: async () => { prepared++ } })
  assert.equal(prepared, 0)
  assert.equal(posts.length, 0)
})
