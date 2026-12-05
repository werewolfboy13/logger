const { Events, PermissionFlagsBits } = require('discord.js')
const { findUsedInvite } = require('../modules/invitecache')
const { getAuthorField, userInfo, idField } = require('../utils/embeds')

// A member joined: who, how old the account is, the member count, and the invite used when the bot
// can tell (it compares the server's invites with the cached ones, which needs Manage Server).
function createHandler ({ inviteCache, send, logger, now = Date.now }) {
  return async member => {
    const { guild, user } = member
    const fields = [
      { name: 'Name', value: userInfo(member) },
      { name: 'Joined At', value: `<t:${Math.round((member.joinedTimestamp ?? now()) / 1000)}:F>` },
      { name: 'Account Age', value: `**${Math.floor((now() - user.createdTimestamp) / 86400000)}** days`, inline: true },
      { name: 'Member Count', value: guild.memberCount.toLocaleString(), inline: true }
    ]
    const invite = await inviteUsed(member, inviteCache, logger)
    if (invite) fields.push({ name: 'Invite Used', value: invite, inline: true })
    fields.push(idField({ Member: member.id, Guild: guild.id }))
    await send({
      guildID: guild.id,
      eventName: 'guildMemberAdd',
      embeds: [{
        author: getAuthorField(user),
        description: `<@${member.id}> joined`,
        fields,
        color: 65280
      }]
    })
  }
}

// How the member got in, or null when unknown. Refreshes the cached invites for the next join.
async function inviteUsed (member, inviteCache, logger) {
  const { guild } = member
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageGuild)) return null
  try {
    const current = (await guild.invites.fetch({ cache: false })).map(i => inviteCache.formatInvite(i, false))
    const cached = await inviteCache.getCachedInvites(guild.id)
    await inviteCache.cacheInvitesWhole(guild.id, current)
    const used = findUsedInvite(current, cached)
    if (used) return `${used.code} with ${used.uses} uses`
  } catch (e) {
    logger.warn(`Finding the invite used to join ${guild.id} failed: ${e?.code ?? ''} ${e?.message ?? e}`)
    return null
  }
  if (member.user.bot) return 'OAuth flow'
  if (guild.vanityURLCode) return 'Server vanity'
  return null
}

let handler = null
module.exports = {
  on: Events.GuildMemberAdd,
  guildId: member => member.guild.id,
  settingsName: 'guildMemberAdd',
  createHandler,
  handle: (...args) => {
    handler ??= createHandler({ inviteCache: require('../modules/invitecache'), send: require('../modules/webhooksender'), logger: global.logger })
    return handler(...args)
  }
}
