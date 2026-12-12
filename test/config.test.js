const test = require('node:test')
const assert = require('node:assert/strict')
const { missingEnv, REQUIRED_ENV, DEFAULT_RETENTION_DAYS, retentionDays } = require('../src/bot/config')
const { fakeLogger } = require('./helpers')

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
  for (const name of ['DISCORD_WEBHOOK_URL', 'SENTRY_URI', 'REDIS_PASSWORD', 'MESSAGE_BATCH_SIZE', 'MESSAGE_RETENTION_DAYS']) {
    assert.ok(!REQUIRED_ENV.includes(name), name)
  }
})

test('retentionDays defaults to 2 when unset or blank', () => {
  const logger = fakeLogger()
  assert.equal(retentionDays({}, logger), DEFAULT_RETENTION_DAYS)
  assert.equal(retentionDays({ MESSAGE_RETENTION_DAYS: '' }, logger), 2)
  assert.equal(retentionDays({ MESSAGE_RETENTION_DAYS: '   ' }, logger), 2)
  assert.equal(logger.calls.warn.length, 0)
})

test('retentionDays parses valid positive integers', () => {
  const logger = fakeLogger()
  assert.equal(retentionDays({ MESSAGE_RETENTION_DAYS: '1' }, logger), 1)
  assert.equal(retentionDays({ MESSAGE_RETENTION_DAYS: '07' }, logger), 7)
  assert.equal(retentionDays({ MESSAGE_RETENTION_DAYS: ' 14 ' }, logger), 14)
  assert.equal(retentionDays({ MESSAGE_RETENTION_DAYS: '365' }, logger), 365)
  assert.equal(logger.calls.warn.length, 0)
})

test('retentionDays rejects 0, negatives, decimals, garbage and huge values with a warning', () => {
  for (const bad of ['0', '00', '-2', '1.5', '2d', 'abc', '999999']) {
    const logger = fakeLogger()
    assert.equal(retentionDays({ MESSAGE_RETENTION_DAYS: bad }, logger), 2, bad)
    assert.equal(logger.calls.warn.length, 1, bad)
    assert.match(logger.calls.warn[0][0], /Invalid MESSAGE_RETENTION_DAYS/)
  }
})
