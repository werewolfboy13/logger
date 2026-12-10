const { AuditLogEvent, PermissionFlagsBits } = require('discord.js')

// Finds the audit-log entry for something the bot just saw happen (a ban, a kick, a role change), to
// show who did it and why. Discord writes the entry around the same time it sends the event, so only
// recent entries count: an older one is a past action on the same target.
//
// options:
//   type      the AuditLogEvent, or undefined for every type (one fetch for several kinds)
//   targetId  the user, role or channel acted on
//   maxAgeMs  how old the entry may be, measured from `since` (default: now)
//   since     a time in ms; entries older than since - maxAgeMs are ignored
//   limit     how many recent entries to fetch (default 25, so a burst of bans or role changes does
//             not push this one out; it is one request either way)
//   matches   optional (entry) => boolean, a further filter
//
// Resolves to the entry, or null when there is none, or when the bot may not read the audit log or
// Discord fails. Each event decides what to log without one.
async function findAuditEntry (guild, { type, targetId, maxAgeMs, since = Date.now(), limit = 25, matches = () => true }, logger) {
  // Without the permission there is nothing to read; no warning, as this is a server's choice.
  const me = guild.members?.me
  if (me && !me.permissions.has(PermissionFlagsBits.ViewAuditLog)) return null
  let logs
  try {
    logs = await guild.fetchAuditLogs({ type, limit })
  } catch (e) {
    logger?.warn(`Fetching the audit log of ${guild.id} failed: ${e?.code ?? ''} ${e?.message ?? e}`)
    return null
  }
  for (const entry of logs.entries.values()) {
    if (entry.targetId !== targetId) continue
    if (type !== undefined && entry.action !== type) continue
    if (since - entry.createdTimestamp > maxAgeMs) continue
    if (!matches(entry)) continue
    return entry
  }
  return null
}

// One change of an audit-log entry ({ key, old, new }, e.g. key '$add' for added roles), or undefined.
function changeOf (entry, key) {
  return entry?.changes?.find(c => c.key === key)
}

// Whether an entry's changes fit a change the bot saw.
//
// fits maps each audit-log key that changed to a test of one change of that key ({ key, old, new }):
// whether that change is this one (against the settings as copied at the event, before and after).
// discord.js leaves `new` out when Discord sends no new value (a value cleared, such as a topic or an
// icon removed), and `old` when it sends no old value; each test reads a missing value as cleared, and
// compares an old value only when the entry has one. So of two people who changed the same setting
// moments apart, each is credited only with their own change, and a quick revert (A sets X, B tries Y
// and sets X back) is not credited for the first change, as its old value differs.
//
// options:
//   optional  keys in fits that Discord may or may not log (a role's emoji, a server's features): when
//             an entry has one, its change must fit too, but it does not count as having a key of this
//             event, which only the other keys do.
//   anyKey    only changes with no key (or only optional keys) were seen, so an entry with none of the
//             other keys may still be this one. (When a setting with a key changed too, the entry for
//             the event has that key, so the caller leaves anyKey off.) Such an entry must not change
//             a setting that did not change here.
//   unchanged maps the audit-log keys of the settings that did not change here to a test of whether a
//             change of that key alters the setting ((change) => boolean; by default any change of the
//             key does). An entry for this event cannot have changed a setting the event shows as
//             unchanged. Used only with anyKey.
function changesFit (entry, fits, { optional = new Set(), anyKey = false, unchanged = new Map() } = {}) {
  const changes = entry.changes ?? []
  const shared = changes.filter(c => fits.has(c.key))
  if (!shared.every(c => fits.get(c.key)(c))) return false
  if (shared.some(c => !optional.has(c.key))) return true
  return anyKey && !changes.some(c => unchanged.has(c.key) && (unchanged.get(c.key)?.(c) ?? true))
}

// A fits test (see changesFit) for a setting: read turns an audit-log value into the setting's value
// (a missing one included), and same compares two values of the setting. The new value must be the
// setting as it is now, and the old one, when the entry has it, as it was.
function fitsSetting ({ now, was, read = v => v, same = (a, b) => a === b }) {
  return c => same(read(c.new), now) && (!('old' in c) || same(read(c.old), was))
}

module.exports = { findAuditEntry, changeOf, changesFit, fitsSetting, AuditLogEvent }
