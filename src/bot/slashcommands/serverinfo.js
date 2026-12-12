const { ChannelType } = require('discord.js')
const markdownEscape = require('markdown-escape')
const { formatUser } = require('../utils/formatUser')
const { truncate } = require('../utils/messageText')

module.exports = {
  name: 'serverinfo',
  func: async (interaction, ctx = {}) => {
    const client = ctx.client ?? global.bot
    const logger = ctx.logger ?? global.logger
    const guild = interaction.guild
    if (!guild) {
      logger?.warn?.('Missing guild in serverinfo slash command')
      return
    }

    let owner = client.users?.cache?.get(guild.ownerId) ?? null
    if (!owner && guild.ownerId) {
      try {
        owner = (await guild.fetchOwner?.())?.user ?? await client.users?.fetch?.(guild.ownerId) ?? null
      } catch (_) {
        logger?.warn?.('Failure to find guild owner in serverinfo')
      }
    }

    const channels = [...guild.channels.cache.values()]
    const textCount = channels.filter(c => c.type === ChannelType.GuildText).length
    const voiceCount = channels.filter(c => c.type === ChannelType.GuildVoice).length
    const categoryCount = channels.filter(c => c.type === ChannelType.GuildCategory).length

    const embed = {
      description: `Information about ${truncate(guild.name, 200)}`,
      color: 319403,
      fields: [{
        name: 'Name',
        value: `**${truncate(guild.name, 200)}** (${guild.id})`
      }, {
        name: 'Verification Level',
        value: `${guild.verificationLevel}`
      }, {
        name: 'Owner',
        value: `${owner ? `**${formatUser(owner)}** ` : ''}(${guild.ownerId})`
      }, {
        name: 'Features',
        value: guild.features.length !== 0 ? truncate(guild.features.join(', '), 1000) : 'No Guild Features'
      }, {
        name: 'Channels',
        value: `**${guild.channels.cache.size}** total\n**${textCount}** text\n**${voiceCount}** voice\n**${categoryCount}** categories`
      }, {
        name: 'Boost Count',
        value: `**${typeof guild.premiumSubscriptionCount === 'number' && guild.premiumSubscriptionCount >= 0 ? guild.premiumSubscriptionCount : 'Unavailable'}**`
      }, {
        name: 'Role Count',
        value: `${guild.roles.cache.size}`
      }]
    }

    const icon = guild.iconURL?.()
    if (icon) embed.thumbnail = { url: icon }

    const emojis = [...(guild.emojis?.cache?.values() ?? [])].filter(e => e.available !== false)
    if (emojis.length === 0) {
      embed.fields.push({ name: 'Emojis', value: 'None' })
      await interaction.reply({ embeds: [embed] })
      return
    }

    const chunks = [[]]
    for (const emoji of emojis) {
      const restricted = (emoji.roles?.cache?.size ?? 0) > 0 ? ' <- 🔒 role restricted' : ''
      const line = `<${emoji.animated ? 'a' : ''}:${emoji.name}:${emoji.id}> ${markdownEscape(emoji.name)}${restricted}`
      const current = chunks[chunks.length - 1]
      const projected = current.length ? `${current.join('\n')}\n${line}` : line
      if (projected.length > 950 && current.length > 0) {
        chunks.push([line])
      } else {
        current.push(line)
      }
    }

    const emojiFields = chunks.map(lines => ({
      name: 'Emojis',
      value: truncate(lines.join('\n'), 1024),
      inline: true
    }))

    for (let i = 0; i < emojiFields.length; i += 4) {
      const slice = emojiFields.slice(i, i + 4)
      if (i === 0) {
        embed.fields = embed.fields.concat(slice)
        await interaction.reply({ embeds: [embed] })
      } else {
        await interaction.followUp({ embeds: [{ description: 'Emojis continued', fields: slice }] })
      }
    }
  }
}
