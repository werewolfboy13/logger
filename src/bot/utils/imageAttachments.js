const path = require('path')

const ALLOWED_CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net'])
const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/avif'])
const ALLOWED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif'])
const MAX_ATTACHMENTS_PER_MESSAGE = 10

function isAllowedCdnUrl (rawUrl) {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' && ALLOWED_CDN_HOSTS.has(parsed.hostname)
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
  return base || fallback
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

// Downloads image attachments from Discord's CDN (within `maxBytes` each) and encrypts each buffer.
// Network errors, non-200 responses, oversized files, and non-Discord URLs are skipped cleanly.
async function downloadImageAttachments (message, {
  maxBytes,
  encrypt,
  fetchFn = globalThis.fetch,
  logger = console,
  timeoutMs = 10000
}) {
  const rawList = [...(message.attachments?.values?.() ?? [])]
  if (!rawList.length) return []

  const results = []
  for (const att of rawList.slice(0, MAX_ATTACHMENTS_PER_MESSAGE)) {
    if (!isImageAttachment(att)) continue
    if (!isAllowedCdnUrl(att.url)) continue
    if (typeof att.size === 'number' && att.size > maxBytes) continue

    try {
      const res = await fetchFn(att.url, {
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (!res?.ok) continue
      const buf = await readBoundedBuffer(res, maxBytes)
      if (!buf || !buf.length) continue
      results.push({
        filename: sanitizeFilename(att.name ?? att.filename),
        contentType: inferContentType(att),
        data: encrypt(buf)
      })
    } catch (e) {
      logger?.warn?.(`Failed to download image attachment for message ${message.id}: ${e?.message ?? e}`)
    }
  }
  return results
}

module.exports = {
  ALLOWED_CDN_HOSTS,
  isAllowedCdnUrl,
  isImageAttachment,
  sanitizeFilename,
  readBoundedBuffer,
  downloadImageAttachments
}
