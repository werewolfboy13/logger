const test = require('node:test')
const assert = require('node:assert/strict')
const { Events, AuditLogEvent, ChannelType } = require('discord.js')
const { voiceChange } = require('../src/bot/utils/voiceChange')

process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const load = name => require(`../src/bot/events/${name}.js`)

// Objects shaped like discord.js structures.
const user = (id, extra = {}) => ({ id, username: `name${id}`, tag: `name${id}`, globalName: null, bot: false, displayAvatarURL: () => `https://cdn/${id}.png`, ...extra })
const channel = (id, name, type = ChannelType.GuildVoice) => ({ id, name, type, isThread: () => false })
function guildWith (channels = [channel('v1', 'General'), channel('v2', 'Gaming'), channel('s1', 'Stage', ChannelType.GuildStageVoice)]) {
  return { id: 'g1', channels: { cache: new Map(channels.map(c => [c.id, c])) } }
}
const memberOf = (u, nickname = null) => ({ id: u.id, user: u, nickname, displayAvatarURL: () => `https://cdn/m${u.id}.png` })
// A voice state: flags default to a member in no channel, nothing muted. member: the cached member.
function state (guild, member, fields = {}) {
  return {
    guild,
    id: 'u1',
    channelId: null,
    serverMute: false,
    serverDeaf: false,
    selfMute: false,
    selfDeaf: false,
    selfVideo: false,
    streaming: false,
    suppress: false,
    requestToSpeakTimestamp: null,
    ...fields,
    get member () { return member }
  }
}
function settingsWith (ignored = []) {
  return { isChannelIgnored: id => ignored.includes(id) }
}
const clientWith = settings => ({ user: { id: 'bot' }, guildSettingsCache: { g1: settings } })
function recorder () {
  const sent = []
  const send = async pkg => { sent.push(pkg) }
  send.sent = sent
  return send
}
// findEntry stub: returns entries in turn, records the options.
function entries (...list) {
  const calls = []
  const find = async (guild, opts) => { calls.push(opts); return list.shift() ?? null }
  find.calls = calls
  return find
}
// findEntry stub over an audit log holding these entries: the first one the caller's filter accepts.
function matching (...list) {
  const calls = []
  const find = async (guild, opts) => { calls.push(opts); return list.find(e => !opts.matches || opts.matches(e)) ?? null }
  find.calls = calls
  return find
}
const fieldsOf = pkg => Object.fromEntries(pkg.embeds[0].fields.map(f => [f.name, f.value]))
const muteEntry = (key = 'mute', value = true, executor = user('mod')) => ({ executor, executorId: executor?.id ?? 'mod', changes: [{ key, old: !value, new: value }] })

const VOICE_FILES = ['voiceChannelJoin', 'voiceChannelLeave', 'voiceChannelSwitch', 'voiceStateUpdate']
// All four voice handlers, as the registrar runs them for one voiceStateUpdate, with one sender.
function allVoice ({ ignored = [], findEntry = matching(muteEntry('mute', true), muteEntry('mute', false), muteEntry('deaf', true), muteEntry('deaf', false)) } = {}) {
  const send = recorder()
  const client = clientWith(settingsWith(ignored))
  const handlers = VOICE_FILES.map(f => load(f).createHandler({ client, send, findEntry, now: () => 9000 }))
  const run = async (oldState, newState) => { await Promise.all(handlers.map(h => h(oldState, newState))) }
  return { run, send, findEntry }
}

test('the voice and emoji files listen to the right discord.js events with their eris-era settings', () => {
  const expect = {
    voiceChannelJoin: [Events.VoiceStateUpdate, 'voiceChannelJoin'],
    voiceChannelLeave: [Events.VoiceStateUpdate, 'voiceChannelLeave'],
    voiceChannelSwitch: [Events.VoiceStateUpdate, 'voiceChannelSwitch'],
    voiceStateUpdate: [Events.VoiceStateUpdate, 'voiceStateUpdate'],
    emojiCreate: [Events.GuildEmojiCreate, 'guildEmojisUpdate'],
    emojiDelete: [Events.GuildEmojiDelete, 'guildEmojisUpdate'],
    emojiUpdate: [Events.GuildEmojiUpdate, 'guildEmojisUpdate']
  }
  const guild = guildWith()
  const s = state(guild, null)
  const emoji = { id: 'e1', guild }
  for (const [file, [on, settingsName]] of Object.entries(expect)) {
    const mod = load(file)
    assert.ok(on, file)
    assert.equal(mod.on, on, file)
    assert.equal(mod.settingsName, settingsName, file)
    const args = file.startsWith('voice') ? [s, s] : file === 'emojiUpdate' ? [emoji, emoji] : [emoji]
    assert.equal(mod.guildId(...args), 'g1', file)
  }
})

// Each row: the change, the old and new state fields, and which setting logs it (or none). A list:
// one update that eris split into two events, each logged by its own file.
const TRANSITIONS = [
  ['join', {}, { channelId: 'v1' }, 'voiceChannelJoin'],
  ['join a stage', {}, { channelId: 's1' }, 'voiceChannelJoin'],
  ['leave', { channelId: 'v1' }, {}, 'voiceChannelLeave'],
  ['switch', { channelId: 'v1' }, { channelId: 'v2' }, 'voiceChannelSwitch'],
  ['server mute', { channelId: 'v1' }, { channelId: 'v1', serverMute: true }, 'voiceStateUpdate'],
  ['server unmute', { channelId: 'v1', serverMute: true }, { channelId: 'v1' }, 'voiceStateUpdate'],
  ['server deafen', { channelId: 'v1' }, { channelId: 'v1', serverDeaf: true }, 'voiceStateUpdate'],
  ['server undeafen', { channelId: 'v1', serverDeaf: true }, { channelId: 'v1' }, 'voiceStateUpdate'],
  ['self mute', { channelId: 'v1' }, { channelId: 'v1', selfMute: true }, null],
  ['self deafen', { channelId: 'v1' }, { channelId: 'v1', selfDeaf: true, selfMute: true }, null],
  ['stream', { channelId: 'v1' }, { channelId: 'v1', streaming: true }, null],
  ['video', { channelId: 'v1' }, { channelId: 'v1', selfVideo: true }, null],
  ['suppress', { channelId: 's1', suppress: true }, { channelId: 's1', suppress: false }, null],
  ['request to speak', { channelId: 's1' }, { channelId: 's1', requestToSpeakTimestamp: 5 }, null],
  // moved and muted in one event (an API call can do both): eris emitted the move and the mute
  ['switch and server mute at once', { channelId: 'v1' }, { channelId: 'v2', serverMute: true }, ['voiceChannelSwitch', 'voiceStateUpdate']],
  ['switch and server undeafen at once', { channelId: 'v1', serverDeaf: true }, { channelId: 'v2' }, ['voiceChannelSwitch', 'voiceStateUpdate']],
  ['switch while self muting', { channelId: 'v1' }, { channelId: 'v2', selfMute: true }, 'voiceChannelSwitch'],
  // back in voice (the state of the last session is cached) and server muted in the same update
  ['rejoin and server mute at once', {}, { channelId: 'v1', serverMute: true }, ['voiceChannelJoin', 'voiceStateUpdate']],
  ['rejoin still server muted', { serverMute: true }, { channelId: 'v1', serverMute: true }, 'voiceChannelJoin'],
  // upstream's voiceStateUpdate logged only a member in a channel
  ['leave and server mute at once', { channelId: 'v1' }, { serverMute: true }, 'voiceChannelLeave'],
  ['nothing changed', { channelId: 'v1' }, { channelId: 'v1' }, null],
  // discord.js's old state for a member it has not seen in voice has null flags: a join, not a mute
  ['first-seen join, already server muted', { serverMute: null, serverDeaf: null }, { channelId: 'v1', serverMute: true, serverDeaf: true }, 'voiceChannelJoin'],
  ['first-seen join, not muted', { serverMute: null, serverDeaf: null }, { channelId: 'v1' }, 'voiceChannelJoin'],
  // flags discord.js does not know yet are not a change
  ['same channel, flags unknown before', { channelId: 'v1', serverMute: null, serverDeaf: null }, { channelId: 'v1', serverMute: true, serverDeaf: false }, null],
  // a mute while not in a channel (a rejoin later shows it) is not logged
  ['mute while out of voice', {}, { serverMute: true }, null],
  // like eris, only cached channels count
  ['move out of a deleted channel', { channelId: 'gone' }, { channelId: 'v1' }, 'voiceChannelJoin'],
  ['leave a deleted channel', { channelId: 'gone' }, {}, null],
  ['mute in a deleted channel', { channelId: 'gone' }, { channelId: 'gone', serverMute: true }, null]
]

const loggedBy = expected => [].concat(expected ?? [])

for (const [name, before, after, expected] of TRANSITIONS) {
  test(`voice: ${name} is logged ${expected ? `by ${loggedBy(expected).join(' and ')} only` : 'by no file'}`, async () => {
    const guild = guildWith()
    const member = memberOf(user('u1'))
    const { run, send, findEntry } = allVoice()
    await run(state(guild, member, before), state(guild, member, after))
    // the order the handlers finished in does not matter
    assert.deepEqual(send.sent.map(p => p.eventName).sort(), loggedBy(expected).sort())
    // the audit log is read only for a server mute or deafen
    assert.equal(findEntry.calls.length > 0, loggedBy(expected).includes('voiceStateUpdate'))
  })
}

test('voice: the classifier names every row as the table expects', () => {
  const guild = guildWith()
  const member = memberOf(user('u1'))
  const kinds = { voiceChannelJoin: 'join', voiceChannelLeave: 'leave', voiceChannelSwitch: 'switch', voiceStateUpdate: 'state' }
  for (const [name, before, after, expected] of TRANSITIONS) {
    const change = voiceChange(state(guild, member, before), state(guild, member, after))
    assert.equal(change?.kind ?? null, expected ? kinds[loggedBy(expected)[0]] : null, name)
    // a server mute or deafen is carried by any kind but a leave
    const flagged = change ? change.mute !== null || change.deaf !== null : false
    assert.equal(flagged, loggedBy(expected).includes('voiceStateUpdate'), name)
  }
})

test('voice: a move and a server mute in one update log the move and the mute, as eris did', async () => {
  const guild = guildWith()
  const member = memberOf(user('u1'))
  const { run, send } = allVoice()
  await run(state(guild, member, { channelId: 'v1', serverDeaf: true }), state(guild, member, { channelId: 'v2', serverMute: true }))
  const byName = Object.fromEntries(send.sent.map(p => [p.eventName, p]))
  assert.equal(byName.voiceChannelSwitch.embeds[0].description, '**nameu1** moved from <#v1> (General) to <#v2> (Gaming).')
  // the mute is logged in the channel moved to
  assert.deepEqual(fieldsOf(byName.voiceStateUpdate), {
    Action: 'now mute, undeaf',
    'Voice Channel': '<#v2> (Gaming)',
    ID: '```ini\nUser = u1\nChannel = v2\nPerpetrator = mod```'
  })
})

test('voice: a move with a server mute the audit log does not show logs only the move, as upstream did', async () => {
  const guild = guildWith()
  const member = memberOf(user('u1'))
  const { run, send, findEntry } = allVoice({ findEntry: matching({ executor: user('mod'), changes: [{ key: 'nick', old: 'a', new: 'b' }] }) })
  await run(state(guild, member, { channelId: 'v1' }), state(guild, member, { channelId: 'v2', serverMute: true }))
  assert.deepEqual(send.sent.map(p => p.eventName), ['voiceChannelSwitch'])
  assert.equal(findEntry.calls.length, 1)
})

test('voice: nothing is logged for a member that is not cached', async () => {
  const guild = guildWith()
  const { run, send } = allVoice()
  await run(state(guild, null), state(guild, null, { channelId: 'v1' }))
  await run(state(guild, null, { channelId: 'v1' }), state(guild, null))
  assert.equal(send.sent.length, 0)
})

test('a voice join embed, as upstream wrote it', async () => {
  const send = recorder()
  const guild = guildWith()
  const member = memberOf(user('u1'), 'Nick')
  await load('voiceChannelJoin').createHandler({ client: clientWith(settingsWith()), send })(state(guild, member), state(guild, member, { channelId: 'v1' }))
  const embed = send.sent[0].embeds[0]
  assert.equal(send.sent[0].guildID, 'g1')
  assert.deepEqual(embed.author, { name: 'nameu1 (Nick)', icon_url: 'https://cdn/mu1.png' })
  assert.equal(embed.description, '**nameu1 (Nick)** joined voice channel: General.')
  assert.deepEqual(embed.fields, [
    { name: 'Channel', value: '<#v1> (General)' },
    { name: 'ID', value: '```ini\nUser = u1\nChannel = v1```' }
  ])
  assert.equal(embed.color, 3553599)
})

test('a stage join and a stage leave say stage', async () => {
  const send = recorder()
  const guild = guildWith()
  const member = memberOf(user('u1'))
  const client = clientWith(settingsWith())
  await load('voiceChannelJoin').createHandler({ client, send })(state(guild, member), state(guild, member, { channelId: 's1' }))
  await load('voiceChannelLeave').createHandler({ client, send })(state(guild, member, { channelId: 's1' }), state(guild, member))
  assert.equal(send.sent[0].embeds[0].description, '**nameu1** joined stage channel: Stage.')
  assert.equal(send.sent[1].embeds[0].description, '**nameu1** left stage channel: Stage.')
})

test('a voice leave embed, as upstream wrote it', async () => {
  const send = recorder()
  const guild = guildWith()
  const member = memberOf(user('u1'))
  await load('voiceChannelLeave').createHandler({ client: clientWith(settingsWith()), send })(state(guild, member, { channelId: 'v2' }), state(guild, member))
  const pkg = send.sent[0]
  assert.equal(pkg.eventName, 'voiceChannelLeave')
  assert.equal(pkg.embeds[0].description, '**nameu1** left voice channel: Gaming.')
  assert.deepEqual(fieldsOf(pkg), { Channel: '<#v2> (Gaming)', ID: '```ini\nUser = u1\nChannel = v2```' })
})

test('a voice switch embed, as upstream wrote it', async () => {
  const send = recorder()
  const guild = guildWith()
  const member = memberOf(user('u1'))
  await load('voiceChannelSwitch').createHandler({ client: clientWith(settingsWith()), send })(state(guild, member, { channelId: 'v1' }), state(guild, member, { channelId: 'v2' }))
  const pkg = send.sent[0]
  assert.equal(pkg.embeds[0].description, '**nameu1** moved from <#v1> (General) to <#v2> (Gaming).')
  assert.deepEqual(pkg.embeds[0].fields, [
    { name: 'Current channel they are in', value: '<#v2> (Gaming)' },
    { name: 'Previously occupied channel', value: '<#v1> (General)' },
    { name: 'ID', value: '```ini\nUser = u1\nNew = v2\nOld = v1```' }
  ])
})

test('voice: ignored channels, checked as upstream did', async () => {
  const guild = guildWith()
  const member = memberOf(user('u1'))
  const cases = [
    // [old, new, logged]
    [{}, { channelId: 'v1' }, []], // join an ignored channel
    [{ channelId: 'v1' }, {}, []], // leave an ignored channel
    [{ channelId: 'v2' }, { channelId: 'v1' }, []], // move into an ignored channel
    [{ channelId: 'v1' }, { channelId: 'v2' }, ['voiceChannelSwitch']], // move out of one: upstream checked only the new channel
    [{ channelId: 'v1' }, { channelId: 'v1', serverMute: true }, []], // muted in an ignored channel
    [{ channelId: 'v2' }, { channelId: 'v1', serverMute: true }, []] // moved into an ignored channel and muted at once
  ]
  for (const [before, after, logged] of cases) {
    const { run, send, findEntry } = allVoice({ ignored: ['v1'] })
    await run(state(guild, member, before), state(guild, member, after))
    assert.deepEqual(send.sent.map(p => p.eventName), logged, JSON.stringify([before, after]))
    assert.equal(findEntry.calls.length, 0, 'no audit fetch for an ignored channel')
  }
})

test('a server mute is logged with who did it, from a narrow audit lookup', async () => {
  const send = recorder()
  const find = entries(muteEntry('mute', true))
  const guild = guildWith()
  const member = memberOf(user('u1'))
  await load('voiceStateUpdate').createHandler({ client: clientWith(settingsWith()), send, findEntry: find, now: () => 9000 })(
    state(guild, member, { channelId: 'v1' }), state(guild, member, { channelId: 'v1', serverMute: true }))
  const pkg = send.sent[0]
  assert.equal(pkg.eventName, 'voiceStateUpdate')
  assert.equal(pkg.embeds[0].description, '**nameu1** had their voice state updated.')
  assert.deepEqual(pkg.embeds[0].fields, [
    { name: 'Action', value: 'now mute' },
    { name: 'Voice Channel', value: '<#v1> (General)' },
    { name: 'ID', value: '```ini\nUser = u1\nChannel = v1\nPerpetrator = mod```' }
  ])
  assert.deepEqual(pkg.embeds[0].footer, { text: 'namemod', icon_url: 'https://cdn/mod.png' })
  const { matches, ...opts } = find.calls[0]
  assert.deepEqual(opts, { type: AuditLogEvent.MemberUpdate, targetId: 'u1', maxAgeMs: 3000, since: 9000 })
  assert.equal(matches(muteEntry('mute', true)), true)
  assert.equal(matches(muteEntry('mute', false)), false, 'an unmute is not this mute')
  assert.equal(matches(muteEntry('deaf', true)), false, 'a deafen is not this mute')
  assert.equal(matches({ changes: [{ key: 'nick', old: 'a', new: 'b' }] }), false, 'a nickname change is not a mute')
  assert.equal(matches({ changes: [{ key: 'communication_disabled_until', new: '2030' }] }), false, 'a timeout is not a mute')
  // Discord may leave out a value: the other one, or the key alone, still says it was a mute change
  assert.equal(matches({ changes: [{ key: 'mute', new: false }] }), false, 'new value only, of an unmute')
  assert.equal(matches({ changes: [{ key: 'mute', old: false }] }), true, 'old value only')
  assert.equal(matches({ changes: [{ key: 'mute', old: true }] }), false, 'old value only, of an unmute')
  assert.equal(matches({ changes: [{ key: 'mute' }] }), true, 'no values')
})

test('unmute, deafen and undeafen read as upstream wrote them', async () => {
  const guild = guildWith()
  const member = memberOf(user('u1'))
  const rows = [
    [{ serverMute: true }, {}, muteEntry('mute', false), 'unmute'],
    [{}, { serverDeaf: true }, muteEntry('deaf', true), 'now deaf'],
    [{ serverDeaf: true }, {}, muteEntry('deaf', false), 'undeaf'],
    // Discord left out the new value: the old one says it was an unmute, not the mute moments before
    [{ serverMute: true }, {}, [{ executor: user('other'), changes: [{ key: 'mute', old: false }] }, { executor: user('mod'), changes: [{ key: 'mute', old: true }] }], 'unmute'],
    [{}, { serverMute: true, serverDeaf: true }, { executor: user('mod'), changes: [{ key: 'mute', new: true }, { key: 'deaf', new: true }] }, 'now mute, now deaf']
  ]
  for (const [before, after, found, action] of rows) {
    const send = recorder()
    // an audit log holding these entries, newest first, filtered by the handler's own matching
    await load('voiceStateUpdate').createHandler({ client: clientWith(settingsWith()), send, findEntry: matching(...[].concat(found)) })(
      state(guild, member, { channelId: 'v1', ...before }), state(guild, member, { channelId: 'v1', ...after }))
    assert.equal(fieldsOf(send.sent[0]).Action, action)
    assert.equal(send.sent[0].embeds[0].footer.text, 'namemod', action)
  }
})

test('a server mute without an audit entry is not logged, as upstream did', async () => {
  const send = recorder()
  const guild = guildWith()
  const member = memberOf(user('u1'))
  await load('voiceStateUpdate').createHandler({ client: clientWith(settingsWith()), send, findEntry: entries(null) })(
    state(guild, member, { channelId: 'v1' }), state(guild, member, { channelId: 'v1', serverMute: true }))
  assert.equal(send.sent.length, 0)
})

test('a server mute entry without the executor cached still names the perpetrator by id, and closes the code block', async () => {
  const send = recorder()
  const guild = guildWith()
  const member = memberOf(user('u1'))
  const entry = { executor: null, executorId: 'mod', changes: [{ key: 'mute', new: true }] }
  await load('voiceStateUpdate').createHandler({ client: clientWith(settingsWith()), send, findEntry: entries(entry) })(
    state(guild, member, { channelId: 'v1' }), state(guild, member, { channelId: 'v1', serverMute: true }))
  assert.equal(fieldsOf(send.sent[0]).ID, '```ini\nUser = u1\nChannel = v1\nPerpetrator = mod```')
  assert.equal(send.sent[0].embeds[0].footer, undefined)
})

test('a server mute logs the state at the event, though the cached state changed during the audit fetch', async () => {
  const send = recorder()
  const guild = guildWith()
  const member = memberOf(user('u1'), 'OldNick')
  const newState = state(guild, member, { channelId: 'v1', serverMute: true })
  const find = async () => {
    // the member is moved, unmuted, renamed, and the channel renamed while the fetch runs
    newState.channelId = 'v2'
    newState.serverMute = false
    member.nickname = 'NewNick'
    guild.channels.cache.get('v1').name = 'Renamed'
    return muteEntry('mute', true)
  }
  await load('voiceStateUpdate').createHandler({ client: clientWith(settingsWith()), send, findEntry: find })(state(guild, member, { channelId: 'v1' }), newState)
  assert.equal(fieldsOf(send.sent[0]).Action, 'now mute')
  assert.equal(fieldsOf(send.sent[0])['Voice Channel'], '<#v1> (General)')
  assert.equal(send.sent[0].embeds[0].author.name, 'nameu1 (OldNick)')
  assert.equal(send.sent[0].embeds[0].description, '**nameu1 (OldNick)** had their voice state updated.')
})

test('a server mute works when called directly with snapshot = null', async () => {
  const send = recorder()
  const guild = guildWith()
  const member = memberOf(user('u1'))
  await load('voiceStateUpdate').createHandler({ client: clientWith(settingsWith()), send, findEntry: entries(muteEntry('mute', true)) })(
    state(guild, member, { channelId: 'v1' }),
    state(guild, member, { channelId: 'v1', serverMute: true }),
    null
  )
  assert.equal(send.sent.length, 1)
  assert.equal(fieldsOf(send.sent[0]).Action, 'now mute')
})

// emojis

const emojiOf = (guild, extra = {}) => ({ id: 'e1', name: 'blob', managed: false, animated: false, guild, ...extra })
const emojiEntry = (executor = user('mod'), changes = []) => ({ executor, changes })
// The emoji handler's dependencies, recording waits and lookups in order.
function emojiDeps (...found) {
  const steps = []
  const send = recorder()
  const findEntry = async (guild, opts) => { steps.push(['look', opts]); return found.shift() ?? null }
  const wait = async ms => { steps.push(['wait', ms]) }
  return { steps, send, deps: { send, findEntry, wait, now: () => 9000 } }
}

test('an added emoji waits, finds who added it, and is logged as upstream wrote it', async () => {
  const { steps, send, deps } = emojiDeps(emojiEntry())
  await load('emojiCreate').createHandler(deps)(emojiOf(guildWith(), { animated: true }))
  assert.deepEqual(steps.map(s => s[0]), ['wait', 'look'])
  assert.equal(steps[0][1], 1000)
  assert.deepEqual(steps[1][1], { type: AuditLogEvent.EmojiCreate, targetId: 'e1', maxAgeMs: 3000, since: 9000 })
  const pkg = send.sent[0]
  assert.equal(pkg.guildID, 'g1')
  assert.equal(pkg.eventName, 'guildEmojisUpdate')
  assert.deepEqual(pkg.embeds[0], {
    author: { name: 'namemod', icon_url: 'https://cdn/mod.png' },
    description: 'Guild emojis were updated.',
    fields: [
      { name: 'Added emoji', value: 'Name = blob\nManaged = No\nAnimated = Yes\n<a:blob:e1>' },
      { name: 'ID', value: '```ini\nUser = mod\nEmoji = e1```' }
    ],
    thumbnail: { url: 'https://cdn.discordapp.com/emojis/e1.png?v=1' },
    color: 3553599
  })
})

test('an emoji change without an audit entry, or without its user, is not logged, as upstream did', async () => {
  for (const found of [null, emojiEntry(null)]) {
    const { send, deps } = emojiDeps(found)
    await load('emojiCreate').createHandler(deps)(emojiOf(guildWith(), { managed: true }))
    assert.equal(send.sent.length, 0)
  }
})

test('a removed emoji is logged without a thumbnail', async () => {
  const { steps, send, deps } = emojiDeps(emojiEntry())
  await load('emojiDelete').createHandler(deps)(emojiOf(guildWith(), { managed: true }))
  assert.equal(steps[1][1].type, AuditLogEvent.EmojiDelete)
  const embed = send.sent[0].embeds[0]
  assert.deepEqual(embed.fields[0], { name: 'Removed emoji', value: 'Name = blob\nManaged = Yes\nAnimated = No' })
  assert.equal(embed.thumbnail, undefined)
})

test('a renamed emoji is logged with its old name, from this rename\'s entry', async () => {
  const { steps, send, deps } = emojiDeps(emojiEntry())
  const guild = guildWith()
  await load('emojiUpdate').createHandler(deps)(emojiOf(guild, { name: 'old' }), emojiOf(guild, { name: 'new' }))
  const { matches, ...opts } = steps[1][1]
  assert.deepEqual(opts, { type: AuditLogEvent.EmojiUpdate, targetId: 'e1', maxAgeMs: 3000, since: 9000 })
  assert.equal(matches(emojiEntry(user('mod'), [{ key: 'name', old: 'old', new: 'new' }])), true)
  assert.equal(matches(emojiEntry(user('mod'), [{ key: 'name', old: 'older', new: 'old' }])), false, 'an earlier rename')
  assert.equal(matches(emojiEntry(user('mod'), [{ key: 'roles', new: [] }])), false, 'a roles change')
  const embed = send.sent[0].embeds[0]
  assert.deepEqual(embed.fields[0], { name: 'Updated emoji', value: 'Name = new\nManaged = No\nAnimated = No\nName was = old' })
  assert.deepEqual(embed.thumbnail, { url: 'https://cdn.discordapp.com/emojis/e1.png?v=1' })
})

test('an emoji update that is not a rename (its roles changed) is not logged and reads no audit log', async () => {
  const { steps, send, deps } = emojiDeps(emojiEntry())
  const guild = guildWith()
  await load('emojiUpdate').createHandler(deps)(emojiOf(guild, { roles: [] }), emojiOf(guild, { roles: ['r1'] }))
  assert.deepEqual(steps, [])
  assert.equal(send.sent.length, 0)
})
