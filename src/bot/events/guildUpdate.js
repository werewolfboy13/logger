const { Events, AuditLogEvent } = require('discord.js')
const escape = require('markdown-escape')
const { findAuditEntry, changesFit } = require('../utils/auditLog')
const { getAuthorField } = require('../utils/embeds')
const { truncate } = require('../utils/messageText')

const verificationLevels = {
  0: 'Unrestricted',
  1: 'Low - must have a verified email',
  2: 'Medium - must be registered for 5 minutes',
  3: 'High - 10 minutes of membership required',
  4: 'Highest - verified phone required'
}

const explicitContentLevels = {
  0: 'No Scanning Enabled',
  1: 'Scanning content from members without a role',
  2: 'Scanning content from all members'
}

// How old (from the event) a server-update entry may be to count as this one, as upstream (3 s).
const MAX_AGE_MS = 3000
// When the first look finds no entry, the bot looks once more after this long.
const RETRY_MS = 3000

const nowWas = (now, was, unit = '') => `► Now: **${now}**${unit}\n► Was: **${was}**${unit}`
const text = v => v ? truncate(escape(v, ['angle brackets']), 400) : 'None'
const link = url => url ? `[This](${url})` : 'None'

// The settings compared, in upstream's order: [property, audit-log change keys, (now, was, guild) =>
// field]. The field names and texts are upstream's. Upstream also showed the voice region, which
// servers no longer have. Settings upstream did not show (banner, owner, vanity URL, system channel
// flags, safety alerts channel, boost progress bar) are not compared either. Discord's audit log has no
// key for features, so a change only of the features matches any server-update entry that does not
// change a setting that did not change (compared or HELD). With another setting changed too, the entry
// must have that setting's key, as for any other change.
const PROPS = [
  ['systemChannelId', ['system_channel_id'], (a, b, g) => ({ name: 'Welcome Message Channel', value: nowWas(channel(g, a), channel(g, b)) })],
  ['afkTimeout', ['afk_timeout'], (a, b) => ({ name: 'AFK Timeout', value: nowWas(a ? a / 60 : 'None', b ? b / 60 : 'None', ' minutes') })],
  ['defaultMessageNotifications', ['default_message_notifications'], (a, b) => ({ name: 'Message Notifications', value: nowWas(notifications(a), notifications(b)) })],
  ['afkChannelId', ['afk_channel_id'], (a, b, g) => ({ name: 'AFK Channel', value: nowWas(channel(g, a), channel(g, b)) })],
  ['name', ['name'], (a, b) => ({ name: 'Name', value: nowWas(text(a), text(b)) })],
  // Upstream showed the old icon as "Not Available"; discord.js keeps the old hash, so both are links.
  ['icon', ['icon_hash', 'icon'], (a, b, g) => ({ name: 'Icon', value: nowWas(link(cdn('icons', g, a)), link(cdn('icons', g, b))) })],
  // Upstream showed "Not Available" for both; here the lists.
  ['features', [], (a, b) => ({ name: 'Features ⚠ WARNING: This isn\'t changed very often!', value: nowWas(list(a), list(b)) })],
  ['splash', ['splash_hash', 'splash'], (a, b, g) => ({ name: 'Splash Image ⚠ WARNING: This isn\'t changed very often', value: nowWas(link(cdn('splashes', g, a)), link(cdn('splashes', g, b))) })],
  ['verificationLevel', ['verification_level'], a => ({ name: 'Verification Level', value: verificationLevels[a] ?? String(a) })],
  ['mfaLevel', ['mfa_level'], (a, b) => ({ name: 'MFA Level', value: nowWas(a === 1 ? 'Enabled' : 'Disabled', b === 1 ? 'Enabled' : 'Disabled') })],
  ['explicitContentFilter', ['explicit_content_filter'], (a, b) => ({ name: 'Explicit Content Filter', value: nowWas(explicitContentLevels[a], explicitContentLevels[b]) })],
  // Only when Discord sends widget_enabled with the update; discord.js keeps null otherwise, so a
  // change from null (not known) is not shown (see createHandler).
  ['widgetEnabled', ['widget_enabled'], (a, b) => ({ name: 'Widget Enabled', value: nowWas(a ? 'Enabled' : 'Disabled', b ? 'Enabled' : 'Disabled') })],
  ['rulesChannelId', ['rules_channel_id'], (a, b, g) => ({ name: 'Rules Channel Location', value: nowWas(channel(g, a), channel(g, b)) })],
  ['publicUpdatesChannelId', ['public_updates_channel_id'], (a, b, g) => ({ name: 'Public Updates Channel Location', value: nowWas(channel(g, a), channel(g, b)) })],
  ['preferredLocale', ['preferred_locale'], (a, b) => ({ name: 'Server Locale', value: nowWas(a, b) })],
  ['description', ['description'], (a, b) => ({ name: 'Server Description', value: nowWas(text(a), text(b)) })]
]
// A setting's value when Discord sends a change of it with no new value (reset to its default).
const MISSING = { verificationLevel: 0, explicitContentFilter: 0, defaultMessageNotifications: 0 }
// Settings not compared but held against a features-only change when the event shows them unchanged
// (an entry changing one is not for this event): [property, audit-log change keys, (guild) => value].
// The widget channel, like the widget setting, is left out while it is not known (null): discord.js
// keeps null when Discord sends none.
const HELD = [
  ['banner', ['banner_hash'], g => g.banner],
  ['vanityURLCode', ['vanity_url_code'], g => g.vanityURLCode],
  // discord.js makes a new bit field on each update that carries it, so its number is compared
  ['systemChannelFlags', ['system_channel_flags'], g => g.systemChannelFlags?.bitfield],
  ['premiumProgressBarEnabled', ['premium_progress_bar_enabled'], g => g.premiumProgressBarEnabled],
  ['safetyAlertsChannelId', ['safety_alerts_channel_id'], g => g.safetyAlertsChannelId],
  ['discoverySplash', ['discovery_splash_hash'], g => g.discoverySplash],
  ['ownerId', ['owner_id'], g => g.ownerId],
  ['widgetChannelId', ['widget_channel_id'], g => g.widgetChannelId]
]
const UNKNOWN_WHEN_NULL = ['widgetEnabled', 'widgetChannelId']

// The server's settings changed, with who changed them from the audit log. The old and new server are
// compared (upstream read the changes from the audit-log entry).
//
// Like upstream, nothing is logged without an entry from the last few seconds, and changes Discord
// makes itself (boost level, member counts, vanity URL) are not logged. Upstream also skipped a log
// when a channel in it was not cached or the description was emptied (both threw); here those show
// the channel ID and "None".
//
// newGuild is discord.js's cached server, which it changes in place when the next update arrives, so
// what is compared is copied first, before any wait.
function createHandler ({ send, findEntry = findAuditEntry, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, logger }) {
  return async (oldGuild, newGuild) => {
    const state = stateOf(newGuild)
    const was = stateOf(oldGuild)
    const since = now()
    // A setting counts as changed when it shows differently (null and false both show "Disabled"). The
    // widget setting was not known when it was null (Discord sent no widget_enabled before), so a
    // change from null is not one: the first update after a start would show a widget left on as
    // just enabled.
    const changed = PROPS.filter(([prop, , field]) =>
      !(prop === 'widgetEnabled' && was[prop] === null) &&
      field(state[prop], was[prop], newGuild).value !== field(was[prop], was[prop], newGuild).value)
    if (!changed.length) return
    const fields = changed.map(([prop, , field]) => field(state[prop], was[prop], newGuild))

    // The entry for this change: it changes a setting that changed here, to the value it has now (see
    // changesFit). So two people who change settings moments apart, the same one or not, are each
    // credited with their own change; one Discord sent without a new value (a cleared icon or
    // description, a level reset to 0) is read as clearing it.
    const fits = new Map()
    for (const [prop, ks, field] of changed) {
      const read = v => prop in MISSING ? v ?? MISSING[prop] : v
      for (const k of ks) fits.set(k, v => field(read(v), was[prop], newGuild).value === field(state[prop], was[prop], newGuild).value)
    }
    const anyEntry = changed.every(([, k]) => !k.length)
    // With only a features change (no key), the settings that did not change: an entry changing one of
    // them is not for this event. The widget settings are left out while they are not known (null).
    const unchanged = new Map()
    for (const [prop, ks] of [...PROPS, ...HELD]) {
      if (state[prop] !== was[prop] || (UNKNOWN_WHEN_NULL.includes(prop) && (was[prop] === null || state[prop] === null))) continue
      for (const k of ks) unchanged.set(k)
    }
    const look = () => findEntry(newGuild, {
      type: AuditLogEvent.GuildUpdate,
      targetId: newGuild.id,
      maxAgeMs: MAX_AGE_MS,
      since,
      matches: e => changesFit(e, fits, anyEntry, unchanged)
    }, logger)
    let entry = await look()
    if (!entry) {
      await wait(RETRY_MS)
      entry = await look()
    }
    if (!entry) return
    const user = entry.executor ?? null
    await send({
      guildID: newGuild.id,
      eventName: 'guildUpdate',
      embeds: [{
        ...(user ? { author: getAuthorField(newGuild.members.cache.get(user.id) ?? user) } : {}),
        description: 'The guild was updated',
        fields,
        color: 3553599
      }]
    })
  }
}

function stateOf (guild) {
  const state = { features: [...(guild.features ?? [])].sort() }
  for (const [prop] of PROPS) if (prop !== 'features') state[prop] = guild[prop] ?? null
  for (const [prop, , read] of HELD) state[prop] = read(guild) ?? null
  return state
}

function channel (guild, id) {
  if (!id) return 'None'
  const found = guild.channels.cache.get(id)
  return found ? escape(found.name, ['angle brackets']) : id
}

function notifications (level) {
  if (level === null || level === undefined) return 'None'
  return level === 0 ? 'All Messages' : 'Mentions'
}

function list (features) {
  return features.length ? truncate(features.join(', '), 450) : 'None'
}

function cdn (kind, guild, hash) {
  return hash ? `https://cdn.discordapp.com/${kind}/${guild.id}/${hash}.png` : null
}

let handler = null
module.exports = {
  on: Events.GuildUpdate,
  guildId: (oldGuild, newGuild) => newGuild.id,
  settingsName: 'guildUpdate',
  createHandler,
  RETRY_MS,
  handle: (...args) => {
    handler ??= createHandler({ send: require('../modules/webhooksender'), logger: global.logger })
    return handler(...args)
  }
}
