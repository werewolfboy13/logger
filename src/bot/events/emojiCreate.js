const { Events, AuditLogEvent } = require('discord.js')
const { emojiSnapshot, emojiDetails, logEmojiChange } = require('../utils/emojiLog')

// An emoji was added to the server (eris: guildEmojisUpdate with one more emoji).
function createHandler ({ now = Date.now, ...deps }) {
  return async (emoji, snapshot) => {
    const since = snapshot?.since ?? now()
    const e = snapshot?.emoji ?? emojiSnapshot(emoji)
    await logEmojiChange(deps, {
      guild: emoji.guild,
      emoji: e,
      type: AuditLogEvent.EmojiCreate,
      since,
      field: { name: 'Added emoji', value: `${emojiDetails(e)}\n<${e.animated ? 'a' : ''}:${e.name}:${e.id}>` },
      thumbnail: true
    })
  }
}

let handler = null
module.exports = {
  on: Events.GuildEmojiCreate,
  guildId: emoji => emoji.guild.id,
  settingsName: 'guildEmojisUpdate',
  capture: emoji => ({ emoji: emojiSnapshot(emoji), since: Date.now() }),
  createHandler,
  handle: (...args) => {
    const delayed = require('../modules/delayedWork').botDelayedWork()
    handler ??= createHandler({ send: require('../modules/webhooksender'), wait: delayed.wait, logger: global.logger })
    return delayed.track(handler(...args))
  }
}
