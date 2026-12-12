const { Events } = require('discord.js')
const { formatUser } = require('../utils/formatUser')
const { isIgnoredChannel, logsEvent } = require('../utils/logSettings')
const { plainContent } = require('../utils/messageText')

// Messages deleted together (a purge, or a ban that deletes a user's recent messages): removed from
// storage in every server, and, where the server logs bulk deletes, logged with their text. The text
// goes to the paste server when PASTE_CREATE_ENDPOINT and PASTE_BASE_URL are set, else into a text file
// attached to the log. Nothing is read or uploaded for a server that does not log them, or ignores the
// channel, and nothing is uploaded until the sender knows the log can be delivered.
function createHandler ({ client, cacheGuild, store, send, paste, env = process.env, logger }) {
  return async (messages, channel) => {
    const guildId = channel?.guildId ?? messages.first()?.guildId
    if (!guildId) return
    const ids = [...messages.keys()]
    // take() forgets them all before anything else can fail; the text is read only if it is logged.
    const stored = await store.take(ids, async () => {
      if (!client.guildSettingsCache[guildId]) await cacheGuild(guildId)
      const settings = client.guildSettingsCache[guildId]
      return logsEvent(settings, 'messageDeleteBulk') && !isIgnoredChannel(settings, channel?.id, channel)
    })
    const settings = client.guildSettingsCache[guildId]
    const visible = stored.filter(m => !settings?.isUserIgnored?.(m.author_id, env))
    if (!visible.length) return

    // Plain text, as typed: stored text is Markdown escaped for embeds.
    const text = visible.map(m => {
      const user = client.users.cache.get(m.author_id)
      return `${user ? formatUser(user) : 'Unknown user'} (${m.author_id}) | ${new Date(Number(m.ts)).toUTCString()}: ${plainContent(m.content)}`
    }).join('\r\n')

    const embed = {
      description: `**${visible.length}** message(s) were deleted and known in cache`,
      color: 15550861
    }
    // Runs inside the sender once it has a webhook to deliver to, so nothing is uploaded for a log that
    // cannot be sent.
    async function prepare (pkg) {
      if (env.PASTE_CREATE_ENDPOINT && env.PASTE_BASE_URL) {
        try {
          const key = await paste(text, env)
          embed.description += `, [link to messages](${env.PASTE_BASE_URL}/${key}.txt)`
          return
        } catch (e) {
          logger.warn(`Uploading deleted messages to the paste server failed, attaching them instead: ${e?.message ?? e}`)
        }
      }
      pkg.files = [textFile(text)]
    }
    await send({ guildID: guildId, eventName: 'messageDeleteBulk', embeds: [embed], prepare })
  }
}

function textFile (text) {
  return { name: 'deleted-messages.txt', data: Buffer.from(text, 'utf8'), contentType: 'text/plain; charset=utf-8' }
}

// Uploads to a haste-style paste server; resolves to the document key.
async function pasteToServer (text, env) {
  const res = await require('superagent')
    .post(env.PASTE_CREATE_ENDPOINT)
    .set('Authorization', env.PASTE_CREATE_TOKEN ?? '')
    .set('Content-Type', 'text/plain')
    .timeout({ response: 10 * 1000, deadline: 20 * 1000 })
    .send(text)
  if (!res.body?.key) throw new Error(`no document key in the answer (HTTP ${res.status})`)
  return res.body.key
}

let handler = null
module.exports = {
  on: Events.MessageBulkDelete,
  createHandler,
  pasteToServer,
  handle: (...args) => {
    handler ??= createHandler({
      client: global.bot,
      cacheGuild: require('../utils/cacheGuild'),
      store: require('../utils/storedMessages').botMessageStore(),
      send: require('../modules/webhooksender'),
      paste: pasteToServer,
      logger: global.logger
    })
    return handler(...args)
  }
}
