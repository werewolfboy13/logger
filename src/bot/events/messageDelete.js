const { Events } = require('discord.js')
const { formatUser, avatarOf } = require('../utils/formatUser')
const { fieldChunks, truncate } = require('../utils/messageText')
const { isIgnoredChannel, logsEvent } = require('../utils/logSettings')

// A deleted message: removed from storage (in every server, logged or not), and, where the server logs
// deletes in that channel, logged with the text it had. discord.js passes a partial message (only its id
// and channel), so the text comes from storage.
function createHandler ({ client, cacheGuild, store, send }) {
  return async message => {
    if (!message.guildId) return
    // take() forgets the message before anything else can fail; the text is read only if it is logged.
    const [stored] = await store.take([message.id], async () => {
      if (!client.guildSettingsCache[message.guildId]) await cacheGuild(message.guildId)
      const settings = client.guildSettingsCache[message.guildId]
      return Boolean(settings) && logsEvent(settings, 'messageDelete') && !isIgnoredChannel(settings, message.channelId, message.channel)
    })
    if (!stored) return

    const guild = message.guild ?? client.guilds.cache.get(message.guildId)
    const author = await authorOf(client, guild, stored.author_id)
    // At most 4,000 characters of text, so the embed stays under Discord's 6,000.
    const fields = fieldChunks(truncate(stored.content, 4000)).map((chunk, i) => ({ name: i === 0 ? 'Content' : 'Continued', value: chunk }))
    fields.push(
      { name: 'Date', value: `<t:${Math.round(Number(stored.ts) / 1000)}:F>` },
      { name: 'ID', value: `\`\`\`ini\nUser = ${stored.author_id}\nMessage = ${stored.id}\`\`\`` }
    )
    await send({
      guildID: message.guildId,
      eventName: 'messageDelete',
      embeds: [{
        author: author ? { name: formatUser(author), icon_url: avatarOf(author) } : { name: `Unknown user (${stored.author_id})` },
        description: `Message deleted in <#${message.channelId}>`,
        fields,
        color: 8530669
      }]
    })
  }
}

// The member who wrote it (for the nickname), else the user, else null (left the server, unknown).
async function authorOf (client, guild, userId) {
  const cached = guild?.members.cache.get(userId)
  if (cached) return cached
  const member = await guild?.members.fetch(userId).catch(() => null)
  return member ?? client.users.cache.get(userId) ?? null
}

let handler = null
module.exports = {
  on: Events.MessageDelete,
  createHandler,
  authorOf,
  handle: (...args) => {
    handler ??= createHandler({
      client: global.bot,
      cacheGuild: require('../utils/cacheGuild'),
      store: require('../utils/storedMessages').botMessageStore(),
      send: require('../modules/webhooksender')
    })
    return handler(...args)
  }
}
