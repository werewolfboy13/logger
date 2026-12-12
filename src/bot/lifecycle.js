const { createShutdown, shutdownSteps } = require('./shutdown')
const { startHeartbeat } = require('./heartbeat')

// Wires the running bot to the process: shutdown on signals and on the bot's own decision to stop,
// the timed save of buffered messages, and the heartbeat. Everything comes in as arguments so tests
// can drive it with fakes.
function setupLifecycle ({
  client,
  batcher,
  messageStore,
  pruner,
  pgPool,
  redis,
  logger,
  flushLogs,
  settleEdits,
  finishDelayed,
  proc = process,
  flushIntervalMs = 60 * 1000,
  timeoutMs = 8000,
  heartbeatOptions = {}
}) {
  // Write buffered messages every minute, so a quiet server's messages do not wait for a full batch.
  const flushTimer = setInterval(() => {
    batcher.flush().catch(e => logger.error('Saving buffered messages failed, will retry:', e))
    messageStore?.retryDeletes().catch(e => logger.error('Retrying message deletes failed:', e))
  }, flushIntervalMs)
  flushTimer.unref?.()

  let heartbeat = null
  const shutdown = createShutdown({
    logger,
    // Docker waits stop_grace_period (set longer than this in compose) before killing the process.
    timeoutMs,
    exit: code => proc.exit(code),
    steps: shutdownSteps({
      stopTimers: () => { clearInterval(flushTimer); heartbeat?.stop(); pruner?.stop() },
      client,
      batcher,
      messageStore,
      pgPool,
      redis,
      flushLogs,
      settleEdits,
      finishDelayed
    })
  })

  // on, not once: a second signal must reach shutdown(), which ignores it, instead of killing the
  // process mid-save.
  proc.on('SIGTERM', () => shutdown('SIGTERM'))
  proc.on('SIGINT', () => shutdown('SIGINT'))

  heartbeat = startHeartbeat({
    client,
    logger,
    onDead: () => shutdown('No Discord connection', { exitCode: 1 }),
    ...heartbeatOptions
  })

  return { shutdown, heartbeat, flushTimer }
}

module.exports = { setupLifecycle }
