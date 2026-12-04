// Small checks on a server's settings, shared by the message events.

// Whether the channel is ignored, or is a thread in an ignored channel.
function isIgnoredChannel (settings, channelId, channel) {
  if (settings.isChannelIgnored(channelId)) return true
  return Boolean(channel?.isThread?.() && channel.parentId && settings.isChannelIgnored(channel.parentId))
}

// Whether the server logs this event: it has a log channel and is not disabled.
function logsEvent (settings, eventName) {
  return Boolean(settings?.getEventByName(eventName)) && !settings.eventIsDisabled(eventName)
}

module.exports = { isIgnoredChannel, logsEvent }
