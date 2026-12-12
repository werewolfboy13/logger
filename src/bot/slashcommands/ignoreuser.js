const { MessageFlags } = require('discord.js')
const { toggleIgnoreUser, clearIgnoredUsers } = require('../../db/interfaces/postgres/update')
const { EMBED_COLORS } = require('../utils/constants')
const { getAuthorField, getEmbedFooter } = require('../utils/embeds')
const { formatUser, avatarOf } = require('../utils/formatUser')
const { truncate } = require('../utils/messageText')
const defaultCacheGuild = require('../utils/cacheGuild')

module.exports = {
  name: 'ignoreuser',
  userPerms: ['manageGuild'],
  func: async (interaction, ctx = {}) => {
    const client = ctx.client ?? global.bot
    const env = ctx.env ?? process.env
    const cacheGuild = ctx.cacheGuild ?? defaultCacheGuild
    const toggle = ctx.toggleIgnoreUser ?? toggleIgnoreUser
    const clear = ctx.clearIgnoredUsers ?? clearIgnoredUsers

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

    const featureOffNote = settings.isFeatureEnabled('ignoreUsers', env)
      ? ''
      : '\n\nNote: **Ignore Users** is currently turned off in `/features`; this list will take effect once enabled.'

    const optional = interaction.options.getString('optional')
    if (optional === 'list') {
      const lines = (settings.ignoredUsers || []).map(id => `<@${id}> (${id})`).join('\n')
      await interaction.reply({
        embeds: [{
          title: 'Ignored Users',
          description: `${lines ? truncate(lines, 3800) : 'No users are explicitly ignored!'}${featureOffNote}`,
          color: EMBED_COLORS.PURPLED_BLUE,
          author: getAuthorField(interaction.user),
          footer: getEmbedFooter(client.user)
        }],
        flags: MessageFlags.Ephemeral
      })
      return
    }

    if (optional === 'reset') {
      await clear(interaction.guildId)
      await interaction.reply({
        embeds: [{
          title: 'Ignored Users',
          description: 'I am not ignoring any users anymore (reset successful).',
          color: EMBED_COLORS.GREEN,
          author: getAuthorField(interaction.user),
          footer: getEmbedFooter(client.user)
        }],
        flags: MessageFlags.Ephemeral
      })
      return
    }

    const user = interaction.options.getUser('user')
    if (!user) {
      await interaction.reply({
        embeds: [{
          title: 'Usage',
          description: 'Pick a `user` to toggle ignoring, or use `optional: list` / `optional: reset`.',
          color: EMBED_COLORS.YELLOW_ORANGE,
          author: getAuthorField(interaction.user),
          footer: getEmbedFooter(client.user)
        }],
        flags: MessageFlags.Ephemeral
      })
      return
    }

    const isIgnored = await toggle(interaction.guildId, user.id)
    await interaction.reply({
      embeds: [{
        title: 'Success',
        description: `I am now ${isIgnored ? 'ignoring' : 'logging'} **${formatUser(user)}** (<@${user.id}>).${featureOffNote}`,
        thumbnail: { url: avatarOf(user, 64) },
        color: EMBED_COLORS.GREEN,
        author: getAuthorField(interaction.user),
        footer: getEmbedFooter(client.user)
      }],
      flags: MessageFlags.Ephemeral
    })
  }
}
