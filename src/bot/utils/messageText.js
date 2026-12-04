const escape = require('markdown-escape')

// Message text as it is stored: Markdown escaped (except angle brackets), so a stored message shows in a
// log embed exactly as it was typed. New and edited messages both go through this.
function storedContent (raw) {
  if (!raw) return 'None'
  return escape(raw.replace(/~/g, '\\~'), ['angle brackets'])
}

// Splits stored text into embed field values (Discord allows 1,024 characters per field). Long text
// loses its backticks, so a code block split across fields does not break the rest of the embed.
function fieldChunks (text, size = 1000) {
  if (!text) return ['<no message content>']
  if (text.length <= size) return [text]
  const plain = text.replace(/`/g, '')
  const chunks = []
  for (let i = 0; i < plain.length; i += size) chunks.push(plain.slice(i, i + size))
  return chunks
}

// Cuts text to max characters, marking the cut. Escaping can make a 4,000-character message longer than
// Discord's limits (4,096 per embed description, 6,000 per embed).
function truncate (text, max) {
  if (!text || text.length <= max) return text
  return `${text.slice(0, max - 1)}…`
}

module.exports = { storedContent, fieldChunks, truncate }
