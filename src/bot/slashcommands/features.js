const crypto = require('crypto')
const { ButtonStyle, ComponentType, MessageFlags } = require('discord.js')
const { isImageLoggingDisabled } = require('../config')
const { setGuildFeature } = require('../../db/interfaces/postgres/update')
const { EMBED_COLORS } = require('../utils/constants')
const { getAuthorField, getEmbedFooter } = require('../utils/embeds')
const defaultCacheGuild = require('../utils/cacheGuild')

const FEATURES = [
  {
    key: 'whoDeleted',
    label: 'Who Deleted',
    description: 'Check the audit log on message deletes to show who deleted the message.'
  },
  {
    key: 'ignoreUsers',
    label: 'Ignore Users',
    description: 'Skip storing messages and logging events for users on `/ignoreuser`.'
  },
  {
    key: 'imageLogging',
    label: 'Image Logging',
    description: 'Encrypt and store image attachments so deleted images can be re-uploaded to the log channel.'
  }
]

function buildEmbed (settings, env, interaction, client) {
  const imageForcedOff = isImageLoggingDisabled(env)
  const fields = FEATURES.map(f => {
    const enabled = settings.isFeatureEnabled(f.key, env)
    const state = f.key === 'imageLogging' && imageForcedOff
      ? 'Off (disabled by host)'
      : enabled ? 'On' : 'Off'
    return {
      name: `${f.label}: ${state}`,
      value: f.description
    }
  })
  return {
    title: 'Server Features',
    description: 'Click a button below to toggle a feature for this server. Manage ignored users with `/ignoreuser`.',
    color: EMBED_COLORS.PURPLED_BLUE,
    fields,
    author: getAuthorField(interaction.user),
    footer: getEmbedFooter(client.user)
  }
}

function buildComponents (settings, env, idByKey) {
  const imageForcedOff = isImageLoggingDisabled(env)
  return [{
    type: ComponentType.ActionRow,
    components: FEATURES.map(f => {
      const enabled = settings.isFeatureEnabled(f.key, env)
      const disabled = f.key === 'imageLogging' && imageForcedOff
      return {
        type: ComponentType.Button,
        custom_id: idByKey[f.key],
        label: `${f.label}: ${enabled ? 'On' : 'Off'}`,
        style: enabled ? ButtonStyle.Success : ButtonStyle.Secondary,
        disabled
      }
    })
  }]
}

module.exports = {
  name: 'features',
  userPerms: ['manageGuild'],
  FEATURES,
  func: async (interaction, ctx = {}) => {
    const client = ctx.client ?? global.bot
    const logger = ctx.logger ?? global.logger
    const env = ctx.env ?? process.env
    const cacheGuild = ctx.cacheGuild ?? defaultCacheGuild
    const awaitComponent = ctx.awaitComponent ?? require('../events/interactionCreate').awaitComponent
    const saveFeature = ctx.setGuildFeature ?? setGuildFeature
    const timeoutMs = ctx.timeoutMs ?? 60000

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

    const idByKey = Object.fromEntries(FEATURES.map(f => [f.key, `feature-${f.key}-${crypto.randomUUID()}`]))
    const keyById = Object.fromEntries(Object.entries(idByKey).map(([k, id]) => [id, k]))
    const allIds = Object.values(idByKey)

    let activeInteraction = interaction
    let first = true
    while (true) {
      const settings = client.guildSettingsCache[interaction.guildId]
      if (!settings) {
        if (!first) await activeInteraction.editReply({ components: [] }).catch(() => {})
        return
      }
      const payload = {
        embeds: [buildEmbed(settings, env, interaction, client)],
        components: buildComponents(settings, env, idByKey)
      }
      if (first) {
        await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral })
        first = false
      } else {
        await activeInteraction.editReply(payload)
      }

      let clicked
      try {
        clicked = await awaitComponent(allIds, interaction.user.id, timeoutMs)
      } catch (_) {
        await activeInteraction.editReply({ components: [] }).catch(() => {})
        return
      }

      await clicked.deferUpdate()
      activeInteraction = typeof clicked.editReply === 'function' ? clicked : interaction
      const key = keyById[clicked.customId]
      if (!key) continue
      if (key === 'imageLogging' && isImageLoggingDisabled(env)) continue

      const fresh = client.guildSettingsCache[interaction.guildId]
      if (!fresh) {
        await activeInteraction.editReply({ components: [] }).catch(() => {})
        return
      }
      const next = !fresh.isFeatureEnabled(key, env)
      try {
        await saveFeature(interaction.guildId, key, next)
      } catch (e) {
        logger?.error?.('Failed to update guild feature', interaction.guildId, key, e)
        await activeInteraction.editReply({
          embeds: [{
            title: 'Error',
            description: 'Failed to save that feature setting. Please try again.',
            color: EMBED_COLORS.RED,
            author: getAuthorField(interaction.user),
            footer: getEmbedFooter(client.user)
          }],
          components: []
        }).catch(() => {})
        return
      }
    }
  }
}
