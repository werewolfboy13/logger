// Sentry options shared by every Sentry.init. Webhook URLs hold the webhook's token
// (/webhooks/<id>/<token>), and Sentry records request URLs as breadcrumbs and can carry them in
// error data, so the token is cut out of everything sent.
const WEBHOOK_TOKEN = /(\/webhooks\/\d+\/)[^/?#\s"']+/g

function redact (text) {
  return typeof text === 'string' ? text.replace(WEBHOOK_TOKEN, '$1[token]') : text
}

// Replaces, in place, every string in a Sentry event or breadcrumb.
function redactDeep (value, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return value
  seen.add(value)
  for (const key of Object.keys(value)) {
    if (typeof value[key] === 'string') value[key] = redact(value[key])
    else redactDeep(value[key], seen)
  }
  return value
}

function sentryOptions (options) {
  return {
    ...options,
    beforeBreadcrumb: crumb => redactDeep(crumb),
    beforeSend: event => redactDeep(event),
    beforeSendTransaction: event => redactDeep(event)
  }
}

module.exports = { sentryOptions, redact, redactDeep }
