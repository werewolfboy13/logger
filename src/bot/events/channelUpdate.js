const { Events, AuditLogEvent, ChannelType, OverwriteType, PermissionFlagsBits, VideoQualityMode } = require('discord.js')
const escape = require('markdown-escape')
const { findAuditEntry, changesFit, fitsSetting, fitsBits, bitsOf } = require('../utils/auditLog')
const { getAuthorField, idField, fitFields, embedSize } = require('../utils/embeds')
const { colorOf, canUseExternalEmojis } = require('../utils/changeLogs')
const { FLAG_NAMES } = require('../utils/permissions')
const { formatUser } = require('../utils/formatUser')
const { isIgnoredChannel } = require('../utils/logSettings')
const { truncate } = require('../utils/messageText')

const CHANNEL_TYPE_MAP = {
  [ChannelType.GuildText]: 'Text channel',
  [ChannelType.GuildVoice]: 'Voice channel',
  [ChannelType.GuildCategory]: 'Category channel',
  [ChannelType.GuildAnnouncement]: 'Announcement channel',
  [ChannelType.GuildStageVoice]: 'Stage channel',
  [ChannelType.GuildForum]: 'Forum channel',
  [ChannelType.GuildMedia]: 'Media channel'
}
const UNKNOWN_AUTHOR = { name: 'Unknown User', icon_url: 'https://logger.bot/staticfiles/red-x.png' }
const COLOR = 0x03d3fc

// An entry for the channel this recent (from the event) may be this change, as for the role and server
// updates (3 s). Upstream took the newest entry of the type it guessed, however old; here an entry must
// also be for what changed (see matches below). A longer window would let an older entry for the same
// change stand in for this one when this one's entry is late: A turns NSFW on, C off, B on again, and
// A's entry still fits B's change.
const MAX_AGE_MS = 3000
// When the first look finds no entry, the bot looks once more after this long. Shutdown cuts the
// wait short (see modules/delayedWork) and waits for the handler to finish (with no entry by then, it
// is logged as "Unknown, no audit log entry"). The wait also gives an exact entry time to come before
// a stale-copy one is taken, and a role delete time to arrive (see roleGone), so after a wait cut short
// no stale-copy entry is taken, and a removed role overwrite is logged only with its own entry.
const RETRY_MS = 3000

// The settings compared, in the order shown: [property, field name, audit-log change key, how a value
// is shown]. The field names are upstream's (its audit-log keys in title case), and so are the texts.
// Changes to anything else (the category, permission sync, forum tags, archive duration, flags) are not
// logged; upstream showed them only as "<unknown>", when it logged them at all.
const PROPS = [
  ['name', 'Name', 'name', v => escape(v ?? '', ['angle brackets'])],
  ['type', 'Type', 'type', v => CHANNEL_TYPE_MAP[v] ?? 'Unsupported channel type'],
  ['nsfw', 'Nsfw', 'nsfw', v => v ? 'enabled' : 'disabled'],
  ['rateLimitPerUser', 'Rate Limit Per User', 'rate_limit_per_user', v => `${v ?? 0} second(s)`],
  ['bitrate', 'Bitrate', 'bitrate', v => `${(v ?? 0) / 1000}kbps`],
  ['userLimit', 'User Limit', 'user_limit', v => v || 'unrestricted'],
  ['rtcRegion', 'Rtc Region', 'rtc_region', v => v || 'Automatic'],
  // Upstream showed every mode but 1 as 720p, so also the unset (automatic) one. Not held when unchanged
  // (see createHandler): Discord leaves the mode out at its default (automatic), and discord.js then keeps
  // the last one it saw, so after a reset to automatic the bot's copy can still say 720p.
  ['videoQualityMode', 'Video Quality Mode', 'video_quality_mode', v => v === VideoQualityMode.Full ? '720p' : 'Automatic']
]
// A setting's value when Discord sends a change of it with no value (its default), where the text it is
// shown as does not already read a missing value (as slow mode and NSFW do, as their default; bitrate
// reads it as 0kbps, not its default, which does no harm: a voice channel always has a bitrate).
const MISSING = { type: ChannelType.GuildText }

// A server channel changed: its settings, or its permission overwrites (one created, removed or
// changed), with who did it from the audit log. Not logged, as upstream: ignored channels, changes made
// by bots when the server does not log bots, and an update with nothing shown (a reorder).
//
// Differences from upstream:
// - Upstream logged nothing for an update that moved the channel, even when it changed more ("flawed
//   logic", its comment says); here the position is not compared and the rest is logged.
// - Upstream guessed one audit-log type from the overwrite counts and showed one kind of change; this
//   compares the channel before and after, shows every change, and looks up each type of change seen.
// - Upstream logged nothing without an audit-log entry, but it took any entry for the channel however
//   old, so it nearly always had one. This logs without one, with upstream's
//   "Unknown, no audit log entry".
// - A created member overwrite is logged; upstream dropped it. Member overwrites are named by the
//   member's name, not a mention, which Discord does not show in a field name.
// - A change of only a long topic (both topics together over 1,000 characters) is logged, with the
//   topics in the description; upstream dropped it.
// - A removed overwrite for a role that was deleted is not logged: deleting a role makes Discord update
//   every channel that had an overwrite for it, which would otherwise log one removal per channel.
//
// newChannel is discord.js's cached channel, which it changes in place when the next update arrives,
// so what is compared is copied first, before any wait.
function createHandler ({ client, send, findEntry = findAuditEntry, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, logger }) {
  return async (oldChannel, newChannel, snapshot) => {
    const state = snapshot?.state ?? stateOf(newChannel)
    const was = snapshot?.was ?? stateOf(oldChannel)
    const since = snapshot?.since ?? now()
    const { guild } = newChannel
    if (!guild) return
    const settings = client.guildSettingsCache[guild.id]
    if (!settings || isIgnoredChannel(settings, newChannel.id, newChannel)) return

    const embed = {
      author: UNKNOWN_AUTHOR,
      color: COLOR,
      description: `${CHANNEL_TYPE_MAP[state.type] ?? 'unsupported channel'} <#${newChannel.id}> was updated (${truncate(escape(state.name ?? '', ['angle brackets']), 200)})`,
      fields: [{ name: 'Creation date', value: `<t:${Math.round(newChannel.createdTimestamp / 1000)}:F>`, inline: true }]
    }
    // A setting counts as changed when it shows differently (no region and '' both show "Automatic").
    const changedProps = PROPS.filter(([prop, , , show]) => show(state[prop]) !== show(was[prop]))
    const settingFields = changedProps.map(([prop, name, , show]) => ({ name, value: truncate(`Now: ${show(state[prop])}\nWas: ${show(was[prop])}`, 1000) }))
    // A topic goes after the name; long ones go in the description, as upstream.
    const topic = topicChange(state.topic, was.topic)
    if (topic && !topic.description) settingFields.splice(changedProps[0]?.[0] === 'name' ? 1 : 0, 0, topic)

    // Deleting a role makes Discord update every channel that had an overwrite for it; those removals
    // are not logged. Discord may send the channel updates before or after the role delete, so this is
    // checked here and again after the audit-log lookup.
    const roleGone = (id, type) => type === OverwriteType.Role && !guild.roles.cache.has(id)
    const created = [...state.overwrites.keys()].filter(id => !was.overwrites.has(id))
    const removed = [...was.overwrites.keys()].filter(id => !state.overwrites.has(id) && !roleGone(id, was.overwrites.get(id).type))
    const updated = [...state.overwrites.keys()].filter(id => {
      const a = state.overwrites.get(id)
      const b = was.overwrites.get(id)
      return b && (a.allow !== b.allow || a.deny !== b.deny)
    })
    const roleOf = id => guild.roles.cache.get(id)
    const whoFor = (id, type) => type === OverwriteType.Role ? `role ${roleOf(id)?.name ?? id}` : `member <@${id}>`
    // The overwrite fields, each with the colour it gives the embed (the last one given wins): a
    // created or removed role overwrite gives its role's colour or the default, a changed one its
    // role's colour if it has one.
    const parts = []
    for (const id of created) {
      const { type } = state.overwrites.get(id)
      parts.push({ fields: [{ name: 'Overwrite Created', value: `For: ${truncate(whoFor(id, type), 1000)}` }], color: type === OverwriteType.Role ? colorOf(roleOf(id)) || COLOR : 0 })
    }
    for (const id of removed) {
      const { type } = was.overwrites.get(id)
      parts.push({ removal: { id, type }, fields: [{ name: 'Overwrite Removed', value: `For: ${truncate(whoFor(id, type), 1000)}` }], color: type === OverwriteType.Role ? colorOf(roleOf(id)) || COLOR : 0 })
    }
    if (updated.length) {
      const external = canUseExternalEmojis(client, guild, settings.getEventByName('channelUpdate'))
      const allow = external ? '<:onswitch:827651433750855710>' : 'ALLOW'
      const deny = external ? '<:offswitch:827651237293981736>' : 'DENY'
      for (const id of updated) {
        const a = state.overwrites.get(id)
        const b = was.overwrites.get(id)
        let title
        let color = 0
        if (a.type === OverwriteType.Role) {
          const role = roleOf(id)
          title = `role ${role?.name ?? id}`
          color = colorOf(role)
        } else {
          const member = guild.members.cache.get(id)
          title = `member ${member ? formatUser(member) : id}`
        }
        const lines = permissionChanges(b, a).map(([name, setting]) => setting === 'allow' ? `${allow} ${name}` : setting === 'deny' ? `${deny} ${name}` : `⚖️ neutral/inherit ${name}`)
        parts.push({ fields: chunkLines(truncate(title, 200), lines), color })
      }
    }
    // Whether anything is left to show, of these overwrite parts.
    const loggable = ps => settingFields.length || ps.some(p => p.fields.length) || topic?.description
    if (!loggable(parts)) return

    // The entry for this change, of the type(s) of change seen. A setting change's entry must change a
    // setting that changed here, to the value it has now, and may not change one the event shows
    // unchanged (but video quality, see PROPS); an overwrite's entry must be for an overwrite that
    // changed here, created or changed with the allow and deny it has now, removed with (at least) the
    // allow and deny it had (see deleteFits). An allow or deny Discord sent without a value is read as
    // none. A change's entry usually lists only the side (allow or deny) that changed, so it must also
    // change a side that changed here: else someone's earlier change of the other side, which still shows
    // its value, would fit; a side it lists that did not change here must be a no-op. One exception: a
    // side that changed here only by gaining bits may be listed as a no-op at its new value (the bot's
    // copy of it was stale, see staleNoop), and such an entry is taken only as a fallback. Old values,
    // where the entry has them, must be what the channel had (see changesFit), and for an allow or deny on
    // the bits that changed here (see fitsBits).
    const settingTest = ([prop, , , show]) => fitsSetting({ now: state[prop], was: was[prop], read: v => v ?? MISSING[prop], same: (a, b) => show(a) === show(b) })
    const topicTest = fitsSetting({ now: state.topic, was: was.topic, same: (a, b) => (a ?? '') === (b ?? '') })
    const fits = new Map(changedProps.map(p => [p[2], settingTest(p)]))
    if (state.topic !== was.topic) fits.set('topic', topicTest)
    const unchanged = new Map(PROPS.filter(p => !changedProps.includes(p) && p[2] !== 'video_quality_mode').map(p => [p[2], settingTest(p)]))
    if (state.topic === was.topic) unchanged.set('topic', topicTest)
    // A create or delete entry lists the overwrite as it was made or removed: a side it leaves out or lists
    // as null is read as none, so a later create with nothing set does not fit one that allows something.
    // A create's sides must be the overwrite as it is now, in full. A delete's sides are Discord's copy of
    // the overwrite, which may have bits the bot's copy lacks (bits Discord added on its side, as when it
    // split Pin Messages from Manage Messages, see fitsBits): each side must have every bit the bot's copy
    // had, and may have more, so a later delete of the same overwrite re-created with fewer bits does not
    // fit (and one with more bits is taken only as a fallback, see exactDelete).
    const sideOf = (e, k, side) => {
      const c = (e.changes ?? []).find(c => c.key === k)
      return c && side in c ? c[side] : undefined
    }
    const createFits = (e, ow) => ['allow', 'deny'].every(k => String(sideOf(e, k, 'new') ?? '0') === String(ow[k]))
    const deleteFits = (e, ow) => ['allow', 'deny'].every(k => {
      const bits = bitsOf(sideOf(e, k, 'old'))
      return bits !== null && (ow[k] & ~bits) === 0n
    })
    // A delete entry whose sides are the bot's copy exactly is taken over one with more bits. One with
    // more bits (a stale copy) is taken only as the fallback below: on the second look, when no exact one
    // has come and that look read the log for every type, so a later removal of the overwrite re-created
    // with more bits is not credited while the first removal's own entry comes within the wait, nor when
    // the bot could not see whether it came.
    const exactDelete = (e, ow) => ['allow', 'deny'].every(k => bitsOf(sideOf(e, k, 'old')) === ow[k])
    // The entry that fits only with a stale copy (a delete with more bits, or a change listing a stale side
    // unchanged, below) and is closest to the time the handler started (`since`), of any type looked up and
    // of both looks, taken on the second look if none fits in full and that look read the log for every
    // type. Closest, not newest: such entries cannot be told apart. The event's own entry is usually
    // written just before the bot handles the event, so it is taken over a later identical one (someone
    // who redid the change after it was reverted) while it is the closer of the two to `since`, even when
    // other activity in this server pushed it off the page by the second look: the one kept from the first
    // look still counts. A redo closer to `since` is taken instead: one made before the bot handled the
    // event, or after, when the handler ran late or its clock runs ahead. findEntry tries only entries
    // for this channel, of the type looked up and in the window; `since`, the window and what fits are
    // the same on both looks. Of two as close, the older is kept.
    // When the second look could not read the log for some type (Discord failed, or the bot lost View
    // Audit Log during the wait), no fallback is taken, not even one kept from the first look: an entry
    // that fits in full may have come unseen, and the fallback may then be someone else's (a later
    // removal of the overwrite re-created with more bits). That gives up the author's own stale-copy
    // entry seen on the first look, in that case, for Unknown: a wrong name is worse. The same holds when
    // shutdown cut the wait short: an entry that fits in full may not have been written yet.
    let fallback = null
    const ts = e => e.createdTimestamp ?? 0
    const closer = (a, b) => {
      if (!b) return true
      const [da, db] = [Math.abs(ts(a) - since), Math.abs(ts(b) - since)]
      return da < db || (da === db && ts(a) < ts(b))
    }
    // A change entry that lists a side unchanged (a no-op, old and new as the side is now) where the bot's
    // copy of that side differs only by lacking bits fits if the bot's copy is stale (Discord added the
    // bits on its side, see deleteFits): the entry then changed only its other side. The event cannot show
    // that the copy is stale, and with a fresh one such an entry is someone's later change of only the
    // other side (A changes both sides, C reverts one, B redoes it), so it is taken as a stale delete is,
    // as the fallback above. It must still change a side that changed here.
    const staleNoop = (c, now, before) => 'old' in c && bitsOf(c.old) === now && bitsOf(c.new) === now && now !== before && (before & ~now) === 0n
    const updateFit = (e, id) => {
      const [now, before] = [state.overwrites.get(id), was.overwrites.get(id)]
      const sides = (e.changes ?? []).filter(c => c.key === 'allow' || c.key === 'deny')
      const noops = sides.filter(c => staleNoop(c, now[c.key], before[c.key]))
      const rest = sides.filter(c => !noops.includes(c))
      if (!rest.every(c => fitsBits({ now: now[c.key], was: before[c.key] })(c)) || !rest.some(c => now[c.key] !== before[c.key])) return null
      return noops.length ? 'stale' : 'full'
    }
    const createdIds = new Set(created)
    const removedIds = new Set(removed)
    // The removed overwrites seen with an exact delete entry of their own (see exactDelete), on either
    // look: after a wait cut short, a removed role overwrite is logged only if it is here (see below).
    // A look stops at the first entry that fits, so of two removals in one update only the newer entry's
    // is seen, and the other removal is then left out at shutdown (an update rarely removes two).
    const ownDeletes = new Set()
    const updatedIds = new Set(updated)
    const matches = e => {
      const id = e.extra?.id
      if (e.action === AuditLogEvent.ChannelUpdate) return changesFit(e, fits, { unchanged })
      if (e.action === AuditLogEvent.ChannelOverwriteCreate) return createdIds.has(id) && createFits(e, state.overwrites.get(id))
      if (e.action === AuditLogEvent.ChannelOverwriteDelete) {
        if (!removedIds.has(id)) return false
        const ow = was.overwrites.get(id)
        if (exactDelete(e, ow)) {
          ownDeletes.add(id)
          return true
        }
        if (deleteFits(e, ow) && closer(e, fallback)) fallback = e
        return false
      }
      // The only other type looked up (see types below): ChannelOverwriteUpdate.
      if (!updatedIds.has(id)) return false
      const fit = updateFit(e, id)
      if (fit === 'stale' && closer(e, fallback)) fallback = e
      return fit === 'full'
    }
    // One fetch per type, so other activity in this server (a burst of bans) does not push this entry out
    // of the page; usually one type changed. The newest entry that fits in full, of any type, is taken; on
    // the second look, when none does, no type's fetch failed or was refused and the wait before it ran
    // its full time, the fallback closest to the time the handler started (`since`), of any type and of
    // either look.
    const types = [
      ...(fits.size ? [AuditLogEvent.ChannelUpdate] : []),
      ...(created.length ? [AuditLogEvent.ChannelOverwriteCreate] : []),
      ...(updated.length ? [AuditLogEvent.ChannelOverwriteUpdate] : []),
      ...(removed.length ? [AuditLogEvent.ChannelOverwriteDelete] : [])
    ]
    const newer = (a, b) => a && (!b || (a.createdTimestamp ?? 0) > (b.createdTimestamp ?? 0))
    const look = async (takeFallback) => {
      let newest = null
      let failed = false
      const onFail = () => { failed = true }
      for (const type of types) {
        const entry = await findEntry(guild, { type, limit: 50, targetId: newChannel.id, maxAgeMs: MAX_AGE_MS, since, matches, onFail }, logger)
        if (newer(entry, newest)) newest = entry
      }
      return newest ?? (takeFallback && !failed ? fallback : null)
    }
    // A role deleted since the event: its overwrite's removal is not logged either. Checked before the
    // second look too, so the updates for a deleted role's overwrites that arrive before the role delete
    // do not look again for nothing.
    // When shutdown cut the wait short (it resolves to true), the role delete may still be on its way, so
    // a removed role overwrite is logged only with an exact delete entry of its own (Discord is not known
    // to write one for the overwrites a role delete removes); without one it is left out. No stale-copy
    // entry is taken then either (see the fallback above). A missing log at shutdown is better than a
    // false one.
    const forGoneRole = p => p.removal && roleGone(p.removal.id, p.removal.type)
    const unproven = p => p.removal?.type === OverwriteType.Role && !ownDeletes.has(p.removal.id)
    let entry = await look(false)
    let cutShort = false
    if (!entry) {
      cutShort = await wait(RETRY_MS) === true
      if (!loggable(parts.filter(p => !forGoneRole(p)))) return
      entry = await look(!cutShort)
    }
    const kept = parts.filter(p => !forGoneRole(p) && !(cutShort && unproven(p)))
    if (!loggable(kept)) return
    const shown = [...settingFields, ...kept.flatMap(p => p.fields)]
    for (const p of kept) if (p.color) embed.color = p.color
    if (topic?.description) embed.description += topic.description

    const user = entry?.executor ?? null
    if (user?.bot && !settings.isLogBots()) return

    if (user) {
      embed.author = getAuthorField(guild.members.cache.get(user.id) ?? user)
      if (state.type === ChannelType.GuildStageVoice) {
        embed.description = `Stage Channel **${truncate(escape(state.name ?? '', ['angle brackets']), 200)}** was ${state.topic == null ? 'closed' : 'opened'}`
      }
    }
    embed.fields.push(...fitFields(shown, { used: embedSize(embed) + 200, slots: 23 }))
    embed.fields.push(idField({ User: user?.id ?? entry?.executorId ?? 'Unknown, no audit log entry', Channel: newChannel.id }))
    await send({ guildID: guild.id, eventName: 'channelUpdate', embeds: [embed] })
  }
}

function stateOf (channel) {
  const state = { topic: channel.topic ?? null, overwrites: new Map() }
  for (const [prop] of PROPS) state[prop] = channel[prop] ?? null
  for (const ow of channel.permissionOverwrites?.cache?.values() ?? []) {
    state.overwrites.set(ow.id, { type: ow.type, allow: ow.allow.bitfield, deny: ow.deny.bitfield })
  }
  return state
}

// The topic shown as upstream did: escaped, in backticks (a topic can be only spaces), or
// "<no topic set>". Returns null when nothing visible changed. When both are long, the topics go in
// the description ({ description }) instead of a field.
function topicChange (now, was) {
  if (now === was) return null
  const text = t => t?.trim() ? escape(t.replace(/~/g, '\\~'), ['angle brackets']) : '<no topic set>'
  const newTopic = text(now)
  const oldTopic = text(was)
  if (newTopic === oldTopic) return null
  if ((now?.length ?? 0) + (was?.length ?? 0) > 1000) {
    return { description: `\n\n**__New topic__**\n\`${truncate(newTopic, 1500)}\`\n\n**__Old topic__**\n\`${truncate(oldTopic, 1500)}\`` }
  }
  return { name: 'Topic', value: truncate(`Now: \`${newTopic}\`\nWas: \`${oldTopic}\``, 1000) }
}

// Each permission whose setting in an overwrite changed: [readable name, 'allow' | 'deny' | 'neutral'].
function permissionChanges (before, after) {
  const setting = (ow, bit) => (ow.allow & bit) === bit ? 'allow' : (ow.deny & bit) === bit ? 'deny' : 'neutral'
  const seen = new Set()
  const out = []
  for (const [flag, bit] of Object.entries(PermissionFlagsBits)) {
    const name = FLAG_NAMES[flag] ?? flag
    if (seen.has(name)) continue
    seen.add(name)
    const now = setting(after, bit)
    if (now !== setting(before, bit)) out.push([name, now])
  }
  return out
}

// Lines in fields of at most ~1,000 characters, as upstream split them ("<title> continued").
function chunkLines (title, lines) {
  const fields = [{ name: title, value: '' }]
  for (const line of lines) {
    if (fields.at(-1).value.length + line.length + 1 > 1000) fields.push({ name: `${title} continued`, value: '' })
    fields.at(-1).value += `\n${line}`
  }
  return fields.filter(f => f.value)
}

let handler = null
module.exports = {
  on: Events.ChannelUpdate,
  guildId: (oldChannel, newChannel) => newChannel.guild?.id,
  settingsName: 'channelUpdate',
  capture: (oldChannel, newChannel) => ({ state: stateOf(newChannel), was: stateOf(oldChannel), since: Date.now() }),
  createHandler,
  RETRY_MS,
  handle: (...args) => {
    const delayed = require('../modules/delayedWork').botDelayedWork()
    handler ??= createHandler({ client: global.bot, send: require('../modules/webhooksender'), wait: delayed.wait, logger: global.logger })
    return delayed.track(handler(...args))
  }
}
