const { hasChannelPerms } = require('../utils/permissions')

// Registers event files on the Discord client.
//
// An event file declares:
//   on            the discord.js event it listens to (Events.X)
//   once          optional; listen once instead of on every event
//   capture       optional (...args) => snapshot. Runs synchronously before any await (cacheGuild
//                 or confirmLogChannel), so live discord.js cached objects cannot be mutated in
//                 place while the registrar waits. Passed as the final argument to handle.
//   handle        async (...args) => {}, called with discord.js's arguments (plus the captured
//                 snapshot when capture is declared)
//   guildId       optional (...args) => guild id. When present, the event is a server log: it only
//                 runs when the server has a log channel set for it, the bot may manage webhooks and
//                 view the audit log there, and the server has not disabled it.
//   userId        optional (...args) => user id. When present with guildId, events for a user on
//                 the server's ignored_users list (while Ignore Users is enabled) are skipped.
//   settingsName  with guildId: the event's key in the stored settings (event_logs, disabled_events).
//                 These keep their eris-era names, so existing settings keep working.
//   requiredPerms with guildId: extra permissions the bot needs in the log channel (eris names).
//
// Server logs skip work for servers that have not set them up, which saves audit-log fetches.
// confirmLogChannel(guild, channelId): for a log channel missing from the cache, checks with Discord
// whether it still exists (and clears the setting when it does not); resolves to the channel or null.
function createEventRegistrar ({ client, cacheGuild, logger, confirmLogChannel = async () => null }) {
  async function dispatch (event, args) {
    let hasCapture = false
    let captured
    const captureOnce = () => {
      if (event.capture && !hasCapture) {
        hasCapture = true
        captured = event.capture(...args)
      }
    }
    const callArgs = () => (event.capture ? [...args, captured] : args)

    if (!event.guildId) {
      captureOnce()
      await event.handle(...callArgs())
      return
    }

    const guildId = event.guildId(...args)
    if (!guildId) {
      logger.warn(`While executing event ${event.settingsName}, a guild ID was not returned!`)
      return
    }

    if (!client.guildSettingsCache[guildId]) {
      captureOnce()
      await cacheGuild(guildId)
    }
    const settings = client.guildSettingsCache[guildId]
    if (!settings) return

    if (event.userId) {
      const uid = event.userId(...args)
      if (uid && settings.isUserIgnored?.(uid)) return
    }

    const logChannelId = settings.event_logs?.[event.settingsName]
    if (!logChannelId) return
    if (settings.eventIsDisabled(event.settingsName)) return

    let logChannel = client.channels.cache.get(logChannelId)
    if (!logChannel) {
      captureOnce()
      logChannel = await confirmLogChannel(client.guilds?.cache.get(guildId), logChannelId)
    }
    if (!logChannel) return

    const perms = ['manageWebhooks', 'viewAuditLog', ...(event.requiredPerms || [])]
    if (!hasChannelPerms(logChannel, client.user.id, perms)) return

    captureOnce()
    await event.handle(...callArgs())
  }

  return function register (event) {
    const listen = event.once ? client.once.bind(client) : client.on.bind(client)
    listen(event.on, (...args) => {
      // After destroy() (shutdown, or a failed login whose gateway reconnected anyway) events are
      // ignored: the client has no token to act on them.
      if (client.ws?.destroyed) return
      dispatch(event, args).catch(e => logger.error(`Event ${event.settingsName || event.on} failed:`, e))
    })
  }
}

module.exports = { createEventRegistrar }
