const { Events, AuditLogEvent } = require('discord.js')
const { findAuditEntry } = require('../utils/auditLog')
const { getAuthorField, idField, reasonText } = require('../utils/embeds')
const { truncate } = require('../utils/messageText')

// How old (from the event) a role-create entry may be to count as this one, as upstream (3 s).
const MAX_AGE_MS = 3000
// When the first look finds no entry, the bot looks once more after this long: Discord sometimes
// writes the entry a moment after the event. Shutdown cuts the wait short (see modules/delayedWork) and
// waits for the role to be logged.
const RETRY_MS = 3000

// A role was created, with who created it from the audit log. Without an entry it is logged with an
// unknown perpetrator.
//
// Differences from upstream:
// - A bot's own role (created when the bot joins) is logged with Type "Bot". Upstream built that log
//   but never sent it, and spotted bot roles by a member whose username was the role's name.
// - The audit-log reason gets its own field. Upstream wrote it over the Type field.
function createHandler ({ send, findEntry = findAuditEntry, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, logger }) {
  return async (role, snapshot) => {
    const { guild } = role
    const since = snapshot?.since ?? now()
    // discord.js changes the cached role in place on a later update (a rename during the lookup), so
    // what is shown is read now, before any wait.
    const name = snapshot ? snapshot.name : role.name
    const isBotRole = snapshot ? snapshot.isBotRole : Boolean(role.managed && role.tags?.botId)
    const look = () => findEntry(guild, { type: AuditLogEvent.RoleCreate, targetId: role.id, maxAgeMs: MAX_AGE_MS, since }, logger)
    let entry = await look()
    if (!entry) {
      await wait(RETRY_MS)
      entry = await look()
    }
    const perpetrator = entry?.executor ?? null
    const fields = [
      { name: 'Name', value: truncate(name, 1000) },
      { name: 'Type', value: isBotRole ? 'Bot' : 'User' }
    ]
    if (entry?.reason) fields.push({ name: 'Reason', value: reasonText(entry.reason) })
    fields.push(idField({ Role: role.id, Perpetrator: perpetrator?.id ?? entry?.executorId ?? (isBotRole ? 'Automatically created by invite' : 'Unknown') }))
    await send({
      guildID: guild.id,
      eventName: 'guildRoleCreate',
      embeds: [{
        ...(perpetrator ? { author: getAuthorField(perpetrator) } : {}),
        description: 'A role was created',
        fields
      }]
    })
  }
}

let handler = null
module.exports = {
  on: Events.GuildRoleCreate,
  guildId: role => role.guild.id,
  settingsName: 'guildRoleCreate',
  capture: role => ({ name: role.name, isBotRole: Boolean(role.managed && role.tags?.botId), since: Date.now() }),
  createHandler,
  RETRY_MS,
  handle: (...args) => {
    const delayed = require('../modules/delayedWork').botDelayedWork()
    handler ??= createHandler({ send: require('../modules/webhooksender'), wait: delayed.wait, logger: global.logger })
    return delayed.track(handler(...args))
  }
}
