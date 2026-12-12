const crypto = require('crypto')
const { ButtonStyle, ComponentType, MessageFlags } = require('discord.js')
const { resetGuildSettings } = require('../../db/interfaces/postgres/update')
const { EMBED_COLORS } = require('../utils/constants')
const { getAuthorField, getEmbedFooter } = require('../utils/embeds')
const defaultCacheGuild = require('../utils/cacheGuild')

module.exports = {
  name: 'reset',
  userPerms: ['manageGuild'],
  func: async (interaction, ctx = {}) => {
    const client = ctx.client ?? global.bot
    const logger = ctx.logger ?? global.logger
    const awaitComponent = ctx.awaitComponent ?? require('../events/interactionCreate').awaitComponent
    const cacheGuild = ctx.cacheGuild ?? defaultCacheGuild
    const doReset = ctx.resetGuildSettings ?? resetGuildSettings
    const redis = ctx.redis ?? global.redis
    const timeoutMs = ctx.timeoutMs ?? 60000

    const confirmId = `reset-confirm-${crypto.randomUUID()}`
    const cancelId = `reset-cancel-${crypto.randomUUID()}`

    await interaction.reply({
      embeds: [{
        title: 'Reset Logger Settings?',
        description: 'This will clear all configured log channels, ignored channels, disabled events, and server settings for this server.\n\nAre you sure you want to continue?',
        color: EMBED_COLORS.YELLOW_ORANGE,
        author: getAuthorField(interaction.user),
        footer: getEmbedFooter(client.user)
      }],
      components: [{
        type: ComponentType.ActionRow,
        components: [
          {
            type: ComponentType.Button,
            custom_id: confirmId,
            label: 'Confirm Reset',
            style: ButtonStyle.Danger
          },
          {
            type: ComponentType.Button,
            custom_id: cancelId,
            label: 'Cancel',
            style: ButtonStyle.Secondary
          }
        ]
      }],
      flags: MessageFlags.Ephemeral
    })

    let clicked
    try {
      clicked = await awaitComponent([confirmId, cancelId], interaction.user.id, timeoutMs)
    } catch (_) {
      await interaction.editReply({
        embeds: [{
          title: 'Reset Timed Out',
          description: 'No settings were changed.',
          color: EMBED_COLORS.CLEAR,
          author: getAuthorField(interaction.user),
          footer: getEmbedFooter(client.user)
        }],
        components: []
      }).catch(() => {})
      return
    }

    if (clicked.customId === cancelId) {
      await clicked.update({
        embeds: [{
          title: 'Reset Cancelled',
          description: 'No settings were changed.',
          color: EMBED_COLORS.CLEAR,
          author: getAuthorField(interaction.user),
          footer: getEmbedFooter(client.user)
        }],
        components: []
      })
      return
    }

    await clicked.deferUpdate()
    try {
      if (!client.guildSettingsCache[interaction.guildId]) await cacheGuild(interaction.guildId)
      const oldSettings = client.guildSettingsCache[interaction.guildId]
      const oldChannelIds = [...new Set(Object.values(oldSettings?.getEventLogRaw?.() ?? {}).filter(Boolean))]
      await doReset(interaction.guildId)
      if (redis?.del && oldChannelIds.length) {
        await Promise.allSettled(oldChannelIds.map(id => redis.del(`webhook-${id}`)))
      }
      await interaction.editReply({
        embeds: [{
          title: 'Settings Reset',
          description: 'All Logger settings for this server have been wiped. Use `/setup` to configure logging again.',
          color: EMBED_COLORS.GREEN,
          author: getAuthorField(interaction.user),
          footer: getEmbedFooter(client.user)
        }],
        components: []
      })
    } catch (e) {
      logger?.error?.('Failed to reset guild settings for guild', interaction.guildId, e)
      await interaction.editReply({
        embeds: [{
          title: 'Error',
          description: 'Failed to reset server settings. Please try again.',
          color: EMBED_COLORS.RED,
          author: getAuthorField(interaction.user),
          footer: getEmbedFooter(client.user)
        }],
        components: []
      }).catch(() => {})
    }
  }
}
