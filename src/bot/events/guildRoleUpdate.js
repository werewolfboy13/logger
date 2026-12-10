const { Events, AuditLogEvent } = require('discord.js')
const markdownEscape = require('markdown-escape')
const { findAuditEntry, changesFit } = require('../utils/auditLog')
const { getAuthorField, idField } = require('../utils/embeds')
const { colorOf, intToHex } = require('../utils/changeLogs')
const { permissionNames } = require('../utils/permissions')
const { truncate } = require('../utils/messageText')

// How old (from the event) a role-update entry may be to count as this one, as upstream (3 s).
const MAX_AGE_MS = 3000
// When the first look finds no entry, the bot looks once more after this long. Upstream always waited
// 1 s before its one look.
const RETRY_MS = 3000

// The main colour in a `colors` audit-log change ({ primary_color, secondary_color, tertiary_color }),
// in case Discord logs a colour edit under that key rather than `color`.
const primaryColor = v => v !== null && typeof v === 'object' ? v.primary_color : v

// What is compared, in the order the fields are shown: [property, field name, audit-log change keys,
// how a value is shown]. A key is a name, or [name, (value) => the setting's value] when the audit-log
// value is shaped otherwise. Changes with no audit-log key (managed, and the emoji, which Discord's
// audit log has no key for in discord-api-types) match any entry for the role that does not change a
// setting that did not change, but only when nothing with a key changed (no other setting, nor the
// permissions): an entry for such an event has that key. Like upstream, the role's flags are not
// compared, nor the second and third colours of a gradient role (only the main colour).
const PROPS = [
  ['name', 'Name', ['name'], v => markdownEscape(v ?? '', ['angle brackets'])],
  ['color', 'Color', ['color', ['colors', primaryColor]], intToHex],
  ['hoist', 'Hoist', ['hoist'], String],
  ['mentionable', 'Mentionable', ['mentionable'], String],
  ['icon', 'Icon', ['icon_hash', 'icon'], v => v ?? 'None'],
  ['unicodeEmoji', 'Unicode Emoji', [], v => v ?? 'None'],
  ['managed', 'Managed', [], String]
]
// A setting's value when Discord sends a change of it with no new value (reset to its default).
const MISSING = { hoist: false, mentionable: false }

// A role changed: its name, colour, display settings or permissions, with who changed it from the
// audit log (or an unknown perpetrator). Like upstream, a change only of the role's position (dragging
// roles fires one update per role moved) or of its tags is not logged.
//
// role is discord.js's cached role, which it changes in place when the next update arrives, so what is
// compared is copied first, before any wait.
function createHandler ({ send, findEntry = findAuditEntry, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, logger }) {
  return async (oldRole, role) => {
    const state = stateOf(role)
    const was = stateOf(oldRole)
    const since = now()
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

    // The entry for this change: it changes a setting that changed here, to the value it has now (see
    // changesFit). So in a burst of edits to the same role (dragging the colour picker, or two people
    // renaming it moments apart) each log is credited to the entry with its own value; one Discord sent
    // without a new value (a cleared icon, hoist turned off, no permissions) is read as clearing it.
    const fits = new Map()
    for (const [prop, , ks, show] of changed) {
      for (const [k, read] of ks.map(keyOf)) fits.set(k, v => show(read(prop in MISSING ? v ?? MISSING[prop] : v)) === show(state[prop]))
    }
    if (state.permissions !== was.permissions) fits.set('permissions', v => String(v ?? '0') === String(state.permissions))
    const anyEntry = changed.every(([, , k]) => !k.length) && state.permissions === was.permissions
    // With a change that has no key, the settings that did not change: an entry changing one of them is
    // not for this event. A `colors` change counts only when it changes the main colour.
    const unchanged = new Map()
    for (const [prop, , ks, show] of PROPS) {
      if (state[prop] !== was[prop]) continue
      for (const k of ks) {
        if (!Array.isArray(k)) unchanged.set(k)
        else unchanged.set(k[0], c => show(k[1](c.old)) !== show(k[1](c.new)))
      }
    }
    if (state.permissions === was.permissions) unchanged.set('permissions')
    const look = () => findEntry(guild, {
      type: AuditLogEvent.RoleUpdate,
      targetId: role.id,
      maxAgeMs: MAX_AGE_MS,
      since,
      matches: e => changesFit(e, fits, anyEntry, unchanged)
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

// [audit-log key, (value) => the setting's value] for a PROPS key.
const keyOf = k => Array.isArray(k) ? k : [k, v => v]

function stateOf (role) {
  return {
    name: role.name,
    color: colorOf(role),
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
  createHandler,
  RETRY_MS,
  handle: (...args) => {
    handler ??= createHandler({ send: require('../modules/webhooksender'), logger: global.logger })
    return handler(...args)
  }
}
