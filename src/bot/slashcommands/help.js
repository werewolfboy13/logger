const { MessageFlags } = require('discord.js')
const { retentionDays, ownerContact } = require('../config')
const { EMBED_COLORS, ALL_EVENTS, EVENT_HELP } = require('../utils/constants')
const { getEmbedFooter, getAuthorField } = require('../utils/embeds')
const { avatarOf } = require('../utils/formatUser')

module.exports = {
  name: 'help',
  func: async (interaction, ctx = {}) => {
    const client = ctx.client ?? global.bot
    const env = ctx.env ?? process.env
    const botName = client.user.username
    const days = retentionDays(env)
    const period = days === 1 ? '1 day' : `${days} days`
    const contact = ownerContact(env)
    const contactLine = contact
      ? `Need more help? Contact the bot operator: ${contact}.`
      : 'Need more help? Contact the person hosting this bot.'

    const guide = interaction.options.getString('guide')
    const eventName = interaction.options.getString('event')

    if (guide) {
      await interaction.reply({
        embeds: [{
          title: 'Usage Guide',
          color: EMBED_COLORS.PURPLED_BLUE,
          description: `**__How does ${botName} work for me?__**\nMost actions on Discord (ban, message edit, member join, etc) are available to be set individually or as a preset to any channel you choose and have \`Manage Webhooks\` permissions in.\n\n**__To setup logging__**\nUse \`/setup\` in the text channel you want to have the selected events log to. Select \`via_presets\` (set many events at once - joinlog, messages, ...) or \`via_individual_event\` (configure logging individually). Once all the desired presets or events you want to log to the current channel are selected, close the selection box and the bot will start logging your selection of events. If you want more information about an event, select it using \`/help event\`.\n\n${contactLine}`,
          fields: [{
            inline: true,
            name: '__Permissions: Logging member joins__',
            value: 'For the bot to accurately log the invite used for a member who joined, it **requires `Manage Channels` (can be channel permission overwrites) and `Manage Server`**. Discord does not send invite information to the bot without them.\n\nYou can get an invite link with these permissions using `/invite`.'
          }, {
            inline: true,
            name: '__Time: Message logging__',
            value: `${botName} cannot log messages upon deletion that it didn't see created first. Stored messages are deleted automatically after ${period}, so messages older than ${period} will not be logged upon deletion.`
          }],
          footer: getEmbedFooter(client.user),
          author: getAuthorField(interaction.user),
          thumbnail: { url: avatarOf(interaction.user, 64) }
        }],
        flags: MessageFlags.Ephemeral
      })
      return
    }

    if (eventName) {
      if (!ALL_EVENTS.includes(eventName)) {
        await interaction.reply({
          content: `Unknown event \`${eventName}\`.`,
          flags: MessageFlags.Ephemeral
        })
        return
      }
      await interaction.reply({
        embeds: [{
          title: `Help for ${eventName} event`,
          color: EMBED_COLORS.PURPLED_BLUE,
          footer: getEmbedFooter(client.user),
          author: getAuthorField(interaction.user),
          description: `__**Description**__\n${EVENT_HELP[eventName]}\n\n${contactLine}`
        }],
        flags: MessageFlags.Ephemeral
      })
      return
    }

    await interaction.reply({
      embeds: [{
        title: 'General Help',
        description: `**How do I configure ${botName}?**\nSee \`/help guide: Usage\` for a short setup guide.`,
        color: EMBED_COLORS.PURPLED_BLUE,
        thumbnail: { url: avatarOf(interaction.user, 64) },
        fields: [{
          inline: true,
          name: 'Open Source',
          value: 'Self-hosted fork at https://github.com/werewolfboy13/logger (based on curtisf/logger)'
        }, {
          inline: false,
          name: 'Privacy & Retention',
          value: `Stored messages are deleted automatically after ${period}. Use \`/clearmydata\` for operator contact details.`
        }, {
          inline: true,
          name: 'Support',
          value: `See \`/help event: <event>\` for details on any event. ${contactLine}`
        }],
        footer: getEmbedFooter(client.user)
      }],
      flags: MessageFlags.Ephemeral
    })
  }
}
