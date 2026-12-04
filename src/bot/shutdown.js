// Stops the bot in order when Docker (SIGTERM) or a terminal (SIGINT) asks it to.
//
// steps:     [{ name, run }], run in order. A step that throws is logged and the next one still runs.
// timeoutMs: if the steps have not finished by then, the process exits anyway, with code 1.
// exit:      process.exit, replaceable in tests.
//
// Returns shutdown(signal). Calling it again while it runs returns the same promise, so a second
// Ctrl+C does not start a second shutdown.
function createShutdown ({ steps, logger, timeoutMs = 8000, exit = code => process.exit(code) }) {
  let running = null

  return function shutdown (signal) {
    if (running) return running
    logger.info(`${signal} received, shutting down.`)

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
        const code = failed ? 1 : 0
        exit(code)
        resolve(code)
      })()
    })
    return running
  }
}

module.exports = { createShutdown }
