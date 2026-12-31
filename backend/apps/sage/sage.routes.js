const express = require('express')
const router = express.Router()

// Each route is open to the permissions of the pages that call it.
const INVOICING_VIEW = ['fuel.fuelInvoicing', 'read']
const INVOICING_SUBMIT = ['fuel.fuelInvoicing', 'create']
const CASH = ['hub.cashManagement', 'read']
const INTACCT = ['hub.intacct', 'read']
const PAYABLES = ['hub.payables', 'read']
const allow = (...rules) => [authenticate, requireAnyPermission(...rules)]
const { authenticate, requireAnyPermission } = require('../../middleware/auth')

const SAGE_BASE = 'https://api.intacct.com/ia/api/v1/' // Sage Intacct REST API v1
const LOCATION_ID = 'A210'

/**
 * POST /sage/connect
 * Obtains an access token using the client_credentials grant.
 * No browser redirect or callback — returns { access_token } directly.
 */
router.post('/connect', allow(INVOICING_VIEW, CASH, INTACCT, PAYABLES), async (req, res) => {
  try {
    const clientId = process.env.SAGE_CLIENT_ID
    const clientSecret = process.env.SAGE_CLIENT_SECRET

    if (!clientId || !clientSecret) {
      return res.status(500).json({ message: 'Sage OAuth2 is not configured on the server.' })
    }

    const tokenUrl = SAGE_BASE + 'oauth2/token'

    const body = new URLSearchParams()
    body.append('grant_type', 'client_credentials')
    body.append('client_id', clientId)
    body.append('client_secret', clientSecret)
    body.append('username', 'skimWS@GPMC Management Services')

    const fetchHeaders = { 'Content-Type': 'application/x-www-form-urlencoded' }

    const response = await fetch(tokenUrl, {
      method: 'POST',
      headers: fetchHeaders,
      body,
    })

    if (!response.ok) {
      const text = await response.text()
      console.error('[sage/connect] Sage token request failed:', response.status, text)
      return res.status(502).json({
        message: 'Failed to obtain Sage access token.',
        detail: text,
      })
    }

    const data = await response.json()
    const accessToken = data.access_token

    if (!accessToken) {
      console.error('[sage/connect] No access_token in response:', data)
      return res.status(502).json({ message: 'No access token returned by Sage.' })
    }

    return res.json({ access_token: accessToken })
  } catch (err) {
    console.error('[sage/connect] error:', err)
    return res.status(500).json({ message: 'Sage connection failed.' })
  }
})

/**
 * POST /sage/attachment
 * Proxies a create-attachment request to the Sage Intacct API.
 * Expects the Sage access token in the X-Sage-Token request header.
 */
router.post('/attachment', allow(INVOICING_SUBMIT, PAYABLES), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token'] || req.body.sageToken
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing Sage token.' })
    }

    const { sageToken: _t, ...forwardBody } = req.body
    const url = SAGE_BASE + 'objects/company-config/attachment'
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sageToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(forwardBody),
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      console.error('[sage/attachment] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(
        data ?? { message: `Sage returned ${response.status}` }
      )
    }

    return res.status(response.status).json(data)
  } catch (err) {
    console.error('[sage/attachment] error:', err)
    return res.status(500).json({ message: 'Sage attachment request failed.' })
  }
})

/**
 * POST /sage/bill
 * Proxies a create-bill request to the Sage Intacct AP API.
 * Expects the Sage access token in the X-Sage-Token request header.
 * Optionally reads X-Sage-Entity for the entity ID; falls back to LOCATION_ID.
 */
router.post('/bill', allow(INVOICING_SUBMIT, INTACCT, PAYABLES), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token'] || req.body.sageToken
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing Sage token.' })
    }

    const entityId = req.headers['x-sage-entity'] || LOCATION_ID
    const { sageToken: _t, ...forwardBody } = req.body
    const url = SAGE_BASE + 'objects/accounts-payable/bill'
    console.log('[sage/bill] payload:', JSON.stringify(forwardBody, null, 2))
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sageToken}`,
        'Content-Type': 'application/json',
        'X-IA-API-Param-Entity': entityId,
      },
      body: JSON.stringify(forwardBody),
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      console.error('[sage/bill] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(
        data ?? { message: `Sage returned ${response.status}` }
      )
    }

    return res.status(response.status).json(data)
  } catch (err) {
    console.error('[sage/bill] error:', err)
    return res.status(500).json({ message: 'Sage bill request failed.' })
  }
})

/**
 * GET /sage/invoice-lookup?bookworksNumber=...&reference=...
 * Finds an AR invoice already made from a BookWorks invoice, so that the same
 * PDF is not billed twice. The reference is the bare number (new process) or
 * starts with "BW#<number>"; older ones are recognised by their BOL reference.
 * Returns { invoice: { key, invoiceNumber, state } } or { invoice: null }.
 * Expects the Sage access token in the X-Sage-Token request header.
 * Optionally reads X-Sage-Entity for the entity ID; falls back to LOCATION_ID.
 */
router.get('/invoice-lookup', allow(INVOICING_SUBMIT), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token']
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing X-Sage-Token header.' })
    }
    const text = (v) => (typeof v === 'string' ? v.trim() : '')
    const bookworksNumber = text(req.query.bookworksNumber)
    const reference = text(req.query.reference)
    if (!reference || (bookworksNumber && !/^[A-Za-z0-9-]+$/.test(bookworksNumber))) {
      return res.status(400).json({ message: 'A reference and a valid BookWorks number are required.' })
    }

    const filters = [{ $eq: { referenceNumber: reference } }]
    // Exact, or followed by a space, so BW#549 does not match BW#5490.
    if (bookworksNumber) {
      filters.push({ $eq: { referenceNumber: bookworksNumber } })
      filters.push({ $eq: { referenceNumber: `BW#${bookworksNumber}` } })
      filters.push({ $contains: { referenceNumber: `BW#${bookworksNumber} ` } })
    }

    const response = await fetch(`${SAGE_BASE}services/core/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sageToken}`,
        'Content-Type': 'application/json',
        'X-IA-API-Param-Entity': req.headers['x-sage-entity'] || LOCATION_ID,
      },
      body: JSON.stringify({
        object: 'accounts-receivable/invoice',
        fields: ['key', 'invoiceNumber', 'state'],
        filters,
        // Intacct rejects an expression for a single filter.
        ...(filters.length > 1 ? { filterExpression: filters.map((_, i) => i + 1).join(' or ') } : {}),
        size: 1,
      }),
    })
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      console.error('[sage/invoice-lookup] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(data ?? { message: `Sage returned ${response.status}` })
    }
    const found = data?.['ia::result']?.[0]
    return res.json({
      invoice: found ? { key: String(found.key), invoiceNumber: found.invoiceNumber ?? '', state: found.state ?? '' } : null,
    })
  } catch (err) {
    console.error('[sage/invoice-lookup] error:', err)
    return res.status(500).json({ message: 'Sage invoice lookup failed.' })
  }
})

/**
 * GET /sage/period-invoice-lookup?customerId=...&from=...&to=...&referenceContains=...
 * Finds an AR Entries invoice already made for this customer in this week, so
 * that the same sales are not billed twice. Matching on the invoice date also
 * catches one made earlier in the week for only part of it.
 * Returns { invoice: { key, invoiceNumber, state } } or { invoice: null }.
 * Expects the Sage access token in the X-Sage-Token request header.
 * Optionally reads X-Sage-Entity for the entity ID; falls back to LOCATION_ID.
 */
router.get('/period-invoice-lookup', allow(INTACCT), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token']
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing X-Sage-Token header.' })
    }
    const text = (v) => (typeof v === 'string' ? v.trim() : '')
    const customerId = text(req.query.customerId)
    const from = text(req.query.from)
    const to = text(req.query.to)
    const referenceContains = text(req.query.referenceContains)
    const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v)
    if (!/^[A-Za-z0-9_-]+$/.test(customerId) || !isDate(from) || !isDate(to) || !referenceContains) {
      return res.status(400).json({ message: 'customerId, from, to and referenceContains are required.' })
    }

    const response = await fetch(`${SAGE_BASE}services/core/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sageToken}`,
        'Content-Type': 'application/json',
        'X-IA-API-Param-Entity': req.headers['x-sage-entity'] || LOCATION_ID,
      },
      body: JSON.stringify({
        object: 'accounts-receivable/invoice',
        fields: ['key', 'invoiceNumber', 'state'],
        filters: [
          { $eq: { 'customer.id': customerId } },
          { $gte: { invoiceDate: from } },
          { $lte: { invoiceDate: to } },
          { $contains: { referenceNumber: referenceContains } },
        ],
        filterExpression: '1 and 2 and 3 and 4',
        size: 1,
      }),
    })
    const data = await response.json().catch(() => null)
    if (!response.ok) {
      console.error('[sage/period-invoice-lookup] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(data ?? { message: `Sage returned ${response.status}` })
    }
    const found = data?.['ia::result']?.[0]
    return res.json({
      invoice: found ? { key: String(found.key), invoiceNumber: found.invoiceNumber ?? '', state: found.state ?? '' } : null,
    })
  } catch (err) {
    console.error('[sage/period-invoice-lookup] error:', err)
    return res.status(500).json({ message: 'Sage invoice lookup failed.' })
  }
})

/**
 * GET /sage/bill-lookup?billNumber=...&billNumber=...&vendorId=...&glAccount=...&txnAmount=...
 * Finds an existing AP bill for a supplier whose invoice number is one of the
 * given numbers AND that has a line on glAccount for exactly txnAmount, so a
 * payable that was already sent to Intacct is recognised instead of duplicated.
 * Returns { bill: { key, billNumber } } or { bill: null }.
 * Expects the Sage access token in the X-Sage-Token request header.
 * Optionally reads X-Sage-Entity for the entity ID; falls back to LOCATION_ID.
 */
router.get('/bill-lookup', allow(PAYABLES), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token']
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing X-Sage-Token header.' })
    }

    const asList = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).filter((x) => typeof x === 'string' && x)
    const billNumbers = asList(req.query.billNumber)
    const vendorId = typeof req.query.vendorId === 'string' ? req.query.vendorId : ''
    const glAccount = typeof req.query.glAccount === 'string' ? req.query.glAccount : ''
    const txnAmount = Number(req.query.txnAmount)
    if (!billNumbers.length || !vendorId || !glAccount || !Number.isFinite(txnAmount)) {
      return res.status(400).json({ message: 'billNumber, vendorId, glAccount and txnAmount are required.' })
    }

    const entityId = req.headers['x-sage-entity'] || LOCATION_ID
    const query = async (object, fields, filters, filterExpression) => {
      const response = await fetch(`${SAGE_BASE}services/core/query`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sageToken}`,
          'Content-Type': 'application/json',
          'X-IA-API-Param-Entity': entityId,
        },
        body: JSON.stringify({ object, fields, filters, filterExpression, size: 100 }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) {
        const err = new Error(`Sage returned ${response.status}`)
        err.status = response.status
        err.body = data
        throw err
      }
      return data?.['ia::result'] ?? []
    }

    for (const billNumber of billNumbers) {
      const bills = await query(
        'accounts-payable/bill',
        ['key', 'billNumber'],
        [{ $eq: { billNumber } }, { $eq: { 'vendor.id': vendorId } }],
        '1 and 2'
      )
      for (const bill of bills) {
        const lines = await query(
          'accounts-payable/bill-line',
          ['key', 'txnAmount'],
          [{ $eq: { 'bill.key': String(bill.key) } }, { $eq: { 'glAccount.id': glAccount } }],
          '1 and 2'
        )
        if (lines.some((l) => Math.round(Number(l.txnAmount) * 100) === Math.round(txnAmount * 100))) {
          return res.json({ bill: { key: String(bill.key), billNumber: bill.billNumber } })
        }
      }
    }

    return res.json({ bill: null })
  } catch (err) {
    if (err.status) {
      console.error('[sage/bill-lookup] Sage error:', err.status, JSON.stringify(err.body, null, 2))
      return res.status(err.status).json(err.body ?? { message: err.message })
    }
    console.error('[sage/bill-lookup] error:', err)
    return res.status(500).json({ message: 'Sage bill lookup failed.' })
  }
})

/**
 * POST /sage/invoice
 * Proxies a create-invoice request to the Sage Intacct AR API.
 * Expects the Sage access token in the X-Sage-Token request header.
 * Optionally reads X-Sage-Entity for the entity ID; falls back to LOCATION_ID.
 */
router.post('/invoice', allow(INVOICING_SUBMIT, INTACCT), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token'] || req.body.sageToken
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing Sage token.' })
    }

    const entityId = req.headers['x-sage-entity'] || LOCATION_ID
    const { sageToken: _t, ...forwardBody } = req.body
    const url = SAGE_BASE + 'objects/accounts-receivable/invoice'
    console.log('[sage/invoice] payload:', JSON.stringify(forwardBody, null, 2))
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sageToken}`,
        'Content-Type': 'application/json',
        'X-IA-API-Param-Entity': entityId,
      },
      body: JSON.stringify(forwardBody),
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      console.error('[sage/invoice] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(
        data ?? { message: `Sage returned ${response.status}` }
      )
    }

    return res.status(response.status).json(data)
  } catch (err) {
    console.error('[sage/invoice] error:', err)
    return res.status(500).json({ message: 'Sage invoice request failed.' })
  }
})

/**
 * POST /sage/journal-entry
 * Proxies a create-journal-entry request to the Sage Intacct general-ledger API.
 * Expects the Sage access token in the X-Sage-Token request header.
 * Optionally reads X-Sage-Entity for the entity ID; falls back to LOCATION_ID.
 */
router.post('/journal-entry', allow(INTACCT), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token']
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing X-Sage-Token header.' })
    }

    const entityId = req.headers['x-sage-entity'] || LOCATION_ID
    const url = SAGE_BASE + 'objects/general-ledger/journal-entry'
    console.log('[sage/journal-entry] payload:', JSON.stringify(req.body, null, 2))
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sageToken}`,
        'Content-Type': 'application/json',
        'X-IA-API-Param-Entity': entityId,
      },
      body: JSON.stringify(req.body),
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      console.error('[sage/journal-entry] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(
        data ?? { message: `Sage returned ${response.status}` }
      )
    }

    return res.status(response.status).json(data)
  } catch (err) {
    console.error('[sage/journal-entry] error:', err)
    return res.status(500).json({ message: 'Sage journal entry request failed.' })
  }
})

/**
 * GET /sage/ap-vendors
 * Returns every active, open-item AP vendor as [{ id, name }], paging through
 * the Sage core query service server-side so the browser gets one flat list.
 * Expects the Sage access token in the X-Sage-Token request header.
 * Optionally reads X-Sage-Entity for the entity ID; falls back to LOCATION_ID.
 */
router.get('/ap-vendors', allow(PAYABLES), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token']
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing X-Sage-Token header.' })
    }

    const entityId = req.headers['x-sage-entity'] || LOCATION_ID
    const PAGE_SIZE = 500
    const MAX_PAGES = 20 // safety stop: 10,000 vendors
    const vendors = []
    let start = 1

    for (let page = 0; start && page < MAX_PAGES; page++) {
      const response = await fetch(`${SAGE_BASE}services/core/query`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sageToken}`,
          'Content-Type': 'application/json',
          'X-IA-API-Param-Entity': entityId,
        },
        body: JSON.stringify({
          object: 'accounts-payable/vendor',
          fields: ['id', 'name'],
          filters: [{ $eq: { status: 'active' } }, { $eq: { billingType: 'openItem' } }],
          filterExpression: '1 and 2',
          filterParameters: { caseSensitiveComparison: true, includePrivate: true },
          orderBy: [{ id: 'asc' }],
          start,
          size: PAGE_SIZE,
        }),
      })

      const data = await response.json().catch(() => null)
      if (!response.ok) {
        console.error('[sage/ap-vendors] Sage error:', response.status, JSON.stringify(data, null, 2))
        return res.status(response.status).json(data ?? { message: `Sage returned ${response.status}` })
      }

      for (const v of data['ia::result'] ?? []) vendors.push({ id: v.id, name: v.name })
      start = data['ia::meta']?.next ?? null
    }

    return res.json({ vendors })
  } catch (err) {
    console.error('[sage/ap-vendors] error:', err)
    return res.status(500).json({ message: 'Sage vendors request failed.' })
  }
})

/**
 * GET /sage/entity/:key
 * Proxies a get-entity request to the Sage Intacct company-config API.
 * Expects the Sage access token in the X-Sage-Token request header.
 */
router.get('/entity/:key', allow(CASH, INTACCT, PAYABLES), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token']
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing X-Sage-Token header.' })
    }

    const { key } = req.params
    const url = `${SAGE_BASE}objects/company-config/entity/${key}`
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${sageToken}`,
      },
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      console.error('[sage/entity] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(
        data ?? { message: `Sage returned ${response.status}` }
      )
    }

    return res.status(response.status).json(data)
  } catch (err) {
    console.error('[sage/entity] error:', err)
    return res.status(500).json({ message: 'Sage entity request failed.' })
  }
})

/**
 * GET /sage/department/:key
 * Proxies a get-department request to the Sage Intacct company-config API.
 * Expects the Sage access token in the X-Sage-Token request header.
 */
router.get('/department/:key', allow(CASH, INTACCT, PAYABLES), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token']
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing X-Sage-Token header.' })
    }

    const { key } = req.params
    const url = `${SAGE_BASE}objects/company-config/department/${key}`
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${sageToken}`,
      },
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      console.error('[sage/department] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(
        data ?? { message: `Sage returned ${response.status}` }
      )
    }

    return res.status(response.status).json(data)
  } catch (err) {
    console.error('[sage/department] error:', err)
    return res.status(500).json({ message: 'Sage department request failed.' })
  }
})

/**
 * GET /sage/other-receipt/:key
 * Fetches a single other-receipt by key from the Sage Intacct cash-management API.
 */
router.get('/other-receipt/:key', allow(CASH), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token']
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing X-Sage-Token header.' })
    }

    const entityId = req.headers['x-sage-entity'] || LOCATION_ID
    const url = `${SAGE_BASE}objects/cash-management/other-receipt/${req.params.key}`
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${sageToken}`,
        'X-IA-API-Param-Entity': entityId,
      },
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      console.error('[sage/other-receipt/:key] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(
        data ?? { message: `Sage returned ${response.status}` }
      )
    }

    return res.status(response.status).json(data)
  } catch (err) {
    console.error('[sage/other-receipt/:key] error:', err)
    return res.status(500).json({ message: 'Sage other-receipt request failed.' })
  }
})

/**
 * GET /sage/other-receipts
 * Lists other-receipts from the Sage Intacct cash-management API for an entity.
 * Passes through any query parameters (fields, start, size, etc.).
 */
router.get('/other-receipts', allow(CASH), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token']
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing X-Sage-Token header.' })
    }

    const entityId = req.headers['x-sage-entity'] || LOCATION_ID
    const qs = new URLSearchParams(req.query).toString()
    const url = `${SAGE_BASE}objects/cash-management/other-receipt${qs ? `?${qs}` : ''}`

    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${sageToken}`,
        'X-IA-API-Param-Entity': entityId,
      },
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      console.error('[sage/other-receipts] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(
        data ?? { message: `Sage returned ${response.status}` }
      )
    }

    return res.status(response.status).json(data)
  } catch (err) {
    console.error('[sage/other-receipts] error:', err)
    return res.status(500).json({ message: 'Sage other-receipts request failed.' })
  }
})

/**
 * GET /sage/deposit-lines
 * Lists cash-management/deposit-detail records not yet swept into a deposit,
 * as candidates for a new bank deposit. This is the single object Sage's own
 * "Create Deposit" screen is backed by — it unifies both Other Receipts
 * (payee populated, customer null) and AR Payments (customer populated,
 * payee null) into one pool, each with a `deposit` reference populated once
 * it's been included in a Deposit.
 *
 * Filtering by audit.createdDateTime fails the whole query with a generic
 * "operationFailed" error on this object specifically (unlike other objects
 * where the same filter works fine) — likely more malformed underlying data,
 * same as the DEPOSITSTATE enum issue. So only deposit.key === null is sent
 * to Sage; startDate/endDate (YYYY-MM-DD) are applied locally afterward.
 */
router.get('/deposit-lines', allow(CASH), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token']
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing X-Sage-Token header.' })
    }

    const entityId = req.headers['x-sage-entity'] || LOCATION_ID
    const { startDate, endDate } = req.query

    const response = await fetch(`${SAGE_BASE}services/core/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sageToken}`,
        'Content-Type': 'application/json',
        'X-IA-API-Param-Entity': entityId,
      },
      body: JSON.stringify({
        object: 'cash-management/deposit-detail',
        fields: ['key', 'id', 'summary', 'payee', 'customer.name', 'totalEntered', 'paymentMethod', 'documentNumber', 'audit.createdDateTime'],
        filters: [{ '$eq': { 'deposit.key': null } }],
        filterParameters: { caseSensitiveComparison: true, includePrivate: true },
        orderBy: [{ 'audit.createdDateTime': 'asc' }],
      }),
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      console.error('[sage/deposit-lines] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(
        data ?? { message: `Sage returned ${response.status}` }
      )
    }

    const startBound = `${startDate}T00:00:00Z`
    const endBound = `${endDate}T23:59:59Z`
    const normalized = (data?.['ia::result'] ?? [])
      .filter((r) => {
        const d = r['audit.createdDateTime']
        return d && d >= startBound && d <= endBound
      })
      .map((r) => ({
        key: r.key,
        id: r.id,
        source: r.payee != null ? 'other-receipt' : 'ar-payment',
        payer: r.payee ?? r['customer.name'],
        description: r.summary,
        amount: r.totalEntered,
        date: r['audit.createdDateTime'],
      }))

    console.log('[sage/deposit-lines] sample result:', JSON.stringify(normalized[0], null, 2))
    return res.json({ 'ia::result': normalized })
  } catch (err) {
    console.error('[sage/deposit-lines] error:', err)
    return res.status(500).json({ message: 'Sage deposit-lines request failed.' })
  }
})

/**
 * POST /sage/deposit
 * Proxies a create-deposit request to the Sage Intacct cash-management API.
 * Expects the Sage access token in the X-Sage-Token request header.
 * Optionally reads X-Sage-Entity for the entity ID; falls back to LOCATION_ID.
 */
router.post('/deposit', allow(CASH), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token']
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing X-Sage-Token header.' })
    }

    const entityId = req.headers['x-sage-entity'] || LOCATION_ID
    const url = SAGE_BASE + 'objects/cash-management/deposit'
    console.log('[sage/deposit] payload:', JSON.stringify(req.body, null, 2))
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sageToken}`,
        'Content-Type': 'application/json',
        'X-IA-API-Param-Entity': entityId,
      },
      body: JSON.stringify(req.body),
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      console.error('[sage/deposit] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(
        data ?? { message: `Sage returned ${response.status}` }
      )
    }

    return res.status(response.status).json(data)
  } catch (err) {
    console.error('[sage/deposit] error:', err)
    return res.status(500).json({ message: 'Sage deposit request failed.' })
  }
})

/**
 * POST /sage/other-receipt
 * Proxies a create-other-receipt request to the Sage Intacct cash-management API.
 * Expects the Sage access token in the X-Sage-Token request header.
 * Optionally reads X-Sage-Entity for the entity ID; falls back to LOCATION_ID.
 */
router.post('/other-receipt', allow(CASH), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token']
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing X-Sage-Token header.' })
    }

    const entityId = req.headers['x-sage-entity'] || LOCATION_ID
    const url = SAGE_BASE + 'objects/cash-management/other-receipt'
    console.log('[sage/other-receipt] payload:', JSON.stringify(req.body, null, 2))
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sageToken}`,
        'Content-Type': 'application/json',
        'X-IA-API-Param-Entity': entityId,
      },
      body: JSON.stringify(req.body),
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      console.error('[sage/other-receipt] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(
        data ?? { message: `Sage returned ${response.status}` }
      )
    }

    return res.status(response.status).json(data)
  } catch (err) {
    console.error('[sage/other-receipt] error:', err)
    return res.status(500).json({ message: 'Sage other-receipt request failed.' })
  }
})

/**
 * GET /sage/customers
 * Searches accounts-receivable/customer records via Sage's core query API.
 * Optional `q` query param filters by name ($contains, case-insensitive);
 * omitted/empty returns all customers for the entity.
 * Expects the Sage access token in the X-Sage-Token request header.
 * Optionally reads X-Sage-Entity for the entity ID; falls back to LOCATION_ID.
 */
router.get('/customers', allow(INTACCT), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token']
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing X-Sage-Token header.' })
    }

    const entityId = req.headers['x-sage-entity'] || LOCATION_ID
    const q = typeof req.query.q === 'string' ? req.query.q : ''

    const response = await fetch(`${SAGE_BASE}services/core/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sageToken}`,
        'Content-Type': 'application/json',
        'X-IA-API-Param-Entity': entityId,
      },
      body: JSON.stringify({
        object: 'accounts-receivable/customer',
        // nsp::FN marks First Nations customers, who are sales tax exempt.
        fields: ['id', 'name', 'nsp::FN', 'printTemplates.arInvoice.id'],
        filters: [{ '$contains': { name: q } }],
        filterParameters: { caseSensitiveComparison: false },
        // Intacct returns 100 rows unless asked; matching sales needs every customer.
        size: 1000,
        orderBy: [{ id: 'asc' }],
      }),
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      console.error('[sage/customers] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(
        data ?? { message: `Sage returned ${response.status}` }
      )
    }

    return res.status(response.status).json(data)
  } catch (err) {
    console.error('[sage/customers] error:', err)
    return res.status(500).json({ message: 'Sage customers request failed.' })
  }
})

/**
 * GET /sage/vendors
 * Searches accounts-payable/vendor records via Sage's core query API.
 * Optional `q` query param filters by name ($contains, case-insensitive);
 * omitted/empty returns all vendors for the entity.
 * Expects the Sage access token in the X-Sage-Token request header.
 * Optionally reads X-Sage-Entity for the entity ID; falls back to LOCATION_ID.
 */
router.get('/vendors', allow(INTACCT), async (req, res) => {
  try {
    const sageToken = req.headers['x-sage-token']
    if (!sageToken) {
      return res.status(400).json({ message: 'Missing X-Sage-Token header.' })
    }

    const entityId = req.headers['x-sage-entity'] || LOCATION_ID
    const q = typeof req.query.q === 'string' ? req.query.q : ''

    const response = await fetch(`${SAGE_BASE}services/core/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sageToken}`,
        'Content-Type': 'application/json',
        'X-IA-API-Param-Entity': entityId,
      },
      body: JSON.stringify({
        object: 'accounts-payable/vendor',
        fields: ['id', 'name'],
        filters: [{ '$contains': { name: q } }],
        filterParameters: { caseSensitiveComparison: false },
        orderBy: [{ id: 'asc' }],
      }),
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      console.error('[sage/vendors] Sage error:', response.status, JSON.stringify(data, null, 2))
      return res.status(response.status).json(
        data ?? { message: `Sage returned ${response.status}` }
      )
    }

    return res.status(response.status).json(data)
  } catch (err) {
    console.error('[sage/vendors] error:', err)
    return res.status(500).json({ message: 'Sage vendors request failed.' })
  }
})

module.exports = router
