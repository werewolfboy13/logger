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

  function shutdown (reason, { exitCode = 0 } = {}) {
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
  // True once a shutdown has begun, so startup can stop instead of logging in.
  shutdown.started = () => running !== null
  return shutdown
}

module.exports = { createShutdown }

const delay = ms => new Promise(resolve => { const t = setTimeout(resolve, ms); t.unref?.() })

// The bot's shutdown steps, in order.
//
// finishDelayed cuts short the waits of event handlers that wait on purpose (the second audit-log look
// of a ban, a role, channel or server change; an emoji change's wait before its look; a deleted invite
// kept a moment; see modules/delayedWork) and waits for those handlers, within delayedMs. It runs while
// still connected, so their audit-log looks still work, and before the waiting logs are sent, so their
// logs are among them.
//
// Discord goes next, so no message arrives after the buffer is saved. Disconnecting waits for Discord to answer the close, which on a silent connection can take
// longer than the whole shutdown, so it gets disconnectMs before the save goes ahead anyway.
//
// flushLogs sends the logs waiting to be grouped (busy servers). Webhook posts need no bot login, so this
// works after the disconnect; it gets flushLogsMs.
//
// Deleted messages still being removed are finished, and failed DELETEs retried, right after the
// disconnect, within deletesMs. If any may be left in storage the step fails, so it is logged and the
// bot exits 1.
//
// settleEdits waits for edits still being stored (their UPDATEs wait for their message's write).
function shutdownSteps ({ stopTimers, client, batcher, messageStore, pgPool, redis, flushLogs, settleEdits, finishDelayed, disconnectMs = 2000, flushLogsMs = 1500, deletesMs = 2000, delayedMs = 1000 }) {
  return [
    { name: 'stop timers', run: async () => stopTimers() },
    { name: 'finish delayed event work', run: () => finishDelayed && Promise.race([finishDelayed(), delay(delayedMs)]) },
    { name: 'disconnect from Discord', run: () => Promise.race([client.destroy(), delay(disconnectMs)]) },
    { name: 'finish message deletes', run: () => messageStore && finishDeletes(messageStore, deletesMs) },
    { name: 'send waiting logs', run: () => flushLogs && Promise.race([flushLogs(), delay(flushLogsMs)]) },
    {
      name: 'save buffered messages',
      // The first flush may join a timed one that is already running, which does not see rows a
      // write failing meanwhile puts back. A second, fresh flush always runs after it.
      run: async () => {
        try {
          await batcher.flush()
        } catch {}
        await batcher.flush()
      }
    },
    { name: 'finish storing edits', run: () => settleEdits && settleEdits() },
    { name: 'close Postgres', run: () => new Promise(resolve => pgPool.end(resolve)) },
    // quit() waits for queued commands, which never finish while Redis is down.
    { name: 'close Redis', run: async () => { redis.status === 'ready' ? await redis.quit() : redis.disconnect() } }
  ]
}

async function finishDeletes (messageStore, deletesMs) {
  const finished = await Promise.race([messageStore.close().then(() => true), delay(deletesMs).then(() => false)])
  const left = messageStore.pendingDeletes()
  if (!finished) throw new Error(`deleted messages were still being removed after ${deletesMs} ms; some may still be in storage`)
  if (left) throw new Error(`${left} deleted message(s) could not be removed and may still be in storage`)
}

module.exports.shutdownSteps = shutdownSteps
