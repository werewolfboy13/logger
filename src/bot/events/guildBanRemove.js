const { Events, AuditLogEvent } = require('discord.js')
const { findAuditEntry } = require('../utils/auditLog')
const { getAuthorField, getEmbedFooter, userInfo, idField, reasonText } = require('../utils/embeds')
const { formatUser } = require('../utils/formatUser')

// An unban entry for the user this recent is this unban.
const MAX_AGE_MS = 10000

// An unban, with who unbanned and why when the audit log has it; logged either way.
function createHandler ({ send, findEntry = findAuditEntry, now = Date.now, logger }) {
  return async ban => {
    const { guild, user } = ban
    const entry = await findEntry(guild, { type: AuditLogEvent.MemberBanRemove, targetId: user.id, maxAgeMs: MAX_AGE_MS, since: now() }, logger)
    const perpetrator = entry?.executor ?? null
    await send({
      guildID: guild.id,
      eventName: 'guildBanRemove',
      embeds: [{
        author: getAuthorField(user),
        description: `${formatUser(user)} was unbanned`,
        fields: [
          { name: 'User Information', value: userInfo(user) },
          { name: 'Reason', value: reasonText(entry?.reason) },
          idField({ User: user.id, Perpetrator: perpetrator?.id ?? 'Unknown' })
        ],
        ...(perpetrator ? { footer: getEmbedFooter(perpetrator) } : {}),
        color: 3553599
      }]
    })
  }
}

let handler = null
module.exports = {
  on: Events.GuildBanRemove,
  guildId: ban => ban.guild.id,
  userId: ban => ban.user.id,
  settingsName: 'guildBanRemove',
  createHandler,
  handle: (...args) => {
    handler ??= createHandler({ send: require('../modules/webhooksender'), logger: global.logger })
    return handler(...args)
  }
}
