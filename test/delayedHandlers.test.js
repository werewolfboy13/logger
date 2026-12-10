// The event handlers that wait on purpose use the bot's delayed work, so shutdown cuts their waits
// short and waits for their logs (see modules/delayedWork). Real discord.js objects built from raw
// payloads, with no login and no network; the sender, the audit log and the delayed work are fakes.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { Client, ClientUser, Events, PermissionFlagsBits: P, GuildAuditLogs, AuditLogEvent, SnowflakeUtil } = require('discord.js')
const { fakeLogger } = require('./helpers')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'

const src = relative => require.resolve(path.join(__dirname, '..', 'src', relative))
function stub (relative, exports) {
  const file = src(relative)
  require.cache[file] = { id: file, filename: file, loaded: true, exports }
}
// A fresh copy of an event file, so its module-level handler is built again with the current stubs.
function freshEvent (name) {
  delete require.cache[src(`bot/events/${name}.js`)]
  return require(src(`bot/events/${name}.js`))
}
const tick = () => new Promise(resolve => setImmediate(resolve))
async function ticks (n = 20) { for (let i = 0; i < n; i++) await tick() }

const rawRole = (id, name, extra = {}) => ({ id, name, permissions: '0', position: 1, color: 0, hoist: false, managed: false, mentionable: false, ...extra })
const rawUser = (id, extra = {}) => ({ id, username: `name${id}`, discriminator: '0', global_name: null, avatar: null, ...extra })
const rawChannel = (extra = {}) => ({ id: '600', type: 0, guild_id: '100', name: 'general', position: 3, topic: null, nsfw: false, rate_limit_per_user: 0, permission_overwrites: [], ...extra })
const rawEmoji = (extra = {}) => ({ id: '800', name: 'blob', animated: false, managed: false, roles: [], require_colons: true, available: true, ...extra })

function setup () {
  const client = new Client({ intents: [] })
  client.user = new ClientUser(client, rawUser('300', { bot: true }))
  const guild = client.guilds._add({
    id: '100',
    name: 'G',
    owner_id: '700',
    features: [],
    member_count: 2,
    emojis: [rawEmoji()],
    afk_timeout: 300,
    verification_level: 1,
    channels: [rawChannel()],
    roles: [rawRole('100', '@everyone', { position: 0, permissions: String(P.ViewAuditLog) }), rawRole('500', 'Mods')],
    members: [
      { user: rawUser('300', { bot: true }), roles: [], joined_at: new Date(0).toISOString() },
      { user: rawUser('400'), roles: [], joined_at: new Date(0).toISOString() }
    ]
  })
  // The bot's client as the channel handlers read it (global.bot).
  const settings = { getEventByName: n => `log-${n}`, eventIsDisabled: () => false, isLogBots: () => false, isChannelIgnored: () => false }
  const bot = { user: client.user, channels: client.channels, guildSettingsCache: { 100: settings } }
  return { client, guild, bot }
}
function emitted (client, event, act) {
  let args = null
  client.once(event, (...a) => { args = a })
  act()
  assert.ok(args, `${event} was emitted`)
  return args
}
// What GET /guilds/:id/audit-logs returns: no entries, or one made now by user 400.
function auditPage (guild, entries = []) {
  return new GuildAuditLogs(guild, {
    audit_log_entries: entries.map(e => ({ id: String(SnowflakeUtil.generate({ timestamp: Date.now() })), user_id: '400', ...e })),
    users: [rawUser('400')],
    integrations: [],
    webhooks: [],
    guild_scheduled_events: [],
    application_commands: [],
    auto_moderation_rules: [],
    threads: []
  })
}

// Every events file whose handler waits on purpose, with the event that reaches its wait and how long
// it waits. Each builds its arguments on a fresh client.
const { AUDIT_DELAY_MS } = require('../src/bot/utils/emojiLog')
const WAITING = {
  guildBanAdd: ({ client, guild }) => [{ guild, user: client.users._add(rawUser('202')), reason: null }],
  inviteDelete: ({ guild }) => [{ code: 'abc', guild }],
  guildRoleCreate: ({ client }) => emitted(client, Events.GuildRoleCreate, () => client.actions.GuildRoleCreate.handle({ guild_id: '100', role: rawRole('501', 'New') })),
  guildRoleDelete: ({ client }) => emitted(client, Events.GuildRoleDelete, () => client.actions.GuildRoleDelete.handle({ guild_id: '100', role_id: '500' })),
  guildRoleUpdate: ({ client }) => emitted(client, Events.GuildRoleUpdate, () => client.actions.GuildRoleUpdate.handle({ guild_id: '100', role: rawRole('500', 'Moderators') })),
  channelCreate: ({ client }) => emitted(client, Events.ChannelCreate, () => client.actions.ChannelCreate.handle(rawChannel({ id: '601', name: 'new' }))),
  channelDelete: ({ client }) => emitted(client, Events.ChannelDelete, () => client.actions.ChannelDelete.handle({ id: '600', guild_id: '100', type: 0 })),
  channelUpdate: ({ client }) => { const { old, updated } = client.actions.ChannelUpdate.handle(rawChannel({ name: 'renamed' })); return [old, updated] },
  guildUpdate: ({ client }) => emitted(client, Events.GuildUpdate, () => client.actions.GuildUpdate.handle({ id: '100', name: 'New' })),
  emojiCreate: ({ client }) => emitted(client, Events.GuildEmojiCreate, () => client.actions.GuildEmojisUpdate.handle({ guild_id: '100', emojis: [rawEmoji(), rawEmoji({ id: '801', name: 'party' })] })),
  emojiDelete: ({ client }) => emitted(client, Events.GuildEmojiDelete, () => client.actions.GuildEmojisUpdate.handle({ guild_id: '100', emojis: [] })),
  emojiUpdate: ({ client }) => emitted(client, Events.GuildEmojiUpdate, () => client.actions.GuildEmojisUpdate.handle({ guild_id: '100', emojis: [rawEmoji({ name: 'blobby' })] }))
}
const waitOf = (name, event) => name.startsWith('emoji') ? AUDIT_DELAY_MS : name === 'inviteDelete' ? event.DELAY_MS : event.RETRY_MS

for (const name of Object.keys(WAITING)) {
  test(`${name}: handle() waits with the bot's delayed wait and tracks the handler's run`, async () => {
    const env = setup()
    global.bot = env.bot
    global.logger = fakeLogger()
    env.guild.fetchAuditLogs = async () => auditPage(env.guild) // no entry yet: the first look finds nothing
    stub('bot/modules/webhooksender.js', async () => {})
    stub('bot/modules/invitecache.js', { noteDeleted () {}, deleteInvite: async () => {} })
    const waits = []
    let release
    const released = new Promise(resolve => { release = resolve })
    const tracked = []
    const delayed = {
      wait: ms => { waits.push(ms); return released },
      track: promise => { tracked.push(promise); return promise },
      finish: async () => {}
    }
    stub('bot/modules/delayedWork.js', { botDelayedWork: () => delayed })
    try {
      const event = freshEvent(name)
      const args = WAITING[name](env)
      const running = event.handle(...args)
      assert.ok(running instanceof Promise)
      assert.equal(tracked.length, 1, 'the run is tracked')
      assert.equal(tracked[0], running, 'the tracked promise is the run handle() returns')
      await ticks()
      assert.deepEqual(waits, [waitOf(name, event)], 'the handler waits with the delayed wait')
      release()
      await running
    } finally {
      release()
      delete require.cache[src('bot/modules/delayedWork.js')]
    }
  })
}

// A handler that waits takes a wait (`wait = ...` in createHandler), or goes through logEmojiChange.
// (interactionCreate's setTimeout times out a command's button, not a log.)
test('every events file that waits on purpose is in the list above', () => {
  const dir = path.join(__dirname, '..', 'src', 'bot', 'events')
  const waiting = fs.readdirSync(dir).filter(f => f.endsWith('.js'))
    .filter(f => /\bwait = |logEmojiChange/.test(fs.readFileSync(path.join(dir, f), 'utf8')))
    .map(f => f.slice(0, -3))
    .sort()
  assert.deepEqual(waiting, Object.keys(WAITING).sort())
})

// End to end, as on a restart: a role is created with no audit entry yet and an emoji is added, just
// before SIGTERM. The real handle(), delayed work and shutdown steps; both logs go out before the exit,
// and the waits are cut short.
test('shutdown sends a role\'s and an emoji\'s logs before it exits, cutting their waits short', async () => {
  for (const file of ['bot/modules/delayedWork.js', 'bot/events/guildRoleCreate.js', 'bot/events/emojiCreate.js', 'bot/shutdown.js']) delete require.cache[src(file)]
  const env = setup()
  global.bot = env.bot
  global.logger = fakeLogger()
  const timeline = []
  stub('bot/modules/webhooksender.js', async pkg => { await tick(); timeline.push(`sent ${pkg.eventName}`) })
  // The role's entry is not written yet; the emoji's is.
  env.guild.fetchAuditLogs = async ({ type }) => auditPage(env.guild, type === AuditLogEvent.EmojiCreate ? [{ action_type: type, target_id: '801' }] : [])

  const delayed = require(src('bot/modules/delayedWork.js')).botDelayedWork()
  const { createShutdown, shutdownSteps } = require(src('bot/shutdown.js'))
  const steps = shutdownSteps({
    stopTimers () {},
    client: { destroy: async () => { timeline.push('disconnected') } },
    batcher: { flush: async () => {} },
    messageStore: null,
    pgPool: { end: cb => cb() },
    redis: { status: 'ready', quit: async () => { timeline.push('redis closed') } },
    flushLogs: async () => {},
    settleEdits: async () => {},
    finishDelayed: delayed.finish
  })
  const shutdown = createShutdown({ steps, logger: global.logger, timeoutMs: 5000, exit: code => timeline.push(`exit ${code}`) })

  // As the registrar's listener does: event.handle(...args), not awaited.
  const [role] = WAITING.guildRoleCreate(env)
  const [emoji] = WAITING.emojiCreate(env)
  const runs = [
    require(src('bot/events/guildRoleCreate.js')).handle(role),
    require(src('bot/events/emojiCreate.js')).handle(emoji)
  ]
  await ticks()
  assert.equal(delayed.sleeping(), 2, 'both handlers are waiting')
  assert.equal(delayed.running(), 2)
  const started = Date.now()
  assert.equal(await shutdown('SIGTERM'), 0)
  assert.ok(Date.now() - started < 1000, `the waits were cut short (${Date.now() - started} ms)`)
  const exitAt = timeline.indexOf('exit 0')
  assert.ok(timeline.indexOf('sent guildRoleCreate') !== -1 && timeline.indexOf('sent guildRoleCreate') < exitAt, timeline.join(', '))
  assert.ok(timeline.indexOf('sent guildEmojisUpdate') !== -1 && timeline.indexOf('sent guildEmojisUpdate') < exitAt, timeline.join(', '))
  // Sent while still connected, before the disconnect.
  assert.ok(timeline.indexOf('sent guildRoleCreate') < timeline.indexOf('disconnected'))
  assert.ok(timeline.indexOf('sent guildEmojisUpdate') < timeline.indexOf('disconnected'))
  await Promise.all(runs)
})

// Deleting a role makes Discord update every channel with an overwrite for it, sometimes before the role
// delete; those removals are not logged (see channelUpdate). Its wait gives the role delete time to
// arrive. Here the role delete has not arrived when shutdown cuts the wait short, and the second look
// finds no entry: nothing is logged, as in normal running when the role delete arrives during the wait.
// The real handle() and delayed work; Mods (500) is still cached when the handler finishes.
function roleOverwriteRemoved (env) {
  env.client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [{ id: '500', type: 0, allow: String(P.SendMessages), deny: '0' }] }))
  const { old, updated } = env.client.actions.ChannelUpdate.handle(rawChannel({ permission_overwrites: [] }))
  return [old, updated]
}
test('channelUpdate: a removed role overwrite with no entry is not logged when shutdown cuts the wait short before the role delete', async () => {
  for (const file of ['bot/modules/delayedWork.js', 'bot/events/channelUpdate.js']) delete require.cache[src(file)]
  const env = setup()
  global.bot = env.bot
  global.logger = fakeLogger()
  const sent = []
  stub('bot/modules/webhooksender.js', async pkg => { sent.push(pkg) })
  let looks = 0
  env.guild.fetchAuditLogs = async () => { looks++; return auditPage(env.guild) }
  const delayed = require(src('bot/modules/delayedWork.js')).botDelayedWork()
  try {
    const run = require(src('bot/events/channelUpdate.js')).handle(...roleOverwriteRemoved(env))
    await ticks()
    assert.equal(delayed.sleeping(), 1, 'waiting for the second look')
    await delayed.finish()
    await run
    assert.equal(looks, 2, 'it looked a second time')
    assert.ok(env.guild.roles.cache.has('500'), 'the role delete has not arrived')
    assert.equal(sent.length, 0)
  } finally {
    delete require.cache[src('bot/modules/delayedWork.js')]
  }
})
test('channelUpdate: in normal running, a removed role overwrite is not logged when the role delete arrives during the wait, and is logged as Unknown when none does', async () => {
  for (const roleDeleted of [true, false]) {
    const env = setup()
    env.guild.fetchAuditLogs = async () => auditPage(env.guild)
    const sent = []
    // the wait runs its full time (resolves to false, as the delayed wait's timer does)
    const wait = async () => {
      if (roleDeleted) env.client.actions.GuildRoleDelete.handle({ guild_id: '100', role_id: '500' })
      return false
    }
    const handler = freshEvent('channelUpdate').createHandler({ client: env.bot, send: async pkg => { sent.push(pkg) }, wait, logger: fakeLogger() })
    await handler(...roleOverwriteRemoved(env))
    if (roleDeleted) {
      assert.equal(sent.length, 0, 'the role delete arrived')
    } else {
      assert.equal(sent.length, 1, 'no role delete: a removal by someone')
      assert.match(sent[0].embeds[0].fields.at(-1).value, /User = Unknown, no audit log entry/)
    }
  }
})
