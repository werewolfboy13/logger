const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const WORKFLOW_PATH = path.join(__dirname, '..', '.github', 'workflows', 'ci.yaml')
const HAS_WORKFLOW = fs.existsSync(WORKFLOW_PATH)
const workflow = HAS_WORKFLOW ? fs.readFileSync(WORKFLOW_PATH, 'utf8') : ''
const SKIP_OPTS = HAS_WORKFLOW ? {} : { skip: '.github/workflows/ci.yaml is excluded from Docker build context' }

// Extracts a `run: |` bash block following a named step in ci.yaml.
function extractStepRun (stepName) {
  const lines = workflow.split('\n')
  const nameIdx = lines.findIndex(l => l.trim() === `- name: ${stepName}`)
  assert.ok(nameIdx >= 0, `step "${stepName}" not found`)
  const runIdx = lines.findIndex((l, i) => i > nameIdx && l.trim() === 'run: |')
  assert.ok(runIdx > nameIdx, `run block for "${stepName}" not found`)
  const indent = lines[runIdx + 1].match(/^(\s*)/)[1].length
  const block = []
  for (let i = runIdx + 1; i < lines.length; i++) {
    const line = lines[i]
    if (line.trim() && line.match(/^(\s*)/)[1].length < indent) break
    block.push(line.slice(indent))
  }
  return block.join('\n')
}

function runBashStep (script, env) {
  const tmpOut = path.join(os.tmpdir(), `gh-out-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  fs.writeFileSync(tmpOut, '')
  try {
    execFileSync('bash', ['-eo', 'pipefail', '-c', script], {
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: tmpOut, ...env },
      encoding: 'utf8',
      stdio: 'pipe'
    })
    return { ok: true, output: fs.readFileSync(tmpOut, 'utf8') }
  } catch (e) {
    return { ok: false, stdout: e.stdout, stderr: e.stderr }
  } finally {
    fs.rmSync(tmpOut, { force: true })
  }
}

test('ci.yaml pins every GitHub Action to a 40-char commit SHA and never references ghcr.io', SKIP_OPTS, () => {
  assert.doesNotMatch(workflow, /ghcr\.io/i, 'never use ghcr.io')
  const usesLines = workflow.split('\n').filter(l => /^\s*-?\s*uses:\s*/.test(l))
  assert.ok(usesLines.length >= 10, 'expected multiple pinned actions')
  for (const line of usesLines) {
    assert.match(line, /uses:\s+[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}\b/, `action must be pinned by SHA: ${line.trim()}`)
  }
  // Every checkout must set persist-credentials: false
  const checkoutCount = usesLines.filter(l => l.includes('actions/checkout@')).length
  const noPersistCount = (workflow.match(/persist-credentials:\s*false/g) || []).length
  assert.equal(noPersistCount, checkoutCount, 'every checkout disables persist-credentials')
  // Every Buildx and QEMU step pins its privileged image by sha256 digest
  const buildxCount = usesLines.filter(l => l.includes('docker/setup-buildx-action@')).length
  const buildkitDigestCount = (workflow.match(/moby\/buildkit:v[0-9.]+@sha256:[0-9a-f]{64}/g) || []).length
  assert.equal(buildkitDigestCount, buildxCount, 'every Buildx setup pins BuildKit by digest')
  const qemuCount = usesLines.filter(l => l.includes('docker/setup-qemu-action@')).length
  const qemuDigestCount = (workflow.match(/tonistiigi\/binfmt:qemu-[^@\s]+@sha256:[0-9a-f]{64}/g) || []).length
  assert.equal(qemuDigestCount, qemuCount, 'every QEMU setup pins binfmt by digest')
  // Every Docker job isolates DOCKER_CONFIG with umask 077, mode 700/600, placeholder.invalid, and logout
  assert.equal((workflow.match(/umask 077/g) || []).length, buildxCount)
  assert.equal((workflow.match(/DOCKER_CONFIG=\$RUNNER_TEMP\/docker/g) || []).length, buildxCount)
  assert.equal((workflow.match(/placeholder\.invalid/g) || []).length, buildxCount)
  assert.equal((workflow.match(/chmod 600 "\$RUNNER_TEMP\/docker\/config\.json"/g) || []).length, buildxCount)
  assert.equal((workflow.match(/docker logout dhi\.io/g) || []).length, buildxCount)
})

test('ci.yaml release tag script accepts v3+ semver tags, produces expected Docker Hub tags, and rejects bad inputs', SKIP_OPTS, () => {
  const script = extractStepRun('Validate image name and release tags')
  const sha = '1234567890abcdef1234567890abcdef12345678'

  // Standard release v3.4.0 -> 3.4.0, sha-1234567, 3.4, latest
  const stable = runBashStep(script, {
    IMAGE_NAME: 'werewolfboy13/logger',
    HAS_DOCKERHUB_CREDS: 'true',
    GITHUB_REF_NAME: 'v3.4.0',
    GITHUB_SHA: sha,
    GITHUB_REPOSITORY_OWNER: 'werewolfboy13'
  })
  assert.equal(stable.ok, true, stable.stdout || stable.stderr)
  assert.match(stable.output, /^version=3\.4\.0$/m)
  assert.match(stable.output, /^docker\.io\/werewolfboy13\/logger:3\.4\.0$/m)
  assert.match(stable.output, /^docker\.io\/werewolfboy13\/logger:sha-1234567$/m)
  assert.match(stable.output, /^docker\.io\/werewolfboy13\/logger:3\.4$/m)
  assert.match(stable.output, /^docker\.io\/werewolfboy13\/logger:latest$/m)

  // Prerelease v3.4.0-rc.1 -> ONLY 3.4.0-rc.1 and sha-1234567 (NOT 3.4 or latest)
  const pre = runBashStep(script, {
    IMAGE_NAME: 'docker.io/werewolfboy13/logger',
    HAS_DOCKERHUB_CREDS: 'true',
    GITHUB_REF_NAME: 'v3.4.0-rc.1',
    GITHUB_SHA: sha,
    GITHUB_REPOSITORY_OWNER: 'werewolfboy13'
  })
  assert.equal(pre.ok, true, pre.stdout || pre.stderr)
  assert.match(pre.output, /^docker\.io\/werewolfboy13\/logger:3\.4\.0-rc\.1$/m)
  assert.match(pre.output, /^docker\.io\/werewolfboy13\/logger:sha-1234567$/m)
  assert.doesNotMatch(pre.output, /:latest$/m)
  assert.doesNotMatch(pre.output, /:3\.4$/m)

  // Fails fast when Docker Hub secrets are missing
  const noCreds = runBashStep(script, {
    IMAGE_NAME: 'werewolfboy13/logger',
    HAS_DOCKERHUB_CREDS: 'false',
    GITHUB_REF_NAME: 'v3.4.0',
    GITHUB_SHA: sha,
    GITHUB_REPOSITORY_OWNER: 'werewolfboy13'
  })
  assert.equal(noCreds.ok, false, 'missing credentials fail fast')

  // Rejects non-Docker-Hub registry, upstream namespace, and < v3 tags
  for (const [label, overrides] of [
    ['ghcr.io rejected', { IMAGE_NAME: 'ghcr.io/werewolfboy13/logger', GITHUB_REF_NAME: 'v3.4.0' }],
    ['upstream curtisf namespace rejected', { IMAGE_NAME: 'curtisf/logger', GITHUB_REF_NAME: 'v3.4.0' }],
    ['v2 tag rejected', { IMAGE_NAME: 'werewolfboy13/logger', GITHUB_REF_NAME: 'v2.9.0' }],
    ['non-semver tag rejected', { IMAGE_NAME: 'werewolfboy13/logger', GITHUB_REF_NAME: 'vnext' }],
    ['uppercase IMAGE_NAME rejected', { IMAGE_NAME: 'Werewolfboy13/logger', GITHUB_REF_NAME: 'v3.4.0' }]
  ]) {
    const res = runBashStep(script, { HAS_DOCKERHUB_CREDS: 'true', GITHUB_SHA: sha, GITHUB_REPOSITORY_OWNER: 'werewolfboy13', ...overrides })
    assert.equal(res.ok, false, label)
  }
})

test('ci.yaml publish-edge script produces :edge and :sha-xxxxxxx and rejects bad IMAGE_NAME or missing creds', SKIP_OPTS, () => {
  const script = extractStepRun('Validate image name and compute edge tags')
  const sha = 'abcdef0123456789abcdef0123456789abcdef01'

  const ok = runBashStep(script, {
    IMAGE_NAME: 'werewolfboy13/logger',
    HAS_DOCKERHUB_CREDS: 'true',
    GITHUB_SHA: sha,
    GITHUB_REPOSITORY_OWNER: 'werewolfboy13'
  })
  assert.equal(ok.ok, true, ok.stdout || ok.stderr)
  assert.match(ok.output, /^docker\.io\/werewolfboy13\/logger:edge$/m)
  assert.match(ok.output, /^docker\.io\/werewolfboy13\/logger:sha-abcdef0$/m)

  const noCreds = runBashStep(script, {
    IMAGE_NAME: 'werewolfboy13/logger',
    HAS_DOCKERHUB_CREDS: 'false',
    GITHUB_SHA: sha,
    GITHUB_REPOSITORY_OWNER: 'werewolfboy13'
  })
  assert.equal(noCreds.ok, false, 'missing credentials fail fast')

  const badReg = runBashStep(script, {
    IMAGE_NAME: 'ghcr.io/werewolfboy13/logger',
    HAS_DOCKERHUB_CREDS: 'true',
    GITHUB_SHA: sha,
    GITHUB_REPOSITORY_OWNER: 'werewolfboy13'
  })
  assert.equal(badReg.ok, false)
})
