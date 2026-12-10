// Event handlers that wait on purpose: a ban looks for its audit entry a second time a few seconds
// later, and a deleted invite stays cached a moment for a join that may still arrive. Shutdown cuts
// those waits short and waits for the handlers to finish, so the ban is still logged and the invite
// still removed before Discord is disconnected and Redis closes.
//
// track(promise): a handler's run, awaited by finish().
// wait(ms):       resolves after ms, or at once when finish() is called (or has been).
// finish():       cuts every wait short, and resolves once the tracked handlers have settled.
function createDelayedWork () {
  const running = new Set()
  const sleeping = new Set() // wake-up functions of the waits in progress
  let finishing = false

  function wait (ms) {
    if (finishing) return Promise.resolve()
    return new Promise(resolve => {
      const wake = () => {
        clearTimeout(timer)
        sleeping.delete(wake)
        resolve()
      }
      const timer = setTimeout(wake, ms)
      sleeping.add(wake)
    })
  }

  function track (promise) {
    running.add(promise)
    const done = () => running.delete(promise)
    promise.then(done, done)
    return promise
  }

  async function finish () {
    finishing = true
    for (const wake of [...sleeping]) wake()
    await Promise.allSettled([...running])
  }

  // running() and sleeping(): counts, for tests.
  return { wait, track, finish, running: () => running.size, sleeping: () => sleeping.size }
}

// The bot's: shared by the event files and the shutdown.
let bot = null
function botDelayedWork () {
  bot ??= createDelayedWork()
  return bot
}

module.exports = { createDelayedWork, botDelayedWork }
