const pool = require('../../clients/postgres')
const createGuild = require('./create').createGuild
const aes = require('../../aes')

async function getAllGuilds () {
  const doc = await pool.query('SELECT * FROM guilds;')
  return doc.rows
}

// A server's settings. A server the bot is in that has none gets them created, once: if that fails
// (or the server is unavailable, so its owner is unknown), this returns undefined instead of retrying.
async function getGuild (guildID) {
  const select = () => pool.query('SELECT * FROM guilds WHERE id=$1;', [guildID])
  const doc = await select()
  if (doc.rows.length > 0) return doc.rows[0]
  const guild = global.bot.guilds.cache.get(guildID)
  if (!guild?.available || !guild.ownerId) return undefined
  await createGuild(guild)
  return (await select()).rows[0]
}

async function getMessagesByAuthor (userID) {
  const resp = await pool.query('SELECT * FROM messages WHERE author_id=$1', [userID])
  const promiseArray = resp.rows.map(m => {
    const decryptedMessage = decryptMessageDoc(m)
    return decryptedMessage
  })
  const done = await Promise.all(promiseArray)
  return done
}

async function getMessageById (messageID) {
  let message = await pool.query('SELECT * FROM messages WHERE id=$1', [messageID])
  if (message.rows.length === 0) return null
  message = await decryptMessageDoc(message.rows[0])
  return message
}

async function decryptMessageDoc (message) {
  message.content = aes.decrypt(message.content)
  if (message.attachment_b64) message.attachment_b64 = aes.decrypt(message.attachment_b64)
  return message
}

async function getMessagesByIds (messageIds) {
  const message = await pool.query('SELECT * FROM messages WHERE id = ANY ($1)', [messageIds])
  return Promise.all(message.rows.map(decryptMessageDoc))
}

async function getMessageAttachments (messageID) {
  const res = await pool.query('SELECT filename, content_type, data FROM message_attachments WHERE message_id=$1 ORDER BY att_index ASC, id ASC', [messageID])
  return res.rows.map(row => ({
    name: row.filename,
    contentType: row.content_type,
    data: aes.decrypt(row.data)
  }))
}

exports.getMessageById = getMessageById
exports.getMessagesByAuthor = getMessagesByAuthor
exports.getAllGuilds = getAllGuilds
exports.getGuild = getGuild
exports.getMessagesByIds = getMessagesByIds
exports.getMessageAttachments = getMessageAttachments
