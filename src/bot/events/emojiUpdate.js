const { Events, AuditLogEvent } = require('discord.js')
const { emojiSnapshot, emojiDetails, logEmojiChange } = require('../utils/emojiLog')

// An emoji was renamed (eris: guildEmojisUpdate with the same emojis, one with a new name).
// discord.js also sends this when only the roles allowed to use the emoji change; upstream logged
// renames only, and so does this.
function createHandler ({ now = Date.now, ...deps }) {
  return async (oldEmoji, newEmoji, snapshot) => {
    const since = snapshot?.since ?? now()
    const e = snapshot?.emoji ?? emojiSnapshot(newEmoji)
    const oldName = snapshot ? snapshot.oldName : oldEmoji.name
    if (oldName === e.name) return
    await logEmojiChange(deps, {
      guild: newEmoji.guild,
      emoji: e,
      type: AuditLogEvent.EmojiUpdate,
      since,
      field: { name: 'Updated emoji', value: `${emojiDetails(e)}\nName was = ${oldName}` },
      thumbnail: true,
      // this rename, not an earlier one of the same emoji
      matches: entry => entry.changes?.some(c => c.key === 'name' && c.new === e.name)
    })
  }
}

let handler = null
module.exports = {
  on: Events.GuildEmojiUpdate,
  guildId: (oldEmoji, newEmoji) => newEmoji.guild.id,
  settingsName: 'guildEmojisUpdate',
  capture: (oldEmoji, newEmoji) => ({ emoji: emojiSnapshot(newEmoji), oldName: oldEmoji.name, since: Date.now() }),
  createHandler,
  handle: (...args) => {
    const delayed = require('../modules/delayedWork').botDelayedWork()
    handler ??= createHandler({ send: require('../modules/webhooksender'), wait: delayed.wait, logger: global.logger })
    return delayed.track(handler(...args))
  }
}
