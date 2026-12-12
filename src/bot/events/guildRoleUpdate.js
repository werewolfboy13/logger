const { Events, AuditLogEvent } = require('discord.js')
const markdownEscape = require('markdown-escape')
const { findAuditEntry, changesFit, fitsSetting, fitsBits } = require('../utils/auditLog')
const { getAuthorField, idField } = require('../utils/embeds')
const { colorOf, intToHex } = require('../utils/changeLogs')
const { permissionNames } = require('../utils/permissions')
const { truncate } = require('../utils/messageText')

// How old (from the event) a role-update entry may be to count as this one, as upstream (3 s).
const MAX_AGE_MS = 3000
// When the first look finds no entry, the bot looks once more after this long. Upstream always waited
// 1 s before its one look. Shutdown cuts the wait short (see modules/delayedWork) and waits for
// the change to be logged.
const RETRY_MS = 3000

// What is compared, in the order the fields are shown: [property, field name, audit-log change keys,
// how a value is shown, optional keys]. The colour is matched under `color` or `colors` (see createHandler).
// Changes with no audit-log key (managed, and the emoji, which Discord's audit log has no key for in
// discord-api-types) match any entry for the role, but only when nothing with a key changed (no other
// setting, nor the permissions): an entry for such an event has that key. Discord may still log the
// emoji as `unicode_emoji` (an optional key): an entry with it must have the emoji as it is now. Every
// setting the event shows unchanged is held against any entry (see unchangedKeys). Like upstream, the
// role's flags, position and the second and third colours of a gradient role are not shown, only
// compared.
const PROPS = [
  ['name', 'Name', ['name'], v => markdownEscape(v ?? '', ['angle brackets'])],
  ['color', 'Color', ['color', 'colors'], intToHex],
  ['hoist', 'Hoist', ['hoist'], String],
  ['mentionable', 'Mentionable', ['mentionable'], String],
  ['icon', 'Icon', ['icon_hash', 'icon'], v => v ?? 'None'],
  ['unicodeEmoji', 'Unicode Emoji', [], v => v ?? 'None', ['unicode_emoji']],
  ['managed', 'Managed', [], String]
]
// A setting's value when Discord sends a change of it with no value (its default).
const MISSING = { hoist: false, mentionable: false, color: 0 }
// The colours of a role in a `colors` audit-log change ({ primary_color, secondary_color,
// tertiary_color }), in case Discord logs a colour edit under that key rather than `color`. A missing
// value is no colours (the main one 0).
const COLORS = [['color', 'primary_color'], ['secondaryColor', 'secondary_color'], ['tertiaryColor', 'tertiary_color']]
const colorsOf = v => Object.fromEntries(COLORS.map(([prop, k]) => [prop, (v !== null && typeof v === 'object' ? v[k] : undefined) ?? MISSING[prop] ?? null]))

// A role changed: its name, colour, display settings or permissions, with who changed it from the
// audit log (or an unknown perpetrator). Like upstream, a change only of the role's position (dragging
// roles fires one update per role moved) or of its tags is not logged.
//
// role is discord.js's cached role, which it changes in place when the next update arrives, so what is
// compared is copied first, before any wait.
function createHandler ({ send, findEntry = findAuditEntry, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, logger }) {
  return async (oldRole, role, snapshot) => {
    const state = snapshot?.state ?? stateOf(role)
    const was = snapshot?.was ?? stateOf(oldRole)
    const since = snapshot?.since ?? now()
    const { guild } = role

    const changed = PROPS.filter(([prop, , , show]) => show(state[prop]) !== show(was[prop]))
    const fields = changed.map(([prop, name, , show]) => ({
      name,
      value: truncate(`Now: ${show(state[prop])}\nWas: ${show(was[prop])}`, 1000)
    }))
    if (state.permissions !== was.permissions) {
      const granted = permissionNames(state.permissions)
      const had = permissionNames(was.permissions)
      const lines = [...granted.filter(p => !had.includes(p)).map(p => `+ ${p}`), ...had.filter(p => !granted.includes(p)).map(p => `- ${p}`)]
      if (lines.length) fields.push({ name: 'Permissions changed', value: truncate(`\n${lines.join('\n')}`, 1000) })
    }
    if (!fields.length) return

    // The entry for this change: it changes a setting that changed here, from the value it had to the
    // value it has now (see changesFit). So in a burst of edits to the same role (dragging the colour
    // picker, or two people renaming it moments apart) each log is credited to the entry with its own
    // value; one Discord sent without a new value (a cleared icon, hoist turned off, no permissions) is
    // read as clearing it.
    const fits = new Map()
    const optional = new Set()
    const read = prop => v => v ?? MISSING[prop] ?? null
    for (const [prop, , ks, show, opt = []] of changed) {
      for (const k of [...ks, ...opt].filter(k => k !== 'colors')) {
        fits.set(k, k === 'color'
          // Discord's `color` change carries only the main colour; it must change it. Unlike the old value
          // fitsSetting compares with the bot's copy (and skips when the entry has none), this compares
          // the entry with itself, so a missing old value is read as Discord's: no colour (0). An entry
          // from no colour to no colour is a no-op, not this change (a removal's entry has the old colour).
          ? c => fitsSetting({ now: state.color, was: was.color, read: read('color') })(c) && read('color')(c.old) !== read('color')(c.new)
          : fitsSetting({ now: state[prop], was: was[prop], read: read(prop), same: (a, b) => show(a) === show(b) }))
      }
      for (const k of opt) optional.add(k)
    }
    // A `colors` change must fit the colours (see colorsTest), and it must change a colour that changed
    // here, so an edit of only the second colour does not fit a change of the main one (missing old
    // colours are read as none, as for `color`). Without a change of the main colour it is optional, as
    // the other colours are not shown.
    const colorsChanged = COLORS.filter(([prop]) => state[prop] !== was[prop]).map(([prop]) => prop)
    if (colorsChanged.length) {
      const test = colorsTest(state, was)
      fits.set('colors', c => {
        const [now, before] = [colorsOf(c.new), colorsOf(c.old)]
        return test(c) && colorsChanged.some(prop => before[prop] !== now[prop])
      })
      if (!colorsChanged.includes('color')) optional.add('colors')
    }
    if (state.flags !== was.flags) {
      fits.set('flags', fitsSetting({ now: state.flags, was: was.flags, read: v => Number(v ?? 0) }))
      optional.add('flags')
    }
    if (state.permissions !== was.permissions) fits.set('permissions', fitsBits({ now: state.permissions, was: was.permissions }))
    const anyEntry = changed.every(([, , k]) => !k.length) && state.permissions === was.permissions
    const unchanged = unchangedKeys(state, was)
    const look = () => findEntry(guild, {
      type: AuditLogEvent.RoleUpdate,
      targetId: role.id,
      maxAgeMs: MAX_AGE_MS,
      since,
      matches: e => changesFit(e, fits, { unchanged, optional, anyKey: anyEntry })
    }, logger)
    let entry = await look()
    if (!entry) {
      await wait(RETRY_MS)
      entry = await look()
    }
    const perpetrator = entry?.executor ?? null
    fields.push(idField({ Role: role.id, Perpetrator: perpetrator?.id ?? entry?.executorId ?? 'Unknown' }))
    await send({
      guildID: guild.id,
      eventName: 'guildRoleUpdate',
      embeds: [{
        ...(perpetrator ? { author: getAuthorField(perpetrator) } : {}),
        description: `A role was updated (${truncate(markdownEscape(state.name ?? '', ['angle brackets']), 200)})`,
        fields,
        color: state.color || 3553599
      }]
    })
  }
}

// The settings with an audit-log key that the event shows unchanged (shown or not), each with a test of
// whether a change of that key leaves it as it is: an entry changing one of them is not for this event,
// but one that lists it from its value to the same value (a no-op) may be (see changesFit).
function unchangedKeys (state, was) {
  const unchanged = new Map()
  for (const [prop, , ks, show, opt = []] of PROPS) {
    if (show(state[prop]) !== show(was[prop])) continue
    const keeps = fitsSetting({ now: state[prop], was: was[prop], read: v => v ?? MISSING[prop] ?? null, same: (a, b) => show(a) === show(b) })
    for (const k of [...ks, ...opt]) if (k !== 'colors') unchanged.set(k, keeps)
  }
  if (COLORS.every(([prop]) => state[prop] === was[prop])) unchanged.set('colors', colorsTest(state, was))
  if (state.flags === was.flags) unchanged.set('flags', fitsSetting({ now: state.flags, was: was.flags, read: v => Number(v ?? 0) }))
  if (state.position === was.position) unchanged.set('position', fitsSetting({ now: state.position, was: was.position, read: v => v ?? null }))
  if (state.permissions === was.permissions) unchanged.set('permissions', fitsBits({ now: state.permissions, was: was.permissions }))
  return unchanged
}

// A test of a `colors` change: its colours must be the role's now and, where it has old colours, the
// role's before, each of them: unlike the permissions (see fitsBits), Discord is not known to change a
// role's colours without an update, so the bot's copy is not stale. With no colour changed here, it is
// the test for colours held unchanged.
function colorsTest (state, was) {
  return c => {
    const [now, before] = [colorsOf(c.new), colorsOf(c.old)]
    return COLORS.every(([prop]) => now[prop] === state[prop] && (!('old' in c) || before[prop] === was[prop]))
  }
}

function stateOf (role) {
  return {
    name: role.name,
    color: colorOf(role),
    secondaryColor: role.colors?.secondaryColor ?? null,
    tertiaryColor: role.colors?.tertiaryColor ?? null,
    flags: Number(role.flags?.bitfield ?? 0),
    position: role.rawPosition ?? null,
    hoist: role.hoist,
    mentionable: role.mentionable,
    icon: role.icon ?? null,
    unicodeEmoji: role.unicodeEmoji ?? null,
    managed: role.managed,
    permissions: role.permissions?.bitfield ?? 0n
  }
}

let handler = null
module.exports = {
  on: Events.GuildRoleUpdate,
  guildId: (oldRole, role) => role.guild.id,
  settingsName: 'guildRoleUpdate',
  capture: (oldRole, role) => ({ state: stateOf(role), was: stateOf(oldRole), since: Date.now() }),
  createHandler,
  RETRY_MS,
  handle: (...args) => {
    const delayed = require('../modules/delayedWork').botDelayedWork()
    handler ??= createHandler({ send: require('../modules/webhooksender'), wait: delayed.wait, logger: global.logger })
    return delayed.track(handler(...args))
  }
}
