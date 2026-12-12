const { Events, AuditLogEvent } = require('discord.js')
const { findAuditEntry } = require('../utils/auditLog')
const { getAuthorField, getEmbedFooter, userInfo, idField, reasonText } = require('../utils/embeds')
const { formatUser } = require('../utils/formatUser')

// Discord sometimes writes the ban's audit-log entry a moment after sending the event: when the first
// look finds nothing, the bot looks once more after this long. Shutdown cuts the wait short (see
// modules/delayedWork) and waits for the ban to be logged.
const RETRY_MS = 4000
// How old (from the event) a ban entry for the user may be to count as this ban: tight on the first
// look, so a softban moments before is not taken for it; wider on the second, for an entry Discord
// wrote late (by then the newest entry, listed first, is this ban). When shutdown cuts the wait short,
// a late entry may not be written yet, so the second look stays tight: an older ban of the same user
// is not taken for this one, and the ban is logged with an unknown perpetrator instead.
const FIRST_LOOK_MAX_AGE_MS = 3000
const MAX_AGE_MS = 15000

// A ban, with who banned and why from the audit log. Without an entry the ban is still logged, with
// an unknown perpetrator.
function createHandler ({ send, findEntry = findAuditEntry, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, logger }) {
  return async ban => {
    const { guild, user } = ban
    const since = now()
    const look = maxAgeMs => findEntry(guild, { type: AuditLogEvent.MemberBanAdd, targetId: user.id, maxAgeMs, since }, logger)
    let entry = await look(FIRST_LOOK_MAX_AGE_MS)
    if (!entry) {
      const cutShort = await wait(RETRY_MS) === true
      entry = await look(cutShort ? FIRST_LOOK_MAX_AGE_MS : MAX_AGE_MS)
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
  userId: ban => ban.user.id,
  settingsName: 'guildBanAdd',
  createHandler,
  RETRY_MS,
  handle: (...args) => {
    const delayed = require('../modules/delayedWork').botDelayedWork()
    handler ??= createHandler({ send: require('../modules/webhooksender'), wait: delayed.wait, logger: global.logger })
    return delayed.track(handler(...args))
  }
}
