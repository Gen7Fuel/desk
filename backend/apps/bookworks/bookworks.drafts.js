const crypto = require('node:crypto')
const { loadRecords, loadLedger, reconcile } = require('./bookworks.ledger')
const { configuredSage, resolveIntacctEntity } = require('./bookworks.sage')
const BOOKWORKS_HST_ACCOUNT = '22000'
const INTACCT_HST_ACCOUNT = '20302'
const FREIGHT_ACCOUNT = '51050'
const error = (message, status = 400) => Object.assign(new Error(message), { status })
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')

function cents(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value * 100 - Math.round(value * 100)) > 0.00001 || !Number.isSafeInteger(Math.round(value * 100))) {
    throw error('The invoice contains an invalid monetary amount.')
  }
  return Math.round(value * 100)
}
function calendarDate(value) {
  const date = typeof value === 'string' ? value.slice(0, 10) : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw error('The Bookworks invoice or due date is invalid.')
  return date
}

// Net HST and total of one record, after checking that its distributions balance.
function recordAmounts(invoice) {
  const totalCents = cents(invoice.totalAmount)
  if (totalCents <= 0) throw error('Only positive AP invoices are supported by this draft flow.')
  if (!invoice.distributions.length) throw error('The invoice has no GL distributions to reconcile.')
  let hstCents = 0, distributionCents = 0
  for (const line of invoice.distributions) {
    const direction = String(line.debitOrCredit || '').toUpperCase()
    if (!['D', 'DEBIT', 'C', 'CREDIT'].includes(direction)) throw error('A Bookworks distribution has an unknown debit/credit direction.')
    const amount = cents(line.amount)
    if (amount < 0) throw error('A Bookworks distribution has a negative amount. Review the invoice manually.')
    const signed = ['C', 'CREDIT'].includes(direction) ? -amount : amount
    distributionCents += signed
    if (String(line.glAccountCode).trim() === BOOKWORKS_HST_ACCOUNT) hstCents += signed
  }
  if (distributionCents !== totalCents) throw error('Bookworks distributions do not balance to the invoice total. Review the invoice before creating a draft.')
  return { totalCents, hstCents, freight: /freight/i.test(invoice.description || '') }
}

// source is one Bookworks record, or every record of one vendor invoice.
function buildPreview(source, vendor, cogsType, target = resolveIntacctEntity(), adjustment = { costCents: 0, hstCents: 0 }) {
  const records = [].concat(source)
  if (records.some(record => record.posted !== true)) throw error('Only posted Bookworks invoices can be sent to Intacct.')
  if (!['fuel', 'freight'].includes(cogsType)) throw error('Select Fuel or Freight.')
  if (!vendor?.id) throw error('Save an Intacct vendor mapping first.')
  const amounts = records.map(recordAmounts)
  const sum = (rows, pick) => rows.reduce((total, row) => total + pick(row), 0)
  // Freight records get their own line only when the invoice also has other charges.
  const mixed = amounts.some(row => row.freight) && amounts.some(row => !row.freight)
  const cost = row => row.totalCents - row.hstCents
  const costCents = sum(amounts.filter(row => !mixed || !row.freight), cost)
  const freightCents = mixed ? sum(amounts.filter(row => row.freight), cost) : 0
  // An adjustment carries no HST of its own but posts to the same Intacct account:
  // a charge gets its own line there, a credit comes off the HST line.
  const adjustmentCents = Math.max(adjustment.costCents, 0)
  const adjustmentCreditCents = Math.max(-adjustment.costCents, 0)
  const hstCents = sum(amounts, row => row.hstCents) + adjustment.hstCents - adjustmentCreditCents
  const totalCents = sum(amounts, row => row.totalCents) + adjustment.costCents + adjustment.hstCents
  if (adjustmentCreditCents && hstCents < 0) throw error('The adjustment credit is larger than the HST. Review the invoice manually.')
  if (hstCents < 0 || costCents < 0 || freightCents < 0 || costCents + freightCents <= 0) throw error('The HST or COGS amount is invalid. Review the invoice manually.')
  const primary = records.find((record, index) => !amounts[index].freight) || records[0]
  const preview = {
    invoiceId: primary.id, recordIds: records.map(record => record.id), invoiceNumber: primary.invoiceNumber, ...target, currency: 'CAD',
    vendor, cogsType, cogsAccount: cogsType === 'fuel' ? '50200' : FREIGHT_ACCOUNT,
    invoiceDate: calendarDate(primary.invoiceDate), postingDate: calendarDate(primary.invoiceDate), dueDate: calendarDate(primary.dueDate),
    costCents, hstCents, hstAccount: INTACCT_HST_ACCOUNT, adjustmentCreditCents, totalCents,
    extraLines: [
      { kind: 'freight', account: FREIGHT_ACCOUNT, cents: freightCents },
      { kind: 'adjustment', account: INTACCT_HST_ACCOUNT, cents: adjustmentCents },
    ].filter(line => line.cents),
  }
  preview.hash = hash({ records, adjustment, preview })
  return preview
}

function buildBill(preview) {
  const lines = []
  if (preview.costCents) lines.push({ account: preview.cogsAccount, cents: preview.costCents, memo: `COGS ${preview.cogsType}` })
  for (const line of preview.extraLines) lines.push({ account: line.account, cents: line.cents, memo: line.kind === 'freight' ? 'Freight' : 'Adjustment' })
  if (preview.hstCents) lines.push({ account: preview.hstAccount, cents: preview.hstCents, memo: `HST from Bookworks GL ${BOOKWORKS_HST_ACCOUNT}${preview.adjustmentCreditCents ? `, less adjustment ${(preview.adjustmentCreditCents / 100).toFixed(2)}` : ''}` })
  return {
    billNumber: preview.invoiceNumber, vendor: { id: preview.vendor.id },
    description: `Bookworks invoice ${preview.invoiceNumber}`, referenceNumber: `Bookworks ${preview.recordIds.map(id => `#${id}`).join(', ')}`,
    createdDate: preview.invoiceDate, postingDate: preview.postingDate, dueDate: preview.dueDate,
    state: 'draft', currency: { baseCurrency: 'CAD', txnCurrency: 'CAD' },
    isTaxInclusive: false, taxSolution: { key: '3' },
    // The AP credit is generated by Intacct using the vendor's default control
    // account. Adding an explicit AP line would duplicate that offset.
    lines: lines.map(line => ({
      glAccount: { id: line.account }, txnAmount: (line.cents / 100).toFixed(2),
      memo: `${preview.invoiceNumber}: ${line.memo}`, hasForm1099: 'false',
      dimensions: { location: { id: preview.entityId }, vendor: { id: preview.vendor.id } },
      // The manual HST debit already accounts for the tax.
      taxEntries: [{ baseTaxAmount: '0', txnTaxAmount: '0', taxRate: 0, purchasingTaxDetail: { key: '69' } }],
    })),
  }
}

function createIntegration({ client, sage, repository, sourceKey, entityId: requestedEntity } = {}) {
  const target = resolveIntacctEntity(requestedEntity)
  const { entityId } = target
  const db = () => repository || require('./bookworks.model').repository
  const api = () => sage || configuredSage(entityId)
  const scope = () => ({ sourceKey: sourceKey || hash(new URL(process.env.BOOKWORKS_API_URL).href.replace(/\/$/, '')), entityId })
  const load = async id => (await loadRecords(id, client)).selected
  // One entry covers every record of an invoice. Keep using the record that already
  // holds one, otherwise the lowest record ID so concurrent requests collide.
  async function findEntry(records) {
    let failed
    for (const record of records) {
      const entry = await db().getEntry(entryFilter(record.id))
      if (entry && entry.status !== 'failed') return { id: record.id, entry }
      failed ||= entry && { id: record.id, entry }
    }
    return failed || { id: records[0].id, entry: null }
  }
  const mappingFilter = invoice => ({ ...scope(), vendorCode: invoice.vendorCode.trim().toUpperCase() })
  const entryFilter = id => ({ ...scope(), invoiceId: id })
  // billState is where the bill is in Intacct now: draft, posted, paid ... or 'deleted' (Intacct has no such bill)
  // or 'unknown' (Intacct could not be asked). Only a created entry has one.
  function publicEntry(entry, billState) {
    return entry ? { status: entry.status, billKey: entry.billKey || null, entityId, ...(billState && { billState }) } : null
  }
  async function currentBillState(entry) {
    if (entry?.status !== 'created' || !entry.billKey) return undefined
    try {
      const found = await api().getBillState(entry.billKey)
      return found.exists ? found.state : 'deleted'
    } catch { return 'unknown' }
  }
  async function prepare(id, cogsType, sageClient) {
    const { selected: invoice, records } = await loadRecords(id, client)
    if (invoice.posted !== true) throw error('Only posted Bookworks invoices can be sent to Intacct.')
    if (!['fuel', 'freight'].includes(cogsType)) throw error('Select Fuel or Freight.')
    if (!invoice.vendorCode) throw error('The Bookworks invoice has no vendor code.')
    const mapping = await db().getMapping(mappingFilter(invoice))
    if (!mapping) throw error('Save an Intacct vendor mapping first.')
    const vendor = await sageClient.getVendor(mapping.vendorId)
    const recordsTotal = records.reduce((total, record) => total + cents(record.totalAmount), 0)
    const adjustment = reconcile(await loadLedger(invoice, client), recordsTotal, cents)
    return { records, preview: buildPreview(records, vendor, cogsType, target, adjustment) }
  }
  return {
    async context(id) {
      const { selected: invoice, records } = await loadRecords(id, client)
      const [mapping, { entry }] = await Promise.all([
        invoice.vendorCode ? db().getMapping(mappingFilter(invoice)) : null,
        findEntry(records),
      ])
      return { ...target, mapping: mapping ? { vendorId: mapping.vendorId, vendorName: mapping.vendorName } : null, entry: publicEntry(entry, await currentBillState(entry)) }
    },
    async vendors(q) {
      if (typeof q !== 'string' || q.trim().length < 2 || q.trim().length > 100) throw error('Enter at least two characters of the Intacct vendor name.')
      return api().searchVendors(q.trim())
    },
    async saveMapping(id, vendorId, actor) {
      if (typeof vendorId !== 'string' || !vendorId.trim() || vendorId.length > 100) throw error('Select an Intacct vendor.')
      const invoice = await load(id)
      if (!invoice.vendorCode) throw error('The Bookworks invoice has no vendor code.')
      const vendor = await api().getVendor(vendorId.trim())
      await db().saveMapping(mappingFilter(invoice), { vendorId: vendor.id, vendorName: vendor.name, updatedBy: actor })
      return { vendorId: vendor.id, vendorName: vendor.name }
    },
    preview: async (id, cogsType) => (await prepare(id, cogsType, api())).preview,
    async createDraft(id, input, actor) {
      if (!/^[a-f0-9]{64}$/.test(input.previewHash || '')) throw error('Preview the draft before creating it.')
      const sageClient = api()
      const { records, preview: expected } = await prepare(id, input.cogsType, sageClient)
      if (expected.hash !== input.previewHash) throw error('The invoice, vendor mapping, or Intacct draft details changed. Review a fresh preview.', 409)
      const filter = entryFilter((await findEntry(records)).id)
      const claim = await db().claimEntry(filter, { invoiceNumber: expected.invoiceNumber, vendorId: expected.vendor.id,
        cogsType: expected.cogsType, previewHash: expected.hash, createdBy: actor })
      if (!claim.claimed) {
        const earlier = claim.entry
        if (earlier?.status !== 'created' || !earlier.billKey) {
          throw error('A creation attempt is in progress or its result is uncertain. Check Intacct before retrying.', 409)
        }
        // Ask Intacct about the draft made earlier. Only a clear "no such bill" lets a new one be made.
        let found
        try { found = await sageClient.getBillState(earlier.billKey) } catch {
          throw error('Could not confirm the earlier draft in Intacct, so nothing was created. Try again in a moment.', 502)
        }
        if (found.exists) return { billKey: earlier.billKey, alreadyCreated: true, entityId, state: found.state }
        const retake = await db().reclaimEntry(filter, earlier.billKey, { invoiceNumber: expected.invoiceNumber, vendorId: expected.vendor.id,
          cogsType: expected.cogsType, previewHash: expected.hash, createdBy: actor })
        if (!retake) throw error('A creation attempt is in progress or its result is uncertain. Check Intacct before retrying.', 409)
      }
      let sent = false, billKey
      try {
        const existing = await sageClient.findBill(expected.vendor.id, expected.invoiceNumber)
        if (existing) throw error(`Invoice ${expected.invoiceNumber} already exists in Intacct. Review the existing bill instead.`, 409)
        sent = true
        billKey = await sageClient.createBill(buildBill(expected))
        await db().updateEntry(filter, { status: 'created', billKey })
        return { billKey, alreadyCreated: false, entityId, state: 'draft' }
      } catch (err) {
        const uncertain = sent && (!err.safeToRetry || billKey)
        await db().updateEntry(filter, { status: uncertain ? 'uncertain' : 'failed', ...(billKey ? { billKey } : {}) }).catch(() => {})
        if (billKey) throw error(`Intacct created draft ${billKey}, but Desk could not save its reference. Check Intacct before retrying.`, 502)
        if (uncertain) throw error('The Intacct creation result is uncertain. Check Intacct before retrying to avoid a duplicate bill.', 502)
        throw err
      }
    },
  }
}

module.exports = { buildPreview, buildBill, createIntegration }
