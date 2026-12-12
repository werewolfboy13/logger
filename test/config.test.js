const test = require('node:test')
const assert = require('node:assert/strict')
const { missingEnv, REQUIRED_ENV, DEFAULT_RETENTION_DAYS, retentionDays, creatorIds, isCreator, ownerContact, pasteConfig } = require('../src/bot/config')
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

test('creatorIds and isCreator support comma-separated IDs', () => {
  const env = { CREATOR_IDS: ' 111 , 222,,333 ' }
  assert.deepEqual([...creatorIds(env)], ['111', '222', '333'])
  assert.equal(isCreator('111', env), true)
  assert.equal(isCreator('222', env), true)
  assert.equal(isCreator('999', env), false)
  assert.equal(isCreator('111', {}), false)
})

test('ownerContact trims whitespace and returns empty string when unset', () => {
  assert.equal(ownerContact({ OWNER_CONTACT: '  admin@example.com  ' }), 'admin@example.com')
  assert.equal(ownerContact({}), '')
})

test('pasteConfig treats unset or blank endpoint as disabled and strips trailing slashes', () => {
  assert.deepEqual(pasteConfig({}), { endpoint: '', token: '', baseUrl: '' })
  assert.deepEqual(pasteConfig({ PASTE_CREATE_ENDPOINT: '   ' }), { endpoint: '', token: '', baseUrl: '' })
  assert.deepEqual(pasteConfig({
    PASTE_CREATE_ENDPOINT: 'https://paste.example/documents',
    PASTE_CREATE_TOKEN: 'secret',
    PASTE_BASE_URL: 'https://paste.example///'
  }), {
    endpoint: 'https://paste.example/documents',
    token: 'secret',
    baseUrl: 'https://paste.example'
  })
})
