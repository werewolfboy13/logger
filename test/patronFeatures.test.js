const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { AuditLogEvent, ButtonStyle, MessageFlags, PermissionFlagsBits, PermissionsBitField } = require('discord.js')
const { fakeLogger } = require('./helpers')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'

const GuildSettings = require('../src/bot/bases/GuildSettings')
const { createDeleteAuditTracker } = require('../src/bot/utils/messageDeleteAudit')
const { isAllowedCdnUrl, isImageAttachment, sanitizeFilename, downloadImageAttachments } = require('../src/bot/utils/imageAttachments')
const { createBatcher, INSERT_ATTACHMENT_SQL } = require('../src/db/messageBatcher')
const { createMessageStore } = require('../src/bot/utils/storedMessages')
const { createEventRegistrar } = require('../src/bot/modules/eventmiddleware')
const { buildCommands } = require('../src/bot/utils/slashcommandconstants')
const featuresCmd = require('../src/bot/slashcommands/features')
const ignoreUserCmd = require('../src/bot/slashcommands/ignoreuser')
const archiveCmd = require('../src/bot/slashcommands/archive')
const messageCreate = require('../src/bot/events/messageCreate')
const messageDelete = require('../src/bot/events/messageDelete')
const messageUpdate = require('../src/bot/events/messageUpdate')

const ALL_PERMS = new PermissionsBitField(Object.values(PermissionFlagsBits))
const userOf = (id, extra = {}) => ({ id, username: `u${id}`, tag: `u${id}`, globalName: null, bot: false, displayAvatarURL: () => `https://cdn/${id}.png`, ...extra })

function makeInteraction (extra = {}) {
  const replies = []
  const edits = []
  const deferrals = []
  const interaction = {
    id: 'int-1',
    guildId: 'g1',
    channelId: 'c1',
    user: userOf('admin'),
    options: {
      getString: () => null,
      getUser: () => null,
      getInteger: () => null
    },
    reply: async p => replies.push(p),
    editReply: async p => edits.push(p),
    deferReply: async p => deferrals.push(p),
    ...extra
  }
  return { interaction, replies, edits, deferrals }
}

// --- GuildSettings feature toggles & premium removal ---

test('GuildSettings removes premium stub and resolves feature toggles with env defaults and host override', () => {
  global.bot = { guildSettingsCache: {} }
  const settings = new GuildSettings({
    id: 'g1',
    owner_id: 'o1',
    event_logs: {},
    ignored_channels: [],
    disabled_events: [],
    ignored_users: ['u5'],
    features: { whoDeleted: false, imageLogging: true }
  })
  assert.equal('premium' in settings, false)
  assert.equal(settings.isPremium, undefined)
  assert.equal(settings.isFeatureEnabled('whoDeleted', {}), false, 'per-server false overrides default true')
  assert.equal(settings.isFeatureEnabled('ignoreUsers', {}), true, 'missing key uses default true')
  assert.equal(settings.isFeatureEnabled('imageLogging', {}), true, 'per-server true overrides default false')
  assert.equal(settings.isFeatureEnabled('imageLogging', { DISABLE_IMAGE_LOGGING: 'true' }), false, 'host force-off wins')
  assert.equal(settings.isUserIgnored('u5', {}), true)
  assert.equal(settings.isUserIgnored('u5', { DEFAULT_IGNORE_USERS: 'false' }), false, 'disabled ignoreUsers disables list')
  assert.equal(settings.isUserIgnored('u9', {}), false)
})

// --- /features command ---

test('/features toggles per-server features via buttons and enforces DISABLE_IMAGE_LOGGING', async () => {
  const client = { user: userOf('bot'), guildSettingsCache: {} }
  global.bot = client
  client.guildSettingsCache.g1 = new GuildSettings({
    id: 'g1',
    owner_id: 'o1',
    event_logs: {},
    ignored_channels: [],
    disabled_events: [],
    features: {}
  })

  const saved = []
  let clicks = 0
  const { interaction, replies, edits } = makeInteraction()
  await featuresCmd.func(interaction, {
    client,
    env: { DISABLE_IMAGE_LOGGING: 'true' },
    setGuildFeature: async (g, key, val) => {
      saved.push([g, key, val])
      client.guildSettingsCache[g].features[key] = val
    },
    awaitComponent: async ids => {
      clicks++
      // First click: toggle whoDeleted (ids[0]); second click: forged click on imageLogging (ids[2], ignored); third: timeout
      if (clicks === 1) return { customId: ids[0], deferUpdate: async () => {}, editReply: async p => edits.push(p) }
      if (clicks === 2) return { customId: ids[2], deferUpdate: async () => {}, editReply: async p => edits.push(p) }
      throw new Error('timeout')
    }
  })

  const buttons = replies[0].components[0].components
  assert.equal(buttons.length, 3)
  assert.equal(buttons[0].style, ButtonStyle.Success)
  assert.equal(buttons[2].disabled, true, 'imageLogging button disabled when host sets DISABLE_IMAGE_LOGGING=true')
  assert.deepEqual(saved, [['g1', 'whoDeleted', false]], 'only whoDeleted toggled; forced-off imageLogging click ignored')
  assert.deepEqual(edits.at(-1), { components: [] })
})

// --- /ignoreuser command + event filtering ---

test('/ignoreuser toggles, lists, resets, and notes when Ignore Users is disabled in /features', async () => {
  const client = { user: userOf('bot'), guildSettingsCache: {} }
  global.bot = client
  client.guildSettingsCache.g1 = new GuildSettings({
    id: 'g1',
    owner_id: 'o1',
    event_logs: {},
    ignored_channels: [],
    disabled_events: [],
    ignored_users: ['u2'],
    features: { ignoreUsers: false }
  })

  const listRun = makeInteraction({ options: { getString: k => k === 'optional' ? 'list' : null, getUser: () => null } })
  await ignoreUserCmd.func(listRun.interaction, { client, env: {} })
  assert.equal(listRun.replies[0].flags, MessageFlags.Ephemeral)
  assert.match(listRun.replies[0].embeds[0].description, /<@u2>/)
  assert.match(listRun.replies[0].embeds[0].description, /turned off in `\/features`/)

  const toggled = []
  const toggleRun = makeInteraction({ options: { getString: () => null, getUser: () => userOf('u3') } })
  await ignoreUserCmd.func(toggleRun.interaction, { client, env: {}, toggleIgnoreUser: async (g, u) => { toggled.push([g, u]); return true } })
  assert.deepEqual(toggled, [['g1', 'u3']])
  assert.match(toggleRun.replies[0].embeds[0].description, /ignoring/)

  const cleared = []
  const resetRun = makeInteraction({ options: { getString: k => k === 'optional' ? 'reset' : null, getUser: () => null } })
  await ignoreUserCmd.func(resetRun.interaction, { client, env: {}, clearIgnoredUsers: async g => cleared.push(g) })
  assert.deepEqual(cleared, ['g1'])
})

test('ignored users are skipped by messageCreate, messageUpdate, messageDelete, and gated events via eventmiddleware', async () => {
  const client = new EventEmitter()
  client.user = userOf('bot')
  client.channels = { cache: new Map([['log1', { permissionsFor: () => ALL_PERMS }]]) }
  client.guilds = { cache: new Map([['g1', { id: 'g1', available: true, members: { cache: new Map() } }]]) }
  client.users = { cache: new Map() }
  client.guildSettingsCache = {}
  global.bot = client
  client.guildSettingsCache.g1 = new GuildSettings({
    id: 'g1',
    owner_id: 'o1',
    event_logs: { guildBanAdd: 'log1', messageDelete: 'log1', messageUpdate: 'log1' },
    ignored_channels: [],
    disabled_events: [],
    ignored_users: ['u-ignored'],
    features: { ignoreUsers: true }
  })

  // 1. messageCreate skips ignored user without storing or downloading images
  let cached = 0
  let downloaded = 0
  const onCreate = messageCreate.createHandler({
    client,
    cacheGuild: async () => {},
    cacheMessage: async () => { cached++ },
    downloadImages: async () => { downloaded++; return [] }
  })
  await onCreate({
    id: 'm1',
    guildId: 'g1',
    channelId: 'c1',
    inGuild: () => true,
    type: 0,
    member: { id: 'u-ignored' },
    author: userOf('u-ignored'),
    attachments: new Map([['a1', { url: 'https://cdn.discordapp.com/a.png' }]])
  })
  assert.equal(cached, 0)
  assert.equal(downloaded, 0)

  // 2. messageUpdate skips ignored user
  let updated = 0
  const onUpdate = messageUpdate.createHandler({
    client,
    cacheGuild: async () => {},
    findStored: async () => ({ id: 'm1', content: 'old' }),
    updateStored: async () => { updated++ },
    send: async () => {}
  })
  await onUpdate(null, { id: 'm1', guildId: 'g1', channelId: 'c1', author: userOf('u-ignored'), content: 'new' })
  assert.equal(updated, 0)

  // 3. messageDelete still removes from storage via take() but sends no log
  let sentDeletes = 0
  let took = 0
  const onDelete = messageDelete.createHandler({
    client,
    cacheGuild: async () => {},
    store: { take: async () => { took++; return [{ id: 'm1', author_id: 'u-ignored', content: 'hi', ts: Date.now() }] } },
    send: async () => { sentDeletes++ }
  })
  await onDelete({ id: 'm1', guildId: 'g1', channelId: 'c1' })
  assert.equal(took, 1)
  assert.equal(sentDeletes, 0)

  // 4. eventmiddleware skips gated events declaring userId for ignored users
  const register = createEventRegistrar({ client, cacheGuild: async () => {}, logger: fakeLogger() })
  const handled = []
  register({
    on: 'guildBanAdd',
    guildId: ban => ban.guild.id,
    userId: ban => ban.user.id,
    settingsName: 'guildBanAdd',
    handle: async ban => handled.push(ban.user.id)
  })
  client.emit('guildBanAdd', { guild: { id: 'g1' }, user: { id: 'u-ignored' } })
  client.emit('guildBanAdd', { guild: { id: 'g1' }, user: { id: 'u-normal' } })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(handled, ['u-normal'])
})

// --- Who deleted a message ---

test('messageDeleteAudit matches fresh entries and count increments, never misattributing reused entries or stale ones', async () => {
  const tracker = createDeleteAuditTracker({ maxAgeMs: 5000 })
  const mod = userOf('mod1')
  let currentEntries = []
  const guild = {
    id: 'g1',
    members: { me: { permissions: ALL_PERMS } },
    fetchAuditLogs: async opts => {
      assert.equal(opts.type, AuditLogEvent.MessageDelete)
      return { entries: new Map(currentEntries.map(e => [e.id, e])) }
    }
  }

  const T = 1_700_000_000_000

  // 1. Stale uncached entry (>5s old) is not matched
  currentEntries = [{ id: 'a1', targetId: 'u1', executor: mod, createdTimestamp: T - 60_000, extra: { channel: { id: 'c1' }, count: 1 } }]
  assert.equal(await tracker.findDeleter(guild, { targetId: 'u1', channelId: 'c1', since: T }), null)

  // 2. Fresh entry matches (count = 1)
  currentEntries = [{ id: 'a2', targetId: 'u1', executor: mod, createdTimestamp: T - 500, extra: { channel: { id: 'c1' }, count: 1 } }]
  const first = await tracker.findDeleter(guild, { targetId: 'u1', channelId: 'c1', since: T })
  assert.equal(first?.executor.id, 'mod1')

  // 3. Self-delete moments later: same entry still has count = 1 -> NOT matched
  assert.equal(await tracker.findDeleter(guild, { targetId: 'u1', channelId: 'c1', since: T + 1000 }), null)

  // 4. Moderator deletes a second message by u1 in c1: Discord increments count -> 2 (even if entry is now >5s old) -> matched!
  currentEntries = [{ id: 'a2', targetId: 'u1', executor: mod, createdTimestamp: T - 500, extra: { channel: { id: 'c1' }, count: 2 } }]
  const second = await tracker.findDeleter(guild, { targetId: 'u1', channelId: 'c1', since: T + 30_000 })
  assert.equal(second?.executor.id, 'mod1')

  // 5. Wrong channel does not match
  currentEntries = [{ id: 'a3', targetId: 'u1', executor: mod, createdTimestamp: T + 31_000, extra: { channel: { id: 'c-other' }, count: 1 } }]
  assert.equal(await tracker.findDeleter(guild, { targetId: 'u1', channelId: 'c1', since: T + 31_000 }), null)
})

test('messageDelete logs Deleted By when whoDeleted is on, Unknown when unmatched, and skips lookup when off', async () => {
  const client = {
    user: userOf('bot'),
    guilds: { cache: new Map([['g1', { id: 'g1', members: { cache: new Map(), fetch: async () => null } }]]) },
    users: { cache: new Map([['u1', userOf('u1')]]) },
    guildSettingsCache: {}
  }
  global.bot = client
  const store = { take: async () => [{ id: 'm1', author_id: 'u1', content: 'hello', ts: Date.now() }] }

  // whoDeleted ON + audit match
  client.guildSettingsCache.g1 = new GuildSettings({ id: 'g1', owner_id: 'o1', event_logs: { messageDelete: 'log1' }, ignored_channels: [], disabled_events: [], features: { whoDeleted: true } })
  const sent1 = []
  const h1 = messageDelete.createHandler({
    client,
    cacheGuild: async () => {},
    store,
    send: async pkg => sent1.push(pkg),
    findDeleter: async () => ({ executor: userOf('mod9') })
  })
  await h1({ id: 'm1', guildId: 'g1', channelId: 'c1' })
  const f1 = Object.fromEntries(sent1[0].embeds[0].fields.map(f => [f.name, f.value]))
  assert.match(f1['Deleted By'], /umod9.*<@mod9>/)
  assert.match(f1.ID, /Executor = mod9/)
  assert.equal(sent1[0].embeds[0].footer.text, 'umod9')

  // whoDeleted ON + no audit match
  const sent2 = []
  const h2 = messageDelete.createHandler({
    client,
    cacheGuild: async () => {},
    store,
    send: async pkg => sent2.push(pkg),
    findDeleter: async () => null
  })
  await h2({ id: 'm1', guildId: 'g1', channelId: 'c1' })
  const f2 = Object.fromEntries(sent2[0].embeds[0].fields.map(f => [f.name, f.value]))
  assert.equal(f2['Deleted By'], 'Unknown (probably the author)')

  // whoDeleted OFF -> findDeleter never called, no Deleted By field
  client.guildSettingsCache.g1.features.whoDeleted = false
  let lookups = 0
  const sent3 = []
  const h3 = messageDelete.createHandler({
    client,
    cacheGuild: async () => {},
    store,
    send: async pkg => sent3.push(pkg),
    findDeleter: async () => { lookups++; return null }
  })
  await h3({ id: 'm1', guildId: 'g1', channelId: 'c1' })
  assert.equal(lookups, 0)
  assert.equal(sent3[0].embeds[0].fields.some(f => f.name === 'Deleted By'), false)
})

// --- Bigger archives ---

test('archive respects ARCHIVE_MAX_MESSAGES in command definitions and shows progress over 1000 messages', async () => {
  const cmds = buildCommands({ env: { ARCHIVE_MAX_MESSAGES: '2500' } })
  const archDef = cmds.find(c => c.name === 'archive')
  assert.equal(archDef.options[0].max_value, 2500)

  let pageNum = 0
  const channel = {
    id: 'c1',
    messages: {
      fetch: async ({ limit }) => {
        pageNum++
        const map = new Map()
        for (let i = 0; i < limit; i++) {
          const id = String(100000 - (pageNum - 1) * 100 - i)
          map.set(id, { id, author: userOf('u1'), createdTimestamp: Date.now(), content: `m${id}`, embeds: [], attachments: { first: () => null }, applicationId: null })
        }
        return map
      }
    }
  }
  const { interaction, edits } = makeInteraction({
    channel,
    options: { getInteger: () => 1200 }
  })
  await archiveCmd.func(interaction, { client: { user: userOf('bot') }, env: { ARCHIVE_MAX_MESSAGES: '2500' } })
  assert.ok(edits.some(e => /Archiving messages\.\.\. \(1000 \/ 1200\)/.test(e.content ?? '')), 'shows progress update')
  assert.equal(edits.at(-1).content, null, 'clears progress text on final reply')
  assert.equal(edits.at(-1).embeds[0].description, 'Archived 1200 messages')
})

// --- Image logging: CDN guard, bounded download, transactional batcher, cascade-safe read, webhook file ---

test('imageAttachments enforces Discord CDN allow-list, raster image types, filename sanitization and byte cap', async () => {
  assert.equal(isAllowedCdnUrl('https://cdn.discordapp.com/attachments/1/2/a.png'), true)
  assert.equal(isAllowedCdnUrl('https://media.discordapp.net/attachments/1/2/a.webp'), true)
  assert.equal(isAllowedCdnUrl('http://cdn.discordapp.com/attachments/1/2/a.png'), false, 'must be https')
  assert.equal(isAllowedCdnUrl('https://169.254.169.254/latest/meta-data'), false, 'SSRF blocked')
  assert.equal(isAllowedCdnUrl('https://evil.example/pic.png'), false)

  assert.equal(isImageAttachment({ url: 'https://cdn.discordapp.com/a.png', contentType: 'image/png' }), true)
  assert.equal(isImageAttachment({ url: 'https://cdn.discordapp.com/a.svg', contentType: 'image/svg+xml' }), false)
  assert.equal(isImageAttachment({ url: 'https://cdn.discordapp.com/a.pdf', contentType: 'application/pdf' }), false)
  assert.equal(sanitizeFilename('../../etc/passwd?x=1'), 'passwd_x_1')

  const rawPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
  const hugePng = Buffer.alloc(200, 0xaa)
  const fakeFetch = async url => {
    if (url.includes('huge')) {
      return {
        ok: true,
        body: new ReadableStream({
          start (c) { c.enqueue(hugePng.subarray(0, 80)); c.enqueue(hugePng.subarray(80)); c.close() }
        })
      }
    }
    return { ok: true, arrayBuffer: async () => rawPng }
  }
  const atts = new Map([
    ['ok', { url: 'https://cdn.discordapp.com/ok.png', name: 'cat.png', contentType: 'image/png', size: rawPng.length }],
    ['huge', { url: 'https://cdn.discordapp.com/huge.png', name: 'huge.png', contentType: 'image/png', size: 10 }], // spoofed size!
    ['evil', { url: 'https://evil.example/x.png', name: 'x.png', contentType: 'image/png', size: 10 }],
    ['svg', { url: 'https://cdn.discordapp.com/x.svg', name: 'x.svg', contentType: 'image/svg+xml', size: 10 }]
  ])
  const out = await downloadImageAttachments({ id: 'm1', attachments: atts }, {
    maxBytes: 100,
    encrypt: buf => Buffer.concat([Buffer.from('ENC:'), buf]),
    fetchFn: fakeFetch,
    logger: fakeLogger()
  })
  assert.equal(out.length, 1)
  assert.equal(out[0].filename, 'cat.png')
  assert.equal(out[0].contentType, 'image/png')
  assert.deepEqual(out[0].data, Buffer.concat([Buffer.from('ENC:'), rawPng]))
})

test('messageBatcher stores encrypted images in the same transaction, restores on rollback, and forgets on delete', async () => {
  const aes = {
    encrypt: v => Buffer.isBuffer(v) ? Buffer.concat([Buffer.from('E'), v]) : `E:${v}`,
    decrypt: v => Buffer.isBuffer(v) ? v.subarray(1) : v.slice(2)
  }
  let failOnCommit = false
  const queries = []
  const pool = {
    getPostgresClient: async () => ({
      query: async (sql, params) => {
        queries.push({ sql, params })
        if (failOnCommit && sql === INSERT_ATTACHMENT_SQL) throw new Error('disk full')
      },
      release () {}
    })
  }
  const batcher = createBatcher({ pool, aes, size: '10', logger: fakeLogger() })
  const imgData = Buffer.from([1, 2, 3, 4])
  await batcher.addItem(['m1', 'u1', aes.encrypt('pic'), '', new Date().toISOString()], [
    { filename: 'pic.png', contentType: 'image/png', data: aes.encrypt(imgData) }
  ])
  // Readable from memory before flush
  const memAtts = batcher.getAttachments('m1')
  assert.equal(memAtts.length, 1)
  assert.deepEqual(memAtts[0].data, imgData)

  // Failed transaction rolls back and puts both row and attachments back
  failOnCommit = true
  await assert.rejects(batcher.flush(), /disk full/)
  assert.ok(queries.some(q => q.sql === 'ROLLBACK'))
  assert.equal(batcher.size(), 1)
  assert.equal(batcher.getAttachments('m1').length, 1)

  // Retry succeeds with BEGIN -> INSERT messages -> INSERT message_attachments -> COMMIT
  failOnCommit = false
  queries.length = 0
  await batcher.flush()
  assert.equal(queries[0].sql, 'BEGIN')
  assert.match(queries[1].sql, /INSERT INTO messages/)
  assert.equal(queries[2].sql, INSERT_ATTACHMENT_SQL)
  assert.equal(queries[3].sql, 'COMMIT')
  assert.equal(batcher.attachmentBytes(), 0)

  // forget() drops buffered attachments immediately
  await batcher.addItem(['m2', 'u1', aes.encrypt('pic2'), '', new Date().toISOString()], [
    { filename: 'pic2.png', contentType: 'image/png', data: aes.encrypt(imgData) }
  ])
  assert.ok(batcher.attachmentBytes() > 0)
  batcher.forget(['m2'])
  assert.equal(batcher.attachmentBytes(), 0)
  assert.equal(batcher.getAttachments('m2'), null)
})

test('storedMessages reads DB attachments before DELETE CASCADE, and messageDelete re-uploads them as webhook files', async () => {
  const order = []
  const imgBuf = Buffer.from([9, 8, 7])
  const store = createMessageStore({
    batcher: { getMessage: () => undefined, getAttachments: () => null, forget () {}, settled: async () => {} },
    getMessageById: async () => null,
    getMessagesByIds: async () => { order.push('read-msg'); return [{ id: 'm1', author_id: 'u1', content: 'see pic', ts: Date.now() }] },
    getMessageAttachments: async id => { order.push(`read-att:${id}`); return [{ name: 'cat.png', contentType: 'image/png', data: imgBuf }] },
    deleteMessages: async ids => order.push(`delete:${ids.join(',')}`),
    logger: fakeLogger()
  })

  const client = {
    user: userOf('bot'),
    guilds: { cache: new Map([['g1', { id: 'g1', members: { cache: new Map(), fetch: async () => null } }]]) },
    users: { cache: new Map([['u1', userOf('u1')]]) },
    guildSettingsCache: {}
  }
  global.bot = client
  client.guildSettingsCache.g1 = new GuildSettings({
    id: 'g1',
    owner_id: 'o1',
    event_logs: { messageDelete: 'log1' },
    ignored_channels: [],
    disabled_events: [],
    features: { imageLogging: true, whoDeleted: false }
  })

  const sent = []
  const onDelete = messageDelete.createHandler({
    client,
    cacheGuild: async () => {},
    store,
    send: async pkg => sent.push(pkg),
    env: {}
  })
  await onDelete({ id: 'm1', guildId: 'g1', channelId: 'c1' })
  await store.settled()

  // Attachments MUST be read BEFORE deleteMessages runs (ON DELETE CASCADE).
  assert.deepEqual(order, ['read-msg', 'read-att:m1', 'delete:m1'])
  assert.equal(sent.length, 1)
  assert.equal(sent[0].files.length, 1)
  assert.equal(sent[0].files[0].name, 'cat.png')
  assert.deepEqual(sent[0].files[0].data, imgBuf)
  assert.equal(sent[0].embeds[0].image.url, 'attachment://cat.png')

  // When DISABLE_IMAGE_LOGGING=true, getMessageAttachments is NOT queried and no files are sent.
  order.length = 0
  sent.length = 0
  const onDeleteDisabled = messageDelete.createHandler({
    client,
    cacheGuild: async () => {},
    store,
    send: async pkg => sent.push(pkg),
    env: { DISABLE_IMAGE_LOGGING: 'true' }
  })
  await onDeleteDisabled({ id: 'm1', guildId: 'g1', channelId: 'c1' })
  await store.settled()
  assert.deepEqual(order, ['read-msg', 'delete:m1'])
  assert.equal(sent[0].files, undefined)
})

test('update.js: setGuildFeature, toggleIgnoreUser, clearIgnoredUsers, and resetGuildSettings update Postgres', async () => {
  const queries = []
  const recached = []
  const stub = (rel, exp) => {
    const file = require.resolve(path.join(__dirname, '..', 'src', rel))
    const prev = require.cache[file]
    require.cache[file] = { id: file, filename: file, loaded: true, exports: exp }
    return () => { if (prev) require.cache[file] = prev; else delete require.cache[file] }
  }
  const restores = [
    stub('db/clients/postgres.js', { query: async (sql, args) => queries.push({ sql, args }) }),
    stub('db/interfaces/postgres/read.js', {
      getGuild: async () => ({ id: 'g1', ignored_users: ['u1'], features: {} })
    }),
    stub('bot/utils/cacheGuild.js', async id => recached.push(id)),
    stub('db/messageBatcher.js', {}),
    stub('db/aes.js', {})
  ]
  global.bot = { guildSettingsCache: { g1: { ignoredUsers: ['u1'] } } }
  const updatePath = require.resolve('../src/db/interfaces/postgres/update')
  delete require.cache[updatePath]
  try {
    const { setGuildFeature, toggleIgnoreUser, clearIgnoredUsers, resetGuildSettings } = require(updatePath)
    await setGuildFeature('g1', 'imageLogging', true)
    assert.match(queries[0].sql, /features = COALESCE/)
    assert.equal(queries[0].args[0], '{"imageLogging":true}')

    assert.equal(await toggleIgnoreUser('g1', 'u1'), false)
    assert.deepEqual(queries[1].args[0], [])
    assert.equal(await toggleIgnoreUser('g1', 'u2'), true)
    assert.deepEqual(queries[2].args[0], ['u1', 'u2'])

    await clearIgnoredUsers('g1')
    assert.deepEqual(queries[3].args[0], [])

    await resetGuildSettings('g1')
    assert.match(queries[4].sql, /features='\{\}'::jsonb, ignored_users='\{\}'/)
    assert.equal(recached.length, 2)
  } finally {
    restores.forEach(r => r())
    delete require.cache[updatePath]
  }
})
