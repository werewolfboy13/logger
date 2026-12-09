const { ChannelType } = require('discord.js')

// Works out what one discord.js voiceStateUpdate(oldState, newState) was, the way eris split it into
// voiceChannelJoin, voiceChannelLeave, voiceChannelSwitch and voiceStateUpdate. Each of the four voice
// event files calls this and handles only its own kind, so one change is logged by one file at most.
//
// Returns null for anything the bot does not log, or { kind, ... } where kind is one of:
//   'join'    no channel before, one now
//   'leave'   a channel before, none now
//   'switch'  a channel before and now, a different one
//   'state'   the same channel, and the server mute or server deafen changed (what upstream's
//             voiceStateUpdate logged). Self mute, self deafen, streaming, video, suppress and
//             requests to speak are not logged, as upstream did not log them.
//
// Like eris, a channel only counts when it is cached: a move out of a deleted channel is a join, and
// leaving a deleted channel is not logged.
//
// Everything the handlers need is read here, synchronously: newState is the cached voice state, which
// the next update patches in place, so it must not be read again after an await.
function voiceChange (oldState, newState) {
  const member = newState.member
  if (!member) return null
  const oldChannel = oldState.channelId ? channelOf(newState.guild, oldState.channelId) : null
  const channel = newState.channelId ? channelOf(newState.guild, newState.channelId) : null
  const base = { guildId: newState.guild.id, userId: newState.id, member }

  if (oldState.channelId !== newState.channelId) {
    if (channel) return oldChannel ? { kind: 'switch', ...base, channel, oldChannel } : { kind: 'join', ...base, channel }
    if (oldChannel) return { kind: 'leave', ...base, channel: oldChannel }
    return null
  }

  // Same channel (or none on both sides). A voice state seen for the first time has null flags, so
  // only a real change between two known values counts.
  if (!channel) return null
  const muteChanged = flipped(oldState.serverMute, newState.serverMute)
  const deafChanged = flipped(oldState.serverDeaf, newState.serverDeaf)
  if (!muteChanged && !deafChanged) return null
  return {
    kind: 'state',
    ...base,
    channel,
    mute: muteChanged ? newState.serverMute : null,
    deaf: deafChanged ? newState.serverDeaf : null
  }
}

function channelOf (guild, id) {
  return guild.channels.cache.get(id) ?? null
}

function flipped (before, after) {
  return typeof before === 'boolean' && typeof after === 'boolean' && before !== after
}

// 'voice' or 'stage', as upstream wrote it.
function channelKind (channel) {
  return channel.type === ChannelType.GuildStageVoice ? 'stage' : 'voice'
}

// "<#id> (name)", as upstream showed a channel.
function channelText (channel) {
  return `<#${channel.id}> (${channel.name})`
}

module.exports = { voiceChange, channelKind, channelText }
