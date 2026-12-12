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

// discord.js names permissions in PascalCase (ManageGuild). Role and channel logs show them as Discord's
// app does (Manage Server). Every key of PermissionFlagsBits is here; a test fails when discord.js adds
// one. ManageEmojisAndStickers is discord.js's old name for ManageGuildExpressions (the same bit).
const FLAG_NAMES = {
  CreateInstantInvite: 'Create Invite',
  KickMembers: 'Kick Members',
  BanMembers: 'Ban Members',
  Administrator: 'Administrator',
  ManageChannels: 'Manage Channels',
  ManageGuild: 'Manage Server',
  AddReactions: 'Add Reactions',
  ViewAuditLog: 'View Audit Log',
  PrioritySpeaker: 'Priority Speaker',
  Stream: 'Video',
  ViewChannel: 'View Channels',
  SendMessages: 'Send Messages',
  SendTTSMessages: 'Send Text-to-Speech Messages',
  ManageMessages: 'Manage Messages',
  EmbedLinks: 'Embed Links',
  AttachFiles: 'Attach Files',
  ReadMessageHistory: 'Read Message History',
  MentionEveryone: 'Mention @everyone, @here and All Roles',
  UseExternalEmojis: 'Use External Emojis',
  ViewGuildInsights: 'View Server Insights',
  Connect: 'Connect',
  Speak: 'Speak',
  MuteMembers: 'Mute Members',
  DeafenMembers: 'Deafen Members',
  MoveMembers: 'Move Members',
  UseVAD: 'Use Voice Activity',
  ChangeNickname: 'Change Nickname',
  ManageNicknames: 'Manage Nicknames',
  ManageRoles: 'Manage Roles',
  ManageWebhooks: 'Manage Webhooks',
  ManageEmojisAndStickers: 'Manage Expressions',
  ManageGuildExpressions: 'Manage Expressions',
  UseApplicationCommands: 'Use Application Commands',
  RequestToSpeak: 'Request to Speak',
  ManageEvents: 'Manage Events',
  ManageThreads: 'Manage Threads',
  CreatePublicThreads: 'Create Public Threads',
  CreatePrivateThreads: 'Create Private Threads',
  UseExternalStickers: 'Use External Stickers',
  SendMessagesInThreads: 'Send Messages in Threads',
  UseEmbeddedActivities: 'Use Activities',
  ModerateMembers: 'Timeout Members',
  ViewCreatorMonetizationAnalytics: 'View Creator Monetization Analytics',
  UseSoundboard: 'Use Soundboard',
  CreateGuildExpressions: 'Create Expressions',
  CreateEvents: 'Create Events',
  UseExternalSounds: 'Use External Sounds',
  SendVoiceMessages: 'Send Voice Messages',
  SetVoiceChannelStatus: 'Set Voice Channel Status',
  SendPolls: 'Create Polls',
  UseExternalApps: 'Use External Apps',
  PinMessages: 'Pin Messages',
  BypassSlowmode: 'Bypass Slowmode'
}

// The readable names of the permissions in bits (a bigint or a PermissionsBitField), in discord.js's
// order, each once. A bit discord.js has no name for yet is shown by its number, not dropped.
function permissionNames (bits) {
  const all = BigInt(bits?.bitfield ?? bits ?? 0)
  const names = []
  let known = 0n
  for (const [flag, bit] of Object.entries(PermissionFlagsBits)) {
    known |= bit
    if ((all & bit) !== bit) continue
    const name = FLAG_NAMES[flag] ?? flag
    if (!names.includes(name)) names.push(name)
  }
  let rest = all & ~known
  for (let i = 0n; rest > 0n; i++, rest >>= 1n) {
    if (rest & 1n) names.push(`Unknown permission (bit ${i})`)
  }
  return names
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

// Returns the eris-named permissions from `names` that `userId` is missing in `channel`
// (falling back to `fallbackPerms`, e.g. interaction.memberPermissions / appPermissions).
// Returns null if permissions cannot be determined at all.
function missingPerms (channel, userId, names, fallbackPerms = null) {
  const perms = channel?.permissionsFor?.(userId) ?? fallbackPerms
  if (!perms) return null
  return names.filter(name => !perms.has(toFlag(name)))
}

module.exports = { ERIS_TO_FLAG, FLAG_NAMES, toFlag, hasChannelPerms, missingPerms, permissionNames }
