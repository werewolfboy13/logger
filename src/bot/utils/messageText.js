const escape = require('markdown-escape')

// Message text as it is stored: Markdown escaped (except angle brackets), so a stored message shows in a
// log embed exactly as it was typed. New and edited messages both go through this.
function storedContent (raw) {
  if (!raw) return 'None'
  return escape(raw.replace(/~/g, '\\~'), ['angle brackets'])
}

// Stored text back as it was typed, for plain-text documents (the bulk delete's file). storedContent puts
// one backslash before each of these characters and never escapes a backslash, so dropping the
// backslash just before each of them is the exact inverse.
function plainContent (stored) {
  if (!stored) return stored
  return stored.replace(/\\([~*#/()[\]_`])/g, '$1')
}

// Splits stored text into embed field values (Discord allows 1,024 characters per field). Long text
// loses its backticks, so a code block split across fields does not break the rest of the embed.
// Splits fall between characters, never inside an emoji, and a blank piece becomes a zero-width
// space (Discord refuses empty field values).
function fieldChunks (text, size = 1000) {
  if (!text) return ['<no message content>']
  if (text.length <= size) return [visible(text)]
  const chars = Array.from(text.replace(/`/g, ''))
  const chunks = []
  let chunk = ''
  for (const char of chars) {
    if (chunk.length + char.length > size) {
      chunks.push(visible(chunk))
      chunk = ''
    }
    chunk += char
  }
  if (chunk) chunks.push(visible(chunk))
  return chunks
}

function visible (text) {
  return text.trim() ? text : '\u200b'
}

// Cuts text to max characters, marking the cut. Escaping can make a 4,000-character message longer than
// Discord's limits (4,096 per embed description, 6,000 per embed).
function truncate (text, max) {
  if (!text || text.length <= max) return text
  let cut = text.slice(0, max - 1)
  // Do not leave half of an emoji (a lone high surrogate) at the end.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1)
  return `${cut}…`
}

module.exports = { storedContent, plainContent, fieldChunks, truncate }
