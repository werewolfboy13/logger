const path = require('path')

const ALLOWED_CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net'])
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/avif'])
const ALLOWED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif'])
const MAX_ATTACHMENTS_PER_MESSAGE = 10
// Leave headroom under Discord's 10 MB standard webhook upload cap for embed JSON and multipart framing.
const DEFAULT_MAX_TOTAL_BYTES = 9 * 1024 * 1024

function isAllowedCdnUrl (rawUrl) {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' &&
      ALLOWED_CDN_HOSTS.has(parsed.hostname) &&
      !parsed.port &&
      !parsed.username &&
      !parsed.password
  } catch {
    return false
  }
}

function isImageAttachment (att) {
  if (!att?.url) return false
  const ct = String(att.contentType ?? att.content_type ?? '').split(';')[0].trim().toLowerCase()
  if (ct) return ALLOWED_MIME_TYPES.has(ct)
  const ext = path.extname(String(att.name ?? att.filename ?? '')).toLowerCase()
  return ALLOWED_EXTENSIONS.has(ext)
}

function inferContentType (att) {
  const ct = String(att.contentType ?? att.content_type ?? '').split(';')[0].trim().toLowerCase()
  if (ct && ALLOWED_MIME_TYPES.has(ct)) return ct
  const ext = path.extname(String(att.name ?? att.filename ?? '')).toLowerCase()
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.avif') return 'image/avif'
  return 'image/png'
}

function sanitizeFilename (name, fallback = 'image.png') {
  const base = path.basename(String(name || fallback)).replace(/[^\w.-]/g, '_').slice(0, 120)
  if (!base || /^\.+$/.test(base)) return fallback
  return base
}

function uniqueFilename (name, used) {
  if (!used.has(name)) {
    used.add(name)
    return name
  }
  const ext = path.extname(name)
  const stem = ext ? name.slice(0, -ext.length) : name
  let n = 2
  while (used.has(`${stem}_${n}${ext}`)) n++
  const deduped = `${stem}_${n}${ext}`
  used.add(deduped)
  return deduped
}

// Reads a fetch Response up to `maxBytes`, aborting early if the stream exceeds the cap.
async function readBoundedBuffer (res, maxBytes) {
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    const chunks = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const buf = Buffer.from(value)
        total += buf.length
        if (total > maxBytes) {
          await reader.cancel().catch(() => {})
          return null
        }
        chunks.push(buf)
      }
    } finally {
      reader.releaseLock?.()
    }
    return Buffer.concat(chunks, total)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  return buf.length > maxBytes ? null : buf
}

// Downloads image attachments from Discord's CDN concurrently (within `maxBytes` per image and
// `maxTotalBytes` per message) and encrypts each buffer. Network errors, non-200 responses,
// oversized files, and non-Discord URLs are skipped cleanly.
async function downloadImageAttachments (message, {
  maxBytes,
  maxTotalBytes = Math.max(maxBytes, DEFAULT_MAX_TOTAL_BYTES),
  encrypt,
  fetchFn = globalThis.fetch,
  logger = console,
  timeoutMs = 10000
}) {
  const rawList = [...(message.attachments?.values?.() ?? [])]
  if (!rawList.length) return []

  const perFileMax = Math.min(maxBytes, maxTotalBytes)
  const candidates = rawList
    .slice(0, MAX_ATTACHMENTS_PER_MESSAGE)
    .filter(att => isImageAttachment(att) && isAllowedCdnUrl(att.url) && (typeof att.size !== 'number' || att.size <= perFileMax))
  if (!candidates.length) return []

  const downloaded = await Promise.all(candidates.map(async att => {
    try {
      const res = await fetchFn(att.url, {
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (!res?.ok) {
        await res?.body?.cancel?.().catch(() => {})
        return null
      }
      const buf = await readBoundedBuffer(res, perFileMax)
      if (!buf || !buf.length) return null
      return {
        rawName: sanitizeFilename(att.name ?? att.filename),
        contentType: inferContentType(att),
        rawSize: buf.length,
        buf
      }
    } catch (e) {
      logger?.warn?.(`Failed to download image attachment for message ${message.id}: ${e?.message ?? e}`)
      return null
    }
  }))

  const usedNames = new Set()
  const results = []
  let totalRawBytes = 0
  for (const item of downloaded) {
    if (!item) continue
    if (totalRawBytes + item.rawSize > maxTotalBytes) continue
    totalRawBytes += item.rawSize
    results.push({
      filename: uniqueFilename(item.rawName, usedNames),
      contentType: item.contentType,
      data: encrypt(item.buf)
    })
  }
  return results
}

module.exports = {
  ALLOWED_CDN_HOSTS,
  DEFAULT_MAX_TOTAL_BYTES,
  isAllowedCdnUrl,
  isImageAttachment,
  sanitizeFilename,
  uniqueFilename,
  readBoundedBuffer,
  downloadImageAttachments
}
