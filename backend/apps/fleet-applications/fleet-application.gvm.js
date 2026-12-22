// GVM accounts and fleet cards, through Hub (which has the browser and the GVM login).
// Authenticated with the same shared DESK_SERVICE_KEY as the CStoreOffice step.

const DEFAULT_HUB_URL = 'https://app.gen7fuel.com'
const TIMEOUT_MS = 240000

const fail = (message, code) => Object.assign(new Error(message), { code })

async function call(path, init, { env = process.env, fetchImpl = fetch } = {}) {
  const key = env.DESK_SERVICE_KEY
  if (!key) throw fail('The GVM connection is not set up on the server (DESK_SERVICE_KEY).', 'gvm_not_configured')
  const base = (env.HUB_BASE_URL || DEFAULT_HUB_URL).replace(/\/+$/, '')
  let res
  try {
    res = await fetchImpl(`${base}/api/gvm-fleet${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', 'x-service-key': key },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (err) {
    throw fail(`Could not reach Hub for GVM (${err.message}). Retrying is safe.`, 'gvm_unreachable')
  }
  const body = await res.json().catch(() => ({}))
  if (res.ok && body.ok) return body
  if (res.status === 401) throw fail('Hub refused the service key. Check DESK_SERVICE_KEY on both servers.', 'gvm_unauthorized')
  throw fail(`GVM: ${body.error || `Hub answered ${res.status}`}`, body.code || 'gvm_failed')
}

async function listGvmAccounts(deps) {
  return (await call('/accounts', { method: 'GET' }, deps)).accounts
}

// Makes sure the card exists in GVM under this account with its PIN. Safe to repeat.
async function ensureGvmCard({ accountName, cardNumber, driverName }, deps) {
  return call('/cards', { method: 'POST', body: JSON.stringify({ accountName, cardNumber, driverName }) }, deps)
}

// Where each card number is in GVM today. Changes nothing.
async function checkGvmCards(cardNumbers, deps) {
  return (await call('/cards/check', { method: 'POST', body: JSON.stringify({ cardNumbers }) }, deps)).cards
}

// Makes sure an account with this name exists in GVM. Safe to repeat.
// With numbered, it always makes a NEW account ("Name 2", "Name 3" ... when the name is taken)
// and answers { created, name } with the name it really used.
async function ensureGvmAccount({ name, code, numbered = false }, deps) {
  return call('/accounts', { method: 'POST', body: JSON.stringify({ name, code, ...(numbered && { numbered: true }) }) }, deps)
}

// The sites Hub knows, with their CStoreOffice codes.
async function listStations(deps) {
  return (await call('/stations', { method: 'GET' }, deps)).stations
}

// Starts the price book push for a site. Hub answers at once; the push runs 2 to 10 minutes.
async function startPricebook(csoCode, deps) {
  return (await call('/pricebook', { method: 'POST', body: JSON.stringify({ csoCode }) }, deps)).job
}

// null when Hub no longer knows the push (for example after a Hub restart).
async function getPricebook(jobId, deps) {
  try {
    return (await call(`/pricebook/${encodeURIComponent(jobId)}`, { method: 'GET' }, deps)).job
  } catch (err) {
    if (err.code === 'unknown_job') return null
    throw err
  }
}

module.exports = { listGvmAccounts, ensureGvmCard, checkGvmCards, ensureGvmAccount, listStations, startPricebook, getPricebook }
