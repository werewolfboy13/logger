const { Events } = require('discord.js')
const { voiceChange, channelKind, channelText } = require('../utils/voiceChange')
const { idField } = require('../utils/embeds')
const { isIgnoredChannel } = require('../utils/logSettings')

// A member left a voice or stage channel. discord.js has one voiceStateUpdate event for every voice
// change; this file logs only leaves (see voiceChange).
function createHandler ({ client, send }) {
  return async (oldState, newState, snapshot) => {
    const change = snapshot !== undefined ? snapshot : voiceChange(oldState, newState)
    if (change?.kind !== 'leave') return
    const { guildId, userId, author, memberText, channel } = change
    if (isIgnoredChannel(client.guildSettingsCache[guildId], channel.id, channel)) return
    await send({
      guildID: guildId,
      eventName: 'voiceChannelLeave',
      embeds: [{
        author,
        description: `**${memberText}** left ${channelKind(channel)} channel: ${channel.name}.`,
        fields: [
          { name: 'Channel', value: channelText(channel) },
          idField({ User: userId, Channel: channel.id })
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
  userId: (oldState, newState) => newState.id,
  settingsName: 'voiceChannelLeave',
  capture: (oldState, newState) => voiceChange(oldState, newState),
  createHandler,
  handle: (...args) => {
    handler ??= createHandler({ client: global.bot, send: require('../modules/webhooksender') })
    return handler(...args)
  }
}
