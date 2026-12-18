// Creates the approved customer in CStoreOffice (CSO).
//
// The browser automation lives in Hub (it already has Chromium and the CSO
// login), so Desk only asks Hub to do it: POST {HUB_BASE_URL}/api/cso-customers
// with the shared DESK_SERVICE_KEY. Desk never sees the CSO password.

const DEFAULT_HUB_URL = 'https://app.gen7fuel.com'
const TIMEOUT_MS = 150000

// Sage "C00408" -> CSO customer # "408".
function customerNumberFromSageId(sageId) {
  const match = /^C0*([1-9]\d*)$/i.exec(String(sageId || '').trim())
  return match ? match[1] : null
}

// Province names AR can choose; must equal an entry in CSO's State list.
const PROVINCES = [
  'Alberta',
  'British Columbia',
  'Manitoba',
  'New Brunswick',
  'Newfoundland and Labrador',
  'Northwest Territories',
  'Nova Scotia',
  'Nunavut',
  'Ontario',
  'Prince Edward Island',
  'Quebec',
  'Saskatchewan',
  'Yukon',
]

const fail = (message, code) => Object.assign(new Error(message), { code })

/**
 * @param {{ app: object, sageCustomerId: string }} args
 * @returns {Promise<{ customerNumber: string, alreadyExists: boolean }>}
 */
async function createCsoCustomer(
  { app, sageCustomerId },
  { env = process.env, fetchImpl = fetch } = {},
) {
  const key = env.DESK_SERVICE_KEY
  if (!key) throw fail('The CStoreOffice connection is not set up on the server (DESK_SERVICE_KEY).', 'cso_not_configured')

  const customerNumber = customerNumberFromSageId(sageCustomerId)
  if (!customerNumber) {
    throw fail(`The Sage customer id "${sageCustomerId}" has no number to use as the CStoreOffice customer #.`, 'cso_bad_customer_id')
  }

  const base = (env.HUB_BASE_URL || DEFAULT_HUB_URL).replace(/\/+$/, '')
  let res
  try {
    res = await fetchImpl(`${base}/api/cso-customers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-service-key': key },
      body: JSON.stringify({
        customerNumber,
        name: app.companyName,
        phone: app.phone || '',
        address: app.address,
        province: app.province,
        email: app.email,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (err) {
    throw fail(
      `Could not reach Hub to create the CStoreOffice customer (${err.message}). It may or may not have been saved: retrying is safe.`,
      'cso_unreachable',
    )
  }

  let body = {}
  try {
    body = await res.json()
  } catch {
    // keep {}
  }
  if (res.ok && body.ok) return { customerNumber, alreadyExists: body.alreadyExists === true }

  const detail = body.error || `Hub answered ${res.status}`
  if (res.status === 401) throw fail('Hub refused the service key. Check DESK_SERVICE_KEY on both servers.', 'cso_unauthorized')
  throw fail(`CStoreOffice: ${detail}`, body.code || 'cso_failed')
}

module.exports = { createCsoCustomer, customerNumberFromSageId, PROVINCES }
