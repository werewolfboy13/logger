// The server invites as last seen, kept in Redis, so a join can be matched to the invite whose use
// count went up. Stored under `linvites-<guild id>` (the l avoids old eris-era entries) as a JSON list
// of { code (encrypted), channel (id), uses ("3", or "3/10" with a maximum) }.
// Upstream's expiry, kept as it was: 10,800,000 seconds (about 125 days); every join rewrites it.
const TTL_SECONDS = 10800000

// How long a deleted invite still counts as just deleted: enough for the join to arrive and the
// server's invites to be fetched.
const RECENT_DELETE_MS = 30000
// A code as Discord makes them. A cache decrypted with another AES key gives garbage, not an error.
const CODE = /^[\w-]+$/

function createInviteCache ({ redis, aes, now = Date.now }) {
  const key = guildId => `linvites-${guildId}`

  // Changes to one server's cache run one at a time, so two changes cannot read the same list and
  // the later write drop the earlier change. (One process runs every shard.)
  const queues = new Map()
  function serial (guildId, run) {
    const result = (queues.get(guildId) ?? Promise.resolve()).then(run)
    const tail = result.catch(() => {})
    queues.set(guildId, tail)
    tail.then(() => { if (queues.get(guildId) === tail) queues.delete(guildId) })
    return result
  }

  // Invites Discord said were deleted, with when, kept RECENT_DELETE_MS in memory (see findUsedInvite).
  // Each note sweeps out the expired ones, so this holds only the last moments' deletes.
  const deleted = new Map() // guild id -> Map(code -> time)
  function sweep (guildId) {
    const codes = deleted.get(guildId)
    if (!codes) return
    for (const [code, at] of codes) if (now() - at > RECENT_DELETE_MS) codes.delete(code)
    if (!codes.size) deleted.delete(guildId)
  }
  function noteDeleted (guildId, code) {
    for (const id of [...deleted.keys()]) sweep(id)
    const codes = deleted.get(guildId) ?? new Map()
    codes.set(code, now())
    deleted.set(guildId, codes)
  }
  function recentlyDeleted (guildId) {
    sweep(guildId)
    return new Set(deleted.get(guildId)?.keys() ?? [])
  }

  // Strips an invite to what is kept. Takes a discord.js Invite or an entry already stripped.
  function formatInvite (invite, doEncrypt) {
    if (!invite) throw new Error('Invite given to be stripped is null-ish')
    const channel = typeof invite.channel === 'string' ? invite.channel : (invite.channelId ?? invite.channel?.id ?? null)
    const uses = typeof invite.uses === 'string' ? invite.uses : `${invite.uses ?? 0}${invite.maxUses ? `/${invite.maxUses}` : ''}`
    return { code: doEncrypt ? aes.encrypt(invite.code) : invite.code, channel, uses }
  }

  // The cached invites with their codes readable, or [] when nothing is cached or it cannot be read
  // (an AES key change, a damaged entry, the same code twice): the next join refills it.
  async function getCachedInvites (guildId) {
    const stored = await redis.get(key(guildId))
    if (!stored) return []
    try {
      const invites = JSON.parse(stored).map(invite => ({ ...invite, code: aes.decrypt(invite.code) }))
      const codes = new Set(invites.map(i => i.code))
      if (codes.size !== invites.length || !invites.every(i => typeof i.code === 'string' && CODE.test(i.code))) return []
      return invites
    } catch {
      return []
    }
  }

  function write (guildId, invites) {
    return redis.set(key(guildId), JSON.stringify(invites.map(i => formatInvite(i, true))), 'EX', TTL_SECONDS)
  }

  // Replaces the cache with these invites (stripped, codes readable).
  function cacheInvitesWhole (guildId, invites) {
    return serial(guildId, () => write(guildId, invites))
  }

  function insertInvite (guildId, invite) {
    return serial(guildId, async () => {
      const invites = (await getCachedInvites(guildId)).filter(i => i.code !== invite.code)
      invites.push(formatInvite(invite, false))
      await write(guildId, invites)
    })
  }

  function deleteInvite (guildId, code) {
    return serial(guildId, async () => {
      const invites = await getCachedInvites(guildId)
      const left = invites.filter(i => i.code !== code)
      if (left.length !== invites.length) await write(guildId, left)
    })
  }

  // Queued too, so a change already waiting cannot write the cache back after it is deleted.
  function deleteInvites (guildId) {
    return serial(guildId, () => redis.del(key(guildId)))
  }

  // queued(): servers with changes queued or running (tests).
  return { formatInvite, getCachedInvites, cacheInvitesWhole, insertInvite, deleteInvite, deleteInvites, noteDeleted, recentlyDeleted, queued: () => queues.size }
}

// "3/10" → { uses: 3, max: 10 }; "3" → { uses: 3, max: 0 } (no maximum).
function parseUses (uses) {
  const [count, max] = String(uses).split('/')
  return { uses: Number(count) || 0, max: Number(max) || 0 }
}

// The invite a new member used, by comparing the server's invites now (current) with the cached ones.
// Candidates: invites whose use count went up, and cached invites that are gone, were at their last
// use, and that Discord just said were deleted (deletedCodes; it deletes an invite at its last use).
// Returns { invite } when there is exactly one candidate (else null), and unsure: true when there are
// several (joins at the same time, or a cache out of date), so no guess is shown.
function findUsedInvite (current, cached, deletedCodes = new Set()) {
  const before = new Map(cached.map(i => [i.code, parseUses(i.uses).uses]))
  const increased = current.filter(i => before.has(i.code) && parseUses(i.uses).uses > before.get(i.code))
  const now = new Set(current.map(i => i.code))
  const spent = cached.filter(i => {
    if (now.has(i.code) || !deletedCodes.has(i.code)) return false
    const { uses, max } = parseUses(i.uses)
    return max > 0 && uses + 1 === max
  }).map(i => ({ ...i, uses: `${parseUses(i.uses).max}/${parseUses(i.uses).max}` }))
  const candidates = [...increased, ...spent]
  if (candidates.length > 1) return { invite: null, unsure: true }
  return { invite: candidates[0] ?? null, unsure: false }
}

let botCache = null
function bot () {
  botCache ??= createInviteCache({ redis: global.redis, aes: require('../../db/aes') })
  return botCache
}

module.exports = {
  createInviteCache,
  RECENT_DELETE_MS,
  parseUses,
  findUsedInvite,
  formatInvite: (...a) => bot().formatInvite(...a),
  getCachedInvites: (...a) => bot().getCachedInvites(...a),
  cacheInvitesWhole: (...a) => bot().cacheInvitesWhole(...a),
  insertInvite: (...a) => bot().insertInvite(...a),
  deleteInvite: (...a) => bot().deleteInvite(...a),
  deleteInvites: (...a) => bot().deleteInvites(...a),
  noteDeleted: (...a) => bot().noteDeleted(...a),
  recentlyDeleted: (...a) => bot().recentlyDeleted(...a)
}
