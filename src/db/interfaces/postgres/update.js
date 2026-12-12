const pool = require('../../clients/postgres')
const getDoc = require('./read').getGuild
const cacheGuild = require('../../../bot/utils/cacheGuild')
const batcher = require('../../messageBatcher')
const aes = require('../../aes')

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
  voiceChannelLeave: '',
  voiceChannelJoin: '',
  voiceStateUpdate: '',
  voiceChannelSwitch: '',
  guildEmojisUpdate: '',
  guildMemberNickUpdate: '',
  guildMemberBoostUpdate: '',
  guildMemberVerify: '' // I am a moron for having an object representing
} // default event settings in multiple places instead of in constants.js

async function clearEventLog (guildID) {
  const res = await pool.query('UPDATE guilds SET event_logs=$1 WHERE id=$2', [{ ...eventLogs }, guildID])
  await cacheGuild(guildID)
  return res
}

async function clearEventByID (guildID, channelID) {
  const doc = await getDoc(guildID)
  const eventLogs = doc.event_logs
  Object.keys(eventLogs).forEach(event => {
    if (eventLogs[event] === channelID) {
      eventLogs[event] = ''
    }
  })
  await pool.query('UPDATE guilds SET event_logs=$1 WHERE id=$2', [eventLogs, guildID])
  await cacheGuild(guildID)
}

async function setAllEventsOneId (guildID, channelID) {
  const doc = await getDoc(guildID)
  const eventLogs = doc.event_logs
  Object.keys(eventLogs).forEach(event => {
    eventLogs[event] = channelID
  })
  await pool.query('UPDATE guilds SET event_logs=$1 WHERE id=$2', [eventLogs, guildID])
  await cacheGuild(guildID)
}

async function setEventsLogId (guildID, channelID, events) {
  if (!events.length) return
  const doc = await getDoc(guildID)
  events.forEach(event => {
    doc.event_logs[event] = channelID
  })
  // Turning events on via /setup also re-enables any of them left in disabled_events by legacy togglemodule.
  if (channelID) {
    const enabled = new Set(events)
    const disabled = (doc.disabled_events || []).filter(event => !enabled.has(event))
    await pool.query('UPDATE guilds SET event_logs=$1, disabled_events=$2 WHERE id=$3', [doc.event_logs, disabled, guildID])
  } else {
    await pool.query('UPDATE guilds SET event_logs=$1 WHERE id=$2', [doc.event_logs, guildID])
  }
  await cacheGuild(guildID)
}

async function resetGuildSettings (guildID) {
  await pool.query(
    "UPDATE guilds SET event_logs=$1, ignored_channels=$2, disabled_events=$3, log_bots=$4, custom_settings=$5, features='{}'::jsonb, ignored_users='{}' WHERE id=$6",
    [{ ...eventLogs }, [], [], false, {}, guildID]
  )
  await cacheGuild(guildID)
}

async function setGuildFeature (guildID, key, enabled) {
  await getDoc(guildID)
  const patch = JSON.stringify({ [key]: Boolean(enabled) })
  await pool.query("UPDATE guilds SET features = COALESCE(features, '{}'::jsonb) || $1::jsonb WHERE id=$2", [patch, guildID])
  await cacheGuild(guildID)
  return Boolean(enabled)
}

async function toggleIgnoreUser (guildID, userID) {
  const doc = await getDoc(guildID)
  const list = [...(doc.ignored_users || [])]
  let ignored = true
  if (list.includes(userID)) {
    list.splice(list.indexOf(userID), 1)
    ignored = false
  } else {
    list.push(userID)
  }
  await pool.query('UPDATE guilds SET ignored_users=$1 WHERE id=$2', [list, guildID])
  if (global.bot?.guildSettingsCache?.[guildID]) {
    global.bot.guildSettingsCache[guildID].ignoredUsers = list
  }
  return ignored
}

async function clearIgnoredUsers (guildID) {
  await pool.query('UPDATE guilds SET ignored_users=$1 WHERE id=$2', [[], guildID])
  if (global.bot?.guildSettingsCache?.[guildID]) {
    global.bot.guildSettingsCache[guildID].ignoredUsers = []
  }
}

// async function setEventsRawLogs (guildID, channelID, events) {
//   const doc = await getDoc(guildID)
//   doc.event_logs = { ...doc.event_logs, ...events }
//   await pool.query('UPDATE guilds SET event_logs=$1 WHERE id=$2', [doc.event_logs, guildID])
//   await cacheGuild(guildID)
// }

async function disableEvent (guildID, event) {
  const doc = await getDoc(guildID)
  let disabled = true
  if (doc.disabled_events.includes(event)) {
    doc.disabled_events.splice(doc.disabled_events.indexOf(event), 1)
    disabled = false
  } else {
    doc.disabled_events.push(event)
  }
  global.bot.guildSettingsCache[guildID].disabledEvents = doc.disabled_events
  await pool.query('UPDATE guilds SET disabled_events=$1 WHERE id=$2', [doc.disabled_events, guildID])
  await cacheGuild(guildID)
  return disabled
}

async function ignoreChannel (guildID, channelID) {
  const doc = await getDoc(guildID)
  let disabled = true
  if (doc.ignored_channels.includes(channelID)) {
    const index = doc.ignored_channels.indexOf(channelID)
    doc.ignored_channels.splice(index, 1)
    disabled = false
  } else {
    doc.ignored_channels.push(channelID)
  }
  global.bot.guildSettingsCache[guildID].ignoredChannels = doc.ignored_channels
  await pool.query('UPDATE guilds SET ignored_channels=$1 WHERE id=$2', [doc.ignored_channels, guildID])
  return disabled
}

async function clearIgnoredChannels (guildID) {
  global.bot.guildSettingsCache[guildID].ignoredChannels = []
  await pool.query('UPDATE guilds SET ignored_channels=$1 WHERE id=$2', [[], guildID])
}

async function toggleLogBots (guildID) {
  const doc = await getDoc(guildID)
  await pool.query('UPDATE guilds SET log_bots=$1 WHERE id=$2', [!doc.log_bots, guildID])
  global.bot.guildSettingsCache[guildID].logBots = !doc.log_bots
  return !doc.log_bots
}

// Stores a message's new text, stored the same way as new messages (messageText.storedContent).
// A message still buffered is changed there. One in a write that is running is changed there too, and
// once that write has finished: if it failed, the row is back in the buffer with the new text (a newer
// edit may have changed it since, so it is left alone); if it was saved, Postgres gets the new text,
// unless the message was deleted meanwhile.
// UPDATEs of one message run one after another, in the order the edits came, so an older edit's text can
// never land after a newer one's (separate pool connections are not ordered).
const queued = new Map() // message id -> its last queued UPDATE (never rejects)
function inOrder (id, run) {
  const result = (queued.get(id) ?? Promise.resolve()).then(run)
  const tail = result.catch(() => {})
  queued.set(id, tail)
  tail.then(() => { if (queued.get(id) === tail) queued.delete(id) })
  return result
}

async function updateMessageByID (id, content) {
  const { storedContent } = require('../../../bot/utils/messageText')
  const stored = storedContent(content)
  const where = batcher.updateMessage(id, stored)
  if (where === 'buffered') return
  return inOrder(id, async () => {
    if (where === 'writing') {
      if (await batcher.settled(id) !== 'saved') return
    }
    return await pool.query('UPDATE messages SET content=$1 WHERE id=$2', [aes.encrypt(stored), id])
  })
}
// Resolves once the queued UPDATEs have run (shutdown waits for it before Postgres closes).
updateMessageByID.settled = () => Promise.allSettled([...queued.values()])
// Messages with UPDATEs queued (tests).
updateMessageByID.queued = () => queued.size

exports.toggleLogBots = toggleLogBots
exports.disableEvent = disableEvent
exports.ignoreChannel = ignoreChannel
exports.clearEventLog = clearEventLog
exports.clearEventByID = clearEventByID
exports.setAllEventsOneId = setAllEventsOneId
exports.setEventsLogId = setEventsLogId
exports.clearIgnoredChannels = clearIgnoredChannels
exports.resetGuildSettings = resetGuildSettings
exports.setGuildFeature = setGuildFeature
exports.toggleIgnoreUser = toggleIgnoreUser
exports.clearIgnoredUsers = clearIgnoredUsers
// exports.setEventsRawLogs = setEventsRawLogs
exports.updateMessageByID = updateMessageByID
