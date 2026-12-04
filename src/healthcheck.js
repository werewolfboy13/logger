// Docker's health check. The runtime image has no shell or curl, so this is a Node script: it exits 0
// if the bot wrote its heartbeat file recently (src/bot/heartbeat.js), and 1 otherwise.
const fs = require('fs')
const { DEFAULT_FILE } = require('./bot/heartbeat')

const MAX_AGE_MS = 90 * 1000

function isHealthy ({ file = DEFAULT_FILE, now = Date.now(), maxAgeMs = MAX_AGE_MS, readFile = path => fs.readFileSync(path, 'utf8') } = {}) {
  let written
  try {
    written = Number(readFile(file).trim())
  } catch {
    return false
  }
  if (!Number.isFinite(written)) return false
  const age = now - written
  return age >= 0 && age <= maxAgeMs
}

if (require.main === module) {
  process.exit(isHealthy({ file: process.env.HEARTBEAT_FILE || DEFAULT_FILE }) ? 0 : 1)
}

module.exports = { isHealthy, MAX_AGE_MS }
