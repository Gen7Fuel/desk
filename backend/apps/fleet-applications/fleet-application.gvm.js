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

module.exports = { listGvmAccounts, ensureGvmCard }
