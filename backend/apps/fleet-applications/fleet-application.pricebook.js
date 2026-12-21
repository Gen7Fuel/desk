// Keeps the price book state of approved applications up to date.
//
// Hub starts the push and answers at once; the push then runs 2 to 10 minutes in CStoreOffice.
// Desk asks Hub how it is going whenever the list is read, at most every few seconds per line,
// so nothing needs a timer and a Desk restart loses nothing.

const FleetApplication = require('./fleet-application.model')
const { getPricebook } = require('./fleet-application.gvm')

const CHECK_EVERY_MS = 8 * 1000
// CStoreOffice can take a while, but nothing runs for hours. Past this, say so instead of spinning.
const GIVE_UP_MS = 45 * 60 * 1000

async function refreshPricebook(app, { model = FleetApplication, get = getPricebook, now = () => new Date() } = {}) {
  const book = app.pricebook
  if (!book || book.state !== 'running' || !book.jobId) return app
  const at = now()
  if (book.checkedAt && at - new Date(book.checkedAt) < CHECK_EVERY_MS) return app

  let update
  try {
    const job = await get(book.jobId)
    if (!job) update = { 'pricebook.state': 'unknown' }
    else if (job.state === 'done') update = { 'pricebook.state': 'done', 'pricebook.finishedAt': at, 'pricebook.warned': Boolean(job.warned), 'pricebook.pushed': job.pushed !== false }
    else if (job.state === 'failed') update = { 'pricebook.state': 'failed', 'pricebook.finishedAt': at, 'pricebook.error': job.error || 'push_failed' }
  } catch {
    // Hub could not be reached right now: keep asking.
  }
  if (!update && book.startedAt && at - new Date(book.startedAt) > GIVE_UP_MS) update = { 'pricebook.state': 'unknown' }
  update = { ...update, 'pricebook.checkedAt': at }
  const fresh = await model.findByIdAndUpdate(app._id, update, { new: true })
  return fresh || app
}

// For the list: refreshes the lines whose push is running, all at once.
async function refreshAll(applications, deps) {
  return Promise.all(applications.map((app) => refreshPricebook(app, deps).catch(() => app)))
}

module.exports = { refreshPricebook, refreshAll, CHECK_EVERY_MS, GIVE_UP_MS }
