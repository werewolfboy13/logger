const pool = require('../../clients/postgres')

exports.deleteGuild = async function (guildID) {
  return await pool.query('DELETE FROM guilds WHERE id=$1', [guildID])
}

exports.deleteMessage = async function (messageID) {
  return await pool.query('DELETE FROM messages WHERE id=$1', [messageID])
}

exports.deleteMessages = async function (messageIDs) {
  if (!messageIDs.length) return
  return await pool.query('DELETE FROM messages WHERE id = ANY ($1)', [messageIDs])
}
