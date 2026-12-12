const { EMBED_COLORS } = require('../utils/constants')
const { avatarOf } = require('../utils/formatUser')

module.exports = {
  name: 'ping',
  func: async (interaction, ctx = {}) => {
    const client = ctx.client ?? global.bot
    const start = Date.now()
    const rawPing = interaction.guild?.shard?.ping ?? client?.ws?.ping
    const latency = Number.isFinite(rawPing) && rawPing >= 0 ? `${Math.round(rawPing)} ms` : 'unavailable'
    const thumbnail = { url: avatarOf(interaction.user, 64) }

    await interaction.reply({
      embeds: [{
        title: 'Pong',
        description: `Fetching RTT time, gateway latency: ${latency}`,
        thumbnail,
        color: EMBED_COLORS.YELLOW_ORANGE
      }]
    })

    await interaction.editReply({
      embeds: [{
        title: 'Pong',
        description: `I'm alive! Gateway latency: ${latency} | RTT time: ${Date.now() - start} ms`,
        thumbnail,
        color: EMBED_COLORS.GREEN
      }]
    })
  }
}
