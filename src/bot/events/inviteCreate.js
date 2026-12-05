const { Events } = require('discord.js')

// Keeps the invite cache current in every server, logged or not, so a join can be matched to its
// invite (see guildMemberAdd). Nothing is logged.
function createHandler ({ inviteCache }) {
  return async invite => {
    const guildId = invite.guild?.id
    if (!guildId) return
    await inviteCache.insertInvite(guildId, invite)
  }
}

let handler = null
module.exports = {
  on: Events.InviteCreate,
  createHandler,
  handle: (...args) => {
    handler ??= createHandler({ inviteCache: require('../modules/invitecache') })
    return handler(...args)
  }
}
