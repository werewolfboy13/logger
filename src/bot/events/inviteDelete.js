const { Events } = require('discord.js')

// Discord deletes an invite when its last use is spent, sometimes before the join arrives. The cache
// keeps it this long, so the join can still be matched to it (guildMemberAdd refreshes the cache).
const DELAY_MS = 2000

// Removes a deleted invite from the cache, in every server. Nothing is logged.
function createHandler ({ inviteCache, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  return async invite => {
    const guildId = invite.guild?.id
    if (!guildId) return
    await wait(DELAY_MS)
    await inviteCache.deleteInvite(guildId, invite.code)
  }
}

let handler = null
module.exports = {
  on: Events.InviteDelete,
  createHandler,
  DELAY_MS,
  handle: (...args) => {
    handler ??= createHandler({ inviteCache: require('../modules/invitecache') })
    return handler(...args)
  }
}
