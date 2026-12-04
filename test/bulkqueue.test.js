const test = require('node:test')
const assert = require('node:assert/strict')
const { createBulkQueue, embedChars } = require('../src/bot/modules/bulkqueue')

function setup (options = {}) {
  const sent = []
  const timers = []
  const queue = createBulkQueue({
    deliver: async (hook, embeds, ctx) => { sent.push({ hook: hook.id, embeds: embeds.map(e => e.title), ctx }) },
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t },
    clearTimer: t => { if (t) t.cleared = true },
    ...options
  })
  const fire = () => timers.filter(t => !t.cleared).forEach(t => { t.cleared = true; t.fn() })
  return { queue, sent, timers, fire }
}
const hook = id => ({ id, token: 't' })
const embed = (title, extra = {}) => ({ title, ...extra })

test('logs for one webhook are grouped and sent together after the delay', () => {
  const { queue, sent, timers, fire } = setup()
  queue(hook('a'), [embed('1')], { eventName: 'x' })
  queue(hook('a'), [embed('2')], { eventName: 'x' })
  queue(hook('b'), [embed('3')], { eventName: 'x' })
  assert.equal(sent.length, 0)
  assert.equal(timers[0].ms, 5000)
  fire()
  assert.deepEqual(sent.map(s => [s.hook, s.embeds]), [['a', ['1', '2']], ['b', ['3']]])
})

test('a message never holds more than 10 embeds', () => {
  const { queue, sent, fire } = setup()
  for (let i = 0; i < 9; i++) queue(hook('a'), [embed(String(i))], {})
  queue(hook('a'), [embed('9'), embed('10')], {}) // would make 11
  assert.equal(sent.length, 1)
  assert.equal(sent[0].embeds.length, 9)
  fire()
  assert.deepEqual(sent[1].embeds, ['9', '10'])
})

test('a full queue is sent at once', () => {
  const { queue, sent } = setup()
  for (let i = 0; i < 10; i++) queue(hook('a'), [embed(String(i))], {})
  assert.equal(sent.length, 1)
  assert.equal(sent[0].embeds.length, 10)
})

test('the character limit starts a new message, and an oversized log goes alone', () => {
  const { queue, sent, fire } = setup()
  queue(hook('a'), [embed('small', { description: 'x'.repeat(3000) })], {})
  queue(hook('a'), [embed('big', { description: 'x'.repeat(2500) })], {})
  assert.deepEqual(sent.map(s => s.embeds), [['small']])
  queue(hook('a'), [embed('huge', { description: 'x'.repeat(5500) })], {})
  assert.deepEqual(sent.map(s => s.embeds), [['small'], ['big'], ['huge']])
  fire()
  assert.equal(sent.length, 3)
})

test('flushAll sends whatever is queued', async () => {
  const { queue, sent } = setup()
  queue(hook('a'), [embed('1')], {})
  queue(hook('b'), [embed('2')], {})
  await queue.flushAll()
  assert.equal(sent.length, 2)
})

test('the timer does not keep the process alive', () => {
  let timer
  const queue = createBulkQueue({ deliver: async () => {}, setTimer: (fn, ms) => { timer = setTimeout(fn, ms); return timer } })
  queue(hook('a'), [embed('1')], {})
  assert.equal(timer.hasRef(), false)
  clearTimeout(timer)
})

test('characters are counted the way Discord counts them', () => {
  assert.equal(embedChars([{ title: 'ab', description: 'cde', footer: { text: 'f' }, author: { name: 'gh' }, fields: [{ name: 'i', value: 'jk' }], color: 123 }]), 11)
})
