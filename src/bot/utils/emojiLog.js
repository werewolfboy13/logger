const { findAuditEntry } = require('./auditLog')
const { getAuthorField, idField } = require('./embeds')

// Shared by the three emoji events (emojiCreate, emojiDelete, emojiUpdate). eris had one
// guildEmojisUpdate event and discord.js has three; all three keep the stored setting name
// guildEmojisUpdate and upstream's embed.

// Upstream waited this long before reading the audit log, which Discord may write a moment after the
// event, then took an entry for the emoji at most this old. The event files pass the bot's delayed-work
// wait, so shutdown cuts the wait short (see modules/delayedWork) and waits for the handler to finish.
const AUDIT_DELAY_MS = 1000
const MAX_AGE_MS = 3000

// What the handlers need of an emoji, read before any await: a created or updated emoji is the cached
// one, which a later update patches in place.
function emojiSnapshot (emoji) {
  return { id: emoji.id, name: emoji.name, managed: Boolean(emoji.managed), animated: Boolean(emoji.animated) }
}

// Upstream's field text: "Name = x\nManaged = Yes|No\nAnimated = Yes|No".
function emojiDetails (emoji) {
  return `Name = ${emoji.name}\nManaged = ${emoji.managed ? 'Yes' : 'No'}\nAnimated = ${emoji.animated ? 'Yes' : 'No'}`
}

function emojiThumbnail (emoji) {
  return { url: `https://cdn.discordapp.com/emojis/${emoji.id}.png?v=1` }
}

// Waits, looks up who did it, and logs the emoji change. As upstream did, nothing is logged when the
// audit log has no entry with a user for it (for example an emoji an integration manages).
//   guild, emoji   the server and the emoji snapshot
//   type           the AuditLogEvent to look for
//   since          when the event arrived
//   field          { name, value } of the first field
//   thumbnail      whether to show the emoji as the thumbnail
//   matches        optional further filter on the entry
async function logEmojiChange ({ send, findEntry = findAuditEntry, wait = defaultWait, logger }, { guild, emoji, type, since, field, thumbnail, matches }) {
  await wait(AUDIT_DELAY_MS)
  const entry = await findEntry(guild, { type, targetId: emoji.id, maxAgeMs: MAX_AGE_MS, since, ...(matches ? { matches } : {}) }, logger)
  const user = entry?.executor
  if (!user) return
  await send({
    guildID: guild.id,
    eventName: 'guildEmojisUpdate',
    embeds: [{
      author: getAuthorField(user),
      description: 'Guild emojis were updated.',
      fields: [field, idField({ User: user.id, Emoji: emoji.id })],
      ...(thumbnail ? { thumbnail: emojiThumbnail(emoji) } : {}),
      color: 3553599
    }]
  })
}

function defaultWait (ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

module.exports = { emojiSnapshot, emojiDetails, logEmojiChange, AUDIT_DELAY_MS, MAX_AGE_MS }
