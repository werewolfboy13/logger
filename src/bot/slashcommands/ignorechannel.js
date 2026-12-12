const { ignoreChannel, clearIgnoredChannels } = require('../../db/interfaces/postgres/update')
const { EMBED_COLORS } = require('../utils/constants')
const { getAuthorField, getEmbedFooter } = require('../utils/embeds')
const { avatarOf } = require('../utils/formatUser')
const { truncate } = require('../utils/messageText')
const defaultCacheGuild = require('../utils/cacheGuild')

module.exports = {
  name: 'ignorechannel',
  userPerms: ['manageWebhooks', 'manageChannels'],
  botPerms: ['manageWebhooks', 'manageChannels'],
  noThread: true,
  func: async (interaction, ctx = {}) => {
    const client = ctx.client ?? global.bot
    const cacheGuild = ctx.cacheGuild ?? defaultCacheGuild
    const toggleIgnore = ctx.ignoreChannel ?? ignoreChannel
    const clearIgnored = ctx.clearIgnoredChannels ?? clearIgnoredChannels

    if (!client.guildSettingsCache[interaction.guildId]) await cacheGuild(interaction.guildId)
    const settings = client.guildSettingsCache[interaction.guildId]
    if (!settings) {
      await interaction.reply({
        embeds: [{
          title: 'Error',
          description: 'Could not load settings for this server. Please try again.',
          color: EMBED_COLORS.RED
        }]
      })
      return
    }

    const optional = interaction.options.getString('optional')
    if (optional === 'list') {
      const lines = (settings.ignoredChannels || []).map(id => `<#${id}> (${id})`).join('\n')
      await interaction.reply({
        embeds: [{
          title: 'Ignored Channels',
          description: lines ? truncate(lines, 4000) : 'No channels are explicitly ignored!',
          author: getAuthorField(interaction.user),
          footer: getEmbedFooter(client.user)
        }]
      })
      return
    }

    if (optional === 'reset') {
      await clearIgnored(interaction.guildId)
      await interaction.reply({
        embeds: [{
          title: 'Ignored Channels',
          description: 'I am not ignoring any channels anymore (reset successful).',
          color: EMBED_COLORS.GREEN,
          author: getAuthorField(interaction.user),
          footer: getEmbedFooter(client.user)
        }]
      })
      return
    }

    const chosen = interaction.options.getChannel('channel-to-ignore')
    if (chosen && chosen.guildId && chosen.guildId !== interaction.guildId) {
      await interaction.reply({
        embeds: [{
          title: 'Unsuccessful',
          description: 'Channel not found in this server.',
          thumbnail: { url: avatarOf(interaction.user, 64) },
          color: EMBED_COLORS.RED
        }]
      })
      return
    }
    const targetId = chosen?.id ?? interaction.channelId
    const isIgnored = await toggleIgnore(interaction.guildId, targetId)
    await interaction.reply({
      embeds: [{
        title: 'Success',
        description: `I am ${isIgnored ? 'ignoring' : 'logging'} events in <#${targetId}>.`,
        thumbnail: { url: avatarOf(interaction.user, 64) },
        color: EMBED_COLORS.GREEN
      }]
    })
  }
}
