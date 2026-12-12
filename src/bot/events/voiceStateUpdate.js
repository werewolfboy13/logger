const { Events, AuditLogEvent } = require('discord.js')
const { findAuditEntry } = require('../utils/auditLog')
const { voiceChange, channelText } = require('../utils/voiceChange')
const { getEmbedFooter, idField } = require('../utils/embeds')
const { isIgnoredChannel } = require('../utils/logSettings')

// How old (from the event) the audit entry may be, as upstream allowed.
const MAX_AGE_MS = 3000

// A member was server muted or deafened, or had that undone, in the channel they are in, including in
// the same update that moved them into it (as eris did; see voiceChange). discord.js has one
// voiceStateUpdate event for every voice change; this file logs only these.
// As upstream did, it is logged only when the audit log shows who did it: without an entry nothing is
// logged.
function createHandler ({ client, send, findEntry = findAuditEntry, now = Date.now, logger }) {
  return async (oldState, newState, snapshot) => {
    const change = snapshot != null ? snapshot.change : voiceChange(oldState, newState)
    if (!change || (change.mute === null && change.deaf === null)) return
    const since = snapshot?.since ?? now()
    const { guildId, userId, author, memberText, channel, mute, deaf } = change
    if (isIgnoredChannel(client.guildSettingsCache[guildId], channel.id, channel)) return

    // Only an entry for the change seen here counts, not a nickname or timeout change moments before.
    const entry = await findEntry(newState.guild, {
      type: AuditLogEvent.MemberUpdate,
      targetId: userId,
      maxAgeMs: MAX_AGE_MS,
      since,
      matches: e => e.changes?.some(c => (c.key === 'mute' && changedTo(c, mute)) || (c.key === 'deaf' && changedTo(c, deaf)))
    }, logger)
    if (!entry) return

    // "now mute" / "unmute" / "now deaf" / "undeaf", as upstream wrote it.
    const actions = []
    if (mute !== null) actions.push(mute ? 'now mute' : 'unmute')
    if (deaf !== null) actions.push(deaf ? 'now deaf' : 'undeaf')
    const perpetrator = entry.executor ?? null
    const perpetratorId = perpetrator?.id ?? entry.executorId
    await send({
      guildID: guildId,
      eventName: 'voiceStateUpdate',
      embeds: [{
        author,
        description: `**${memberText}** had their voice state updated.`,
        fields: [
          { name: 'Action', value: actions.join(', ') },
          { name: 'Voice Channel', value: channelText(channel) },
          idField({ User: userId, Channel: channel.id, ...(perpetratorId ? { Perpetrator: perpetratorId } : {}) })
        ],
        ...(perpetrator ? { footer: getEmbedFooter(perpetrator) } : {}),
        color: 3553599
      }]
    })
  }
}

// Whether an audit change of a flag could be the change to `value` (null: that flag did not change).
// Discord may leave out a value: then the other one decides, and with neither the key alone does.
function changedTo (change, value) {
  if (value === null) return false
  if (change.new !== undefined) return change.new === value
  if (change.old !== undefined) return change.old !== value
  return true
}

let handler = null
module.exports = {
  on: Events.VoiceStateUpdate,
  guildId: (oldState, newState) => newState.guild.id,
  userId: (oldState, newState) => newState.id,
  settingsName: 'voiceStateUpdate',
  capture: (oldState, newState) => ({ change: voiceChange(oldState, newState), since: Date.now() }),
  createHandler,
  MAX_AGE_MS,
  handle: (...args) => {
    handler ??= createHandler({ client: global.bot, send: require('../modules/webhooksender'), logger: global.logger })
    return handler(...args)
  }
}
