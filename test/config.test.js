const test = require('node:test')
const assert = require('node:assert/strict')
const { missingEnv, REQUIRED_ENV } = require('../src/bot/config')

const complete = Object.fromEntries(REQUIRED_ENV.map(name => [name, 'x']))

test('no required variable missing', () => {
  assert.deepEqual(missingEnv(complete), [])
})

test('lists every missing or blank required variable', () => {
  const env = { ...complete, BOT_TOKEN: '', AES_KEY: '   ' }
  delete env.PGHOST
  assert.deepEqual(missingEnv(env), ['BOT_TOKEN', 'AES_KEY', 'PGHOST'])
})

test('optional variables are not required', () => {
  for (const name of ['DISCORD_WEBHOOK_URL', 'SENTRY_URI', 'REDIS_PASSWORD', 'MESSAGE_BATCH_SIZE']) {
    assert.ok(!REQUIRED_ENV.includes(name), name)
  }
})
