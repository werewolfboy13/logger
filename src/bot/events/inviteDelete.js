const { Events } = require('discord.js')

// Discord deletes an invite when its last use is spent, sometimes before the join arrives. The cache
// keeps it this long, so the join can still be matched to it (guildMemberAdd refreshes the cache), and
// the delete is noted at once, so the join knows the invite was spent and not left over. When shutdown
// cuts the wait short (see modules/delayedWork), the invite stays cached: a join handled during shutdown
// can still be matched to it, instead of being credited to the vanity URL. The leftover entry is
// harmless after a restart: the note that it was deleted is gone with the old process, so it is never
// taken as spent, and the next join's refresh drops it.
const DELAY_MS = 2000

// Removes a deleted invite from the cache, in every server. Nothing is logged.
function createHandler ({ inviteCache, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  return async invite => {
    const guildId = invite.guild?.id
    if (!guildId) return
    inviteCache.noteDeleted(guildId, invite.code)
    if (await wait(DELAY_MS) === true) return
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
