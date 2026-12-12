const { Events, AuditLogEvent } = require('discord.js')
const escape = require('markdown-escape')
const { findAuditEntry, changesFit, fitsSetting } = require('../utils/auditLog')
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
// When the first look finds no entry, the bot looks once more after this long. Shutdown cuts the
// wait short (see modules/delayedWork) and waits for the handler to finish
// (with no entry by then, nothing is logged).
const RETRY_MS = 3000

const nowWas = (now, was, unit = '') => `► Now: **${now}**${unit}\n► Was: **${was}**${unit}`
const text = v => v ? truncate(escape(v, ['angle brackets']), 400) : 'None'
const link = url => url ? `[This](${url})` : 'None'

// A setting compared as it is, not as shown: a channel by its id (two channels may share a name), text
// in full (it is shown cut).
const asIs = v => v || null
// The settings compared, in upstream's order: [property, audit-log change keys, (now, was, guild) =>
// field, (value) => what is compared (by default, the field as shown), optional keys]. The field names
// and texts are upstream's. Upstream also showed the voice region, which servers no longer have.
// Settings upstream did not show (banner, owner, vanity URL, system channel flags, safety alerts
// channel, boost progress bar) are not shown either, and a change only of them is not logged, but they
// are matched against an entry (see HELD). Discord's audit log has no key for features in
// discord-api-types, so a change only of the features matches any server-update entry; an entry that has
// a `features` change (an optional key) must add and remove the features this change did (see
// featuresTest). With another setting changed too, the entry must have that setting's key, as for any
// other change. Every setting the event shows unchanged (compared or HELD) is held against any entry.
const PROPS = [
  ['systemChannelId', ['system_channel_id'], (a, b, g) => ({ name: 'Welcome Message Channel', value: nowWas(channel(g, a), channel(g, b)) }), asIs],
  ['afkTimeout', ['afk_timeout'], (a, b) => ({ name: 'AFK Timeout', value: nowWas(a ? a / 60 : 'None', b ? b / 60 : 'None', ' minutes') })],
  ['defaultMessageNotifications', ['default_message_notifications'], (a, b) => ({ name: 'Message Notifications', value: nowWas(notifications(a), notifications(b)) })],
  ['afkChannelId', ['afk_channel_id'], (a, b, g) => ({ name: 'AFK Channel', value: nowWas(channel(g, a), channel(g, b)) }), asIs],
  ['name', ['name'], (a, b) => ({ name: 'Name', value: nowWas(text(a), text(b)) }), asIs],
  // Upstream showed the old icon as "Not Available"; discord.js keeps the old hash, so both are links.
  ['icon', ['icon_hash', 'icon'], (a, b, g) => ({ name: 'Icon', value: nowWas(link(cdn('icons', g, a)), link(cdn('icons', g, b))) })],
  // Upstream showed "Not Available" for both; here the lists, or what was added and removed when the
  // lists are too long to show the change. Compared in full to see a change; an entry is matched by what
  // it added and removed (see featuresTest).
  ['features', [], (a, b) => ({ name: 'Features ⚠ WARNING: This isn\'t changed very often!', value: features(a, b) }), v => [...(v ?? [])].sort().join(), ['features']],
  ['splash', ['splash_hash', 'splash'], (a, b, g) => ({ name: 'Splash Image ⚠ WARNING: This isn\'t changed very often', value: nowWas(link(cdn('splashes', g, a)), link(cdn('splashes', g, b))) })],
  ['verificationLevel', ['verification_level'], a => ({ name: 'Verification Level', value: verificationLevels[a] ?? String(a) })],
  ['mfaLevel', ['mfa_level'], (a, b) => ({ name: 'MFA Level', value: nowWas(a === 1 ? 'Enabled' : 'Disabled', b === 1 ? 'Enabled' : 'Disabled') })],
  ['explicitContentFilter', ['explicit_content_filter'], (a, b) => ({ name: 'Explicit Content Filter', value: nowWas(explicitContentLevels[a], explicitContentLevels[b]) })],
  // Only when Discord sends widget_enabled with the update; discord.js keeps null otherwise, so a
  // change from null (not known) to on is shown only when the entry for it turns it on (see createHandler).
  ['widgetEnabled', ['widget_enabled'], (a, b) => ({ name: 'Widget Enabled', value: nowWas(a ? 'Enabled' : 'Disabled', b ? 'Enabled' : 'Disabled') })],
  ['rulesChannelId', ['rules_channel_id'], (a, b, g) => ({ name: 'Rules Channel Location', value: nowWas(channel(g, a), channel(g, b)) }), asIs],
  ['publicUpdatesChannelId', ['public_updates_channel_id'], (a, b, g) => ({ name: 'Public Updates Channel Location', value: nowWas(channel(g, a), channel(g, b)) }), asIs],
  ['preferredLocale', ['preferred_locale'], (a, b) => ({ name: 'Server Locale', value: nowWas(a, b) })],
  ['description', ['description'], (a, b) => ({ name: 'Server Description', value: nowWas(text(a), text(b)) }), asIs]
]
// A setting's value when Discord sends a change of it with no new value (reset to its default).
const MISSING = { verificationLevel: 0, explicitContentFilter: 0, defaultMessageNotifications: 0 }
// Settings with an audit-log key that are not shown, and whose change alone is not logged: [property,
// audit-log change key, (guild) => value, its value when Discord sends none]. They are still compared
// with an entry: when the event shows one unchanged, it is held (an entry changing it is not for this
// event, one listing it unchanged may be); when it changed, an entry with its key (an optional one) must
// have it as it is now (and was, where the entry has the old value).
const HELD = [
  ['banner', 'banner_hash', g => g.banner],
  ['vanityURLCode', 'vanity_url_code', g => g.vanityURLCode],
  // discord.js makes a new bit field on each update that carries it, so its number is compared
  ['systemChannelFlags', 'system_channel_flags', g => g.systemChannelFlags?.bitfield, 0],
  ['premiumProgressBarEnabled', 'premium_progress_bar_enabled', g => g.premiumProgressBarEnabled, false],
  ['safetyAlertsChannelId', 'safety_alerts_channel_id', g => g.safetyAlertsChannelId],
  ['discoverySplash', 'discovery_splash_hash', g => g.discoverySplash],
  ['ownerId', 'owner_id', g => g.ownerId],
  ['widgetChannelId', 'widget_channel_id', g => g.widgetChannelId]
]
// Features only Discord sets (boost perks, and Discord's own programmes): a change of only these has no
// entry, so the bot does not look a second time for one. Any other feature may be a moderator's (such
// as COMMUNITY, DISCOVERABLE, INVITES_DISABLED or RAID_ALERTS_DISABLED), or one this list does not know
// (a feature Discord rolls out to every server), and keeps the second look.
const DISCORD_ONLY = new Set([
  'ANIMATED_BANNER', 'ANIMATED_ICON', 'BANNER', 'ENHANCED_ROLE_COLORS', 'GUILD_TAGS', 'INVITE_SPLASH', 'MORE_SOUNDBOARD',
  'MORE_STICKERS', 'PARTNERED', 'PIN_PERMISSION_MIGRATION_COMPLETE', 'PRIVATE_THREADS', 'ROLE_ICONS',
  'SEVEN_DAY_THREAD_ARCHIVE', 'THREE_DAY_THREAD_ARCHIVE', 'VANITY_URL', 'VERIFIED', 'VIP_REGIONS'
])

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
  return async (oldGuild, newGuild, snapshot) => {
    const state = snapshot?.state ?? stateOf(newGuild)
    const was = snapshot?.was ?? stateOf(oldGuild)
    const since = snapshot?.since ?? now()
    // A setting counts as changed when what is compared differs: as shown (null and false both show
    // "Disabled"), or as it is (see asIs). The widget setting was not known when it was null (Discord
    // sent no widget_enabled before), so a change from null is not one by itself: the first update after
    // a start would show a widget left on as just enabled. From null to on (which shows differently), it
    // is shown only when the entry for this event turns it on (see widgetFits below). From null to off
    // shows the same, so it is not looked up: most servers have the widget off, and their first update
    // after a start would otherwise look for an entry each.
    const same = prop => compare(prop, newGuild)
    const changed = PROPS.filter(([prop]) => !(prop === 'widgetEnabled' && was[prop] === null) && same(prop)(state[prop]) !== same(prop)(was[prop]))
    const widgetOnFromNull = was.widgetEnabled === null && same('widgetEnabled')(state.widgetEnabled) !== same('widgetEnabled')(null)
    if (!changed.length && !widgetOnFromNull) return
    // Each field as the server is now, before any wait (a channel's name, say).
    const fieldOf = ([prop, , field]) => field(state[prop], was[prop], newGuild)
    const changedFields = new Map(changed.map(p => [p, fieldOf(p)]))

    // The entry for this change: it changes a setting that changed here, from the value it had to the
    // value it has now (see changesFit). So two people who change settings moments apart, the same one
    // or not, are each credited with their own change; one Discord sent without a new value (a cleared
    // icon or description, a level reset to 0) is read as clearing it.
    const fits = new Map()
    const optional = new Set()
    const unchanged = new Map()
    const testOf = prop => prop === 'features'
      ? featuresTest(state.features, was.features)
      : fitsSetting({ now: same(prop)(state[prop]), was: same(prop)(was[prop]), read: v => same(prop)(v ?? MISSING[prop]) })
    for (const [prop, ks, , , opt = []] of changed) {
      for (const k of [...ks, ...opt]) fits.set(k, testOf(prop))
      for (const k of opt) optional.add(k)
    }
    // The widget setting from not known to on: a `widget_enabled` change must leave it on; its old value
    // cannot be compared with the bot's. With nothing else changed, the entry must have the key and turn
    // the widget on (a missing old value reads as off), which is then all it shows. With another setting
    // changed, the key is optional: a change of it that turns the widget on is shown, and one that lists
    // it unchanged (on to on, a no-op) still fits but is not shown.
    const widget = same('widgetEnabled')
    const widgetTurnsOn = c => widget(c.old) !== widget(c.new)
    const widgetFits = c => widget(c.new) === widget(state.widgetEnabled) && (changed.length > 0 || widgetTurnsOn(c))
    if (widgetOnFromNull) {
      fits.set('widget_enabled', widgetFits)
      if (changed.length) optional.add('widget_enabled')
    }
    // The widget settings are known before this update once Discord has sent them in an earlier one
    // (widget_enabled comes with widget_channel_id, which is null for no channel); the widget channel also
    // when it is set. The update that first carries them holds them by their new value (below).
    const known = prop => !(prop === 'widgetEnabled' && (was[prop] === null || state[prop] === null)) &&
      !(prop === 'widgetChannelId' && was.widgetEnabled === null && (was[prop] === null || state[prop] === null))
    // The settings that did not change, each held by its value: an entry changing one of them is not for
    // this event, one listing it unchanged (a no-op) may be. The widget settings are held here only once
    // known (see known); on the update that first carries them, below.
    for (const [prop, ks, , , opt = []] of PROPS) {
      if (same(prop)(state[prop]) === same(prop)(was[prop]) && known(prop)) for (const k of [...ks, ...opt]) unchanged.set(k, testOf(prop))
    }
    for (const [prop, k, , none = null] of HELD) {
      if (!known(prop)) continue
      const test = fitsSetting({ now: state[prop] ?? none, was: was[prop] ?? none, read: v => v ?? none })
      if (state[prop] === was[prop]) {
        unchanged.set(k, test)
      } else {
        fits.set(k, test)
        optional.add(k)
      }
    }
    // The update that first carries the widget settings (the first after a start): each is held by its
    // new value, as the old one is not known, so an entry that sets it otherwise is not for this update.
    if (was.widgetEnabled === null && state.widgetEnabled !== null) {
      if (!widgetOnFromNull) unchanged.set('widget_enabled', c => widget(c.new) === widget(state.widgetEnabled))
      if (!unchanged.has('widget_channel_id') && !fits.has('widget_channel_id')) unchanged.set('widget_channel_id', c => (c.new ?? null) === state.widgetChannelId)
    }
    const anyEntry = changed.length > 0 && changed.every(([, k]) => !k.length)
    const look = () => findEntry(newGuild, {
      type: AuditLogEvent.GuildUpdate,
      targetId: newGuild.id,
      maxAgeMs: MAX_AGE_MS,
      since,
      matches: e => changesFit(e, fits, { unchanged, optional, anyKey: anyEntry })
    }, logger)
    let entry = await look()
    const discordOnly = changed.length === 1 && changed[0][0] === 'features' &&
      [...new Set([...state.features, ...was.features])].filter(f => !(state.features.includes(f) && was.features.includes(f))).every(f => DISCORD_ONLY.has(f))
    if (!entry && !discordOnly) {
      await wait(RETRY_MS)
      entry = await look()
    }
    if (!entry) return
    const widgetChange = widgetOnFromNull ? entry.changes?.find(c => c.key === 'widget_enabled') : undefined
    const widgetShown = widgetChange !== undefined && widgetTurnsOn(widgetChange)
    // A widget turned on from null is shown from off (null shows as "Disabled"). With nothing else
    // changed, the entry turned it on (see widgetFits), so there is always a field.
    const fields = PROPS.filter(p => changed.includes(p) || (p[0] === 'widgetEnabled' && widgetShown)).map(p => changedFields.get(p) ?? fieldOf(p))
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

// (value) => what is compared for a setting (see PROPS).
function compare (prop, guild) {
  const [, , field, value] = PROPS.find(([p]) => p === prop)
  return value ?? (v => field(v, v, guild).value)
}

function list (features) {
  return features.length ? truncate(features.join(', '), 450) : 'None'
}

// The features now and before, as lists; when both are too long to show the change, what was added and
// removed.
function features (now, was) {
  if (list(now) !== list(was)) return nowWas(list(now), list(was))
  const added = now.filter(f => !was.includes(f))
  const removed = was.filter(f => !now.includes(f))
  return `► Added: **${list(added)}**\n► Removed: **${list(removed)}**`
}

// A fits test (see changesFit) for a `features` change: it must add the features the event shows added
// and remove those it shows removed, and no others (so, with none changed, it is a no-op). Only what
// was added and removed is compared, not the lists: the gateway's list also has the features that come
// with the server's boost level, which the list Discord logs may not. With no old list, the new one must
// have the added features and none of the removed ones. A missing list is read as empty.
//
// Left exact on purpose: which features Discord's logged list has is not known. If it leaves out a
// feature the gateway adds with another (NEWS when Community is turned on, say), the entry does not fit
// and nothing is logged. Accepting a change whose added and removed features are only some of the
// event's would also fit someone else's change of just those features, so it waits for evidence of
// that shape.
function featuresTest (now, was) {
  const added = now.filter(f => !was.includes(f))
  const removed = was.filter(f => !now.includes(f))
  const listOf = v => Array.isArray(v) ? v : []
  const sameSet = (a, b) => new Set(a).size === new Set(b).size && a.every(f => b.includes(f))
  return c => {
    const after = listOf(c.new)
    if (!('old' in c)) return added.every(f => after.includes(f)) && !removed.some(f => after.includes(f))
    const before = listOf(c.old)
    return sameSet(after.filter(f => !before.includes(f)), added) && sameSet(before.filter(f => !after.includes(f)), removed)
  }
}

function cdn (kind, guild, hash) {
  return hash ? `https://cdn.discordapp.com/${kind}/${guild.id}/${hash}.png` : null
}

let handler = null
module.exports = {
  on: Events.GuildUpdate,
  guildId: (oldGuild, newGuild) => newGuild.id,
  settingsName: 'guildUpdate',
  capture: (oldGuild, newGuild) => ({ state: stateOf(newGuild), was: stateOf(oldGuild), since: Date.now() }),
  createHandler,
  RETRY_MS,
  handle: (...args) => {
    const delayed = require('../modules/delayedWork').botDelayedWork()
    handler ??= createHandler({ send: require('../modules/webhooksender'), wait: delayed.wait, logger: global.logger })
    return delayed.track(handler(...args))
  }
}
