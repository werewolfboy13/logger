const crypto = require('crypto')
const { ComponentType, MessageFlags } = require('discord.js')
const { setEventsLogId } = require('../../db/interfaces/postgres/update')
const { EMBED_COLORS, PRESET_EVENT_MAP, ALL_EVENTS } = require('../utils/constants')
const { getEmbedFooter, getAuthorField } = require('../utils/embeds')
const { avatarOf } = require('../utils/formatUser')
const { missingPerms } = require('../utils/permissions')
const defaultCacheGuild = require('../utils/cacheGuild')

const SETUP_BOT_PERMS = [
  'manageWebhooks',
  'viewAuditLog',
  'viewChannel',
  'sendMessages',
  'embedLinks',
  'readMessageHistory',
  'useExternalEmojis'
]

const PRESET_OPTIONS = [
  { label: 'ALL', description: 'Log ALL events', value: 'all' },
  { label: 'Channel Events', description: 'Channel created, deleted, updated (name, permission overwrites)', value: 'channel' },
  { label: 'Message Events', description: 'Message update, delete, and bulk delete (ban, purge)', value: 'message' },
  { label: 'Member Update Events', description: 'Member role added/removed, nickname changed, boosted server, timed out', value: 'member' },
  { label: 'Moderation Events', description: 'Member banned/unbanned or kicked', value: 'moderation' },
  { label: 'Joinlog Events', description: '(Requires manage server & manage channels to be accurate) member join/leave', value: 'joinlog' },
  { label: 'Server Events', description: 'Server settings and emoji updates (name, moderation level, emojis, ...)', value: 'server' },
  { label: 'Role Events', description: 'Role created/deleted/updated (name, permissions)', value: 'role' },
  { label: 'Voice Events', description: 'Voice channel join/leave/switch, server muted/deafened', value: 'voice' }
]

const INDIVIDUAL_OPTIONS = [
  { label: 'ALL', description: 'Log ALL events', value: 'all' },
  { label: 'Channel Create', description: 'On channel creation', value: 'channelCreate' },
  { label: 'Channel Update', description: 'On channel settings change', value: 'channelUpdate' },
  { label: 'Channel Delete', description: 'On channel deletion', value: 'channelDelete' },
  { label: 'Member Banned', description: 'On member being banned', value: 'guildBanAdd' },
  { label: 'Member Unbanned', description: 'On member being unbanned', value: 'guildBanRemove' },
  { label: 'Role Create', description: 'On role creation', value: 'guildRoleCreate' },
  { label: 'Role Delete', description: 'On role deletion', value: 'guildRoleDelete' },
  { label: 'Role Update', description: 'On role update', value: 'guildRoleUpdate' },
  { label: 'Server Settings Change', description: 'On server settings being changed', value: 'guildUpdate' },
  { label: 'Server Emojis Change', description: 'On emojis being added, renamed or removed', value: 'guildEmojisUpdate' },
  { label: 'Message Delete', description: 'On a single message being deleted', value: 'messageDelete' },
  { label: 'Bulk Message Delete', description: 'On a message purge or member ban', value: 'messageDeleteBulk' },
  { label: 'Message Edit', description: 'On message update', value: 'messageUpdate' },
  { label: 'Member Join', description: 'On member joining the server', value: 'guildMemberAdd' },
  { label: 'Member Kick', description: 'On member being kicked', value: 'guildMemberKick' },
  { label: 'Member Leave', description: 'On member leaving the server', value: 'guildMemberRemove' },
  { label: 'Member Nickname Update', description: 'On member updating their nickname', value: 'guildMemberNickUpdate' },
  { label: 'Member Role Add/Remove', description: 'On member getting or losing a role or timeout', value: 'guildMemberUpdate' },
  { label: 'Member Gate Verify', description: 'On member accepting community rules', value: 'guildMemberVerify' },
  { label: 'Member Boost Update', description: 'On member boosting or stopping boosting the server', value: 'guildMemberBoostUpdate' },
  { label: 'Voice Channel Leave', description: 'On member leaving a voice channel', value: 'voiceChannelLeave' },
  { label: 'Voice Channel Join', description: 'On member joining a voice channel', value: 'voiceChannelJoin' },
  { label: 'Voice Channel Moved', description: 'On member moving between voice channels', value: 'voiceChannelSwitch' },
  { label: 'Member Voice Muted/Deafened', description: 'On member being server muted or deafened', value: 'voiceStateUpdate' }
]

function isActiveHere (settings, eventName, channelId) {
  return settings.getEventLogRaw()[eventName] === channelId && !settings.eventIsDisabled(eventName)
}

function presetMenuComponents (settings, channelId, customId) {
  return [{
    type: ComponentType.ActionRow,
    components: [{
      type: ComponentType.StringSelect,
      custom_id: customId,
      max_values: PRESET_OPTIONS.length,
      min_values: 0,
      options: PRESET_OPTIONS.map(opt => ({
        ...opt,
        // Keep ALL unchecked so unchecking any single preset is not overridden by ALL staying selected.
        default: opt.value !== 'all' && PRESET_EVENT_MAP[opt.value].every(e => isActiveHere(settings, e, channelId))
      }))
    }]
  }]
}

function individualMenuComponents (settings, channelId, customId) {
  return [{
    type: ComponentType.ActionRow,
    components: [{
      type: ComponentType.StringSelect,
      custom_id: customId,
      max_values: INDIVIDUAL_OPTIONS.length,
      min_values: 0,
      options: INDIVIDUAL_OPTIONS.map(opt => ({
        ...opt,
        // Keep ALL unchecked so unchecking any single event is not overridden by ALL staying selected.
        default: opt.value !== 'all' && isActiveHere(settings, opt.value, channelId)
      }))
    }]
  }]
}

function computePresetChanges (values, guildEvents, channelId) {
  if (values.includes('all')) {
    return { eventsToLog: [...ALL_EVENTS], eventsToRemove: [] }
  }
  const toLog = new Set()
  const toRemove = new Set()
  for (const [presetName, events] of Object.entries(PRESET_EVENT_MAP)) {
    if (presetName === 'all') continue
    if (values.includes(presetName)) {
      for (const e of events) toLog.add(e)
    } else {
      for (const e of events) {
        if (guildEvents[e] === channelId) toRemove.add(e)
      }
    }
  }
  for (const e of toLog) toRemove.delete(e)
  return { eventsToLog: [...toLog], eventsToRemove: [...toRemove] }
}

function computeIndividualChanges (values, guildEvents, channelId) {
  if (values.includes('all')) {
    return { eventsToLog: [...ALL_EVENTS], eventsToRemove: [] }
  }
  const eventsToLog = []
  const eventsToRemove = []
  for (const eventName of ALL_EVENTS) {
    if (values.includes(eventName)) {
      eventsToLog.push(eventName)
    } else if (guildEvents[eventName] === channelId) {
      eventsToRemove.push(eventName)
    }
  }
  return { eventsToLog, eventsToRemove }
}

async function runInteractiveSetup ({ interaction, mode, ctx }) {
  const client = ctx.client ?? global.bot
  const logger = ctx.logger ?? global.logger
  const awaitComponent = ctx.awaitComponent ?? require('../events/interactionCreate').awaitComponent
  const saveEvents = ctx.setEventsLogId ?? setEventsLogId
  const timeoutMs = ctx.timeoutMs ?? 60000
  const customId = crypto.randomUUID()

  const isPresets = mode === 'via_presets'
  const buildComponents = settings => isPresets
    ? presetMenuComponents(settings, interaction.channelId, customId)
    : individualMenuComponents(settings, interaction.channelId, customId)
  const compute = isPresets ? computePresetChanges : computeIndividualChanges
  const setupEmbed = {
    title: 'Welcome to the Logger setup utility',
    description: isPresets
      ? 'Use the option selector below to choose preset events for logging to **here**. For extra toggles (who deleted a message, ignore users, image logging), see `/features`. For more details, see `/help guide: Usage` and `/help`.'
      : 'Use the option selector below to choose individual events for logging to **here**. For extra toggles (who deleted a message, ignore users, image logging), see `/features`. For more details, see `/help guide: Usage` and `/help`.',
    color: EMBED_COLORS.PURPLED_BLUE,
    thumbnail: { url: avatarOf(interaction.user, 64) }
  }

  let activeInteraction = interaction
  let first = true
  while (true) {
    const settings = client.guildSettingsCache[interaction.guildId]
    if (!settings) {
      if (!first) await activeInteraction.editReply({ components: [] }).catch(() => {})
      return
    }
    const payload = {
      embeds: [setupEmbed],
      components: buildComponents(settings)
    }
    if (first) {
      await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral })
      first = false
    } else {
      await activeInteraction.editReply(payload)
    }

    let selected
    try {
      selected = await awaitComponent(customId, interaction.user.id, timeoutMs)
    } catch (_) {
      await activeInteraction.editReply({ components: [] }).catch(() => {})
      return
    }

    await selected.deferUpdate()
    activeInteraction = typeof selected.editReply === 'function' ? selected : interaction

    // Re-read settings after waiting so changes made in another channel while this menu was open
    // are never overwritten by a stale pre-wait snapshot.
    const freshSettings = client.guildSettingsCache[interaction.guildId]
    if (!freshSettings) {
      await activeInteraction.editReply({ components: [] }).catch(() => {})
      return
    }
    const guildEvents = freshSettings.getEventLogRaw()
    const { eventsToLog, eventsToRemove } = compute(selected.values ?? [], guildEvents, interaction.channelId)

    if (eventsToLog.length > 0) {
      const missing = missingPerms(interaction.channel, client.user.id, SETUP_BOT_PERMS, selected.appPermissions ?? interaction.appPermissions)
      if (!missing) {
        await activeInteraction.editReply({ components: [] }).catch(() => {})
        return
      }
      if (missing.length > 0) {
        await activeInteraction.editReply({
          embeds: [{
            thumbnail: { url: avatarOf(client.user, 64) },
            description: `I cannot update logging settings here: I need the following permissions in this channel: ${missing.map(p => `**${p}**`).join(', ')}. Have questions? See \`/help guide: Usage\`.`,
            color: EMBED_COLORS.YELLOW_ORANGE,
            footer: getEmbedFooter(client.user),
            author: getAuthorField(interaction.user)
          }],
          components: []
        })
        return
      }
    }

    try {
      if (eventsToLog.length > 0) await saveEvents(interaction.guildId, interaction.channelId, eventsToLog)
      if (eventsToRemove.length > 0) await saveEvents(interaction.guildId, '', eventsToRemove)
    } catch (e) {
      logger?.error?.('Setup failure to update guild settings for guild', interaction.guildId, e)
      await activeInteraction.editReply({
        embeds: [{
          title: 'Error',
          description: 'Failed to save your logging settings. Please try again.',
          color: EMBED_COLORS.RED,
          footer: getEmbedFooter(client.user),
          author: getAuthorField(interaction.user)
        }],
        components: []
      }).catch(() => {})
      return
    }
  }
}

async function handleListLogSetup (interaction, client) {
  const settings = client.guildSettingsCache[interaction.guildId]
  const logLines = []
  for (const eventName of ALL_EVENTS) {
    const channelId = settings?.getEventLogID(eventName)
    if (channelId) {
      const suffix = settings.eventIsDisabled(eventName) ? ' (disabled)' : ''
      logLines.push(`${eventName}: <#${channelId}> (${channelId})${suffix}`)
    }
  }
  await interaction.reply({
    embeds: [{
      title: 'Logging Channels',
      author: getAuthorField(interaction.user),
      description: logLines.length !== 0
        ? logLines.join('\n')
        : 'I am not logging any events to this server, see `/setup` or `/help` for setup help.',
      color: EMBED_COLORS.PURPLED_BLUE
    }],
    flags: MessageFlags.Ephemeral
  })
}

module.exports = {
  name: 'setup',
  userPerms: ['manageWebhooks', 'manageChannels', 'viewAuditLogs'],
  botPerms: ['manageWebhooks', 'viewAuditLogs'],
  noThread: true,
  computePresetChanges,
  computeIndividualChanges,
  PRESET_OPTIONS,
  INDIVIDUAL_OPTIONS,
  func: async (interaction, ctx = {}) => {
    const client = ctx.client ?? global.bot
    const cacheGuild = ctx.cacheGuild ?? defaultCacheGuild
    if (!client.guildSettingsCache[interaction.guildId]) await cacheGuild(interaction.guildId)
    if (!client.guildSettingsCache[interaction.guildId]) {
      await interaction.reply({
        embeds: [{
          title: 'Error',
          description: 'Could not load settings for this server. Please try again.',
          color: EMBED_COLORS.RED
        }],
        flags: MessageFlags.Ephemeral
      })
      return
    }

    const sub = interaction.options.getSubcommand()
    if (sub === 'via_presets' || sub === 'via_individual_event') {
      await runInteractiveSetup({ interaction, mode: sub, ctx })
    } else if (sub === 'list') {
      await handleListLogSetup(interaction, client)
    }
  }
}
