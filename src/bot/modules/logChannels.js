// Log channels that may have been deleted.
//
// discord.js drops a deleted channel from its cache, but a cache miss alone is no proof (a server can be
// unavailable during an outage), so Discord is asked once, and the setting is cleared only when it
// answers Unknown Channel. Events arriving meanwhile share that one request, and after an inconclusive
// answer the channel is not asked about again for retryDelayMs.

const UNKNOWN_CHANNEL = 10003

// Forgets a log channel that no longer exists: its cached webhook, and every event logged to it. The
// database goes first: if it fails, the cached settings still name the channel, so a later event checks
// again and the clear is retried.
//
// One clear per server at a time: the database clear reads and writes the server's whole settings, so
// two at once could put back the channel the other one removed.
function createLogChannelClearer ({ client, webhookCache, clearEventByID }) {
  const queues = new Map()
  async function clear (guildId, channelId) {
    await webhookCache.deleteWebhook(channelId)
    await clearEventByID(guildId, channelId)
    client.guildSettingsCache[guildId]?.clearEventByID(channelId)
  }
  return function clearLogChannel (guildId, channelId) {
    const previous = queues.get(guildId) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(() => clear(guildId, channelId))
    const tail = next.catch(() => {})
    queues.set(guildId, tail)
    tail.then(() => { if (queues.get(guildId) === tail) queues.delete(guildId) })
    return next
  }
}

function createChannelConfirmer ({ client, clearLogChannel, logger, retryDelayMs = 60 * 1000, now = () => Date.now() }) {
  const running = new Map()
  const checkedUntil = new Map()

  async function check (guild, channelId) {
    try {
      const channel = await client.channels.fetch(channelId)
      if (channel) return channel
    } catch (e) {
      if (e?.code === UNKNOWN_CHANNEL) {
        logger.warn(`Log channel ${channelId} in ${guild.id} no longer exists; clearing it from the settings.`)
        try {
          await clearLogChannel(guild.id, channelId)
          return null
        } catch (err) {
          logger.warn(`Clearing deleted log channel ${channelId} in ${guild.id} failed, will retry: ${err?.message ?? err}`)
        }
      }
    }
    checkedUntil.set(channelId, now() + retryDelayMs)
    return null
  }

  // Resolves to the channel when it exists after all, else null.
  return function confirmLogChannel (guild, channelId) {
    if (!guild?.available) return Promise.resolve(null)
    if (running.has(channelId)) return running.get(channelId)
    const until = checkedUntil.get(channelId)
    if (until !== undefined) {
      if (now() < until) return Promise.resolve(null)
      checkedUntil.delete(channelId)
    }
    const checking = check(guild, channelId).finally(() => running.delete(channelId))
    running.set(channelId, checking)
    return checking
  }
}

// The bot's instances, built on first use (the client does not exist when this file is loaded), and
// shared by the event middleware and the webhook sender.
let defaults = null
function botLogChannels () {
  if (!defaults) {
    const client = global.bot
    const clearLogChannel = createLogChannelClearer({
      client,
      webhookCache: require('./webhookcache'),
      clearEventByID: require('../../db/interfaces/postgres/update').clearEventByID
    })
    defaults = { clearLogChannel, confirmLogChannel: createChannelConfirmer({ client, clearLogChannel, logger: global.logger }) }
  }
  return defaults
}
botLogChannels.reset = () => { defaults = null }

module.exports = { createLogChannelClearer, createChannelConfirmer, botLogChannels, UNKNOWN_CHANNEL }
