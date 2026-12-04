const { hasChannelPerms } = require('../utils/permissions')

const UNKNOWN_CHANNEL = 10003

// Finds the bot's webhook in a log channel, or creates one, and caches it in Redis as id|token.
//
// One lookup per channel at a time: events arriving meanwhile share it. After a failure the channel is
// left alone for retryDelayMs, so a broken channel is not fetched on every event.
//
// The log channel setting is cleared only when Discord says the channel does not exist (Unknown
// Channel). Other failures (no permission, an outage, a full webhook list) leave the settings alone.
function createWebhookCacher ({
  client,
  webhookCache,
  clearLogChannel,
  logger,
  stats = { incrementMisc () {} },
  avatar,
  retryDelayMs = 60 * 1000,
  now = () => Date.now()
}) {
  const running = new Map()
  const failedUntil = new Map()

  async function lookUp (guild, channel) {
    if (typeof channel.fetchWebhooks !== 'function') return null
    if (!hasChannelPerms(channel, client.user.id, ['manageWebhooks'])) return null

    let hooks
    try {
      hooks = await channel.fetchWebhooks()
      stats.incrementMisc('fetchWebhooks')
    } catch (e) {
      if (e?.code === UNKNOWN_CHANNEL) {
        logger.warn(`Log channel ${channel.id} in ${guild.id} no longer exists; clearing it from the settings.`)
        await clearLogChannel(guild.id, channel.id)
        return null
      }
      throw e
    }

    // A token means the bot can post with it (channel follows also show up as webhooks, without one).
    const appId = client.application?.id ?? client.user.id
    const own = hooks.find(w => w.token && w.channelId === channel.id && (w.applicationId === appId || w.owner?.id === client.user.id))
    let hook = own
    if (hook) {
      logger.info(`G: ${guild.id} C: ${channel.id} found hook ${hook.id}, set cache`)
    } else {
      stats.incrementMisc('createWebhook')
      hook = await channel.createWebhook({ name: 'Loggerbot Utility Webhook', avatar, reason: 'Automated webhook creation.' })
      logger.info(`Webhook made in ${guild.id} for ${channel.id}`)
    }
    await webhookCache.setWebhook(channel.id, hook.id, hook.token)
    return { id: hook.id, token: hook.token }
  }

  // Resolves to { id, token }, or null when there is no webhook to use.
  return function ensureWebhook (guild, channel) {
    if (running.has(channel.id)) return running.get(channel.id)
    if (now() < (failedUntil.get(channel.id) ?? 0)) return Promise.resolve(null)
    const lookup = lookUp(guild, channel)
      .catch(e => {
        failedUntil.set(channel.id, now() + retryDelayMs)
        // Only the code and text: the error's URL can hold a webhook token.
        logger.warn(`Could not get a webhook for log channel ${channel.id} in ${guild.id}: ${e?.code ?? ''} ${e?.message ?? e}`)
        return null
      })
      .finally(() => running.delete(channel.id))
    running.set(channel.id, lookup)
    return lookup
  }
}

module.exports = { createWebhookCacher }
