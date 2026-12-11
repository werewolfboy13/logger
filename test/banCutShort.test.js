// guildBanAdd when shutdown cuts the retry wait short: the second look stays tight, so an older ban
// of the same user is not credited for this one.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { Client, ClientUser, PermissionFlagsBits: P, GuildAuditLogs, AuditLogEvent, SnowflakeUtil } = require('discord.js')
const { findAuditEntry } = require('../src/bot/utils/auditLog')
const { createHandler } = require('../src/bot/events/guildBanAdd')
const T0 = 1_800_000_000_000
const rawUser = (id, extra = {}) => ({ id, username: `name${id}`, discriminator: '0', global_name: null, avatar: null, ...extra })
function world () {
  const client = new Client({ intents: [] })
  client.user = new ClientUser(client, rawUser('300', { bot: true }))
  const guild = client.guilds._add({ id: '100', name: 'G', owner_id: '700', features: [], member_count: 2, emojis: [], channels: [], roles: [{ id: '100', name: '@everyone', permissions: String(P.ViewAuditLog), position: 0, color: 0, hoist: false, managed: false, mentionable: false }], members: [{ user: rawUser('300', { bot: true }), roles: [], joined_at: new Date(0).toISOString() }] })
  return { client, guild }
}
const page = (guild, entries) => new GuildAuditLogs(guild, { audit_log_entries: entries.map(e => ({ id: String(SnowflakeUtil.generate({ timestamp: e.at })), user_id: e.user, action_type: AuditLogEvent.MemberBanAdd, target_id: '202', changes: [], reason: e.reason })), users: [rawUser('401'), rawUser('402')], integrations: [], webhooks: [], guild_scheduled_events: [], application_commands: [], auto_moderation_rules: [], threads: [] })
for (const [label, cut, entries, want] of [
  ['cut short: an older ban of the same user (a softban 10 s before) is not credited', true, [{ at: T0 - 10000, user: '402', reason: 'softban' }], /Perpetrator = Unknown/],
  ['cut short: this ban\'s own entry, written after the event, is still credited', true, [{ at: T0 + 200, user: '401', reason: 'raid' }, { at: T0 - 10000, user: '402', reason: 'softban' }], /Perpetrator = 401/],
  ['full wait: the 15 s window still takes a late entry (by then the newest)', false, [{ at: T0 - 9000, user: '401', reason: 'raid' }], /Perpetrator = 401/]
]) {
  test(label, async () => {
    const { client, guild } = world()
    let looks = 0
    guild.fetchAuditLogs = async () => page(guild, looks++ === 0 ? [] : entries)
    const sent = []
    await createHandler({ send: async p => { sent.push(p) }, findEntry: findAuditEntry, wait: async () => cut, now: () => T0, logger: { warn () {} } })({ guild, user: client.users._add(rawUser('202')), reason: null })
    assert.match(sent[0].embeds[0].fields.find(f => f.name === 'ID').value, want)
  })
}

// The same through the bot's real wiring: handle() with the shared delayed work, cut short by finish().
test('real wiring: finish() cuts the wait short, and an older ban of the same user is not credited', async () => {
  const src = relative => require.resolve(path.join(__dirname, '..', 'src', relative))
  const files = ['bot/modules/webhooksender.js', 'bot/modules/delayedWork.js', 'bot/events/guildBanAdd.js']
  const savedLogger = global.logger
  try {
    const sent = []
    for (const file of files) delete require.cache[src(file)]
    const sender = src(files[0])
    require.cache[sender] = { id: sender, filename: sender, loaded: true, exports: async p => { sent.push(p) } }
    global.logger = { warn () {}, info () {}, error () {}, debug () {} }
    const delayed = require(src('bot/modules/delayedWork.js')).botDelayedWork()
    const { client, guild } = world()
    let looks = 0
    guild.fetchAuditLogs = async () => page(guild, looks++ === 0 ? [] : [{ at: Date.now() - 10000, user: '402', reason: 'softban' }])
    const banning = require(src('bot/events/guildBanAdd.js')).handle({ guild, user: client.users._add(rawUser('202')), reason: null })
    for (let i = 0; delayed.sleeping() === 0; i++) {
      assert.ok(i < 100, 'handle() never waited with the shared delayed work')
      await new Promise(resolve => setImmediate(resolve))
    }
    await delayed.finish()
    await banning
    assert.equal(looks, 2)
    assert.match(sent[0].embeds[0].fields.find(f => f.name === 'ID').value, /Perpetrator = Unknown/)
  } finally {
    for (const file of files) delete require.cache[src(file)]
    global.logger = savedLogger
  }
})
