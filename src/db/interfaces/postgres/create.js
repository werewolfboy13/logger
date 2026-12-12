const pool = require('../../clients/postgres')
const aes = require('../../aes')
const cacheGuild = require('../../../bot/utils/cacheGuild')
const batchHandler = require('../../messageBatcher')

const eventLogs = {
  channelCreate: '',
  channelUpdate: '',
  channelDelete: '',
  guildBanAdd: '',
  guildBanRemove: '',
  guildRoleCreate: '',
  guildRoleDelete: '',
  guildRoleUpdate: '',
  guildUpdate: '',
  messageDelete: '',
  messageDeleteBulk: '',
  messageUpdate: '',
  guildMemberAdd: '',
  guildMemberKick: '',
  guildMemberRemove: '',
  guildMemberUpdate: '',
  guildMemberVerify: '',
  voiceChannelLeave: '',
  voiceChannelJoin: '',
  voiceStateUpdate: '',
  voiceChannelSwitch: '',
  guildEmojisUpdate: '',
  guildMemberNickUpdate: '',
  guildMemberBoostUpdate: ''
}

async function createGuild (guild) {
  try {
    await pool.query('INSERT INTO guilds (id, owner_id, ignored_channels, disabled_events, event_logs, log_bots, custom_settings) VALUES ($1, $2, $3, $4, $5, $6, $7)', [guild.id, guild.ownerId ?? guild.ownerID, [], [], eventLogs, false, { }]) // Regenerate the document if a user kicks and reinvites the bot.
    await cacheGuild(guild.id)
  } catch (e) { }
}

// Stores a new message (through the batcher) with optional encrypted image attachments.
// The discord.js message is not changed.
async function cacheMessage (message, attachments = []) {
  const { storedContent } = require('../../../bot/utils/messageText')
  const sent = message.createdTimestamp ? new Date(message.createdTimestamp) : new Date()
  await batchHandler.addItem([message.id, message.author.id, aes.encrypt(storedContent(message.content)), '', sent.toISOString()], attachments)
}

// Attaches downloaded encrypted images to an already-cached message (no-op if deleted meanwhile).
async function attachMessageImages (messageID, attachments) {
  await batchHandler.attachImages(messageID, attachments)
}

exports.cacheMessage = cacheMessage
exports.attachMessageImages = attachMessageImages
exports.createGuild = createGuild
