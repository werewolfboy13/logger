const test = require('node:test')
const assert = require('node:assert/strict')
const { sentryOptions, redact } = require('../src/miscellaneous/sentryOptions')

const url = 'https://discord.com/api/v10/webhooks/900000000000000001/SECRET-TOKEN?wait=true'

test('webhook tokens are cut out of breadcrumbs, as Sentry records request URLs', () => {
  const { beforeBreadcrumb } = sentryOptions({ dsn: 'x' })
  const crumb = beforeBreadcrumb({ category: 'http', data: { url, method: 'POST' } })
  assert.equal(crumb.data.url, 'https://discord.com/api/v10/webhooks/900000000000000001/[token]?wait=true')
})

test('webhook tokens are cut out of everything in an error event', () => {
  const { beforeSend } = sentryOptions({ dsn: 'x' })
  const event = { message: `failed ${url}`, extra: { error: { url } }, breadcrumbs: [{ data: { url } }], exception: { values: [{ value: url }] } }
  event.extra.self = event // cycles are fine
  assert.doesNotMatch(JSON.stringify(beforeSend(event), (k, v) => k === 'self' ? undefined : v), /SECRET-TOKEN/)
})

test('webhook tokens are cut out of performance transactions too', () => {
  const { beforeSendTransaction } = sentryOptions({ dsn: 'x' })
  assert.doesNotMatch(JSON.stringify(beforeSendTransaction({ spans: [{ description: `POST ${url}` }] })), /SECRET-TOKEN/)
})

test('the caller\'s options are kept, and other text is left alone', () => {
  const options = sentryOptions({ dsn: 'x', maxBreadcrumbs: 1 })
  assert.equal(options.dsn, 'x')
  assert.equal(options.maxBreadcrumbs, 1)
  assert.equal(redact('https://discord.com/api/v10/channels/1/messages'), 'https://discord.com/api/v10/channels/1/messages')
})

test('every Sentry.init in the bot uses these options', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  for (const file of ['src/miscellaneous/logger.js', 'src/bot/index.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
    const inits = source.match(/Sentry\.init\(.*\)/g) ?? []
    assert.ok(inits.length > 0, file)
    for (const init of inits) assert.match(init, /Sentry\.init\(sentryOptions\(/, file)
  }
})
