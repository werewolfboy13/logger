const { MessageFlags } = require('discord.js')
const { clearEventByID, setAllEventsOneId } = require('../../db/interfaces/postgres/update')
const { EMBED_COLORS } = require('../utils/constants')
const { getAuthorField, getEmbedFooter } = require('../utils/embeds')
const { avatarOf } = require('../utils/formatUser')
const defaultCacheGuild = require('../utils/cacheGuild')

module.exports = {
  name: 'stoplogging',
  botPerms: ['manageWebhooks', 'manageChannels'],
  userPerms: ['manageWebhooks', 'manageChannels'],
  noThread: true,
  func: async (interaction, ctx = {}) => {
    const client = ctx.client ?? global.bot
    const cacheGuild = ctx.cacheGuild ?? defaultCacheGuild
    const clearById = ctx.clearEventByID ?? clearEventByID
    const setAll = ctx.setAllEventsOneId ?? setAllEventsOneId

    if (!client.guildSettingsCache[interaction.guildId]) await cacheGuild(interaction.guildId)
    const settings = client.guildSettingsCache[interaction.guildId]
    if (!settings) {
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

    const other = interaction.options.getString('other')
    if (other === 'everything') {
      await setAll(interaction.guildId, '')
      await interaction.reply({
        embeds: [{
          title: 'Success',
          description: 'All events have been unset, the bot will stop logging.',
          thumbnail: { url: avatarOf(interaction.user, 64) },
          color: EMBED_COLORS.GREEN,
          author: getAuthorField(interaction.user),
          footer: getEmbedFooter(client.user)
        }],
        flags: MessageFlags.Ephemeral
      })
      return
    }

    const chosen = interaction.options.getChannel('channel')
    const targetId = chosen?.id ?? interaction.channelId
    const eventsLoggingHere = settings.eventLogByNames(targetId)
    if (eventsLoggingHere.length === 0) {
      await interaction.reply({
        embeds: [{
          title: 'Warning',
          description: `No events were logging to <#${targetId}>. Use \`/setup list\` to review the current logging setup.`,
          thumbnail: { url: avatarOf(interaction.user, 64) },
          color: EMBED_COLORS.YELLOW_ORANGE,
          author: getAuthorField(interaction.user),
          footer: getEmbedFooter(client.user)
        }],
        flags: MessageFlags.Ephemeral
      })
      return
    }

    await clearById(interaction.guildId, targetId)
    await interaction.reply({
      embeds: [{
        description: `All events logging to <#${targetId}> (${targetId}) have been unset.`,
        thumbnail: { url: avatarOf(interaction.user, 64) },
        fields: [{
          name: 'Events unset',
          value: eventsLoggingHere.join(', ')
        }],
        color: EMBED_COLORS.GREEN,
        author: getAuthorField(interaction.user),
        footer: getEmbedFooter(client.user)
      }],
      flags: MessageFlags.Ephemeral
    })
  }
}
