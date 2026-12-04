const { Routes } = require('discord.js')
const { EVENTS_USING_AUDITLOGS } = require('../utils/constants')
const { hasChannelPerms } = require('../utils/permissions')
const { isTransient } = require('../discordErrors')
const { formatUser, avatarOf } = require('../utils/formatUser')
const { createBulkQueue } = require('./bulkqueue')
const { createWebhookCacher } = require('./guildWebhookCacher')

const UNKNOWN_WEBHOOK = 10015
const UNKNOWN_CHANNEL = 10003
const DEFAULT_COLOR = 3553599

// Events counted per guild but not per event name.
const NOT_COUNTED = ['disconnect', 'error', 'interactionCreate', 'inviteCreate', 'inviteDelete', 'warn']

// Sends a log to a server's log channel for that event, through the bot's webhook there.
//
// pkg: { guildID, eventName (the stored settings name), embeds: [raw embed objects], noFooter }
//
// Logs are dropped, not retried, when Discord fails: they are notifications, and a backlog after an
// outage would flood the channel.
function createSender ({
  client,
  webhookCache,
  ensureWebhook,
  clearLogChannel,
  cacheGuild,
  logger,
  stats,
  bulkQueue,
  busy = isBusy,
  retryDelayMs = 60 * 1000,
  now = () => Date.now()
}) {
  const checkedUntil = new Map()

  // The log channel is not in the cache. In an available server that means it was deleted (discord.js
  // drops deleted channels from the cache); Discord confirms before the setting is cleared. Returns the
  // channel if it does exist after all.
  async function confirmChannel (guild, channelId) {
    if (!guild.available || now() < (checkedUntil.get(channelId) ?? 0)) return null
    try {
      return await client.channels.fetch(channelId)
    } catch (e) {
      if (e?.code === UNKNOWN_CHANNEL) {
        logger.warn(`Log channel ${channelId} in ${guild.id} no longer exists; clearing it from the settings.`)
        await clearLogChannel(guild.id, channelId)
      } else {
        checkedUntil.set(channelId, now() + retryDelayMs)
      }
      return null
    }
  }

  async function deliver (hook, embeds, ctx, retried = false) {
    try {
      await client.rest.post(Routes.webhook(hook.id, hook.token), {
        body: {
          username: client.user.username,
          avatar_url: avatarOf(client.user),
          embeds,
          // Embeds cannot ping anyway; this keeps it that way if content is ever added.
          allowed_mentions: { parse: [] }
        },
        auth: false
      })
    } catch (e) {
      if (e?.code === UNKNOWN_WEBHOOK && !retried) {
        // Someone deleted the webhook: forget it, get a new one, try once more.
        try {
          await webhookCache.deleteWebhook(ctx.channel.id)
          const fresh = await ensureWebhook(ctx.guild, ctx.channel)
          if (fresh) await deliver(fresh, embeds, ctx, true)
        } catch (err) {
          logger.warn(`A ${ctx.eventName} log for ${ctx.guild.id} was not sent: replacing a deleted webhook failed: ${err?.message ?? err}`)
        }
        return
      }
      // Only the code and text: the error's URL holds the webhook token.
      const what = isTransient(e) ? 'Discord could not be reached' : 'Discord refused it'
      logger.warn(`A ${ctx.eventName} log for ${ctx.guild.id} was not sent (${what}): ${e?.code ?? e?.status ?? ''} ${e?.message ?? e}`)
    }
  }

  const enqueue = bulkQueue ?? createBulkQueue({ deliver })

  async function send (pkg) {
    if (!pkg?.guildID) return logger.error('No guildID was provided in an embed!')
    if (!pkg.embeds?.length) return logger.error(`A ${pkg.eventName} log has no embeds.`)
    const guild = client.guilds.cache.get(pkg.guildID)
    if (!guild) return

    if (!client.guildSettingsCache[pkg.guildID]) await cacheGuild(pkg.guildID)
    const settings = client.guildSettingsCache[pkg.guildID]
    if (!settings) return
    const channelId = settings.getEventByName(pkg.eventName)
    if (!channelId || settings.eventIsDisabled(pkg.eventName)) return

    const channel = client.channels.cache.get(channelId) ?? await confirmChannel(guild, channelId)
    if (!channel) return
    if (!hasChannelPerms(channel, client.user.id, ['manageWebhooks', 'viewAuditLog'])) return

    const hook = parseHook(await webhookCache.getWebhook(channelId)) ?? await ensureWebhook(guild, channel)
    if (!hook) return

    const embeds = pkg.embeds.map(embed => ({ ...embed, color: embed.color || DEFAULT_COLOR }))
    if (!embeds[0].footer && !pkg.noFooter) {
      embeds[0].footer = { text: formatUser(client.user), icon_url: avatarOf(client.user) }
    }
    if (!embeds[0].timestamp) embeds[0].timestamp = new Date().toISOString()

    stats.incrementGuild(pkg.guildID)
    if (!NOT_COUNTED.includes(pkg.eventName)) stats.incrementEvent(pkg.eventName)
    if (EVENTS_USING_AUDITLOGS.includes(pkg.eventName)) stats.incrementMisc('fetchAuditLogs')

    const ctx = { guild, channel, eventName: pkg.eventName }
    if (busy(guild)) enqueue(hook, embeds, ctx)
    else await deliver(hook, embeds, ctx)
  }

  send.flushQueued = () => enqueue.flushAll?.()
  return send
}

// Very busy servers get their logs grouped.
function isBusy (guild) {
  return guild.memberCount >= 10000 || (guild.voiceStates?.cache?.size ?? 0) >= 100
}

function parseHook (cached) {
  if (!cached) return null
  const [id, token] = cached.split('|')
  return id && token ? { id, token } : null
}

// Forgets a log channel that no longer exists: its cached webhook, and every event logged to it.
function createLogChannelClearer ({ client, webhookCache, clearEventByID }) {
  return async function clearLogChannel (guildId, channelId) {
    await webhookCache.deleteWebhook(channelId)
    client.guildSettingsCache[guildId]?.clearEventByID(channelId)
    await clearEventByID(guildId, channelId)
  }
}

// The bot's sender, built on first use: the client does not exist when event files are loaded.
let defaultSender = null
function send (pkg) {
  if (!defaultSender) {
    const client = global.bot
    const webhookCache = require('./webhookcache')
    const clearLogChannel = createLogChannelClearer({ client, webhookCache, clearEventByID: require('../../db/interfaces/postgres/update').clearEventByID })
    const ensureWebhook = createWebhookCacher({
      client,
      webhookCache,
      clearLogChannel,
      logger: global.logger,
      stats: require('./statAggregator'),
      avatar: require('../utils/webhookAvatar')
    })
    defaultSender = createSender({
      client,
      webhookCache,
      ensureWebhook,
      clearLogChannel,
      cacheGuild: require('../utils/cacheGuild'),
      logger: global.logger,
      stats: require('./statAggregator')
    })
  }
  return defaultSender(pkg)
}

// Sends the logs waiting to be grouped; the bot calls it on shutdown.
send.flushQueued = () => defaultSender?.flushQueued()
// Forgets the built sender (tests).
send.reset = () => { defaultSender = null }

module.exports = send
module.exports.createSender = createSender
module.exports.createLogChannelClearer = createLogChannelClearer
module.exports.isBusy = isBusy
module.exports.parseHook = parseHook
