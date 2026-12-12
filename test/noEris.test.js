const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const SELF = path.resolve(__filename)

function jsFiles (dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return jsFiles(full)
    return entry.name.endsWith('.js') ? [full] : []
  })
}

test('eris is removed from package.json and package-lock.json', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.equal(pkg[field]?.eris, undefined, `package.json ${field} must not list eris`)
  }
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'))
  assert.equal(lock.packages?.['node_modules/eris'], undefined, 'package-lock.json must not contain eris')
})

test('no code in index.js, src/ or test/ imports eris', () => {
  const files = [path.join(ROOT, 'index.js'), ...jsFiles(path.join(ROOT, 'src')), ...jsFiles(path.join(ROOT, 'test'))]
  const pattern = /\brequire\s*\(\s*['"]eris['"]\s*\)|\bfrom\s+['"]eris['"]/
  for (const file of files) {
    if (path.resolve(file) === SELF) continue
    const source = fs.readFileSync(file, 'utf8')
    assert.equal(pattern.test(source), false, `${path.relative(ROOT, file)} must not import eris`)
  }
})
