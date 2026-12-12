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

  // 1. Stale uncached entry (>5s old) is not matched on first observation, but IS seeded
  currentEntries = [{ id: 'a1', targetId: 'u1', executor: mod, createdTimestamp: T - 60_000, extra: { channel: { id: 'c1' }, count: 2 } }]
  assert.equal(await tracker.findDeleter(guild, { targetId: 'u1', channelId: 'c1', since: T }), null)
  assert.equal(tracker.cacheSize('g1'), 1, 'unseen stale entry was seeded')

  // 1b. Subsequent increment on that seeded stale entry (2 -> 3) IS matched
  currentEntries = [{ id: 'a1', targetId: 'u1', executor: mod, createdTimestamp: T - 60_000, extra: { channel: { id: 'c1' }, count: 3 } }]
  const seededReuse = await tracker.findDeleter(guild, { targetId: 'u1', channelId: 'c1', since: T + 2000 })
  assert.equal(seededReuse?.executor.id, 'mod1')

  // 2. Fresh entry matches (count = 1)
  currentEntries = [{ id: 'a2', targetId: 'u1', executor: mod, createdTimestamp: T - 500, extra: { channel: { id: 'c1' }, count: 1 } }]
  const first = await tracker.findDeleter(guild, { targetId: 'u1', channelId: 'c1', since: T })
  assert.equal(first?.executor.id, 'mod1')

  // 3. Self-delete moments later: same entry still has count = 1 -> NOT matched
  assert.equal(await tracker.findDeleter(guild, { targetId: 'u1', channelId: 'c1', since: T + 1000 }), null)

  // 4. Moderator deletes TWO messages rapidly (count jumps 1 -> 3 before either lookup finishes): BOTH concurrent lookups match, third returns null
  currentEntries = [{ id: 'a2', targetId: 'u1', executor: mod, createdTimestamp: T - 500, extra: { channel: { id: 'c1' }, count: 3 } }]
  const [rapid1, rapid2, rapid3] = await Promise.all([
    tracker.findDeleter(guild, { targetId: 'u1', channelId: 'c1', since: T + 30_000 }),
    tracker.findDeleter(guild, { targetId: 'u1', channelId: 'c1', since: T + 30_010 }),
    tracker.findDeleter(guild, { targetId: 'u1', channelId: 'c1', since: T + 30_020 })
  ])
  assert.equal(rapid1?.executor.id, 'mod1')
  assert.equal(rapid2?.executor.id, 'mod1')
  assert.equal(rapid3, null)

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

// --- Regression tests for Phase 1c round-1 review findings & nits ---

test('quick-delete during image download still logs message text and drops the late-downloaded image', async () => {
  const aes = {
    encrypt: v => Buffer.isBuffer(v) ? Buffer.concat([Buffer.from('E'), v]) : `E:${v}`,
    decrypt: v => Buffer.isBuffer(v) ? v.subarray(1) : v.slice(2)
  }
  const batcher = createBatcher({
    pool: { getPostgresClient: async () => ({ query: async () => {}, release () {} }), query: async () => {} },
    aes,
    size: '100',
    logger: fakeLogger()
  })
  const store = createMessageStore({
    batcher,
    getMessageById: async () => null,
    getMessagesByIds: async () => [],
    deleteMessages: async () => {},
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

  let releaseDownload
  const onCreate = messageCreate.createHandler({
    client,
    cacheGuild: async () => {},
    cacheMessage: async msg => batcher.addItem([msg.id, msg.author.id, aes.encrypt(msg.content), '', new Date().toISOString()]),
    attachImages: (id, atts) => batcher.attachImages(id, atts),
    downloadImages: () => new Promise(resolve => {
      releaseDownload = () => resolve([{ filename: 'pic.png', contentType: 'image/png', data: aes.encrypt(Buffer.from([1, 2])) }])
    }),
    encrypt: aes.encrypt,
    env: {}
  })
  const sent = []
  const onDelete = messageDelete.createHandler({ client, cacheGuild: async () => {}, store, send: async pkg => sent.push(pkg), env: {} })

  // Start messageCreate with slow image download; delete fires BEFORE download finishes.
  const creating = onCreate({
    id: 'm-ghost',
    guildId: 'g1',
    channelId: 'c1',
    content: 'ghost post',
    inGuild: () => true,
    type: 0,
    member: { id: 'u1' },
    author: userOf('u1'),
    attachments: new Map([['a1', { url: 'https://cdn.discordapp.com/a.png' }]])
  })
  await new Promise(resolve => setImmediate(resolve))
  await onDelete({ id: 'm-ghost', guildId: 'g1', channelId: 'c1' })
  releaseDownload()
  await creating

  // Text WAS logged despite delete occurring mid-download, and late image was dropped (not buffered).
  assert.equal(sent.length, 1)
  assert.match(sent[0].embeds[0].fields[0].value, /ghost post/)
  assert.equal(batcher.attachmentBytes(), 0)
})

test('imageAttachments enforces per-message maxTotalBytes, deduplicates filenames, and blocks URL ports/userinfo and dot filenames', async () => {
  assert.equal(isAllowedCdnUrl('https://cdn.discordapp.com:8443/a.png'), false)
  assert.equal(isAllowedCdnUrl('https://user:pass@cdn.discordapp.com/a.png'), false)
  assert.equal(sanitizeFilename('..'), 'image.png')
  assert.equal(sanitizeFilename('.'), 'image.png')

  const sixBytes = Buffer.alloc(6, 1)
  const atts = new Map([
    ['a1', { url: 'https://cdn.discordapp.com/1.png', name: 'image.png', contentType: 'image/png', size: 6 }],
    ['a2', { url: 'https://cdn.discordapp.com/2.png', name: 'image.png', contentType: 'image/png', size: 6 }],
    ['a3', { url: 'https://cdn.discordapp.com/3.png', name: 'image.png', contentType: 'image/png', size: 3 }]
  ])
  const out = await downloadImageAttachments({ id: 'm1', attachments: atts }, {
    maxBytes: 8,
    maxTotalBytes: 9,
    encrypt: buf => buf,
    fetchFn: async url => ({ ok: true, arrayBuffer: async () => url.includes('3.png') ? Buffer.alloc(3, 2) : sixBytes }),
    logger: fakeLogger()
  })
  // a1 (6B) fits; a2 (6B) would exceed 9B total so skipped; a3 (3B) fits (total 9B) and gets deduplicated name image_2.png!
  assert.equal(out.length, 2)
  assert.deepEqual(out.map(a => a.filename), ['image.png', 'image_2.png'])
})

test('webhooksender retries without files on HTTP 413 / code 40005 instead of dropping the embed', async () => {
  const { createSender } = require('../src/bot/modules/webhooksender')
  const posts = []
  const client = {
    user: userOf('bot'),
    guilds: { cache: new Map([['g1', { id: 'g1', memberCount: 5 }]]) },
    channels: { cache: new Map([['log1', { id: 'log1', permissionsFor: () => ALL_PERMS }]]) },
    guildSettingsCache: { g1: { getEventByName: () => 'log1', eventIsDisabled: () => false } },
    rest: {
      post: async (route, opts) => {
        posts.push(opts)
        if (opts.files?.length) throw Object.assign(new Error('Request entity too large'), { code: 40005, status: 413 })
      }
    }
  }
  const send = createSender({
    client,
    webhookCache: { getWebhook: async () => 'wh1|tok1', deleteWebhook: async () => {} },
    ensureWebhook: async () => null,
    confirmLogChannel: async () => null,
    cacheGuild: async () => {},
    logger: fakeLogger(),
    stats: { incrementGuild () {}, incrementEvent () {}, incrementMisc () {} },
    busy: () => false
  })
  await send({
    guildID: 'g1',
    eventName: 'messageDelete',
    embeds: [{ description: 'deleted text', image: { url: 'attachment://huge.png' } }],
    files: [{ name: 'huge.png', data: Buffer.alloc(10) }]
  })
  assert.equal(posts.length, 2)
  assert.equal(posts[1].files, undefined)
  assert.equal(posts[1].body.embeds[0].image, undefined)
  assert.equal(posts[1].body.embeds[0].description, 'deleted text')
})

test('messageDeleteBulk filters out ignored users while still removing their messages from storage', async () => {
  const bulkMod = require('../src/bot/events/messageDeleteBulk')
  const client = {
    user: userOf('bot'),
    users: { cache: new Map([['u-ok', userOf('u-ok')], ['u-ign', userOf('u-ign')]]) },
    guildSettingsCache: {}
  }
  global.bot = client
  client.guildSettingsCache.g1 = new GuildSettings({
    id: 'g1',
    owner_id: 'o1',
    event_logs: { messageDeleteBulk: 'log1' },
    ignored_channels: [],
    disabled_events: [],
    ignored_users: ['u-ign'],
    features: { ignoreUsers: true }
  })

  // Mix of ignored and normal user -> only normal user appears in the attached file
  const sent = []
  const h = bulkMod.createHandler({
    client,
    cacheGuild: async () => {},
    store: {
      take: async () => [
        { id: '1', author_id: 'u-ign', content: 'secret ignored', ts: 1000 },
        { id: '2', author_id: 'u-ok', content: 'normal msg', ts: 2000 }
      ]
    },
    send: async pkg => { await pkg.prepare(pkg); sent.push(pkg) },
    env: {},
    logger: fakeLogger()
  })
  await h(new Map([['1', {}], ['2', {}]]), { id: 'c1', guildId: 'g1' })
  assert.equal(sent.length, 1)
  assert.match(sent[0].embeds[0].description, /\*\*1\*\* message\(s\)/)
  const fileText = sent[0].files[0].data.toString('utf8')
  assert.match(fileText, /normal msg/)
  assert.doesNotMatch(fileText, /secret ignored/)

  // Only ignored users -> nothing sent at all
  const sentEmpty = []
  const hEmpty = bulkMod.createHandler({
    client,
    cacheGuild: async () => {},
    store: { take: async () => [{ id: '1', author_id: 'u-ign', content: 'secret', ts: 1000 }] },
    send: async pkg => sentEmpty.push(pkg),
    env: {},
    logger: fakeLogger()
  })
  await hEmpty(new Map([['1', {}]]), { id: 'c1', guildId: 'g1' })
  assert.equal(sentEmpty.length, 0)
})

test('/archive handles attachment HTTP 413 / 40005 gracefully instead of leaving progress stuck', async () => {
  const edits = []
  let calls = 0
  const interaction = {
    id: 'int-413',
    guildId: 'g1',
    channelId: 'c1',
    user: userOf('u1'),
    channel: {
      id: 'c1',
      messages: {
        fetch: async () => new Map([['1', { id: '1', author: userOf('u1'), createdTimestamp: Date.now(), content: 'hi', embeds: [], attachments: { first: () => null }, applicationId: null }]])
      }
    },
    options: { getInteger: () => 5 },
    deferReply: async () => {},
    editReply: async payload => {
      calls++
      if (calls === 1 && payload.files) throw Object.assign(new Error('Request entity too large'), { code: 40005, status: 413 })
      edits.push(payload)
    }
  }
  await archiveCmd.func(interaction, { client: { user: userOf('bot') }, env: {}, logger: fakeLogger() })
  assert.equal(edits.length, 1)
  assert.equal(edits[0].content, null)
  assert.equal(edits[0].embeds[0].title, 'Error')
  assert.match(edits[0].embeds[0].description, /too large/)
})

test('storedMessages does not decrypt buffered attachments when includeAttachments is false or wanted() is false', async () => {
  let decrypts = 0
  const aes = {
    encrypt: v => v,
    decrypt: v => { if (Buffer.isBuffer(v)) decrypts++; return v }
  }
  const batcher = createBatcher({
    pool: { getPostgresClient: async () => ({ query: async () => {}, release () {} }) },
    aes,
    size: '100',
    logger: fakeLogger()
  })
  const store = createMessageStore({
    batcher,
    getMessageById: async () => null,
    getMessagesByIds: async () => [],
    deleteMessages: async () => {},
    logger: fakeLogger()
  })
  await batcher.addItem(['m1', 'u1', 'txt', '', new Date().toISOString()], [{ filename: 'a.png', contentType: 'image/png', data: Buffer.from([1]) }])
  await store.take(['m1'], async () => true, { includeAttachments: false })
  assert.equal(decrypts, 0)

  await batcher.addItem(['m2', 'u1', 'txt', '', new Date().toISOString()], [{ filename: 'a.png', contentType: 'image/png', data: Buffer.from([1]) }])
  await store.take(['m2'], async () => false, { includeAttachments: true })
  assert.equal(decrypts, 0)
})

test('attachImages handles buffered, post-flush, failed-write flush race, and shutdown flush drain cleanly', async () => {
  const aes = { encrypt: v => v, decrypt: v => v }

  // 1. Microtask race: size=1 triggers W1; attachImages waits on W1 while flush() also waits on W1.
  //    W1 fails transiently -> flush() immediately retries W2; attachImages must NOT orphan attachments
  //    in pendingAttachments and must write them to Postgres cleanly.
  let writeAttempts = 0
  let rejectW1
  const attInserts = []
  const racePool = {
    getPostgresClient: async () => ({
      query: async sql => {
        if (/INSERT INTO messages/.test(sql)) {
          writeAttempts++
          if (writeAttempts === 1) {
            await new Promise((resolve, reject) => { rejectW1 = () => reject(new Error('transient')) })
          }
        }
      },
      release () {}
    }),
    query: async (sql, params) => {
      if (sql === INSERT_ATTACHMENT_SQL) attInserts.push(params)
    }
  }
  const raceBatcher = createBatcher({ pool: racePool, aes, size: '1', logger: fakeLogger() })
  const adding = raceBatcher.addItem(['m-race', 'u1', 'txt', '', new Date().toISOString()])
  await new Promise(resolve => setImmediate(resolve))
  const attaching = raceBatcher.attachImages('m-race', [{ filename: 'a.png', contentType: 'image/png', data: Buffer.alloc(123, 7) }])
  const flushing = raceBatcher.flush()
  rejectW1()
  await Promise.all([adding, attaching, flushing])
  assert.equal(raceBatcher.size(), 0)
  assert.equal(raceBatcher.attachmentBytes(), 0, 'no orphaned pendingAttachments bytes')
  assert.equal(attInserts.length, 1, 'attachment was written after W2 saved the message')

  // 2. Active attachImages() writes are awaited by flush() before shutdown closes Postgres.
  let releaseAtt1
  let poolClosed = false
  let attWrites = 0
  const shutdownPool = {
    getPostgresClient: async () => ({ query: async () => {}, release () {} }),
    query: async sql => {
      if (poolClosed) throw new Error('Cannot use a pool after calling end on the pool')
      if (sql === INSERT_ATTACHMENT_SQL) {
        attWrites++
        if (attWrites === 1) await new Promise(resolve => { releaseAtt1 = resolve })
      }
    }
  }
  const sdBatcher = createBatcher({ pool: shutdownPool, aes, size: '10', logger: fakeLogger() })
  await sdBatcher.addItem(['m-sd', 'u1', 'txt', '', new Date().toISOString()])
  await sdBatcher.flush()
  const attPromise = sdBatcher.attachImages('m-sd', [
    { filename: '1.png', contentType: 'image/png', data: Buffer.from([1]) },
    { filename: '2.png', contentType: 'image/png', data: Buffer.from([2]) }
  ])
  await new Promise(resolve => setImmediate(resolve))
  let flushDone = false
  const sdFlush = sdBatcher.flush().then(() => { flushDone = true; poolClosed = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(flushDone, false, 'flush() waits for active attachImages() writes')
  releaseAtt1()
  await Promise.all([attPromise, sdFlush])
  assert.equal(attWrites, 2)
  assert.equal(flushDone, true)

  // 3. Buffered path: attachImages attaches to a still-buffered row so the next flush writes them in one tx.
  const txQueries = []
  const bufPool = {
    getPostgresClient: async () => ({ query: async (sql, p) => txQueries.push({ sql, p }), release () {} }),
    query: async () => { throw new Error('should not use pool.query when buffered') }
  }
  const bufBatcher = createBatcher({ pool: bufPool, aes, size: '10', logger: fakeLogger() })
  await bufBatcher.addItem(['m-buf', 'u1', 'txt', '', new Date().toISOString()])
  await bufBatcher.attachImages('m-buf', [{ filename: 'b.png', contentType: 'image/png', data: Buffer.from([9]) }])
  assert.equal(bufBatcher.attachmentBytes(), 1)
  await bufBatcher.flush()
  assert.equal(txQueries[0].sql, 'BEGIN')
  assert.equal(txQueries[2].sql, INSERT_ATTACHMENT_SQL)
  assert.equal(txQueries[3].sql, 'COMMIT')
})

test('downloadImageAttachments respects default maxTotalBytes for both >9 MB and <9 MB maxBytes', async () => {
  const MB = 1024 * 1024
  // maxBytes = 12 MB: single 10 MB image fits (not downloaded and discarded)
  const tenMb = Buffer.alloc(10 * MB, 1)
  const big = await downloadImageAttachments({
    id: 'm-big',
    attachments: new Map([['a1', { url: 'https://cdn.discordapp.com/big.png', name: 'big.png', contentType: 'image/png', size: tenMb.length }]])
  }, {
    maxBytes: 12 * MB,
    encrypt: b => b,
    fetchFn: async () => ({ ok: true, arrayBuffer: async () => tenMb }),
    logger: fakeLogger()
  })
  assert.equal(big.length, 1)
  assert.equal(big[0].data.length, tenMb.length)

  // maxBytes = 2 MB: two 1.5 MB images (3 MB total <= 9 MB default maxTotalBytes) BOTH fit
  const oneHalf = Buffer.alloc(Math.floor(1.5 * MB), 2)
  const pair = await downloadImageAttachments({
    id: 'm-pair',
    attachments: new Map([
      ['a1', { url: 'https://cdn.discordapp.com/1.png', name: '1.png', contentType: 'image/png', size: oneHalf.length }],
      ['a2', { url: 'https://cdn.discordapp.com/2.png', name: '2.png', contentType: 'image/png', size: oneHalf.length }]
    ])
  }, {
    maxBytes: 2 * MB,
    encrypt: b => b,
    fetchFn: async () => ({ ok: true, arrayBuffer: async () => oneHalf }),
    logger: fakeLogger()
  })
  assert.equal(pair.length, 2)
})
