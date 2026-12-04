// Groups the logs of very busy servers into fewer webhook messages: up to maxEmbeds embeds and
// maxChars characters per message (Discord allows 10 and 6,000), sent delayMs after the first one
// queued. One queue per webhook.
function createBulkQueue ({
  deliver,
  delayMs = 5000,
  maxEmbeds = 10,
  maxChars = 5000,
  setTimer = setTimeout,
  clearTimer = clearTimeout
}) {
  const queues = new Map()

  function sendQueue (hookId) {
    const queue = queues.get(hookId)
    if (!queue) return
    queues.delete(hookId)
    clearTimer(queue.timer)
    return deliver(queue.hook, queue.embeds, queue.ctx)
  }

  function enqueue (hook, embeds, ctx) {
    const chars = embedChars(embeds)
    let queue = queues.get(hook.id)
    if (queue && (queue.embeds.length + embeds.length > maxEmbeds || queue.chars + chars > maxChars)) {
      sendQueue(hook.id)
      queue = null
    }
    if (!queue) {
      queue = { hook, embeds: [], chars: 0, ctx }
      queue.timer = setTimer(() => sendQueue(hook.id), delayMs)
      queue.timer?.unref?.()
      queues.set(hook.id, queue)
    }
    queue.embeds.push(...embeds)
    queue.chars += chars
    // A log too big to share a message goes out alone, at once.
    if (queue.embeds.length >= maxEmbeds || queue.chars >= maxChars) sendQueue(hook.id)
  }

  // Sends everything queued (on shutdown).
  enqueue.flushAll = () => Promise.allSettled([...queues.keys()].map(sendQueue))
  return enqueue
}

// The characters Discord counts toward an embed's 6,000 limit.
function embedChars (embeds) {
  let total = 0
  for (const embed of embeds) {
    total += (embed.title?.length ?? 0) + (embed.description?.length ?? 0) +
      (embed.footer?.text?.length ?? 0) + (embed.author?.name?.length ?? 0)
    for (const field of embed.fields ?? []) total += (field.name?.length ?? 0) + (field.value?.length ?? 0)
  }
  return total
}

module.exports = { createBulkQueue, embedChars }
