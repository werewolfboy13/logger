const { Events } = require('discord.js')

// Discord deletes an invite when its last use is spent, sometimes before the join arrives. The cache
// keeps it this long, so the join can still be matched to it (guildMemberAdd refreshes the cache), and
// the delete is noted at once, so the join knows the invite was spent and not left over. Shutdown cuts
// the wait short (see modules/delayedWork), so the invite is still removed before Redis closes.
const DELAY_MS = 2000

// Removes a deleted invite from the cache, in every server. Nothing is logged.
function createHandler ({ inviteCache, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  return async invite => {
    const guildId = invite.guild?.id
    if (!guildId) return
    inviteCache.noteDeleted(guildId, invite.code)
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
    const delayed = require('../modules/delayedWork').botDelayedWork()
    handler ??= createHandler({ inviteCache: require('../modules/invitecache'), wait: delayed.wait })
    return delayed.track(handler(...args))
  }
}
