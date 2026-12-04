const test = require('node:test')
const assert = require('node:assert/strict')
const { poolConfig } = require('../src/miscellaneous/generateDB')

test('table creation uses the configured database and port, and gives up on a silent host in 10 s', () => {
  const config = poolConfig({ PGUSER: 'u', PGPASSWORD: 'p', PGHOST: 'h', PGDATABASE: 'logs', PGPORT: '6543' })
  assert.equal(config.database, 'logs')
  assert.equal(config.port, 6543)
  assert.equal(config.connectionTimeoutMillis, 10000)
  assert.equal(poolConfig({}).database, 'logger')
  assert.equal(poolConfig({}).port, 5432)
})

test('logger.fatal shuts down through the bot (saving buffered messages) with exit code 1', () => {
  const logger = require('../src/miscellaneous/logger')
  const calls = []
  const realExit = process.exit
  const realLog = console.log
  global.shutdown = (reason, options) => calls.push([reason, options])
  process.exit = () => { throw new Error('process.exit must not be called while the bot can shut down') }
  console.log = () => {}
  try {
    logger.fatal('A guild settings doc is missing an ownerID!')
  } finally {
    process.exit = realExit
    console.log = realLog
    delete global.shutdown
  }
  assert.deepEqual(calls, [['Fatal error', { exitCode: 1 }]])
})
