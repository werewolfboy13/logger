const { Events } = require('discord.js')
const { formatUser, avatarOf } = require('../utils/formatUser')
const { storedContent, fieldChunks, truncate } = require('../utils/messageText')
const { isIgnoredChannel, logsEvent } = require('../utils/logSettings')

// An edited message: logged with the text before (from storage) and now, and the stored text updated.
// Only text changes count: Discord also sends an update when a link preview loads.
//
// Edits of one message are read and stored one after another, in the order they came: the next edit
// reads only once this one's text is stored. Otherwise two quick edits of a message already in
// Postgres read on separate connections, and if the first read is slower the older text is stored
// last (and the next log shows "two → one"). The place in line is taken before any wait. The logs are
// sent outside the line, so a slow send does not hold back the next edit.
function createHandler ({ client, cacheGuild, findStored, updateStored, send, logger = console }) {
  const queued = new Map() // message id -> its last queued edit (never rejects)
  function inOrder (id, run) {
    const result = (queued.get(id) ?? Promise.resolve()).then(run)
    // The next edit of the message waits until this one is stored (or failed to be).
    const tail = result.then(edit => edit?.storing, () => {})
    queued.set(id, tail)
    tail.then(() => { if (queued.get(id) === tail) queued.delete(id) })
    return result
  }

  // Reads the text before and stores the new text. Resolves to what the log needs, or null when
  // there is nothing to log or store.
  async function readAndStore (newMessage) {
    if (!client.guildSettingsCache[newMessage.guildId]) await cacheGuild(newMessage.guildId)
    const settings = client.guildSettingsCache[newMessage.guildId]
    if (!settings) return null
    if (isIgnoredChannel(settings, newMessage.channelId, newMessage.channel)) return null
    if (settings.isUserIgnored?.(newMessage.author.id)) return null
    if (newMessage.author.bot && !settings.isLogBots()) return null

    const before = await findStored(newMessage.id)
    if (!before) return null
    const now = storedContent(newMessage.content)
    if (now === before.content) return null // a link preview loading, say: nothing to store or log

    // Stored whether or not edits are logged, so a delete log shows the latest text. A slow or failing
    // store does not hold back or drop the log.
    const storing = updateStored(newMessage.id, newMessage.content)
      .catch(e => logger.warn(`Storing an edited message failed: ${e?.message ?? e}`))
    return { settings, before: before.content, now, storing }
  }

  async function handle (oldMessage, newMessage) {
    if (!newMessage.guildId || !newMessage.author) return
    if (newMessage.author.id === client.user.id) return
    if (!newMessage.content) return // nothing to show (only attachments or embeds left)

    const edit = await inOrder(newMessage.id, () => readAndStore(newMessage))
    if (!edit) return
    if (logsEvent(edit.settings, 'messageUpdate')) {
      for (const pkg of editLog(newMessage, edit.before, edit.now)) await send(pkg)
    }
    await edit.storing
  }
  // Resolves once the edits in line have been stored (shutdown waits for it before Postgres closes).
  handle.settled = () => Promise.allSettled([...queued.values()])
  // Messages with edits in line (tests).
  handle.queued = () => queued.size
  return handle
}

// The log of an edit: one embed, or two when the texts together are too long for one.
function editLog (message, before, now) {
  const who = message.member ?? message.author
  const channel = message.channel
  const place = channel?.isThread?.() ? 'Thread' : 'Channel'
  const embed = {
    author: { name: formatUser(who), icon_url: avatarOf(who) },
    description: `**${formatUser(who)}** updated their message in: ${channel?.name ?? 'a channel'}.`,
    fields: [{
      name: place,
      value: `<#${message.channelId}> (${channel?.name ?? message.channelId})\n[Go To Message](https://discord.com/channels/${message.guildId}/${message.channelId}/${message.id})`
    }],
    color: 15084269
  }
  const idField = { name: 'ID', value: `\`\`\`ini\nUser = ${message.author.id}\nMessage = ${message.id}\`\`\`` }

  // Long edits (Nitro allows 4,000 characters): the texts go in descriptions, over two messages.
  if (now.length + before.length > 4000) {
    const second = structuredClone(embed)
    delete second.author
    second.description = truncate(`**__Previously__**:\n${before.replace(/`/g, '')}`, 4096)
    second.fields.push(idField)
    embed.description = truncate(`${embed.description}\n\n**__Now__**:\n${now.replace(/`/g, '')}`, 4096)
    embed.fields = []
    return [
      { guildID: message.guildId, eventName: 'messageUpdate', embeds: [embed], noFooter: true },
      { guildID: message.guildId, eventName: 'messageUpdate', embeds: [second] }
    ]
  }

  fieldChunks(now).forEach((chunk, i) => embed.fields.push({ name: i === 0 ? 'Now' : 'Now Continued', value: chunk }))
  fieldChunks(before).forEach((chunk, i) => embed.fields.push({ name: i === 0 ? 'Previous' : 'Previous Continued', value: chunk }))
  embed.fields.push(idField)
  return [{ guildID: message.guildId, eventName: 'messageUpdate', embeds: [embed] }]
}

let handler = null
module.exports = {
  on: Events.MessageUpdate,
  createHandler,
  editLog,
  // Edits still being read and stored (shutdown).
  settled: () => handler ? handler.settled() : Promise.resolve(),
  handle: (...args) => {
    handler ??= createHandler({
      client: global.bot,
      cacheGuild: require('../utils/cacheGuild'),
      findStored: id => require('../utils/storedMessages').botMessageStore().find(id),
      updateStored: require('../../db/interfaces/postgres/update').updateMessageByID,
      send: require('../modules/webhooksender'),
      logger: global.logger
    })
    return handler(...args)
  }
}
