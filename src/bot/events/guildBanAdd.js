const { Events, AuditLogEvent } = require('discord.js')
const { findAuditEntry } = require('../utils/auditLog')
const { getAuthorField, getEmbedFooter, userInfo, idField, reasonText } = require('../utils/embeds')
const { formatUser } = require('../utils/formatUser')

// Discord sometimes writes the ban's audit-log entry a moment after sending the event: when the first
// look finds nothing, the bot looks once more after this long.
const RETRY_MS = 4000
// A ban entry for the user this recent is this ban (a user cannot be banned twice without an unban).
const MAX_AGE_MS = 60000

// A ban, with who banned and why from the audit log. Without an entry the ban is still logged, with
// an unknown perpetrator.
function createHandler ({ send, findEntry = findAuditEntry, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, logger }) {
  return async ban => {
    const { guild, user } = ban
    const since = now()
    const look = () => findEntry(guild, { type: AuditLogEvent.MemberBanAdd, targetId: user.id, maxAgeMs: MAX_AGE_MS, since }, logger)
    let entry = await look()
    if (!entry) {
      await wait(RETRY_MS)
      entry = await look()
    }
    const perpetrator = entry?.executor ?? null
    await send({
      guildID: guild.id,
      eventName: 'guildBanAdd',
      embeds: [{
        author: getAuthorField(user),
        description: `${formatUser(user)} was banned`,
        fields: [
          { name: 'User Information', value: userInfo(user) },
          { name: 'Reason', value: reasonText(entry?.reason ?? ban.reason) },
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
  on: Events.GuildBanAdd,
  guildId: ban => ban.guild.id,
  settingsName: 'guildBanAdd',
  createHandler,
  RETRY_MS,
  handle: (...args) => {
    handler ??= createHandler({ send: require('../modules/webhooksender'), logger: global.logger })
    return handler(...args)
  }
}
