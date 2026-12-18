// Reads the ar@ mailbox over Microsoft Graph. Read-only: it only ever sends GET
// requests, so it never changes whether a message is marked read or unread.
// Duplicates are prevented by the message id stored on each application, not by
// touching the mail.

const { SENDER, ingestMessage } = require('./fleet-application.ingest')

const LOOKBACK_DAYS = 14
const DEFAULT_INTERVAL_MS = 5 * 60 * 1000

function config(env = process.env) {
  return {
    mailbox: env.FLEET_APPLICATIONS_MAILBOX || '',
    tenantId: env.FLEET_APPLICATIONS_TENANT_ID || env.AZURE_TENANT_ID || '',
    clientId: env.FLEET_APPLICATIONS_CLIENT_ID || env.AZURE_CLIENT_ID || '',
    clientSecret: env.FLEET_APPLICATIONS_CLIENT_SECRET || env.AZURE_CLIENT_SECRET || '',
    intervalMs: Number(env.FLEET_APPLICATIONS_POLL_MS) || DEFAULT_INTERVAL_MS,
  }
}

function isConfigured(cfg) {
  return Boolean(cfg.mailbox && cfg.tenantId && cfg.clientId && cfg.clientSecret)
}

function stageError(message, stage, httpStatus) {
  return Object.assign(new Error(message), { stage, httpStatus })
}

// What the page shows when a check fails. The first two are the usual causes.
function explainFailure(err) {
  if (err.stage === 'signin') {
    return 'Microsoft sign-in failed (' + (err.httpStatus ?? 'no response') + '). Check the tenant ID, client ID and client secret.'
  }
  if (err.stage === 'read' && (err.httpStatus === 403 || err.httpStatus === 401)) {
    return 'Microsoft refused access to the mailbox (' + err.httpStatus + '). The app needs permission to read this mailbox.'
  }
  if (err.stage === 'read' && err.httpStatus === 404) {
    return 'Microsoft could not find the mailbox (404). Check the mailbox address.'
  }
  return err.message
}

const status = { configured: false, lastCheckedAt: null, ok: null, created: 0, duplicate: 0, ignored: 0, error: '' }

function getStatus() {
  return { ...status }
}

function recordSuccess(counts, now = new Date()) {
  Object.assign(status, { configured: true, lastCheckedAt: now.toISOString(), ok: true, error: '', ...counts })
}

function recordFailure(err, now = new Date()) {
  Object.assign(status, {
    configured: true,
    lastCheckedAt: now.toISOString(),
    ok: false,
    created: 0,
    duplicate: 0,
    ignored: 0,
    error: explainFailure(err),
  })
}

async function getAccessToken(cfg, fetchImpl) {
  const res = await fetchImpl(`https://login.microsoftonline.com/${cfg.tenantId}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      scope: 'https://graph.microsoft.com/.default',
      grant_type: 'client_credentials',
    }).toString(),
  })
  if (!res.ok) throw stageError(`Microsoft sign-in failed (${res.status})`, 'signin', res.status)
  const body = await res.json()
  if (!body.access_token) throw stageError('Microsoft sign-in returned no token', 'signin')
  return body.access_token
}

function messagesUrl(cfg, now) {
  const since = new Date(now.getTime() - LOOKBACK_DAYS * 86400000).toISOString()
  const filter = `receivedDateTime ge ${since} and from/emailAddress/address eq '${SENDER}'`
  const params = new URLSearchParams({
    $filter: filter,
    $orderby: 'receivedDateTime desc',
    $top: '50',
    $select: 'id,internetMessageId,subject,from,receivedDateTime,body',
  })
  return `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(cfg.mailbox)}/mailFolders/inbox/messages?${params}`
}

/** One pass over the mailbox. Returns counts. */
async function pollOnce({ cfg = config(), fetchImpl = fetch, ingest = ingestMessage, now = new Date() } = {}) {
  const token = await getAccessToken(cfg, fetchImpl)
  const counts = { created: 0, duplicate: 0, ignored: 0 }

  let url = messagesUrl(cfg, now)
  for (let page = 0; url && page < 5; page += 1) {
    const res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.body-content-type="text"' },
    })
    if (!res.ok) throw stageError(`Reading the mailbox failed (${res.status})`, 'read', res.status)
    const body = await res.json()
    for (const message of body.value || []) {
      counts[await ingest(message)] += 1
    }
    url = body['@odata.nextLink'] || null
  }
  return counts
}

async function sendWelcomeEmails(log) {
  try {
    const { sendPendingWelcomeEmails } = require('./fleet-application.welcome-run')
    const counts = await sendPendingWelcomeEmails()
    if (counts.sent || counts.failed || counts.unsure) {
      log.log(`[fleet-applications] welcome emails: sent ${counts.sent}, failed ${counts.failed}, unsure ${counts.unsure}`)
    }
  } catch (err) {
    // Never let this mark the mailbox check as failed.
    log.error('[fleet-applications] welcome email run failed:', err.message)
  }
}

/** Starts the recurring check. Does nothing unless the mailbox settings are present. */
function startPoller({ cfg = config(), log = console } = {}) {
  if (!isConfigured(cfg)) {
    status.configured = false
    log.log('[fleet-applications] mailbox not configured; email check is off')
    return null
  }
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      const counts = await pollOnce({ cfg })
      recordSuccess(counts)
      log.log(`[fleet-applications] checked mailbox: created ${counts.created}, already seen ${counts.duplicate}, other mail ${counts.ignored}`)
    } catch (err) {
      recordFailure(err)
      log.error('[fleet-applications] mailbox check failed:', err.message)
    }
    try {
      await sendWelcomeEmails(log)
    } finally {
      running = false
    }
  }
  tick()
  const timer = setInterval(tick, cfg.intervalMs)
  timer.unref?.()
  return timer
}

module.exports = { getAccessToken, stageError, config, isConfigured, pollOnce, startPoller, messagesUrl, getStatus, recordSuccess, recordFailure, explainFailure }
