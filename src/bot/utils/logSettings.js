// Small checks on a server's settings, shared by the events.
const { hasChannelPerms } = require('./permissions')

// Whether the channel is ignored, or is a thread in an ignored channel.
function isIgnoredChannel (settings, channelId, channel) {
  if (settings.isChannelIgnored(channelId)) return true
  return Boolean(channel?.isThread?.() && channel.parentId && settings.isChannelIgnored(channel.parentId))
}

// Whether the server logs this event: it has a log channel and is not disabled.
function logsEvent (settings, eventName) {
  return Boolean(settings?.getEventByName(eventName)) && !settings.eventIsDisabled(eventName)
}

// Whether a log for this event could be posted, checked before work such as an audit-log fetch: the
// server logs it and, when the log channel is cached, the bot may manage webhooks and view the audit
// log there. An uncached channel is left to the sender, which checks with Discord.
function canPost (client, settings, eventName) {
  if (!logsEvent(settings, eventName)) return false
  const channel = client.channels?.cache?.get(settings.getEventByName(eventName))
  return !channel || hasChannelPerms(channel, client.user.id, ['manageWebhooks', 'viewAuditLog'])
}

module.exports = { isIgnoredChannel, logsEvent, canPost }
