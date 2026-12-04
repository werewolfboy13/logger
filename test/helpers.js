// Test helpers. Nothing here touches a database, Discord or the network.

// A logger that records calls instead of printing.
function fakeLogger () {
  const calls = { info: [], warn: [], error: [], error_nosentry: [] }
  const logger = {}
  for (const level of Object.keys(calls)) logger[level] = (...args) => calls[level].push(args)
  logger.calls = calls
  return logger
}

module.exports = { fakeLogger }
