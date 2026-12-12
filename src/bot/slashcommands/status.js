const { MessageFlags } = require('discord.js')
const { EMBED_COLORS } = require('../utils/constants')
const { getEmbedFooter } = require('../utils/embeds')

function formatUptime (seconds) {
  const total = Math.max(0, Math.floor(seconds))
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const parts = []
  if (days) parts.push(`${days}d`)
  if (hours || parts.length) parts.push(`${hours}h`)
  if (mins || parts.length) parts.push(`${mins}m`)
  parts.push(`${secs}s`)
  return parts.join(' ')
}

function mb (bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

module.exports = {
  name: 'status',
  type: 'creator',
  formatUptime,
  func: async (interaction, ctx = {}) => {
    const client = ctx.client ?? global.bot
    const uptimeSec = ctx.uptime ? ctx.uptime() : process.uptime()
    const mem = ctx.memoryUsage ? ctx.memoryUsage() : process.memoryUsage()
    const shards = client.ws?.shards ? [...client.ws.shards.values()] : []
    const shardCount = shards.length || 1
    const rawPing = client.ws?.ping
    const pingText = Number.isFinite(rawPing) && rawPing >= 0 ? `${Math.round(rawPing)} ms` : 'unavailable'
    const guilds = client.guilds?.cache?.size ?? 0

    await interaction.reply({
      embeds: [{
        title: 'Bot Status',
        color: EMBED_COLORS.PURPLED_BLUE,
        fields: [
          { name: 'Uptime', value: formatUptime(uptimeSec), inline: true },
          { name: 'Servers', value: String(guilds), inline: true },
          { name: 'Shards', value: `${shardCount} (ping: ${pingText})`, inline: true },
          { name: 'Memory', value: `RSS: ${mb(mem.rss)}\nHeap: ${mb(mem.heapUsed)} / ${mb(mem.heapTotal)}`, inline: true },
          { name: 'Node.js', value: process.version, inline: true }
        ],
        footer: getEmbedFooter(client.user)
      }],
      flags: MessageFlags.Ephemeral
    })
  }
}
