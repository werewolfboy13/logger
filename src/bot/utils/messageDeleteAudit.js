const { AuditLogEvent, PermissionFlagsBits } = require('discord.js')

const DEFAULT_MAX_AGE_MS = 5000
const CACHE_TTL_MS = 10 * 60 * 1000
const MAX_ENTRIES_PER_GUILD = 200

// Matches a messageDelete event to Discord's MessageDelete audit log entry.
//
// Discord only writes a MessageDelete entry when someone other than the author deletes the message,
// and groups repeated deletes by the same moderator against the same author in the same channel into
// one entry whose `extra.count` increments without changing `entry.id` or `entry.createdTimestamp`.
//
// To avoid misattributing a self-delete to an older reused entry while still handling restarts and
// coalesced rapid deletes:
// - We track seen `(entryId -> { count, seenAt })` per guild.
// - A cached entry matches ONLY if its `extra.count > prev.count`, advancing `prev.count` by 1 so
//   two coalesced deletes that incremented `count` by 2 can each claim one increment in turn.
// - An uncached entry within `maxAgeMs` of `since` matches and records `count: 1` (claiming one of
//   the new entry's deletes).
// - An uncached entry older than `maxAgeMs` is NOT matched, but IS seeded with its current `count`
//   so any subsequent reuse (`count` increment) is recognized.
// - Lookups for the same guild are serialized so two concurrent deletes cannot double-claim the same
//   count increment.
function createDeleteAuditTracker ({ maxAgeMs = DEFAULT_MAX_AGE_MS, ttlMs = CACHE_TTL_MS, maxEntries = MAX_ENTRIES_PER_GUILD } = {}) {
  const seenByGuild = new Map() // guildId -> Map<entryId, { count, seenAt }>
  const queueByGuild = new Map() // guildId -> tail Promise

  function serialize (guildId, fn) {
    const prev = queueByGuild.get(guildId) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.catch(() => {})
    queueByGuild.set(guildId, tail)
    tail.then(() => { if (queueByGuild.get(guildId) === tail) queueByGuild.delete(guildId) })
    return run
  }

  function guildCache (guildId, nowMs) {
    let map = seenByGuild.get(guildId)
    if (!map) {
      map = new Map()
      seenByGuild.set(guildId, map)
    }
    for (const [id, info] of map) {
      if (nowMs - info.seenAt > ttlMs) map.delete(id)
    }
    while (map.size > maxEntries) {
      const oldest = map.keys().next().value
      map.delete(oldest)
    }
    return map
  }

  function channelIdOf (entry) {
    return entry?.extra?.channel?.id ?? entry?.extra?.channelId ?? entry?.extra?.channel_id ?? null
  }

  function findDeleter (guild, { targetId, channelId, since = Date.now(), logger }) {
    if (!guild || !targetId || !channelId) return Promise.resolve(null)
    if (guild.members?.me && !guild.members.me.permissions?.has?.(PermissionFlagsBits.ViewAuditLog)) {
      return Promise.resolve(null)
    }
    return serialize(guild.id, async () => {
      let logs
      try {
        logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MessageDelete, limit: 10 })
      } catch (e) {
        logger?.warn?.(`Failed to fetch MessageDelete audit logs for ${guild.id}: ${e?.message ?? e}`)
        return null
      }
      const entries = [...(logs?.entries?.values?.() ?? [])]
      const cache = guildCache(guild.id, since)
      for (const entry of entries) {
        if (String(entry.targetId ?? '') !== String(targetId)) continue
        if (String(channelIdOf(entry) ?? '') !== String(channelId)) continue
        const count = Math.max(1, Number(entry.extra?.count ?? 1))
        const prev = cache.get(entry.id)
        if (prev) {
          if (count > prev.count) {
            cache.delete(entry.id)
            cache.set(entry.id, { count: prev.count + 1, seenAt: since })
            return entry
          }
          continue
        }
        if (Math.abs(since - entry.createdTimestamp) <= maxAgeMs) {
          cache.set(entry.id, { count: 1, seenAt: since })
          return entry
        }
        // Seed unseen stale entry so subsequent reuses (count increments) are detected.
        cache.set(entry.id, { count, seenAt: since })
      }
      return null
    })
  }

  return { findDeleter, cacheSize: guildId => seenByGuild.get(guildId)?.size ?? 0 }
}

let shared = null
function botDeleteAuditTracker () {
  shared ??= createDeleteAuditTracker()
  return shared
}
botDeleteAuditTracker.reset = () => { shared = null }

module.exports = { createDeleteAuditTracker, botDeleteAuditTracker, DEFAULT_MAX_AGE_MS }
