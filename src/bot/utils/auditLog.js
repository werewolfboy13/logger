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

module.exports = { findAuditEntry, changeOf, AuditLogEvent }
