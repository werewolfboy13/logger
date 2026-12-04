const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..', 'src')

function jsFiles (dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return jsFiles(full)
    return entry.name.endsWith('.js') ? [full] : []
  })
}

test('the text commands are gone', () => {
  assert.ok(!fs.existsSync(path.join(SRC, 'bot', 'commands')))
  assert.ok(!fs.existsSync(path.join(SRC, 'bot', 'modules', 'commandhandler.js')))
})

test('no code still refers to text commands', () => {
  for (const file of jsFiles(SRC)) {
    const source = fs.readFileSync(file, 'utf8')
    for (const name of ['commandhandler', 'commandIndexer', 'GenericCommand', 'ENABLE_TEXT_COMMANDS', 'GLOBAL_BOT_PREFIX']) {
      assert.ok(!source.includes(name), `${path.relative(SRC, file)} mentions ${name}`)
    }
  }
})
