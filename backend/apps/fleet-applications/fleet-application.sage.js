// Creates the Sage Intacct customer for an approved Fleet Application.
//
// Customer ids are numbered by Intacct itself, so no id is sent. A customer
// with the same name is looked up first; a repeat approval (or a retry after a
// failure) therefore finds the customer instead of creating a second one.

const BASE_URL = 'https://api.intacct.com/ia/api/v1/'
const ENTITY_ID = 'A210'
const USERNAME = 'skimWS@GPMC Management Services'
const CUSTOMER_TYPE = 'Station Customer Account'
const PAYMENT_TERM = '7 Days'
// First Nations customers are tax exempt and have their own invoice layout.
// The Desk AR Entries page warns when an FN customer does not have it.
const FN_INVOICE_TEMPLATE = 'AR Invoice - Gen7 LP NO TAX FLEET'

const fail = (message, extra = {}) => Object.assign(new Error(message), { status: 502, ...extra })

/** Splits "Kevin Lance" into first and last name; a single word becomes the last name. */
function splitName(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean)
  if (parts.length <= 1) return { firstName: '', lastName: parts[0] || '' }
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') }
}

function buildContact(app) {
  const { firstName, lastName } = splitName(app.name)
  const contact = {
    printAs: app.companyName,
    companyName: app.companyName,
    firstName,
    lastName,
    email1: app.email,
    phone1: app.phone,
  }
  for (const key of Object.keys(contact)) if (!contact[key]) delete contact[key]
  return contact
}

function buildNotes(app) {
  const lines = ['Created from website Fleet application.']
  if (app.firstNations === true) {
    lines.push(app.bandNumber ? `First Nations. Band number: ${app.bandNumber}.` : 'First Nations.')
  }
  if (app.vehicles !== null && app.vehicles !== undefined) lines.push(`Vehicles: ${app.vehicles}.`)
  if (app.mainStation) lines.push(`Main station: ${app.mainStation}.`)
  return lines.join('\n')
}

function buildCustomerPayload(app) {
  const payload = {
    name: app.companyName,
    status: 'active',
    customerType: { id: CUSTOMER_TYPE },
    term: { id: PAYMENT_TERM },
    customerRestriction: 'unrestricted',
    notes: buildNotes(app),
    // Only "default" takes the contact details inline; "primary", "shipTo" and "billTo" are references to existing contacts.
    contacts: { default: buildContact(app) },
  }
  if (typeof app.firstNations === 'boolean') payload['nsp::FN'] = app.firstNations
  if (app.firstNations === true) payload.printTemplates = { arInvoice: { id: FN_INVOICE_TEMPLATE } }
  return payload
}

function createSageCustomerClient({
  clientId = process.env.SAGE_CLIENT_ID,
  clientSecret = process.env.SAGE_CLIENT_SECRET,
  fetchImpl = fetch,
  timeoutMs = 20000,
} = {}) {
  let tokenPromise

  async function send(path, { method = 'POST', body, token } = {}) {
    let response
    try {
      response = await fetchImpl(new URL(path, BASE_URL), {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: token
          ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-IA-API-Param-Entity': ENTITY_ID }
          : { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: token ? JSON.stringify(body) : body,
      })
    } catch {
      throw fail('Could not reach Sage Intacct. Check Intacct before retrying.', { safeToRetry: false })
    }
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      // Intacct puts its reason at the top, or inside the result, with more lines under "details".
      const reason = data?.['ia::error'] ?? data?.['ia::result']?.['ia::error'] ?? data?.error
      const detail = [reason?.message, reason?.description, ...(Array.isArray(reason?.details) ? reason.details.map((d) => d?.message) : [])]
        .filter(Boolean)
        .join(' ')
      console.error('[fleet-applications] Sage answered', response.status, path, JSON.stringify(data)?.slice(0, 1500))
      throw fail(`Sage Intacct rejected the request${detail ? `: ${detail}` : '.'}`, {
        safeToRetry: [400, 401, 403, 404, 422].includes(response.status),
        httpStatus: response.status,
      })
    }
    if (!data || data['ia::error']) {
      throw fail('Sage Intacct returned an unexpected response. Check Intacct before retrying.', { safeToRetry: false })
    }
    return data
  }

  function getToken() {
    if (!clientId || !clientSecret) {
      throw fail('Sage OAuth2 is not configured on the server.', { status: 503, safeToRetry: true })
    }
    tokenPromise ||= send('oauth2/token', {
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret, username: USERNAME }).toString(),
    }).then((data) => {
      if (!data.access_token) throw fail('Sage Intacct sign-in failed.', { safeToRetry: true })
      return data.access_token
    })
    tokenPromise.catch(() => {
      tokenPromise = undefined
    })
    return tokenPromise
  }

  async function query(object, fields, filters) {
    const token = await getToken()
    const data = await send('services/core/query', {
      token,
      body: { object, fields, filters, filterParameters: { caseSensitiveComparison: false }, start: 1, size: 5 },
    })
    return data['ia::result'] || []
  }

  return {
    /** Customers with exactly this name (ignoring letter case). */
    async findByName(name) {
      const rows = await query('accounts-receivable/customer', ['key', 'id', 'name', 'status'], [{ $eq: { name } }])
      return rows.map((r) => ({ key: r.key, id: r.id, name: r.name, status: r.status }))
    },

    async create(app) {
      const token = await getToken()
      const data = await send('objects/accounts-receivable/customer', { token, body: buildCustomerPayload(app) })
      const result = data['ia::result'] || {}
      if (result.id) return { key: result.key, id: result.id }
      if (!result.key) throw fail('Sage Intacct did not say which customer was created. Check Intacct before retrying.', { safeToRetry: false })
      const rows = await query('accounts-receivable/customer', ['key', 'id'], [{ $eq: { key: String(result.key) } }])
      if (!rows[0]?.id) throw fail('Sage Intacct created a customer but its id could not be read. Check Intacct before retrying.', { safeToRetry: false })
      return { key: result.key, id: rows[0].id }
    },
  }
}

/**
 * Makes sure the application has a Sage customer.
 *  - already linked           -> { outcome: 'linked' }
 *  - same name exists in Sage -> { outcome: 'exists', existing } (nothing is created unless linkExisting)
 *  - otherwise                -> creates it, { outcome: 'created' }
 * @returns {Promise<{ outcome: 'linked'|'exists'|'created'|'adopted', customerId: string, customerKey?: string, existing?: object[] }>}
 */
async function ensureSageCustomer(app, { client = createSageCustomerClient(), linkExisting = false } = {}) {
  if (app.sageCustomerId) return { outcome: 'linked', customerId: app.sageCustomerId, customerKey: app.sageCustomerKey }
  if (!app.companyName) throw fail('The application has no company name, so a Sage customer cannot be created.', { status: 400, safeToRetry: true })

  const existing = await client.findByName(app.companyName)
  if (existing.length > 0) {
    if (!linkExisting) return { outcome: 'exists', customerId: existing[0].id, existing }
    if (existing.length > 1) {
      throw fail('More than one Sage customer has this name. Pick the right one in Sage first.', { status: 409, safeToRetry: true })
    }
    return { outcome: 'adopted', customerId: existing[0].id, customerKey: existing[0].key }
  }

  const created = await client.create(app)
  return { outcome: 'created', customerId: created.id, customerKey: created.key }
}

module.exports = {
  CUSTOMER_TYPE,
  FN_INVOICE_TEMPLATE,
  PAYMENT_TERM,
  buildCustomerPayload,
  createSageCustomerClient,
  ensureSageCustomer,
  splitName,
}
