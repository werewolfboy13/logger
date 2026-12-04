const { Events } = require('discord.js')
const { formatUser } = require('../utils/formatUser')

// Messages deleted together (a purge, or a ban that deletes a user's recent messages): removed from
// storage (in every server, logged or not), and logged with their text. The text goes to the paste
// server when PASTE_CREATE_ENDPOINT is set, else into a text file attached to the log.
function createHandler ({ client, store, send, paste, env = process.env, logger }) {
  return async (messages, channel) => {
    const guildId = channel?.guildId ?? messages.first()?.guildId
    if (!guildId) return
    const ids = [...messages.keys()]
    const stored = await store.findMany(ids)
    if (!stored.length) return
    await store.forget(stored.map(m => m.id))

    const text = stored.map(m => {
      const user = client.users.cache.get(m.author_id)
      return `${user ? formatUser(user) : 'Unknown user'} (${m.author_id}) | ${new Date(Number(m.ts)).toUTCString()}: ${m.content}`
    }).join('\r\n')

    const embed = {
      description: `**${stored.length}** message(s) were deleted and known in cache`,
      color: 15550861
    }
    const pkg = { guildID: guildId, eventName: 'messageDeleteBulk', embeds: [embed] }
    if (env.PASTE_CREATE_ENDPOINT) {
      try {
        const key = await paste(text, env)
        embed.description += `, [link to messages](${env.PASTE_BASE_URL}/${key}.txt)`
      } catch (e) {
        logger.warn(`Uploading deleted messages to the paste server failed, attaching them instead: ${e?.message ?? e}`)
        pkg.files = [textFile(text)]
      }
    } else {
      pkg.files = [textFile(text)]
    }
    await send(pkg)
  }
}

function textFile (text) {
  return { name: 'deleted-messages.txt', data: Buffer.from(text, 'utf8') }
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
      store: require('../utils/storedMessages').botMessageStore(),
      send: require('../modules/webhooksender'),
      paste: pasteToServer,
      logger: global.logger
    })
    return handler(...args)
  }
}
