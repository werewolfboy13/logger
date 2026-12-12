const cacheGuild = require('../utils/cacheGuild')
const { featureDefaults, isImageLoggingDisabled } = require('../config')

class GuildSettings {
  constructor (data) {
    if (data.disabled) return
    if (!data.ownerID && !data.owner_id) {
      global.logger.info(JSON.stringify(data))
      global.logger.fatal('A guild settings doc is missing an ownerID!', data)
    }
    this.id = data.id
    this.ignoredChannels = data.ignoredChannels || data.ignored_channels || []
    this.logBots = Boolean(data.logBots ?? data.log_bots)
    this.event_logs = data.event_logs || {}
    this.allLog = data.logchannel
    this.ownerID = data.ownerID || data.owner_id
    this.disabledEvents = data.disabledEvents || data.disabled_events || []
    this.feeds = data.feeds ? data.feeds : ''
    this.joinlog = this.feeds ? this.feeds.joinlog.channelID : ''
    this.mod = this.feeds ? this.feeds.mod.channelID : ''
    this.messageLog = this.feeds ? this.feeds.messages.channelID : ''
    this.serverLog = this.feeds ? this.feeds.server.channelID : ''
    this.voice = this.feeds ? this.feeds.voice.channelID : ''
    this.ignoredUsers = data.ignoredUsers || data.ignored_users || []
    this.features = data.features && typeof data.features === 'object' ? data.features : {}
    this.customSettings = data.custom_settings || {}

    global.bot.guildSettingsCache[data.id] = this // someday, this will be replaced because it's dumb
  }

  getEventLogID (eventName) {
    return this.event_logs[eventName]
  }

  isChannelIgnored (channelID) {
    return this.ignoredChannels.includes(channelID)
  }

  isLogBots () {
    return this.logBots
  }

  // Per-server feature toggles: whoDeleted, ignoreUsers, imageLogging.
  // Missing keys fall back to instance defaults; DISABLE_IMAGE_LOGGING=true overrides imageLogging.
  isFeatureEnabled (key, env = process.env) {
    if (key === 'imageLogging' && isImageLoggingDisabled(env)) return false
    if (typeof this.features?.[key] === 'boolean') return this.features[key]
    return Boolean(featureDefaults(env)[key])
  }

  isUserIgnored (userID, env = process.env) {
    if (!userID) return false
    if (!this.isFeatureEnabled('ignoreUsers', env)) return false
    return this.ignoredUsers.includes(userID)
  }

  getID () {
    return this.id
  }

  getOwnerID () {
    return this.ownerID
  }

  getEventLogRaw () {
    return this.event_logs
  }

  getEventByName (name) {
    return this.event_logs[name]
  }

  eventLogByNames (channelID) {
    return Object.keys(this.event_logs).filter(event => this.event_logs[event] === channelID)
  }

  clearEventByID (id) {
    const events = this.eventLogByNames(id)
    events.forEach(name => {
      this.event_logs[name] = ''
    })
  }

  clearEventByName (name) {
    this.event_logs[name] = ''
  }

  clearEventLog () {
    Object.keys(this.event_logs).forEach(event => {
      this.event_logs[event] = ''
    })
  }

  eventIsDisabled (event) {
    return this.disabledEvents.includes(event)
  }

  recache () {
    cacheGuild(this.id)
  }
}

module.exports = GuildSettings
