const { MessageFlags } = require('discord.js')
const { retentionDays, ownerContact } = require('../config')
const { getAuthorField, getEmbedFooter } = require('../utils/embeds')

module.exports = {
  name: 'clearmydata',
  func: async (interaction, ctx = {}) => {
    const client = ctx.client ?? global.bot
    const env = ctx.env ?? process.env
    const days = retentionDays(env)
    const period = days === 1 ? '1 day' : `${days} days`
    const contact = ownerContact(env)
    const how = contact
      ? `To request removal of your stored messages, contact the bot operator: ${contact}.`
      : 'To request removal of your stored messages, contact your server admins or the person hosting this bot.'

    await interaction.reply({
      embeds: [{
        title: 'Clear my data',
        description: `${how}\n\nStored messages are deleted automatically after ${period}.`,
        color: 16711680,
        timestamp: new Date().toISOString(),
        footer: getEmbedFooter(client.user),
        author: getAuthorField(interaction.user),
        fields: []
      }],
      flags: MessageFlags.Ephemeral
    })
  }
}
