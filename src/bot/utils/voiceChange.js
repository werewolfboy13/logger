const { ChannelType } = require('discord.js')
const { getAuthorField } = require('./embeds')
const { formatUser } = require('./formatUser')

// Works out what one discord.js voiceStateUpdate(oldState, newState) was, the way eris split it into
// voiceChannelJoin, voiceChannelLeave, voiceChannelSwitch and voiceStateUpdate. Each of the four voice
// event files calls this and logs only its own part of the change: the channel change by the join,
// leave or switch file, a server mute or deafen by voiceStateUpdate. No part is logged by two files.
//
// Returns null for anything the bot does not log, or { kind, ... } where kind is one of:
//   'join'    no channel before, one now
//   'leave'   a channel before, none now
//   'switch'  a channel before and now, a different one
//   'state'   the same channel, and the server mute or server deafen changed (what upstream's
//             voiceStateUpdate logged). Self mute, self deafen, streaming, video, suppress and
//             requests to speak are not logged, as upstream did not log them.
//
// mute and deaf: the new server mute and server deafen when that flag changed, otherwise null. eris
// checked the channel and these flags separately, so one update that moves a member and server mutes
// them (an API call can do both) was a voiceChannelSwitch and a voiceStateUpdate. 'join', 'switch' and
// 'state' carry them, and voiceStateUpdate logs them for those kinds. A 'leave' carries none: upstream's
// voiceStateUpdate logged only a member who is in a channel.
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
  const base = {
    guildId: newState.guild.id,
    userId: newState.id,
    author: getAuthorField(member),
    memberText: formatUser(member)
  }

  // A voice state seen for the first time has null flags, so only a real change between two known
  // values counts.
  const flags = {
    mute: flipped(oldState.serverMute, newState.serverMute) ? newState.serverMute : null,
    deaf: flipped(oldState.serverDeaf, newState.serverDeaf) ? newState.serverDeaf : null
  }

  if (oldState.channelId !== newState.channelId) {
    if (channel) return oldChannel ? { kind: 'switch', ...base, channel, oldChannel, ...flags } : { kind: 'join', ...base, channel, ...flags }
    if (oldChannel) return { kind: 'leave', ...base, channel: oldChannel, mute: null, deaf: null }
    return null
  }

  // Same channel (or none on both sides).
  if (!channel || (flags.mute === null && flags.deaf === null)) return null
  return { kind: 'state', ...base, channel, ...flags }
}

function channelOf (guild, id) {
  const ch = guild.channels.cache.get(id)
  if (!ch) return null
  const thread = Boolean(ch.isThread?.())
  return { id: ch.id, name: ch.name, type: ch.type, parentId: ch.parentId ?? null, isThread: () => thread }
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
