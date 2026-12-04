const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { isHealthy, MAX_AGE_MS } = require('../src/healthcheck')

const read = content => () => content

test('healthy when the heartbeat is recent', () => {
  assert.equal(isHealthy({ now: 100000, readFile: read('99000') }), true)
})

test('unhealthy when the heartbeat is older than the limit', () => {
  assert.equal(isHealthy({ now: 100000 + MAX_AGE_MS + 1, readFile: read('100000') }), false)
})

test('unhealthy when the file is missing or garbled', () => {
  assert.equal(isHealthy({ readFile: () => { throw new Error('ENOENT') } }), false)
  assert.equal(isHealthy({ readFile: read('not a number') }), false)
})

test('unhealthy when the heartbeat is in the future', () => {
  assert.equal(isHealthy({ now: 1000, readFile: read('5000') }), false)
})

test('the script exits 0 or 1 as Docker expects', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-'))
  const file = path.join(dir, 'heartbeat')
  const script = path.join(__dirname, '..', 'src', 'healthcheck.js')
  const run = () => {
    try {
      execFileSync(process.execPath, [script], { env: { HEARTBEAT_FILE: file }, stdio: 'ignore' })
      return 0
    } catch (e) {
      return e.status
    }
  }
  assert.equal(run(), 1)
  fs.writeFileSync(file, String(Date.now()))
  assert.equal(run(), 0)
  fs.rmSync(dir, { recursive: true })
})
