const { ApplicationCommandOptionType, ChannelType, InteractionContextType, PermissionFlagsBits } = require('discord.js')
const { archiveMaxMessages } = require('../config')

const LOGGABLE_CHANNEL_TYPES = [ChannelType.GuildText, ChannelType.GuildVoice, ChannelType.GuildCategory]

const commands = [
  {
    name: 'ping',
    description: 'Is the bot still alive? Find out using this!'
  },
  {
    name: 'serverinfo',
    description: 'Shows you information about the server (role count, member count, features)'
  },
  {
    name: 'setup',
    description: 'Start setting Logger up',
    options: [
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'via_presets',
        description: 'Use this option to enable multiple events at once (joinlog, role, channel, etc)'
      },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'via_individual_event',
        description: 'Use this option to enable events one-by-one, for finer control'
      },
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: 'list',
        description: 'Use this option to list channels used for logging (and /stoplogging to stop them)'
      }
    ]
  },
  {
    name: 'archive',
    description: 'Archives recent channel messages to a paste or text attachment',
    options: [
      {
        type: ApplicationCommandOptionType.Integer,
        name: 'amount',
        description: 'The number of messages to archive',
        required: true,
        min_value: 5,
        max_value: 10000
      }
    ]
  },
  {
    name: 'userinfo',
    description: 'See information about you (joined at, creation date, roles)',
    options: [
      {
        type: ApplicationCommandOptionType.User,
        name: 'user',
        description: 'If the bot knows the given user, it presents info for them'
      }
    ]
  },
  {
    name: 'clearmydata',
    description: 'Get information about how to clear your data'
  },
  {
    name: 'ignorechannel',
    description: 'Toggles logging most events from the channel you choose',
    options: [
      {
        type: ApplicationCommandOptionType.Channel,
        name: 'channel-to-ignore',
        description: 'The channel to toggle ignoring',
        channel_types: LOGGABLE_CHANNEL_TYPES
      },
      {
        type: ApplicationCommandOptionType.String,
        name: 'optional',
        description: 'Select to see other ignorechannel options',
        choices: [
          { name: 'list ignored channels', value: 'list' },
          { name: 'reset ignored channels', value: 'reset' }
        ]
      }
    ]
  },
  {
    name: 'stoplogging',
    description: 'Turns off bot logging in the specified channel (or everything)',
    options: [
      {
        type: ApplicationCommandOptionType.Channel,
        name: 'channel',
        description: 'Stop logging any events in the given channel',
        channel_types: LOGGABLE_CHANNEL_TYPES
      },
      {
        type: ApplicationCommandOptionType.String,
        name: 'other',
        description: 'Other stoplogging options',
        choices: [
          { name: 'stop logging anything anywhere (everything)', value: 'everything' }
        ]
      }
    ]
  },
  {
    name: 'ignoreuser',
    description: 'Toggles ignoring a user (skip storing their messages and logging their events)',
    default_member_permissions: String(PermissionFlagsBits.ManageGuild),
    options: [
      {
        type: ApplicationCommandOptionType.User,
        name: 'user',
        description: 'The user to toggle ignoring'
      },
      {
        type: ApplicationCommandOptionType.String,
        name: 'optional',
        description: 'List or reset ignored users',
        choices: [
          { name: 'list ignored users', value: 'list' },
          { name: 'reset ignored users', value: 'reset' }
        ]
      }
    ]
  },
  {
    name: 'features',
    description: 'Toggle server features (who deleted a message, ignore users, image logging)',
    default_member_permissions: String(PermissionFlagsBits.ManageGuild)
  },
  {
    name: 'reset',
    description: 'Wipes all saved Logger settings for this server (after confirmation)',
    default_member_permissions: String(PermissionFlagsBits.ManageGuild)
  },
  {
    name: 'invite',
    description: 'Receive an embed with customized invite links for your logging purpose'
  },
  {
    name: 'logbots',
    description: 'Toggle whether I log other bot actions (DEFAULT: disabled). Does NOT ignore bots deleting messages!'
  },
  {
    name: 'help',
    description: 'Use to get general bot help and setup instructions',
    options: [
      {
        type: ApplicationCommandOptionType.String,
        name: 'event',
        description: 'Get information about a given event',
        choices: [
          { name: 'Channel Create', value: 'channelCreate' },
          { name: 'Channel Update', value: 'channelUpdate' },
          { name: 'Channel Delete', value: 'channelDelete' },
          { name: 'Member Banned', value: 'guildBanAdd' },
          { name: 'Member Unbanned', value: 'guildBanRemove' },
          { name: 'Role Create', value: 'guildRoleCreate' },
          { name: 'Role Delete', value: 'guildRoleDelete' },
          { name: 'Role Update', value: 'guildRoleUpdate' },
          { name: 'Server Settings Change', value: 'guildUpdate' },
          { name: 'Server Emojis Change', value: 'guildEmojisUpdate' },
          { name: 'Message Delete', value: 'messageDelete' },
          { name: 'Bulk Message Delete', value: 'messageDeleteBulk' },
          { name: 'Message Edit', value: 'messageUpdate' },
          { name: 'Member Join', value: 'guildMemberAdd' },
          { name: 'Member Kick', value: 'guildMemberKick' },
          { name: 'Member Leave', value: 'guildMemberRemove' },
          { name: 'Member Nickname Update', value: 'guildMemberNickUpdate' },
          { name: 'Member Role Add/Remove', value: 'guildMemberUpdate' },
          { name: 'Member Gate Verify', value: 'guildMemberVerify' },
          { name: 'Member Boost Update', value: 'guildMemberBoostUpdate' },
          { name: 'Voice Channel Leave', value: 'voiceChannelLeave' },
          { name: 'Voice Channel Join', value: 'voiceChannelJoin' },
          { name: 'Voice Channel Moved', value: 'voiceChannelSwitch' },
          { name: 'Member Voice Muted/Deafened', value: 'voiceStateUpdate' }
        ]
      },
      {
        type: ApplicationCommandOptionType.String,
        name: 'guide',
        description: 'Get information on how to set the bot up',
        choices: [
          { name: 'Usage', value: 'usage' }
        ]
      }
    ]
  }
]

const developerCommands = [
  {
    name: 'setcmds',
    description: '[OWNER ONLY] set logger commands',
    options: [{
      type: ApplicationCommandOptionType.String,
      name: 'scope',
      description: '[OWNER ONLY] scope of commands to set',
      choices: [
        { name: 'Guild', value: 'guild' },
        { name: 'Global', value: 'global' }
      ]
    }]
  },
  {
    name: 'reloadinteractions',
    description: '[OWNER ONLY] reload interaction handling logic'
  },
  {
    name: 'status',
    description: '[OWNER ONLY] shows bot uptime, shards, memory and server count'
  }
]

function buildCommands ({ disableInviteCommands = false, includeDeveloper = false, env = process.env } = {}) {
  const maxArchive = archiveMaxMessages(env)
  const base = (disableInviteCommands ? commands.filter(c => c.name !== 'invite') : [...commands])
    .map(c => c.name !== 'archive'
      ? c
      : {
          ...c,
          options: c.options.map(opt => opt.name === 'amount'
            ? { ...opt, max_value: maxArchive, description: `The number of messages to archive (between 5 and ${maxArchive})` }
            : opt)
        })
  // Global commands restrict execution to guilds via `contexts` (guild-scoped commands omit `contexts`).
  if (includeDeveloper) return [...base, ...developerCommands]
  return base.map(c => ({ ...c, contexts: [InteractionContextType.Guild] }))
}

module.exports = { commands, developerCommands, buildCommands }
