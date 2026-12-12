// Event handlers that wait on purpose:
// - a ban, a role or channel created, deleted or updated, and a server update look for their audit
//   entry a second time a few seconds later when the first look finds none (guildBanAdd,
//   guildRoleCreate, guildRoleDelete, guildRoleUpdate, channelCreate, channelDelete, channelUpdate,
//   guildUpdate);
// - an emoji added, removed or changed waits a moment before its one look (emojiCreate, emojiDelete,
//   emojiUpdate, through utils/emojiLog);
// - a deleted invite stays cached a moment for a join that may still arrive (inviteDelete).
// Each passes wait() into its handler and tracks the handler's run. Shutdown cuts those waits short
// and waits for the handlers to finish, so their last audit-log look and their log still happen
// before Discord is disconnected and Redis closes. (A handler that logs only with an entry still logs
// nothing when Discord has not written it by then. A deleted invite whose wait is cut short stays
// cached; see inviteDelete.)
//
// track(promise): a handler's run, awaited by finish().
// wait(ms):       resolves to false after ms, or to true at once when finish() is called (or has
//                 been): the wait was cut short, so what it gave time for may not have happened yet.
// finish():       cuts every wait short, and resolves once the tracked handlers have settled.
function createDelayedWork () {
  const running = new Set()
  const sleeping = new Set() // wake-up functions of the waits in progress
  let finishing = false

  function wait (ms) {
    if (finishing) return Promise.resolve(true)
    return new Promise(resolve => {
      const wake = cutShort => {
        clearTimeout(timer)
        sleeping.delete(wake)
        resolve(cutShort)
      }
      const timer = setTimeout(() => wake(false), ms)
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
    for (const wake of [...sleeping]) wake(true)
    // Loop until idle (bounded) in case another handler is tracked while the first batch settles.
    for (let pass = 0; pass < 20 && running.size > 0; pass++) {
      await Promise.allSettled([...running])
    }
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
