// A vendor's consolidated invoice can be spread over several Bookworks records, and
// its adjustment exists only in the general ledger. This module gathers both.
const bookworks = require('./bookworks.service')

// Ledger dates can differ from the invoice date by a few days.
const WINDOW_DAYS = 7
const PURCHASE_SOURCE = 2
const AP_ACCOUNT = '21000'
const HST_ACCOUNT = '22000'
const PAGE = 500
const MAX_PAGES = 20
const error = (message, status = 400) => Object.assign(new Error(message), { status })
const same = (a, b) => String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase()
const day = value => Date.parse(`${String(value || '').slice(0, 10)}T00:00:00Z`)
const shift = (value, days) => `${new Date(day(value) + days * 86400000).toISOString().slice(0, 10)}T00:00:00`
const near = (a, b) => Math.abs(day(a) - day(b)) <= WINDOW_DAYS * 86400000

async function readAll(client, path, criteria) {
  const rows = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = await client.read(path, { ...criteria, limit: PAGE, offset: page * PAGE })
    rows.push(...batch)
    if (batch.length < PAGE) return rows
  }
  throw error('Bookworks returned too many rows to reconcile this invoice.', 502)
}

// The selected record plus every other posted record of the same vendor invoice,
// ordered by record ID so the result does not depend on which one was selected.
async function loadRecords(id, client) {
  client = bookworks.resolveClient(client)
  const selected = await bookworks.loadInvoice(id, client)
  if (selected.posted !== true || !selected.vendorCode || !Number.isFinite(day(selected.invoiceDate))) {
    return { selected, records: [selected] }
  }
  const rows = await readAll(client, '/api/v1/vendor/invoices', { invoiceNumbers: [selected.invoiceNumber] })
  const others = rows.map(bookworks.normalizeInvoice).filter(row => row.id !== selected.id && row.posted === true &&
    same(row.vendorCode, selected.vendorCode) && same(row.invoiceNumber, selected.invoiceNumber) && near(row.invoiceDate, selected.invoiceDate))
  return { selected, records: [selected, ...others].sort((a, b) => a.id - b.id) }
}

async function loadLedger(invoice, client) {
  client = bookworks.resolveClient(client)
  if (!Number.isFinite(day(invoice.invoiceDate))) throw error('The Bookworks invoice or due date is invalid.')
  const [rows, accounts] = await Promise.all([
    readAll(client, '/api/v1/generalledger/entries', {
      fromDate: shift(invoice.invoiceDate, -WINDOW_DAYS), throughDate: shift(invoice.invoiceDate, WINDOW_DAYS), sourceTypes: [PURCHASE_SOURCE],
    }),
    readAll(client, '/api/v1/generalledger/accounts', {}),
  ])
  const codes = new Map(accounts.map(account => [account?.accountID, String(account?.code || '').trim()]))
  return rows
    .filter(row => row && row.sourceType === PURCHASE_SOURCE && same(row.sourceReference, invoice.invoiceNumber) && same(row.subledgerAccountCode, invoice.vendorCode))
    .map(row => ({
      id: row.id, sourceId: row.sourceID, account: codes.get(row.accountID) || null,
      description: typeof row.description === 'string' ? row.description : '',
      isDebit: row.isDebit, amount: row.amount,
    }))
    .sort((a, b) => a.id - b.id)
}

// Returns the adjustment in cents, only when the ledger entry accounts for exactly
// the invoice records plus the lines described as an adjustment.
function reconcile(ledger, recordsTotalCents, cents) {
  if (!ledger.length) throw error('Bookworks has no ledger entry for this invoice, so adjustments cannot be checked. Enter this bill manually.')
  if (new Set(ledger.map(line => line.sourceId)).size !== 1) throw error('Bookworks has more than one ledger entry for this invoice number. Review it manually.')
  let payable = 0, debits = 0, costCents = 0, hstCents = 0
  for (const line of ledger) {
    if (typeof line.isDebit !== 'boolean' || !line.account) throw error('Bookworks returned an unexpected ledger line.', 502)
    const signed = line.isDebit ? cents(line.amount) : -cents(line.amount)
    if (line.account === AP_ACCOUNT) { payable -= signed; continue }
    debits += signed
    if (!/adjustment/i.test(line.description)) continue
    if (line.account === HST_ACCOUNT) hstCents += signed
    else costCents += signed
  }
  if (payable !== debits || payable !== recordsTotalCents + costCents + hstCents) {
    throw error('The Bookworks ledger does not match the invoice records plus adjustments. Review the invoice manually.')
  }
  return { costCents, hstCents }
}

module.exports = { loadRecords, loadLedger, reconcile }
