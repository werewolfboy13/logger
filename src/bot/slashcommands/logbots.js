const { toggleLogBots } = require('../../db/interfaces/postgres/update')
const { EMBED_COLORS } = require('../utils/constants')
const { getEmbedFooter, getAuthorField } = require('../utils/embeds')
const { avatarOf } = require('../utils/formatUser')
const defaultCacheGuild = require('../utils/cacheGuild')

module.exports = {
  name: 'logbots',
  botPerms: ['manageWebhooks', 'manageChannels'],
  userPerms: ['manageWebhooks', 'manageChannels'],
  func: async (interaction, ctx = {}) => {
    const client = ctx.client ?? global.bot
    const logger = ctx.logger ?? global.logger
    const cacheGuild = ctx.cacheGuild ?? defaultCacheGuild
    const toggle = ctx.toggleLogBots ?? toggleLogBots

    try {
      if (!client.guildSettingsCache[interaction.guildId]) await cacheGuild(interaction.guildId)
      const isLoggingBots = await toggle(interaction.guildId)
      await interaction.reply({
        embeds: [{
          description: `Successfully __${isLoggingBots ? 'enabled' : 'disabled'}__ logging actions made by other bots.`,
          color: EMBED_COLORS.GREEN,
          thumbnail: { url: avatarOf(interaction.user, 64) },
          author: getAuthorField(interaction.user),
          footer: getEmbedFooter(client.user)
        }]
      })
    } catch (e) {
      logger?.error?.(e)
      await interaction.reply({
        embeds: [{
          title: 'Error',
          description: 'There was a problem while toggling logbots, try again.',
          color: EMBED_COLORS.RED,
          thumbnail: { url: avatarOf(interaction.user, 64) },
          author: getAuthorField(interaction.user),
          footer: getEmbedFooter(client.user)
        }]
      }).catch(() => {})
    }
  }
}
