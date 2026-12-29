// Synthetic Bookworks AP responses based on its published OpenAPI contract.
// This fixture has no production credentials or real invoice/customer data.
const http = require('node:http')
const crypto = require('node:crypto')
const PUBLIC_KEY = 'fixture-public-key'
const PRIVATE_KEY = 'fixture-private-key-32-bytes-0000'
const invoice = (id = 101, vendorCode = 'EXAMPLE') => ({
  id, vendorCode, invoiceNumber: 'TEST-100', invoiceDate: '2026-10-20T00:00:00',
  dueDate: '2026-10-28T00:00:00', discountDate: null, description: 'Supplier Invoice',
  totalAmount: 123.45, posted: true,
  distributions: [{ glAccountCode: '12000', costCenterCode: 'EXAMPLE', debitOrCredit: 'Debit', description: 'Inventory', amount: 123.45 }],
})

const ACCOUNTS = [
  { accountID: 909, code: '21000', description: 'Accounts Payable' },
  { accountID: 911, code: '22000', description: 'GST/HST Payable' },
  { accountID: 915, code: '29999', description: 'Purchases Clearing' },
]

// One consolidated purchase entry per vendor invoice: each distribution, any
// adjustments, and the payable offset. Adjustments are [amount, account code].
function ledgerFor(invoices, adjustments = []) {
  const groups = new Map()
  for (const row of invoices) {
    const key = [row.vendorCode, row.invoiceNumber].join('|')
    groups.set(key, [...(groups.get(key) || []), row])
  }
  const entries = []
  let sourceID = 7000, id = 1
  for (const rows of groups.values()) {
    sourceID++
    const add = (code, description, signed) => entries.push({
      id: id++, accountID: ACCOUNTS.find(account => account.code === code).accountID, date: rows[0].invoiceDate,
      subledgerAccountCode: rows[0].vendorCode, sourceType: 2, sourceID, sourceReference: rows[0].invoiceNumber,
      description, isDebit: signed >= 0, amount: Math.abs(signed),
    })
    for (const line of rows.flatMap(row => row.distributions)) {
      add(line.glAccountCode === '22000' ? '22000' : '29999', line.description || 'Purchases Clearing', /^c/i.test(line.debitOrCredit) ? -line.amount : line.amount)
    }
    for (const [amount, code = '29999'] of adjustments) add(code, 'Adjustment', amount)
    const total = entries.filter(entry => entry.sourceID === sourceID).reduce((sum, entry) => sum + (entry.isDebit ? entry.amount : -entry.amount), 0)
    add('21000', 'Consolidated Invoice', -Math.round(total * 100) / 100)
  }
  return entries
}

function createHandler(state = {}) {
  return (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname
    const send = (code, value) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)) }
    if (req.method !== 'GET' || !['/api/v1/vendor/invoices', '/api/v1/vendors', '/api/v1/generalledger/entries', '/api/v1/generalledger/accounts'].includes(pathname)) return send(501, {})
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      let criteria
      try { criteria = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return send(400, {}) }
      state.requests?.push({ method: req.method, pathname, criteria })
      try {
        const key = Buffer.alloc(32)
        Buffer.from(PRIVATE_KEY).copy(key, 0, 0, 32)
        const decipher = crypto.createDecipheriv('aes-256-cbc', key, key.subarray(0, 16))
        const plaintext = Buffer.concat([decipher.update(Buffer.from(req.headers.apikey || '', 'base64')), decipher.final()]).toString('utf8')
        if (!plaintext.startsWith(PUBLIC_KEY) || !/^\d{14}$/.test(plaintext.slice(PUBLIC_KEY.length))) return send(401, {})
      } catch { return send(401, {}) }
      if (state.mode === 'unauthorized') return send(401, { message: 'Private upstream diagnostic must not escape' })
      if (state.mode === 'server') return send(500, { message: 'Private upstream diagnostic must not escape' })
      if (state.mode === 'rate-limit') return send(429, {})
      if (state.mode === 'slow') return setTimeout(() => send(200, []), 150)
      if (state.mode === 'malformed') return send(200, { invalid: true })
      if (pathname === '/api/v1/vendors') {
        if (state.mode === 'missing-vendor') return send(503, {})
        return send(200, (criteria.codes || []).map(code => ({ code, name: `${code} Company Ltd` })))
      }
      const page = rows => { const part = rows.slice(criteria.offset, criteria.offset + criteria.limit); return send(200, part.length ? part : null) }
      if (pathname === '/api/v1/generalledger/accounts') return page(ACCOUNTS)
      if (pathname === '/api/v1/generalledger/entries') return page(state.ledger || ledgerFor(state.invoices || [invoice(), invoice(102, 'OTHER')]))
      if (state.invoices && criteria.invoiceNumbers) return page(state.invoices.filter(row => criteria.invoiceNumbers.includes(row.invoiceNumber)))
      if (criteria.vendorInvoiceIDs) {
        const rows = (state.invoices || [invoice(), invoice(102, 'OTHER')]).filter(row => criteria.vendorInvoiceIDs.includes(row.id))
        return page(rows)
      }
      if (state.mode === 'wrong-match') return send(200, [{ ...invoice(), invoiceNumber: 'OTHER-200' }])
      if (criteria.invoiceNumbers?.[0] === 'PAGED') {
        const rows = Array.from({ length: 26 }, (_, i) => ({ ...invoice(200 + i), invoiceNumber: 'PAGED' }))
        return send(200, rows.slice(criteria.offset, criteria.offset + criteria.limit))
      }
      const rows = criteria.invoiceNumbers?.[0] === 'TEST-100' ? [invoice(), invoice(102, 'OTHER')] : []
      return page(rows)
    })
  }
}

// Vitest imports this handler into its own HTTP server. Postman runs this file.
if (!process.env.VITEST) http.createServer(createHandler()).listen(Number(process.env.PORT || 4502))
module.exports = { createHandler, ledgerFor, PUBLIC_KEY, PRIVATE_KEY }
