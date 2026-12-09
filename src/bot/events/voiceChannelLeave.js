const { Events } = require('discord.js')
const { voiceChange, channelKind, channelText } = require('../utils/voiceChange')
const { getAuthorField, idField } = require('../utils/embeds')
const { formatUser } = require('../utils/formatUser')
const { isIgnoredChannel } = require('../utils/logSettings')

// A member left a voice or stage channel. discord.js has one voiceStateUpdate event for every voice
// change; this file logs only leaves (see voiceChange).
function createHandler ({ client, send }) {
  return async (oldState, newState) => {
    const change = voiceChange(oldState, newState)
    if (change?.kind !== 'leave') return
    const { guildId, member, channel } = change
    if (isIgnoredChannel(client.guildSettingsCache[guildId], channel.id, channel)) return
    await send({
      guildID: guildId,
      eventName: 'voiceChannelLeave',
      embeds: [{
        author: getAuthorField(member),
        description: `**${formatUser(member)}** left ${channelKind(channel)} channel: ${channel.name}.`,
        fields: [
          { name: 'Channel', value: channelText(channel) },
          idField({ User: member.id, Channel: channel.id })
        ],
        color: 3553599
      }]
    })
  }
}

let handler = null
module.exports = {
  on: Events.VoiceStateUpdate,
  guildId: (oldState, newState) => newState.guild.id,
  settingsName: 'voiceChannelLeave',
  createHandler,
  handle: (...args) => {
    handler ??= createHandler({ client: global.bot, send: require('../modules/webhooksender') })
    return handler(...args)
  }
}
