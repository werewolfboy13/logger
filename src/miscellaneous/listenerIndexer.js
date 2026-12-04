const fs = require('fs')
const path = require('path')

const EVENTS_DIR = path.join(__dirname, '..', 'bot', 'events')

// Loads the event files. During the move from eris to discord.js, only files that declare `on` (the
// discord.js event) are ported; the rest are skipped, so an eris handler never receives discord.js
// arguments. When the port is finished, every file declares `on`.
//
// Returns { ported, skipped }: the ported event modules, and the file names that were skipped.
module.exports = (dir = EVENTS_DIR) => {
  const ported = []
  const skipped = []
  for (const filename of fs.readdirSync(dir).filter(f => f.endsWith('.js')).sort()) {
    const event = require(path.join(dir, filename))
    if (!event.on) {
      skipped.push(filename)
      continue
    }
    if (typeof event.handle !== 'function') {
      throw new Error(`Event file ${filename} declares "on" but has no handle function`)
    }
    if (event.guildId && !event.settingsName) {
      throw new Error(`Event file ${filename} declares guildId but no settingsName`)
    }
    ported.push(event)
  }
  return { ported, skipped }
}

module.exports.EVENTS_DIR = EVENTS_DIR
