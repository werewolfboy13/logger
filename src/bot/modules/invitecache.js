// The server invites as last seen, kept in Redis, so a join can be matched to the invite whose use
// count went up. Stored under `linvites-<guild id>` (the l avoids old eris-era entries) as a JSON list
// of { code (encrypted), channel (id), uses ("3", or "3/10" with a maximum) }.
// Upstream's expiry, kept as it was: 10,800,000 seconds (about 125 days); every join rewrites it.
const TTL_SECONDS = 10800000

function createInviteCache ({ redis, aes }) {
  const key = guildId => `linvites-${guildId}`

  // Strips an invite to what is kept. Takes a discord.js Invite or an entry already stripped.
  function formatInvite (invite, doEncrypt) {
    if (!invite) throw new Error('Invite given to be stripped is null-ish')
    const channel = typeof invite.channel === 'string' ? invite.channel : (invite.channelId ?? invite.channel?.id ?? null)
    const uses = typeof invite.uses === 'string' ? invite.uses : `${invite.uses ?? 0}${invite.maxUses ? `/${invite.maxUses}` : ''}`
    return { code: doEncrypt ? aes.encrypt(invite.code) : invite.code, channel, uses }
  }

  // The cached invites with their codes readable, or [] when nothing is cached or it cannot be read
  // (an AES key change, a damaged entry): the next join then finds the cache out of date and refills it.
  async function getCachedInvites (guildId) {
    const stored = await redis.get(key(guildId))
    if (!stored) return []
    try {
      return JSON.parse(stored).map(invite => ({ ...invite, code: aes.decrypt(invite.code) }))
    } catch {
      return []
    }
  }

  // Replaces the cache with these invites (stripped, codes readable).
  async function cacheInvitesWhole (guildId, invites) {
    await redis.set(key(guildId), JSON.stringify(invites.map(i => formatInvite(i, true))), 'EX', TTL_SECONDS)
  }

  async function insertInvite (guildId, invite) {
    const invites = (await getCachedInvites(guildId)).filter(i => i.code !== invite.code)
    invites.push(formatInvite(invite, false))
    await cacheInvitesWhole(guildId, invites)
  }

  async function deleteInvite (guildId, code) {
    const invites = await getCachedInvites(guildId)
    const left = invites.filter(i => i.code !== code)
    if (left.length === invites.length) return
    await cacheInvitesWhole(guildId, left)
  }

  async function deleteInvites (guildId) {
    await redis.del(key(guildId))
  }

  return { formatInvite, getCachedInvites, cacheInvitesWhole, insertInvite, deleteInvite, deleteInvites }
}

// "3/10" → { uses: 3, max: 10 }; "3" → { uses: 3, max: 0 } (no maximum).
function parseUses (uses) {
  const [count, max] = String(uses).split('/')
  return { uses: Number(count) || 0, max: Number(max) || 0 }
}

// The invite a new member used, by comparing the server's invites now with the cached ones: the only
// invite whose use count went up, or else the only cached invite that is gone after reaching its last
// use (Discord deletes it). null when that is not certain (several changed, the cache is out of date).
function findUsedInvite (current, cached) {
  const before = new Map(cached.map(i => [i.code, parseUses(i.uses).uses]))
  const increased = current.filter(i => before.has(i.code) && parseUses(i.uses).uses > before.get(i.code))
  if (increased.length === 1) return increased[0]
  if (increased.length > 1) return null
  const now = new Set(current.map(i => i.code))
  const usedUp = cached.filter(i => {
    if (now.has(i.code)) return false
    const { uses, max } = parseUses(i.uses)
    return max > 0 && uses + 1 === max
  })
  if (usedUp.length !== 1) return null
  const { max } = parseUses(usedUp[0].uses)
  return { ...usedUp[0], uses: `${max}/${max}` }
}

let botCache = null
function bot () {
  botCache ??= createInviteCache({ redis: global.redis, aes: require('../../db/aes') })
  return botCache
}

module.exports = {
  createInviteCache,
  parseUses,
  findUsedInvite,
  formatInvite: (...a) => bot().formatInvite(...a),
  getCachedInvites: (...a) => bot().getCachedInvites(...a),
  cacheInvitesWhole: (...a) => bot().cacheInvitesWhole(...a),
  insertInvite: (...a) => bot().insertInvite(...a),
  deleteInvite: (...a) => bot().deleteInvite(...a),
  deleteInvites: (...a) => bot().deleteInvites(...a)
}
