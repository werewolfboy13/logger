const { MessageFlags } = require('discord.js')
const { registerSlashCommands } = require('../utils/registerCommands')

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

    try {
      const count = await register({
        rest: client.rest,
        applicationId: client.application?.id ?? client.user.id,
        scope,
        guildId: interaction.guildId,
        disableInviteCommands: env.DISABLE_INVITE_COMMANDS === 'true'
      })
      const label = scope === 'guild' ? 'Guild' : 'Globally'
      const msg = `${label} set ${count} slash command(s) successfully.`
      logger?.info?.(msg)
      await interaction.reply({ content: msg, flags: MessageFlags.Ephemeral })
    } catch (e) {
      logger?.error?.('Error setting slash commands', e)
      await interaction.reply({
        content: `Error setting slash commands:\n${e?.message ?? e}`,
        flags: MessageFlags.Ephemeral
      })
    }
  }
}
