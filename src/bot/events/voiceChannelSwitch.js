const { Events } = require('discord.js')
const { voiceChange, channelText } = require('../utils/voiceChange')
const { getAuthorField, idField } = require('../utils/embeds')
const { formatUser } = require('../utils/formatUser')
const { isIgnoredChannel } = require('../utils/logSettings')

// A member moved (or was moved) from one voice or stage channel to another. discord.js has one
// voiceStateUpdate event for every voice change; this file logs only moves (see voiceChange). As
// upstream did, only the channel moved to is checked against the ignored channels.
function createHandler ({ client, send }) {
  return async (oldState, newState) => {
    const change = voiceChange(oldState, newState)
    if (change?.kind !== 'switch') return
    const { guildId, member, channel, oldChannel } = change
    if (isIgnoredChannel(client.guildSettingsCache[guildId], channel.id, channel)) return
    await send({
      guildID: guildId,
      eventName: 'voiceChannelSwitch',
      embeds: [{
        author: getAuthorField(member),
        description: `**${formatUser(member)}** moved from ${channelText(oldChannel)} to ${channelText(channel)}.`,
        fields: [
          { name: 'Current channel they are in', value: channelText(channel) },
          { name: 'Previously occupied channel', value: channelText(oldChannel) },
          idField({ User: member.id, New: channel.id, Old: oldChannel.id })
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
  settingsName: 'voiceChannelSwitch',
  createHandler,
  handle: (...args) => {
    handler ??= createHandler({ client: global.bot, send: require('../modules/webhooksender') })
    return handler(...args)
  }
}
