// Stops the bot in order: on SIGTERM (Docker) or SIGINT (a terminal), and when the bot decides to exit
// (lost connection, fatal error).
//
// steps:     [{ name, run }], run one after another. A step that throws is logged and the next one
//            still runs.
// timeoutMs: if the steps have not finished by then, the process exits anyway, with code 1.
// exit:      process.exit, replaceable in tests.
//
// Returns shutdown(reason, { exitCode }). The process exits with exitCode (default 0), or 1 if a step
// failed. Calling it again while it runs returns the same promise, so a second signal does not start
// a second shutdown.
function createShutdown ({ steps, logger, timeoutMs = 8000, exit = code => process.exit(code) }) {
  let running = null

  return function shutdown (reason, { exitCode = 0 } = {}) {
    if (running) return running
    logger.info(`${reason}: shutting down.`)

    running = new Promise(resolve => {
      let finished = false
      const timer = setTimeout(() => {
        if (finished) return
        finished = true
        logger.error(`Shutdown did not finish within ${timeoutMs} ms, exiting anyway.`)
        exit(1)
        resolve(1)
      }, timeoutMs)
      // The timer must not keep the process alive by itself.
      if (typeof timer.unref === 'function') timer.unref()

      ;(async () => {
        let failed = false
        for (const step of steps) {
          try {
            await step.run()
          } catch (e) {
            failed = true
            logger.error(`Shutdown step "${step.name}" failed:`, e)
          }
        }
        if (finished) return
        finished = true
        clearTimeout(timer)
        const code = failed ? 1 : exitCode
        exit(code)
        resolve(code)
      })()
    })
    return running
  }
}

module.exports = { createShutdown }

// The bot's shutdown steps, in order. Discord goes first, so no message arrives after the buffer is
// saved.
function shutdownSteps ({ stopTimers, client, batcher, pgPool, redis }) {
  return [
    { name: 'stop timers', run: async () => stopTimers() },
    { name: 'disconnect from Discord', run: () => client.destroy() },
    { name: 'save buffered messages', run: () => batcher.flush() },
    { name: 'close Postgres', run: () => new Promise(resolve => pgPool.end(resolve)) },
    // quit() waits for queued commands, which never finish while Redis is down.
    { name: 'close Redis', run: async () => { redis.status === 'ready' ? await redis.quit() : redis.disconnect() } }
  ]
}

module.exports.shutdownSteps = shutdownSteps
