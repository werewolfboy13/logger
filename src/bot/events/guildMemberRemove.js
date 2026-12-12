const { Events, AuditLogEvent } = require('discord.js')
const { findAuditEntry } = require('../utils/auditLog')
const { getAuthorField, getEmbedFooter, userInfo, idField, reasonText, timeAndAgo } = require('../utils/embeds')
const { formatUser } = require('../utils/formatUser')
const { canPost } = require('../utils/logSettings')
const { truncate } = require('../utils/messageText')

// A kick entry for the member this recent is this removal. Short, so a past kick of someone who came
// back and left on their own is not shown as a kick.
const KICK_MAX_AGE_MS = 10000

// A member left or was kicked. A kick (an audit-log entry says so) is logged as guildMemberKick,
// anything else as guildMemberRemove; each has its own log setting, so this runs ungated and checks
// them itself, fetching the audit log only when one of them is logged.
function createHandler ({ client, cacheGuild, send, findEntry = findAuditEntry, now = Date.now, logger }) {
  return async member => {
    const { guild } = member
    if (member.id === client.user.id) return // the bot was removed: guildDelete handles it
    if (!client.guildSettingsCache[guild.id]) await cacheGuild(guild.id)
    const settings = client.guildSettingsCache[guild.id]
    if (!settings || settings.isUserIgnored?.(member.id)) return
    if (!canPost(client, settings, 'guildMemberKick') && !canPost(client, settings, 'guildMemberRemove')) return

    const kick = await findEntry(guild, { type: AuditLogEvent.MemberKick, targetId: member.id, maxAgeMs: KICK_MAX_AGE_MS, since: now() }, logger)
    const user = member.user
    const fields = [{ name: 'User Information', value: userInfo(member) }]
    // A member discord.js did not have cached arrives partial: its roles and join date are unknown.
    if (!member.partial) {
      const roles = member.roles.cache.filter(r => r.id !== guild.id).sort((a, b) => b.position - a.position).map(r => r.name)
      fields.push({ name: 'Roles', value: roles.length ? truncate(roles.join(', '), 1000) : 'None' })
      if (member.joinedTimestamp) fields.push({ name: 'Joined At', value: timeAndAgo(member.joinedTimestamp) })
    }
    fields.push({ name: 'Created At', value: timeAndAgo(user.createdTimestamp) })
    if (kick) fields.push({ name: 'Reason', value: reasonText(kick.reason) })
    fields.push(idField(kick ? { User: member.id, Perpetrator: kick.executor?.id ?? kick.executorId ?? 'Unknown' } : { User: member.id }))

    await send({
      guildID: guild.id,
      eventName: kick ? 'guildMemberKick' : 'guildMemberRemove',
      embeds: [{
        author: getAuthorField(member),
        description: `${formatUser(member)} ${kick ? 'was kicked' : 'left the server'}`,
        fields,
        ...(kick?.executor ? { footer: getEmbedFooter(kick.executor) } : {}),
        color: 16711680
      }]
    })
  }
}

let handler = null
module.exports = {
  on: Events.GuildMemberRemove,
  createHandler,
  handle: (...args) => {
    handler ??= createHandler({
      client: global.bot,
      cacheGuild: require('../utils/cacheGuild'),
      send: require('../modules/webhooksender'),
      logger: global.logger
    })
    return handler(...args)
  }
}
