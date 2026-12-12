const { MessageFlags } = require('discord.js')
const { registerSlashCommands } = require('../utils/registerCommands')
const { truncate } = require('../utils/messageText')

module.exports = {
  name: 'setcmds',
  type: 'creator',
  func: async (interaction, ctx = {}) => {
    const client = ctx.client ?? global.bot
    const logger = ctx.logger ?? global.logger
    const env = ctx.env ?? process.env
    const register = ctx.registerSlashCommands ?? registerSlashCommands
    const scope = interaction.options.getString('scope')

    if (scope !== 'guild' && scope !== 'global') {
      await interaction.reply({
        content: 'Incorrect usage, options are `guild` or `global`.',
        flags: MessageFlags.Ephemeral
      })
      return
    }

    // Global command overwrites can take >3 s on Discord REST; defer first so the token stays valid.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral })
    try {
      const count = await register({
        rest: client.rest,
        applicationId: client.application?.id ?? client.user.id,
        scope,
        guildId: interaction.guildId,
        disableInviteCommands: env.DISABLE_INVITE_COMMANDS === 'true',
        env
      })
      const label = scope === 'guild' ? 'Guild' : 'Globally'
      const msg = `${label} set ${count} slash command(s) successfully.`
      logger?.info?.(msg)
      await interaction.editReply({ content: msg })
    } catch (e) {
      logger?.error?.('Error setting slash commands', e)
      await interaction.editReply({
        content: `Error setting slash commands:\n${truncate(String(e?.message ?? e), 1900)}`
      })
    }
  }
}
