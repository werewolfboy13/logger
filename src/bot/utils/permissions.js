const { PermissionFlagsBits } = require('discord.js')

// The code and its stored settings name permissions as eris did (camelCase). This maps those names to
// discord.js's permission bits. viewAuditLogs is an eris alias of viewAuditLog.
const ERIS_TO_FLAG = {
  createInstantInvite: PermissionFlagsBits.CreateInstantInvite,
  kickMembers: PermissionFlagsBits.KickMembers,
  banMembers: PermissionFlagsBits.BanMembers,
  administrator: PermissionFlagsBits.Administrator,
  manageChannels: PermissionFlagsBits.ManageChannels,
  manageGuild: PermissionFlagsBits.ManageGuild,
  addReactions: PermissionFlagsBits.AddReactions,
  viewAuditLog: PermissionFlagsBits.ViewAuditLog,
  viewAuditLogs: PermissionFlagsBits.ViewAuditLog,
  voicePrioritySpeaker: PermissionFlagsBits.PrioritySpeaker,
  voiceStream: PermissionFlagsBits.Stream,
  viewChannel: PermissionFlagsBits.ViewChannel,
  sendMessages: PermissionFlagsBits.SendMessages,
  sendTTSMessages: PermissionFlagsBits.SendTTSMessages,
  manageMessages: PermissionFlagsBits.ManageMessages,
  embedLinks: PermissionFlagsBits.EmbedLinks,
  attachFiles: PermissionFlagsBits.AttachFiles,
  readMessageHistory: PermissionFlagsBits.ReadMessageHistory,
  mentionEveryone: PermissionFlagsBits.MentionEveryone,
  useExternalEmojis: PermissionFlagsBits.UseExternalEmojis,
  viewGuildInsights: PermissionFlagsBits.ViewGuildInsights,
  voiceConnect: PermissionFlagsBits.Connect,
  voiceSpeak: PermissionFlagsBits.Speak,
  voiceMuteMembers: PermissionFlagsBits.MuteMembers,
  voiceDeafenMembers: PermissionFlagsBits.DeafenMembers,
  voiceMoveMembers: PermissionFlagsBits.MoveMembers,
  voiceUseVAD: PermissionFlagsBits.UseVAD,
  changeNickname: PermissionFlagsBits.ChangeNickname,
  manageNicknames: PermissionFlagsBits.ManageNicknames,
  manageRoles: PermissionFlagsBits.ManageRoles,
  manageWebhooks: PermissionFlagsBits.ManageWebhooks,
  manageEmojisAndStickers: PermissionFlagsBits.ManageGuildExpressions,
  manageExpressions: PermissionFlagsBits.ManageGuildExpressions,
  useApplicationCommands: PermissionFlagsBits.UseApplicationCommands,
  voiceRequestToSpeak: PermissionFlagsBits.RequestToSpeak,
  manageEvents: PermissionFlagsBits.ManageEvents,
  manageThreads: PermissionFlagsBits.ManageThreads,
  createPublicThreads: PermissionFlagsBits.CreatePublicThreads,
  createPrivateThreads: PermissionFlagsBits.CreatePrivateThreads,
  useExternalStickers: PermissionFlagsBits.UseExternalStickers,
  sendMessagesInThreads: PermissionFlagsBits.SendMessagesInThreads,
  startEmbeddedActivities: PermissionFlagsBits.UseEmbeddedActivities,
  moderateMembers: PermissionFlagsBits.ModerateMembers
}

// Throws on a name that is not in the map, so a typo fails loudly instead of granting nothing.
function toFlag (name) {
  const flag = ERIS_TO_FLAG[name]
  if (flag === undefined) throw new Error(`Unknown permission name: ${name}`)
  return flag
}

// True if userId has every named permission in channel. False if the channel or the member's
// permissions are unknown.
function hasChannelPerms (channel, userId, names) {
  const perms = channel?.permissionsFor?.(userId)
  if (!perms) return false
  return names.every(name => perms.has(toFlag(name)))
}

module.exports = { ERIS_TO_FLAG, toFlag, hasChannelPerms }
