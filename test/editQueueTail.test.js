// The messageUpdate queue drops a message's entry only when it is still the newest one (the tail guard).
// Three edits: the first finishes while the second is still reading; the third arrives then.
const test = require('node:test')
const assert = require('node:assert/strict')
process.env.AES_KEY = process.env.AES_KEY || 'test-key'
const { createHandler } = require('../src/bot/events/messageUpdate.js')
const { storedContent } = require('../src/bot/utils/messageText')
const tick = () => new Promise(resolve => setImmediate(resolve))
const settings = { isChannelIgnored: () => false, isLogBots: () => false, getEventByName: () => 'log1', eventIsDisabled: () => false }
const client = { user: { id: 'bot' }, guildSettingsCache: { g1: settings } }
const edited = content => ({ id: 'm1', guildId: 'g1', channelId: 'c1', content, author: { id: 'u1', username: 'u', bot: false, displayAvatarURL: () => '' }, member: null, channel: { name: 'general', isThread: () => false } })

test('a third edit that arrives after the first finished still waits for the second', async () => {
  const state = { text: 'zero', steps: [] }
  let reads = 0
  let release2
  const gate2 = new Promise(resolve => { release2 = resolve })
  const handle = createHandler({
    client,
    cacheGuild: async () => {},
    findStored: async id => { const n = ++reads; if (n === 2) await gate2; state.steps.push(`read ${state.text}`); return { id, content: state.text } },
    updateStored: async (id, content) => { await tick(); state.text = storedContent(content); state.steps.push(`stored ${state.text}`) },
    send: async () => {},
    logger: { warn () {} }
  })
  const e1 = handle({}, edited('one'))
  const e2 = handle({}, edited('two')) // its read is held by gate2
  await e1
  for (let i = 0; i < 5; i++) await tick() // the first edit's line entry settles
  const e3 = handle({}, edited('three'))
  for (let i = 0; i < 5; i++) await tick()
  release2()
  await Promise.all([e2, e3])
  assert.deepEqual(state.steps, ['read zero', 'stored one', 'read one', 'stored two', 'read two', 'stored three'])
  assert.equal(state.text, 'three')
})
