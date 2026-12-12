const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { ChannelType, ComponentType, InteractionContextType, MessageFlags, PermissionFlagsBits, PermissionsBitField, Routes } = require('discord.js')
const { fakeLogger } = require('./helpers')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'

const interactionCreate = require('../src/bot/events/interactionCreate')
const { commands, developerCommands, buildCommands } = require('../src/bot/utils/slashcommandconstants')
const { registerSlashCommands, fetchApplicationId } = require('../src/bot/utils/registerCommands')
const setslashcmds = require('../src/miscellaneous/setslashcmds')

const ALL_PERMS = new PermissionsBitField(Object.values(PermissionFlagsBits))
const NO_PERMS = new PermissionsBitField(0n)

function makeUser (id = 'u1', extra = {}) {
  return {
    id,
    username: `user${id}`,
    tag: `user${id}`,
    globalName: null,
    bot: false,
    createdTimestamp: Date.UTC(2020, 0, 1),
    displayAvatarURL: () => `https://cdn/${id}.png`,
    ...extra
  }
}

function makeClient (extra = {}) {
  const botUser = makeUser('bot', { username: 'LoggerBot', tag: 'LoggerBot#0001', bot: true })
  return {
    user: botUser,
    application: { id: 'bot' },
    ws: { ping: 42, shards: new Map([[0, { id: 0, ping: 42 }]]) },
    guilds: { cache: new Map() },
    users: { cache: new Map() },
    guildSettingsCache: {},
    rest: { put: async () => {}, get: async () => ({ id: 'bot' }) },
    ...extra
  }
}

function makeSettings (overrides = {}) {
  const eventLogs = { ...(overrides.event_logs ?? {}) }
  const disabled = [...(overrides.disabledEvents ?? [])]
  const ignored = [...(overrides.ignoredChannels ?? [])]
  return {
    event_logs: eventLogs,
    disabledEvents: disabled,
    ignoredChannels: ignored,
    getEventLogRaw: () => eventLogs,
    getEventLogID: name => eventLogs[name] || '',
    eventIsDisabled: name => disabled.includes(name),
    eventLogByNames: chId => Object.keys(eventLogs).filter(k => eventLogs[k] === chId),
    isChannelIgnored: id => ignored.includes(id),
    ...overrides
  }
}

function makeCommandInteraction ({
  commandName = 'ping',
  user = makeUser('u1'),
  guildId = 'g1',
  channelId = 'c1',
  inGuild = true,
  isThread = false,
  userPerms = ALL_PERMS,
  botPerms = ALL_PERMS,
  options = {},
  guild = null,
  channel = null,
  member = null,
  applicationId = 'bot'
} = {}) {
  const replies = []
  const edits = []
  const followUps = []
  const deferrals = []
  const ch = channel ?? {
    id: channelId,
    guildId,
    type: ChannelType.GuildText,
    isThread: () => isThread,
    permissionsFor: id => id === 'bot' ? botPerms : userPerms
  }
  const g = guild ?? (inGuild
    ? {
        id: guildId,
        name: 'Test Server',
        ownerId: 'owner1',
        memberCount: 10,
        verificationLevel: 1,
        features: ['COMMUNITY'],
        premiumSubscriptionCount: 2,
        shard: { ping: 35 },
        iconURL: () => 'https://cdn/icon.png',
        channels: { cache: new Map([[channelId, ch]]) },
        roles: { cache: new Map([['g1', { id: 'g1', name: '@everyone', position: 0, color: 0 }]]) },
        emojis: { cache: new Map() },
        members: { cache: new Map() }
      }
    : null)
  const mem = member ?? {
    id: user.id,
    user,
    nickname: null,
    joinedTimestamp: Date.UTC(2022, 5, 1),
    permissions: userPerms,
    roles: { cache: new Map([['g1', { id: 'g1', name: '@everyone', position: 0, color: 0 }]]) }
  }
  const interaction = {
    applicationId,
    commandName,
    user,
    member: mem,
    guildId: inGuild ? guildId : null,
    guild: g,
    channelId,
    channel: ch,
    memberPermissions: userPerms,
    appPermissions: botPerms,
    replied: false,
    deferred: false,
    isChatInputCommand: () => true,
    isMessageComponent: () => false,
    inGuild: () => inGuild,
    options: {
      getString: name => options[name] ?? null,
      getInteger: name => options[name] ?? null,
      getUser: name => options[name] ?? null,
      getMember: name => options[`member:${name}`] ?? null,
      getChannel: name => options[name] ?? null,
      getSubcommand: () => options._subcommand
    },
    reply: async payload => { interaction.replied = true; replies.push(payload) },
    editReply: async payload => { edits.push(payload) },
    followUp: async payload => { followUps.push(payload) },
    deferReply: async payload => { interaction.deferred = true; deferrals.push(payload) }
  }
  return { interaction, replies, edits, followUps, deferrals }
}

function makeComponentInteraction ({ customId, userId = 'u1', values = [], applicationId = 'bot' }) {
  const replies = []
  const updates = []
  let deferred = false
  return {
    replies,
    updates,
    isDeferred: () => deferred,
    interaction: {
      applicationId,
      customId,
      user: makeUser(userId),
      values,
      replied: false,
      deferred: false,
      isChatInputCommand: () => false,
      isMessageComponent: () => true,
      deferUpdate: async () => { deferred = true },
      update: async payload => { updates.push(payload) },
      reply: async payload => { replies.push(payload) },
      followUp: async payload => { replies.push(payload) }
    }
  }
}

// --- slashcommandconstants & REST command registration ---

test('slashcommandconstants defines valid Discord command payloads without eris', () => {
  const all = [...commands, ...developerCommands]
  assert.ok(all.some(c => c.name === 'reset'))
  assert.ok(developerCommands.some(c => c.name === 'status'))
  assert.ok(!commands.some(c => c.name === 'status'), 'status is owner-only')
  for (const cmd of all) {
    for (const opt of cmd.options ?? []) {
      assert.notEqual(opt.autocomplete, true, `${cmd.name}.${opt.name} should not enable autocomplete without a handler`)
      if (opt.choices) {
        assert.ok(opt.choices.length <= 25, `${cmd.name}.${opt.name} choices <= 25`)
        for (const ch of opt.choices) {
          assert.equal('type' in ch, false, `choice ${ch.name} should not have a type field`)
        }
      }
    }
  }
  const withoutInvite = buildCommands({ disableInviteCommands: true })
  assert.ok(!withoutInvite.some(c => c.name === 'invite'))
  assert.ok(withoutInvite.every(c => Array.isArray(c.contexts) && c.contexts.length === 1 && c.contexts[0] === InteractionContextType.Guild), 'global commands set guild-only contexts')
  const withDev = buildCommands({ includeDeveloper: true })
  assert.equal(withDev.length, commands.length + developerCommands.length)
  assert.ok(withDev.every(c => !('contexts' in c) && !('dm_permission' in c)), 'guild commands omit global contexts and deprecated dm_permission')
})

test('registerSlashCommands puts global vs guild commands to the right Discord routes', async () => {
  const calls = []
  const rest = { put: async (route, opts) => calls.push({ route, opts }) }

  const globalCount = await registerSlashCommands({ rest, applicationId: 'app1', scope: 'global' })
  assert.equal(globalCount, commands.length)
  assert.equal(calls[0].route, Routes.applicationCommands('app1'))
  assert.ok(!calls[0].opts.body.some(c => c.name === 'status'))

  const guildCount = await registerSlashCommands({ rest, applicationId: 'app1', scope: 'guild', guildId: 'g99', disableInviteCommands: true })
  assert.equal(guildCount, commands.length - 1 + developerCommands.length)
  assert.equal(calls[1].route, Routes.applicationGuildCommands('app1', 'g99'))
  assert.ok(calls[1].opts.body.some(c => c.name === 'status'))
  assert.ok(!calls[1].opts.body.some(c => c.name === 'invite'))

  await assert.rejects(registerSlashCommands({ rest, applicationId: 'app1', scope: 'guild', guildId: '' }), /without a guild ID/)
  await assert.rejects(registerSlashCommands({ rest, applicationId: 'app1', scope: 'bad' }), /Invalid scope/)
})

test('fetchApplicationId reads /oauth2/applications/@me', async () => {
  const routes = []
  const id = await fetchApplicationId({ get: async route => { routes.push(route); return { id: 'app42' } } })
  assert.equal(id, 'app42')
  assert.deepEqual(routes, [Routes.oauth2CurrentApplication()])
})

test('setslashcmds CLI honours --guild-id over INIT_COMMANDS_GUILD_ID and validates inputs', async () => {
  const seen = []
  const logs = []
  await setslashcmds.run({
    argv: ['--scope', 'guild', '--guild-id', 'cli-guild'],
    env: { BOT_TOKEN: 'tok', INIT_COMMANDS_GUILD_ID: 'env-guild', DISABLE_INVITE_COMMANDS: 'true' },
    makeRest: token => ({ token }),
    getAppId: async () => 'app1',
    register: async opts => { seen.push(opts); return 14 },
    log: { log: msg => logs.push(msg) }
  })
  assert.equal(seen[0].guildId, 'cli-guild')
  assert.equal(seen[0].scope, 'guild')
  assert.equal(seen[0].disableInviteCommands, true)

  await assert.rejects(setslashcmds.run({ argv: ['--scope', 'global'], env: {}, log: { log () {} } }), /BOT_TOKEN/)
  await assert.rejects(setslashcmds.run({ argv: ['--scope', 'guild'], env: { BOT_TOKEN: 'tok' }, log: { log () {} } }), /INIT_COMMANDS_GUILD_ID/)
})

// --- interactionCreate dispatcher & component waiter ---

test('interactionCreate enforces guild-only, creator list, noThread, userPerms, botPerms, and error safety', async () => {
  const client = makeClient()
  const logger = fakeLogger()
  const ran = []
  const cmds = [
    { name: 'open', func: async i => { ran.push('open'); await i.reply('ok') } },
    { name: 'owner', type: 'creator', func: async i => { ran.push('owner'); await i.reply('ok') } },
    { name: 'nothread', noThread: true, func: async () => ran.push('nothread') },
    { name: 'mod', userPerms: ['manageGuild'], botPerms: ['manageWebhooks'], func: async () => ran.push('mod') },
    { name: 'boom', func: async () => { throw new Error('kaboom') } }
  ]
  const handle = interactionCreate.createHandler({
    client,
    logger,
    env: { CREATOR_IDS: 'c1, c2' },
    commands: cmds,
    reloadCommands: () => cmds
  })

  // Wrong applicationId ignored
  {
    const { interaction, replies } = makeCommandInteraction({ commandName: 'open', applicationId: 'other' })
    await handle(interaction)
    assert.equal(replies.length, 0)
  }

  // DM rejected ephemerally
  {
    const { interaction, replies } = makeCommandInteraction({ commandName: 'open', inGuild: false })
    await handle(interaction)
    assert.equal(replies[0].flags, MessageFlags.Ephemeral)
    assert.match(replies[0].content, /only be used in a server/)
  }

  // Creator command allows second comma-separated ID and blocks non-creator
  {
    const denied = makeCommandInteraction({ commandName: 'owner', user: makeUser('u9') })
    await handle(denied.interaction)
    assert.match(denied.replies[0].content, /bot owner/)
    const allowed = makeCommandInteraction({ commandName: 'owner', user: makeUser('c2') })
    await handle(allowed.interaction)
    assert.deepEqual(ran, ['owner'])
  }

  // reloadinteractions works for creator and denies others
  {
    const denied = makeCommandInteraction({ commandName: 'reloadinteractions', user: makeUser('u9') })
    await handle(denied.interaction)
    assert.match(denied.replies[0].content, /bot owner/)
    const ok = makeCommandInteraction({ commandName: 'reloadinteractions', user: makeUser('c1') })
    await handle(ok.interaction)
    assert.match(ok.replies[0].content, /Reloaded/)
  }

  // noThread blocks thread channels
  {
    const { interaction, replies } = makeCommandInteraction({ commandName: 'nothread', isThread: true })
    await handle(interaction)
    assert.match(replies[0].embeds[0].description, /cannot be run in a thread/)
    assert.equal(replies[0].flags, MessageFlags.Ephemeral)
  }

  // userPerms and botPerms checks
  {
    const noUser = makeCommandInteraction({ commandName: 'mod', userPerms: NO_PERMS })
    await handle(noUser.interaction)
    assert.equal(noUser.replies[0].embeds[0].title, 'Missing Permissions')
    const noBot = makeCommandInteraction({ commandName: 'mod', botPerms: NO_PERMS })
    await handle(noBot.interaction)
    assert.equal(noBot.replies[0].embeds[0].title, 'Bot Missing Permissions')
  }

  // reloadinteractions catches reload errors cleanly with an ephemeral error reply
  {
    const reloadLogger = fakeLogger()
    const failReload = interactionCreate.createHandler({
      client,
      logger: reloadLogger,
      env: { CREATOR_IDS: 'c1' },
      commands: cmds,
      reloadCommands: () => { throw new Error('syntax error') }
    })
    const { interaction, replies } = makeCommandInteraction({ commandName: 'reloadinteractions', user: makeUser('c1') })
    await failReload(interaction)
    assert.equal(reloadLogger.calls.error.length, 1)
    assert.equal(replies[0].flags, MessageFlags.Ephemeral)
    assert.match(replies[0].content, /Failed to reload/)
  }

  // Uncaught command error logs and sends ephemeral fallback
  {
    const { interaction, replies } = makeCommandInteraction({ commandName: 'boom' })
    await handle(interaction)
    assert.equal(logger.calls.error.length, 1)
    assert.equal(replies[0].flags, MessageFlags.Ephemeral)
  }
})

test('component waiter locks to user, cleans up sibling IDs, and replies on expired/wrong-user clicks', async () => {
  const waiter = interactionCreate.createComponentWaiter()
  const client = makeClient()
  const handle = interactionCreate.createHandler({ client, logger: fakeLogger(), waiter, commands: [] })

  // Expired / unknown customId gets ephemeral notice
  const stale = makeComponentInteraction({ customId: 'missing', userId: 'u1' })
  await handle(stale.interaction)
  assert.match(stale.replies[0].content, /expired/)

  // Wait on two sibling IDs (Confirm + Cancel)
  const waiting = waiter.awaitComponent(['confirm-1', 'cancel-1'], 'u1', 5000)
  assert.equal(waiter.size(), 2)

  // Wrong user gets ephemeral denial and does not resolve waiter
  const wrongUser = makeComponentInteraction({ customId: 'confirm-1', userId: 'u2' })
  await handle(wrongUser.interaction)
  assert.match(wrongUser.replies[0].content, /Only the person/)
  assert.equal(waiter.size(), 2)

  // Right user resolves waiter and cleans up BOTH customIds
  const rightUser = makeComponentInteraction({ customId: 'confirm-1', userId: 'u1' })
  await handle(rightUser.interaction)
  const resolved = await waiting
  assert.equal(resolved, rightUser.interaction)
  assert.equal(waiter.size(), 0)

  // Timeout cleans up and rejects
  await assert.rejects(waiter.awaitComponent('timeout-1', 'u1', 15), /did not receive a response/)
  assert.equal(waiter.size(), 0)

  // Colliding customId rejects the previous waiter cleanly
  const first = waiter.awaitComponent('dup-1', 'u1', 5000)
  const second = waiter.awaitComponent('dup-1', 'u1', 5000)
  await assert.rejects(first, /replaced/)
  waiter.clearPending()
  await assert.rejects(second, /cleared/)
  assert.equal(waiter.size(), 0)
})

// --- Individual slash commands ---

test('/ping replies with gateway latency and edits with RTT', async () => {
  const ping = require('../src/bot/slashcommands/ping')
  const { interaction, replies, edits } = makeCommandInteraction({ commandName: 'ping' })
  await ping.func(interaction, { client: makeClient() })
  assert.match(replies[0].embeds[0].description, /35 ms/)
  assert.match(edits[0].embeds[0].description, /RTT time: \d+ ms/)
})

test('/clearmydata and /help reflect MESSAGE_RETENTION_DAYS, OWNER_CONTACT, and drop upstream links', async () => {
  const clearmydata = require('../src/bot/slashcommands/clearmydata')
  const help = require('../src/bot/slashcommands/help')
  const client = makeClient()

  const c1 = makeCommandInteraction({ commandName: 'clearmydata' })
  await clearmydata.func(c1.interaction, { client, env: { MESSAGE_RETENTION_DAYS: '7', OWNER_CONTACT: 'ops@example.org' } })
  const desc1 = c1.replies[0].embeds[0].description
  assert.match(desc1, /ops@example\.org/)
  assert.match(desc1, /7 days/)
  assert.doesNotMatch(desc1, /ed7Gaa3|piero#5432/)

  const c2 = makeCommandInteraction({ commandName: 'clearmydata' })
  await clearmydata.func(c2.interaction, { client, env: { MESSAGE_RETENTION_DAYS: '1' } })
  assert.match(c2.replies[0].embeds[0].description, /1 day\./)
  assert.match(c2.replies[0].embeds[0].description, /server admins/)

  const hGeneral = makeCommandInteraction({ commandName: 'help' })
  await help.func(hGeneral.interaction, { client, env: { MESSAGE_RETENTION_DAYS: '5', OWNER_CONTACT: 'mod@example.org' } })
  const textGeneral = JSON.stringify(hGeneral.replies[0])
  assert.match(textGeneral, /5 days/)
  assert.match(textGeneral, /mod@example\.org/)
  assert.doesNotMatch(textGeneral, /ed7Gaa3|gist\.github\.com/)

  const hGuide = makeCommandInteraction({ commandName: 'help', options: { guide: 'usage' } })
  await help.func(hGuide.interaction, { client, env: { MESSAGE_RETENTION_DAYS: '3' } })
  assert.match(JSON.stringify(hGuide.replies[0]), /3 days/)
  assert.doesNotMatch(JSON.stringify(hGuide.replies[0]), /ed7Gaa3|gist\.github\.com/)

  const hEvent = makeCommandInteraction({ commandName: 'help', options: { event: 'messageDelete' } })
  await help.func(hEvent.interaction, { client, env: {} })
  assert.match(hEvent.replies[0].embeds[0].title, /messageDelete/)
})

test('/invite uses client.user.id ephemerally', async () => {
  const invite = require('../src/bot/slashcommands/invite')
  const { interaction, replies } = makeCommandInteraction({ commandName: 'invite' })
  await invite.func(interaction, { client: makeClient() })
  assert.equal(replies[0].flags, MessageFlags.Ephemeral)
  assert.match(replies[0].embeds[0].fields[0].value, /client_id=bot/)
})

test('/logbots caches missing settings, toggles, and handles DB failure', async () => {
  const logbots = require('../src/bot/slashcommands/logbots')
  const client = makeClient()
  const cached = []
  const ok = makeCommandInteraction({ commandName: 'logbots' })
  await logbots.func(ok.interaction, {
    client,
    cacheGuild: async id => { cached.push(id); client.guildSettingsCache[id] = makeSettings() },
    toggleLogBots: async () => true
  })
  assert.deepEqual(cached, ['g1'])
  assert.match(ok.replies[0].embeds[0].description, /enabled/)

  const fail = makeCommandInteraction({ commandName: 'logbots' })
  await logbots.func(fail.interaction, {
    client,
    logger: fakeLogger(),
    toggleLogBots: async () => { throw new Error('pg down') }
  })
  assert.equal(fail.replies[0].embeds[0].title, 'Error')
})

test('/ignorechannel handles list, reset, toggle, and foreign channel guard', async () => {
  const ignore = require('../src/bot/slashcommands/ignorechannel')
  const client = makeClient()
  client.guildSettingsCache.g1 = makeSettings({ ignoredChannels: ['c10'] })

  const list = makeCommandInteraction({ commandName: 'ignorechannel', options: { optional: 'list' } })
  await ignore.func(list.interaction, { client })
  assert.match(list.replies[0].embeds[0].description, /<#c10>/)

  const cleared = []
  const reset = makeCommandInteraction({ commandName: 'ignorechannel', options: { optional: 'reset' } })
  await ignore.func(reset.interaction, { client, clearIgnoredChannels: async id => cleared.push(id) })
  assert.deepEqual(cleared, ['g1'])

  const foreign = makeCommandInteraction({ commandName: 'ignorechannel', options: { 'channel-to-ignore': { id: 'cx', guildId: 'g-other' } } })
  await ignore.func(foreign.interaction, { client })
  assert.equal(foreign.replies[0].embeds[0].title, 'Unsuccessful')

  const toggled = []
  const tog = makeCommandInteraction({ commandName: 'ignorechannel', options: { 'channel-to-ignore': { id: 'c2', guildId: 'g1' } } })
  await ignore.func(tog.interaction, { client, ignoreChannel: async (g, c) => { toggled.push([g, c]); return true } })
  assert.deepEqual(toggled, [['g1', 'c2']])
  assert.match(tog.replies[0].embeds[0].description, /ignoring.*<#c2>/)
})

test('/stoplogging handles everything, empty channel warning, and single channel clear', async () => {
  const stop = require('../src/bot/slashcommands/stoplogging')
  const client = makeClient()
  client.guildSettingsCache.g1 = makeSettings({ event_logs: { messageDelete: 'c1', guildBanAdd: 'c2' } })

  const empty = makeCommandInteraction({ commandName: 'stoplogging', options: { channel: { id: 'c9' } } })
  await stop.func(empty.interaction, { client })
  assert.equal(empty.replies[0].embeds[0].title, 'Warning')

  const cleared = []
  const one = makeCommandInteraction({ commandName: 'stoplogging' })
  await stop.func(one.interaction, { client, clearEventByID: async (g, c) => cleared.push([g, c]) })
  assert.deepEqual(cleared, [['g1', 'c1']])
  assert.match(one.replies[0].embeds[0].fields[0].value, /messageDelete/)

  const allSet = []
  const all = makeCommandInteraction({ commandName: 'stoplogging', options: { other: 'everything' } })
  await stop.func(all.interaction, { client, setAllEventsOneId: async (g, c) => allSet.push([g, c]) })
  assert.deepEqual(allSet, [['g1', '']])
})

test('/serverinfo formats guild info, handles 0 emojis and splits large emoji lists across followUps', async () => {
  const serverinfo = require('../src/bot/slashcommands/serverinfo')
  const client = makeClient()

  // 0 emojis + null premiumSubscriptionCount renders Unavailable, not **null**
  const empty = makeCommandInteraction({ commandName: 'serverinfo' })
  empty.interaction.guild.premiumSubscriptionCount = null
  empty.interaction.guild.fetchOwner = async () => ({ user: makeUser('owner1') })
  await serverinfo.func(empty.interaction, { client })
  assert.equal(empty.replies.length, 1)
  assert.equal(empty.replies[0].embeds[0].fields.at(-1).value, 'None')
  assert.equal(empty.replies[0].embeds[0].fields.find(f => f.name === 'Boost Count').value, '**Unavailable**')
  assert.match(empty.replies[0].embeds[0].fields[2].value, /userowner1/)

  // Many emojis -> triggers followUp
  const emojis = new Map()
  for (let i = 0; i < 120; i++) {
    emojis.set(`e${i}`, { id: `${100000 + i}`, name: `emoji_name_${i}_long`, animated: false, available: true, roles: { cache: new Map() } })
  }
  const big = makeCommandInteraction({ commandName: 'serverinfo' })
  big.interaction.guild.emojis = { cache: emojis }
  big.interaction.guild.fetchOwner = async () => ({ user: makeUser('owner1') })
  await serverinfo.func(big.interaction, { client })
  assert.equal(big.replies.length, 1)
  assert.ok(big.followUps.length >= 1, 'overflow emoji fields sent via followUp')
})

test('/userinfo excludes @everyone, checks notable perms, and rejects non-members cleanly', async () => {
  const userinfo = require('../src/bot/slashcommands/userinfo')
  const roles = new Map([
    ['g1', { id: 'g1', name: '@everyone', position: 0, color: 0 }],
    ['r1', { id: 'r1', name: 'Mod', position: 5, color: 0x00ff00 }],
    ['r2', { id: 'r2', name: 'Helper', position: 2, color: 0x0000ff }]
  ])
  const member = {
    id: 'u1',
    user: makeUser('u1'),
    nickname: 'Alice',
    joinedTimestamp: Date.UTC(2023, 1, 1),
    permissions: new PermissionsBitField([PermissionFlagsBits.KickMembers, PermissionFlagsBits.ManageGuildExpressions]),
    roles: { cache: roles }
  }
  const ok = makeCommandInteraction({ commandName: 'userinfo', member })
  await userinfo.func(ok.interaction)
  const fields = Object.fromEntries(ok.replies[0].embeds[0].fields.map(f => [f.name, f.value]))
  assert.match(fields.Name, /useru1 \(\*\*Alice\*\*\)/)
  assert.equal(fields.Roles, '`Mod`, `Helper`')
  assert.equal(fields['Notable Permissions'], '`kickMembers`, `manageEmojis`')
  assert.equal(ok.replies[0].embeds[0].color, 0x00ff00)

  const missing = makeCommandInteraction({ commandName: 'userinfo', options: { user: makeUser('stranger') } })
  await userinfo.func(missing.interaction)
  assert.equal(missing.replies[0].flags, MessageFlags.Ephemeral)
  assert.match(missing.replies[0].content, /not a member/)
})

test('/archive returns early on invalid amount, paginates >100 messages, and supports paste or attachment', async () => {
  const archive = require('../src/bot/slashcommands/archive')
  const client = makeClient()

  // Invalid amount must return WITHOUT calling deferReply or messages.fetch
  let fetched = 0
  const bad = makeCommandInteraction({
    commandName: 'archive',
    options: { amount: 2 },
    channel: { id: 'c1', messages: { fetch: async () => { fetched++; return new Map() } } }
  })
  await archive.func(bad.interaction, { client, env: {} })
  assert.equal(bad.deferrals.length, 0)
  assert.equal(fetched, 0)
  assert.equal(bad.replies[0].embeds[0].title, 'Unsuccessful')

  // Valid amount = 150 paginates 100 + 50 and attaches archive.txt when PASTE_CREATE_ENDPOINT is unset
  const fetchCalls = []
  const makeMsg = i => ({
    id: String(1000 - i),
    author: makeUser('u1'),
    createdTimestamp: Date.UTC(2026, 0, 1) + (150 - i) * 1000,
    content: `msg-${150 - i}`,
    embeds: [],
    attachments: { first: () => null },
    applicationId: null
  })
  const channel = {
    id: 'c1',
    messages: {
      fetch: async opts => {
        fetchCalls.push(opts)
        const start = fetchCalls.length === 1 ? 0 : 100
        const map = new Map()
        for (let i = start; i < start + opts.limit; i++) {
          const m = makeMsg(i)
          map.set(m.id, m)
        }
        return map
      }
    }
  }
  const att = makeCommandInteraction({ commandName: 'archive', options: { amount: 150 }, channel })
  await archive.func(att.interaction, { client, env: {} })
  assert.deepEqual(fetchCalls, [{ limit: 100 }, { limit: 50, before: '901' }])
  assert.equal(att.deferrals.length, 1)
  assert.equal(att.edits[0].files[0].name, 'archive.txt')
  const lines = att.edits[0].files[0].attachment.toString('utf8').split('\r\n')
  assert.equal(lines.length, 150)
  assert.match(lines[0], /msg-1 /)
  assert.match(lines[149], /msg-150 /)

  // Paste endpoint upload path
  const posted = []
  const fakeHttp = {
    post: url => ({
      set: () => ({
        set: () => ({ send: async body => { posted.push({ url, body }); return { statusCode: 200, body: { key: 'abc123' } } } }),
        send: async body => { posted.push({ url, body }); return { statusCode: 200, body: { key: 'abc123' } } }
      })
    })
  }
  const pasteRun = makeCommandInteraction({
    commandName: 'archive',
    options: { amount: 5 },
    channel: { id: 'c1', messages: { fetch: async () => new Map([['1', makeMsg(0)]]) } }
  })
  await archive.func(pasteRun.interaction, {
    client,
    http: fakeHttp,
    env: { PASTE_CREATE_ENDPOINT: 'https://paste.test/documents', PASTE_CREATE_TOKEN: 'tok', PASTE_BASE_URL: 'https://paste.test' }
  })
  assert.equal(posted.length, 1)
  assert.match(pasteRun.edits[0].embeds[0].description, /https:\/\/paste\.test\/abc123\.txt/)

  // Paste endpoint without PASTE_BASE_URL falls back to attachment instead of emitting a broken relative URL
  const missingBase = makeCommandInteraction({
    commandName: 'archive',
    options: { amount: 5 },
    channel: { id: 'c1', messages: { fetch: async () => new Map([['1', makeMsg(0)]]) } }
  })
  await archive.func(missingBase.interaction, {
    client,
    http: fakeHttp,
    env: { PASTE_CREATE_ENDPOINT: 'https://paste.test/documents', PASTE_BASE_URL: '' }
  })
  assert.equal(posted.length, 1, 'did not upload when PASTE_BASE_URL is missing')
  assert.equal(missingBase.edits[0].files[0].name, 'archive.txt')

  // Skips the command's own deferred "thinking..." message and reports the real archived count
  const thinkingRun = makeCommandInteraction({
    commandName: 'archive',
    options: { amount: 5 },
    channel: {
      id: 'c1',
      messages: {
        fetch: async opts => {
          const all = [
            ['thinking', { id: 'thinking', author: client.user, createdTimestamp: Date.now(), content: '', embeds: [], attachments: { first: () => null }, applicationId: 'bot', interactionMetadata: { id: 'int-99' } }],
            ...Array.from({ length: 5 }, (_, i) => [String(100 - i), makeMsg(i)])
          ]
          return new Map(all.slice(0, opts.limit))
        }
      }
    }
  })
  thinkingRun.interaction.id = 'int-99'
  await archive.func(thinkingRun.interaction, { client, env: {} })
  assert.equal(thinkingRun.edits[0].embeds[0].description, 'Archived 5 messages')
  assert.equal(thinkingRun.edits[0].files[0].attachment.toString('utf8').split('\r\n').length, 5)
})

test('/setup via_presets handles ALL without removing events, loops cleanly, and removes menu on timeout', async () => {
  const setup = require('../src/bot/slashcommands/setup')
  const { ALL_EVENTS } = require('../src/bot/utils/constants')

  // Unit check for ALL preset bug fix
  const res = setup.computePresetChanges(['all'], { channelCreate: 'c1', messageDelete: 'c1' }, 'c1')
  assert.equal(res.eventsToLog.length, ALL_EVENTS.length)
  assert.deepEqual(res.eventsToRemove, [])

  // Individual options includes all 24 events + 'all' = 25 (Discord select limit)
  assert.equal(setup.INDIVIDUAL_OPTIONS.length, 25)
  for (const e of ALL_EVENTS) {
    assert.ok(setup.INDIVIDUAL_OPTIONS.some(o => o.value === e), `missing ${e} in setup INDIVIDUAL_OPTIONS`)
  }

  // Interactive flow: select 'channel', then timeout
  const client = makeClient()
  client.guildSettingsCache.g1 = makeSettings({ event_logs: { channelCreate: '', channelUpdate: '', channelDelete: '' } })
  const saved = []
  let calls = 0
  const { interaction, replies, edits } = makeCommandInteraction({ commandName: 'setup', options: { _subcommand: 'via_presets' } })
  await setup.func(interaction, {
    client,
    setEventsLogId: async (g, c, evs) => {
      saved.push([g, c, evs])
      for (const e of evs) client.guildSettingsCache[g].event_logs[e] = c
    },
    awaitComponent: async () => {
      calls++
      if (calls === 1) return makeComponentInteraction({ customId: 'x', values: ['channel'] }).interaction
      throw new Error('timeout')
    }
  })
  assert.equal(replies.length, 1)
  assert.equal(replies[0].components[0].components[0].type, ComponentType.StringSelect)
  assert.deepEqual(saved, [['g1', 'c1', ['channelCreate', 'channelUpdate', 'channelDelete']]])
  assert.deepEqual(edits.at(-1), { components: [] })
})

test('/setup ALL option is never pre-selected, clearing all presets clears guildEmojisUpdate, and stale cache does not clobber another channel', async () => {
  const setup = require('../src/bot/slashcommands/setup')
  const { ALL_EVENTS } = require('../src/bot/utils/constants')

  // All 24 events active in c1: ALL option must have default:false so unchecking one preset works.
  const allInC1 = Object.fromEntries(ALL_EVENTS.map(e => [e, 'c1']))
  const client = makeClient()
  client.guildSettingsCache.g1 = makeSettings({ event_logs: allInC1 })

  // Clearing all presets (values: []) removes ALL 24 events including guildEmojisUpdate.
  const cleared = setup.computePresetChanges([], allInC1, 'c1')
  assert.equal(cleared.eventsToRemove.length, ALL_EVENTS.length)
  assert.ok(cleared.eventsToRemove.includes('guildEmojisUpdate'))

  // Interactive check: menu opens with all 24 in c1, ALL option is NOT default:true,
  // and while menu is open messageDelete is moved to c2 in guildSettingsCache.
  // Submitting values: [] must NOT include messageDelete in eventsToRemove!
  const saved = []
  let calls = 0
  const { interaction, replies } = makeCommandInteraction({ commandName: 'setup', options: { _subcommand: 'via_presets' } })
  const comp = makeComponentInteraction({ customId: 'x', values: [] })
  comp.interaction.editReply = async payload => { comp.updates.push(payload) }
  await setup.func(interaction, {
    client,
    setEventsLogId: async (g, c, evs) => { saved.push([g, c, evs]) },
    awaitComponent: async () => {
      calls++
      if (calls === 1) {
        // Another admin moves messageDelete to c2 while this menu is open (replacing GuildSettings instance).
        client.guildSettingsCache.g1 = makeSettings({ event_logs: { ...allInC1, messageDelete: 'c2' } })
        return comp.interaction
      }
      throw new Error('timeout')
    }
  })
  const allOption = replies[0].components[0].components[0].options.find(o => o.value === 'all')
  assert.equal(allOption.default, false, 'ALL option must not be pre-selected')
  assert.equal(saved.length, 1)
  assert.equal(saved[0][1], '')
  assert.ok(!saved[0][2].includes('messageDelete'), 'stale snapshot must not clear an event moved to c2')
  assert.ok(saved[0][2].includes('guildEmojisUpdate'), 'clearing all presets removes guildEmojisUpdate too')
  assert.equal(comp.updates.length, 2, 'subsequent refresh and timeout clear use the fresh component interaction token')
})

test('/setup list shows configured channels and notes disabled events', async () => {
  const setup = require('../src/bot/slashcommands/setup')
  const client = makeClient()
  client.guildSettingsCache.g1 = makeSettings({
    event_logs: { messageDelete: 'c1', guildBanAdd: 'c2' },
    disabledEvents: ['guildBanAdd']
  })
  const { interaction, replies } = makeCommandInteraction({ commandName: 'setup', options: { _subcommand: 'list' } })
  await setup.func(interaction, { client })
  const desc = replies[0].embeds[0].description
  assert.match(desc, /messageDelete: <#c1>/)
  assert.match(desc, /guildBanAdd: <#c2> \(c2\) \(disabled\)/)
})

test('/reset confirms before wiping settings and clearing Redis webhooks; cancel & timeout leave settings intact', async () => {
  const reset = require('../src/bot/slashcommands/reset')
  const client = makeClient()
  client.guildSettingsCache.g1 = makeSettings({ event_logs: { messageDelete: 'c1', guildBanAdd: 'c2' } })

  // Confirm path
  const resets = []
  const redisDel = []
  const confirmRun = makeCommandInteraction({ commandName: 'reset' })
  await reset.func(confirmRun.interaction, {
    client,
    redis: { del: async k => redisDel.push(k) },
    resetGuildSettings: async g => resets.push(g),
    awaitComponent: async ids => makeComponentInteraction({ customId: ids[0], userId: 'u1' }).interaction
  })
  assert.deepEqual(resets, ['g1'])
  assert.deepEqual(redisDel.sort(), ['webhook-c1', 'webhook-c2'])
  assert.equal(confirmRun.edits[0].embeds[0].title, 'Settings Reset')
  assert.deepEqual(confirmRun.edits[0].components, [])

  // Cancel path
  const cancelResets = []
  const cancelRun = makeCommandInteraction({ commandName: 'reset' })
  let cancelComp
  await reset.func(cancelRun.interaction, {
    client,
    resetGuildSettings: async g => cancelResets.push(g),
    awaitComponent: async ids => {
      cancelComp = makeComponentInteraction({ customId: ids[1], userId: 'u1' })
      return cancelComp.interaction
    }
  })
  assert.deepEqual(cancelResets, [])
  assert.equal(cancelComp.updates[0].embeds[0].title, 'Reset Cancelled')

  // Timeout path
  const timeoutResets = []
  const timeoutRun = makeCommandInteraction({ commandName: 'reset' })
  await reset.func(timeoutRun.interaction, {
    client,
    resetGuildSettings: async g => timeoutResets.push(g),
    awaitComponent: async () => { throw new Error('timeout') }
  })
  assert.deepEqual(timeoutResets, [])
  assert.equal(timeoutRun.edits[0].embeds[0].title, 'Reset Timed Out')
})

test('/status reports uptime, servers, shards, memory and Node version ephemerally', async () => {
  const status = require('../src/bot/slashcommands/status')
  const client = makeClient()
  client.guilds.cache.set('g1', {})
  client.guilds.cache.set('g2', {})
  const { interaction, replies } = makeCommandInteraction({ commandName: 'status' })
  await status.func(interaction, {
    client,
    uptime: () => 90061,
    memoryUsage: () => ({ rss: 100 * 1024 * 1024, heapUsed: 40 * 1024 * 1024, heapTotal: 60 * 1024 * 1024 })
  })
  assert.equal(replies[0].flags, MessageFlags.Ephemeral)
  const fields = Object.fromEntries(replies[0].embeds[0].fields.map(f => [f.name, f.value]))
  assert.equal(fields.Uptime, '1d 1h 1m 1s')
  assert.equal(fields.Servers, '2')
  assert.match(fields.Shards, /1 \(ping: 42 ms\)/)
  assert.match(fields.Memory, /100\.0 MB/)
})

test('/setcmds defers ephemerally, delegates to registerSlashCommands, and truncates long errors', async () => {
  const setcmds = require('../src/bot/slashcommands/setcmds')
  const client = makeClient()
  const calls = []
  const ok = makeCommandInteraction({ commandName: 'setcmds', options: { scope: 'guild' } })
  await setcmds.func(ok.interaction, {
    client,
    env: { DISABLE_INVITE_COMMANDS: 'true' },
    registerSlashCommands: async opts => {
      assert.equal(ok.deferrals.length, 1, 'defers before REST call')
      calls.push(opts)
      return 14
    }
  })
  assert.equal(calls[0].scope, 'guild')
  assert.equal(calls[0].guildId, 'g1')
  assert.equal(calls[0].disableInviteCommands, true)
  assert.match(ok.edits[0].content, /Guild set 14/)

  const fail = makeCommandInteraction({ commandName: 'setcmds', options: { scope: 'global' } })
  await setcmds.func(fail.interaction, {
    client,
    logger: fakeLogger(),
    registerSlashCommands: async () => { throw new Error('x'.repeat(2500)) }
  })
  assert.equal(fail.deferrals.length, 1)
  assert.equal(fail.replies.length, 0, 'uses editReply, never a second reply()')
  assert.ok(fail.edits[0].content.length <= 2000)

  const bad = makeCommandInteraction({ commandName: 'setcmds', options: { scope: 'other' } })
  await setcmds.func(bad.interaction, { client })
  assert.match(bad.replies[0].content, /Incorrect usage/)
})

test('update.js: setEventsLogId clears disabled_events on enable and resetGuildSettings wipes all guild fields', async () => {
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
      getGuild: async () => ({
        id: 'g1',
        event_logs: { messageDelete: '', guildBanAdd: 'c1' },
        disabled_events: ['messageDelete', 'guildBanAdd']
      })
    }),
    stub('bot/utils/cacheGuild.js', async id => recached.push(id)),
    stub('db/messageBatcher.js', {}),
    stub('db/aes.js', {})
  ]
  const updatePath = require.resolve('../src/db/interfaces/postgres/update')
  delete require.cache[updatePath]
  try {
    const { setEventsLogId, resetGuildSettings } = require(updatePath)
    // Enabling messageDelete removes it from disabled_events while keeping guildBanAdd disabled.
    await setEventsLogId('g1', 'c9', ['messageDelete'])
    assert.match(queries[0].sql, /disabled_events=\$2/)
    assert.equal(queries[0].args[0].messageDelete, 'c9')
    assert.deepEqual(queries[0].args[1], ['guildBanAdd'])
    assert.deepEqual(recached, ['g1'])

    // Disabling (empty channelID) does not touch disabled_events.
    await setEventsLogId('g1', '', ['guildBanAdd'])
    assert.doesNotMatch(queries[1].sql, /disabled_events/)

    // Empty events list is a no-op.
    await setEventsLogId('g1', 'c9', [])
    assert.equal(queries.length, 2)

    // resetGuildSettings wipes all columns and re-caches.
    await resetGuildSettings('g1')
    assert.match(queries[2].sql, /SET event_logs=\$1, ignored_channels=\$2, disabled_events=\$3, log_bots=\$4, custom_settings=\$5/)
    assert.deepEqual(queries[2].args.slice(1), [[], [], false, {}, 'g1'])
    assert.equal(recached.length, 3)
  } finally {
    restores.forEach(r => r())
    delete require.cache[updatePath]
  }
})
