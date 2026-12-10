const test = require('node:test')
const assert = require('node:assert/strict')
const { storedContent, plainContent, fieldChunks, truncate } = require('../src/bot/utils/messageText')

test('stored text escapes Markdown (not angle brackets), so it shows as typed', () => {
  assert.equal(storedContent('**bold** _x_ ~~s~~ <@1>'), '\\*\\*bold\\*\\* \\_x\\_ \\~\\~s\\~\\~ <@1>')
  assert.equal(storedContent(''), 'None')
  assert.equal(storedContent(null), 'None')
})

test('plainContent() gives back the text as typed', () => {
  const typed = [
    '**bold** _x_ ~~s~~ <@1> # head (a) [b](https://x.com/y) `code`',
    'a typed backslash before a star: \\* and two: \\\\_ and one alone: \\ and at the end \\',
    '¯\\_(ツ)_/¯ &lt; <> > quote'
  ]
  for (const text of typed) assert.equal(plainContent(storedContent(text)), text)
  assert.equal(plainContent('None'), 'None')
})

test('text is split into fields of at most 1,000 characters', () => {
  assert.deepEqual(fieldChunks('hi'), ['hi'])
  assert.deepEqual(fieldChunks(''), ['<no message content>'])
  const chunks = fieldChunks('a'.repeat(2500))
  assert.deepEqual(chunks.map(c => c.length), [1000, 1000, 500])
})

test('long text loses its backticks, so a split code block cannot break the embed', () => {
  assert.equal(fieldChunks('`x`'.repeat(10))[0], '`x`'.repeat(10))
  assert.ok(!fieldChunks('`'.repeat(1200) + 'a'.repeat(10)).join('').includes('`'))
})

test('truncate marks the cut and keeps short text', () => {
  assert.equal(truncate('abcdef', 4), 'abc…')
  assert.equal(truncate('abc', 4), 'abc')
  assert.equal(truncate('a'.repeat(5000), 4096).length, 4096)
})

test('splits never cut an emoji in half, and blank pieces are not empty', () => {
  const chunks = fieldChunks('a'.repeat(999) + '😀' + 'b'.repeat(10))
  for (const chunk of chunks) assert.doesNotMatch(chunk, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/)
  assert.equal(chunks.join(''), 'a'.repeat(999) + '😀' + 'b'.repeat(10))
  assert.deepEqual(fieldChunks('\n'.repeat(1500)), ['\u200b', '\u200b'])
  assert.deepEqual(fieldChunks('   '), ['\u200b'])
  assert.equal(truncate('aaa😀b', 5), 'aaa…')
})
