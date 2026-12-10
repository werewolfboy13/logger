const { Events, AuditLogEvent } = require('discord.js')
const { findAuditEntry } = require('../utils/auditLog')
const { getAuthorField, idField, reasonText } = require('../utils/embeds')
const { colorOf } = require('../utils/changeLogs')
const { truncate } = require('../utils/messageText')

// How old (from the event) a role-delete entry may be to count as this one, as upstream (3 s).
const MAX_AGE_MS = 3000
// When the first look finds no entry, the bot looks once more after this long. Shutdown cuts the
// wait short (see modules/delayedWork) and waits for the change to be logged.
const RETRY_MS = 3000

// A role was deleted, with who deleted it and why from the audit log.
//
// Without an entry it is still logged. Upstream then named the perpetrator "Deletion upon member
// leaving" (Discord deletes a bot's own role, with no entry, when the bot leaves); this says so only for
// a bot's role and "Unknown" otherwise. Upstream sent nothing when the audit-log fetch failed; here a
// failed fetch is logged like a missing entry (this handler does not tell them apart).
function createHandler ({ send, findEntry = findAuditEntry, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, logger }) {
  return async role => {
    const { guild } = role
    const since = now()
    const look = () => findEntry(guild, { type: AuditLogEvent.RoleDelete, targetId: role.id, maxAgeMs: MAX_AGE_MS, since }, logger)
    let entry = await look()
    if (!entry) {
      await wait(RETRY_MS)
      entry = await look()
    }
    const perpetrator = entry?.executor ?? null
    const unknown = role.managed && role.tags?.botId ? 'Deletion upon member leaving' : 'Unknown'
    await send({
      guildID: guild.id,
      eventName: 'guildRoleDelete',
      embeds: [{
        ...(perpetrator ? { author: getAuthorField(perpetrator) } : {}),
        description: 'A role was deleted',
        fields: [
          { name: 'Name', value: truncate(role.name, 1000) },
          { name: 'Reason', value: entry?.reason ? reasonText(entry.reason) : 'None.' },
          idField({ Role: role.id, Perpetrator: perpetrator?.id ?? entry?.executorId ?? unknown })
        ],
        color: colorOf(role) || 3553599
      }]
    })
  }
}

let handler = null
module.exports = {
  on: Events.GuildRoleDelete,
  guildId: role => role.guild.id,
  settingsName: 'guildRoleDelete',
  createHandler,
  RETRY_MS,
  handle: (...args) => {
    const delayed = require('../modules/delayedWork').botDelayedWork()
    handler ??= createHandler({ send: require('../modules/webhooksender'), wait: delayed.wait, logger: global.logger })
    return delayed.track(handler(...args))
  }
}
