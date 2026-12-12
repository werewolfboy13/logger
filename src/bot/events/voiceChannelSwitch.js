const { Events } = require('discord.js')
const { voiceChange, channelText } = require('../utils/voiceChange')
const { idField } = require('../utils/embeds')
const { isIgnoredChannel } = require('../utils/logSettings')

// A member moved (or was moved) from one voice or stage channel to another. discord.js has one
// voiceStateUpdate event for every voice change; this file logs only moves (see voiceChange). As
// upstream did, only the channel moved to is checked against the ignored channels.
function createHandler ({ client, send }) {
  return async (oldState, newState, snapshot) => {
    const change = snapshot !== undefined ? snapshot : voiceChange(oldState, newState)
    if (change?.kind !== 'switch') return
    const { guildId, userId, author, memberText, channel, oldChannel } = change
    if (isIgnoredChannel(client.guildSettingsCache[guildId], channel.id, channel)) return
    await send({
      guildID: guildId,
      eventName: 'voiceChannelSwitch',
      embeds: [{
        author,
        description: `**${memberText}** moved from ${channelText(oldChannel)} to ${channelText(channel)}.`,
        fields: [
          { name: 'Current channel they are in', value: channelText(channel) },
          { name: 'Previously occupied channel', value: channelText(oldChannel) },
          idField({ User: userId, New: channel.id, Old: oldChannel.id })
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
  settingsName: 'voiceChannelSwitch',
  capture: (oldState, newState) => voiceChange(oldState, newState),
  createHandler,
  handle: (...args) => {
    handler ??= createHandler({ client: global.bot, send: require('../modules/webhooksender') })
    return handler(...args)
  }
}
