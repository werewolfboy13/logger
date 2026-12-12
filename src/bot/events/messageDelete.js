const { Events } = require('discord.js')
const { formatUser, avatarOf } = require('../utils/formatUser')
const { getEmbedFooter } = require('../utils/embeds')
const { fieldChunks, truncate } = require('../utils/messageText')
const { isIgnoredChannel, logsEvent } = require('../utils/logSettings')
const { botDeleteAuditTracker } = require('../utils/messageDeleteAudit')

// A deleted message: removed from storage (in every server, logged or not), and, where the server logs
// deletes in that channel, logged with the text it had (plus any stored images when image logging is
// on, and who deleted it from the audit log when whoDeleted is on). discord.js passes a partial
// message (only its id and channel), so the text comes from storage.
function createHandler ({
  client,
  cacheGuild,
  store,
  send,
  findDeleter = (guild, opts) => botDeleteAuditTracker().findDeleter(guild, opts),
  now = Date.now,
  env = process.env,
  logger = console
}) {
  return async message => {
    if (!message.guildId) return
    const since = now()
    // take() forgets the message before anything else can fail; the text is read only if it is logged.
    const [stored] = await store.take(
      [message.id],
      async () => {
        if (!client.guildSettingsCache[message.guildId]) await cacheGuild(message.guildId)
        const settings = client.guildSettingsCache[message.guildId]
        return Boolean(settings) && logsEvent(settings, 'messageDelete') && !isIgnoredChannel(settings, message.channelId, message.channel)
      },
      {
        includeAttachments: () => Boolean(client.guildSettingsCache[message.guildId]?.isFeatureEnabled?.('imageLogging', env))
      }
    )
    if (!stored) return

    const settings = client.guildSettingsCache[message.guildId]
    if (settings?.isUserIgnored?.(stored.author_id, env)) return

    const guild = message.guild ?? client.guilds.cache.get(message.guildId)
    const author = await authorOf(client, guild, stored.author_id)

    let deleterEntry = null
    const whoDeletedOn = Boolean(settings?.isFeatureEnabled?.('whoDeleted', env))
    if (whoDeletedOn && guild) {
      deleterEntry = await findDeleter(guild, {
        targetId: stored.author_id,
        channelId: message.channelId,
        since,
        logger
      })
    }

    // At most 4,000 characters of text, so the embed stays under Discord's 6,000.
    const fields = fieldChunks(truncate(stored.content, 4000)).map((chunk, i) => ({ name: i === 0 ? 'Content' : 'Continued', value: chunk }))
    const executor = deleterEntry?.executor ?? null
    const executorId = executor?.id ?? deleterEntry?.executorId ?? null
    if (whoDeletedOn) {
      fields.push({
        name: 'Deleted By',
        value: executor
          ? `${formatUser(executor)} (<@${executor.id}>)`
          : executorId
            ? `<@${executorId}>`
            : 'Unknown (probably the author)'
      })
    }
    const idLines = [`User = ${stored.author_id}`, `Message = ${stored.id}`]
    if (executorId) idLines.push(`Executor = ${executorId}`)
    fields.push(
      { name: 'Date', value: `<t:${Math.round(Number(stored.ts) / 1000)}:F>` },
      { name: 'ID', value: `\`\`\`ini\n${idLines.join('\n')}\`\`\`` }
    )

    const files = stored.attachments?.length
      ? stored.attachments.map(a => ({ name: a.name, data: a.data, contentType: a.contentType }))
      : undefined

    const embed = {
      author: author ? { name: formatUser(author), icon_url: avatarOf(author) } : { name: `Unknown user (${stored.author_id})` },
      description: `Message deleted in <#${message.channelId}>`,
      fields,
      ...(executor ? { footer: getEmbedFooter(executor) } : {}),
      ...(files?.length ? { image: { url: `attachment://${files[0].name}` } } : {}),
      color: 8530669
    }

    await send({
      guildID: message.guildId,
      eventName: 'messageDelete',
      embeds: [embed],
      ...(files ? { files } : {})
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
      send: require('../modules/webhooksender'),
      logger: global.logger
    })
    return handler(...args)
  }
}
