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
//   onFail    optional () => void, called when the log was not read: the bot may not read it, or
//             Discord failed. It is not called when the log was read and no entry fits. It must
//             not throw: findAuditEntry does not catch it, so a throw would reject the lookup.
//
// Resolves to the entry, or null when there is none, or when the bot may not read the audit log or
// Discord fails (onFail tells these apart). Each event decides what to log without one.
async function findAuditEntry (guild, { type, targetId, maxAgeMs, since = Date.now(), limit = 25, matches = () => true, onFail = () => {} }, logger) {
  // Without the permission there is nothing to read; no warning, as this is a server's choice.
  const me = guild.members?.me
  if (me && !me.permissions.has(PermissionFlagsBits.ViewAuditLog)) {
    onFail()
    return null
  }
  let logs
  try {
    logs = await guild.fetchAuditLogs({ type, limit })
  } catch (e) {
    logger?.warn(`Fetching the audit log of ${guild.id} failed: ${e?.code ?? ''} ${e?.message ?? e}`)
    onFail()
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
//   unchanged maps the audit-log keys of the settings the event shows unchanged to a test of one change
//             of that key: whether it leaves the setting as it is (by value, so a change listed from V to
//             V, a no-op, does). An entry for this event cannot have changed a setting the event shows
//             unchanged, so an entry with a change that fails its test is not this one, whatever else it
//             has: of two people who made the same change moments apart, one together with another
//             setting, each is credited only with their own.
//   optional  keys in fits that an entry for this event may or may not have: settings Discord may or may
//             not log (a role's emoji, a server's features), and changed settings that are not shown (a
//             server's settings in guildUpdate's HELD, a role's flags, the second and third colours of a
//             role), and a server's widget turned on from not known beside another change. When an entry
//             has one, its change must fit too, but it does not count as having a key of this event,
//             which only the other keys do.
//   anyKey    only changes with no key (or only optional keys) were seen, so an entry with none of the
//             other keys may still be this one. (When a setting with a key changed too, the entry for
//             the event has that key, so the caller leaves anyKey off.)
function changesFit (entry, fits, { unchanged = new Map(), optional = new Set(), anyKey = false } = {}) {
  const changes = entry.changes ?? []
  if (changes.some(c => unchanged.has(c.key) && !unchanged.get(c.key)(c))) return false
  const shared = changes.filter(c => fits.has(c.key))
  if (!shared.every(c => fits.get(c.key)(c))) return false
  if (shared.some(c => !optional.has(c.key))) return true
  return anyKey
}

// A fits test (see changesFit) for a setting: read turns an audit-log value into the setting's value
// (a missing one included), and same compares two values of the setting. The new value must be the
// setting as it is now, and the old one, when the entry has it, as it was. With now and was the same,
// it is the test for a setting held unchanged.
function fitsSetting ({ now, was, read = v => v, same = (a, b) => a === b }) {
  return c => same(read(c.new), now) && (!('old' in c) || same(read(c.old), was))
}

// A permission bit field from an audit-log value (a string of digits; a missing one is none), or null
// when it is not one.
function bitsOf (v) {
  if (v === undefined || v === null) return 0n
  try {
    return BigInt(v)
  } catch {
    return null
  }
}

// A fits test (see changesFit) for a permission bit field (BigInt now and was). The new value must be
// the bit field as it is now, in full. The old value, when the entry has it, is compared only on the bits
// the entry changes: those must be bits the event shows changed, and the entry must change at least one
// when any changed. The bot's copy of the old bit field can be stale (Discord can change permissions on
// its side, as when it split Pin Messages from Manage Messages, without an update the bot sees), so the
// old value is not compared in full; a revert that passes through a value differing in other bits (A
// grants X, B grants Y and takes it back) still does not fit. With now and was the same, it is the test
// for a bit field held unchanged: the entry may not change any bit.
function fitsBits ({ now, was }) {
  const changed = now ^ was
  return c => {
    if (bitsOf(c.new) !== now) return false
    if (!('old' in c)) return true
    const old = bitsOf(c.old)
    if (old === null) return false
    const diff = old ^ now
    return (diff & ~changed) === 0n && (changed === 0n || diff !== 0n)
  }
}

module.exports = { findAuditEntry, changeOf, changesFit, fitsSetting, fitsBits, bitsOf, AuditLogEvent }
