const http = require('node:http')
const { createHash } = require('node:crypto')
const express = require('express')
const request = require('supertest')
const { authHeader } = require('../../tests/helpers/auth')
const { createClient, loadInvoice } = require('./bookworks.service')
const { createSageClient, resolveIntacctEntity } = require('./bookworks.sage')
const { createIntegration, buildPreview, buildBill } = require('./bookworks.drafts')
const { createRouter } = require('./bookworks.routes')
const bwMock = require('../../../postman/mocks/bookworks/default')
const sageMock = require('../../../postman/mocks/intacct-bookworks/default')

const invoice = () => ({
  id: 501, invoiceNumber: 'TEST-AP-501', vendorCode: 'EXAMPLE', posted: true,
  invoiceDate: '2026-10-20T00:00:00', dueDate: '2026-10-28T00:00:00', totalAmount: 82403.89,
  distributions: [
    { glAccountCode: '22000', debitOrCredit: 'D', amount: 9480.09 },
    { glAccountCode: '29999', debitOrCredit: 'D', amount: 72923.80 },
  ],
})
const sourceKey = 'synthetic-bookworks'
const mappingKey = filter => [filter.sourceKey, filter.entityId, filter.vendorCode].join(':')
const entryKey = filter => [filter.sourceKey, filter.entityId, filter.invoiceId].join(':')
const fixtureMappingKey = entityId => mappingKey({ sourceKey, entityId, vendorCode: 'EXAMPLE' })
let bw, sage, bwState, sageState, client, repository, mappings, entries, app
const auth = update => authHeader({ email: 'reviewer@example.test', permissions: { hub: { intacct: { read: true, update } } } })
const call = (method, path, body, update = true, entityId) => {
  const req = request(app)[method]('/api/bookworks' + path).set('Authorization', auth(update))
  if (entityId !== undefined) req.query({ entityId })
  return req.send(body)
}
const preview = (cogsType = 'fuel', entityId) => call('post', '/invoices/501/draft-preview', { cogsType }, true, entityId)
const create = (hash, entityId) => call('post', '/invoices/501/intacct-draft', { cogsType: 'fuel', previewHash: hash, state: 'posted', entityId: 'A210', totalAmount: 1 }, true, entityId)
const testEntry = () => entries.get(entryKey({ sourceKey, entityId: 'T010', invoiceId: 501 }))

beforeEach(async () => {
  bwState = { invoices: [invoice()], requests: [] }; sageState = { requests: [], bills: [] }
  bw = http.createServer(bwMock.createHandler(bwState)); sage = http.createServer(sageMock.createHandler(sageState))
  await Promise.all([bw, sage].map(server => new Promise(resolve => server.listen(0, '127.0.0.1', resolve))))
  client = createClient({ baseUrl: `http://127.0.0.1:${bw.address().port}`, publicKey: bwMock.PUBLIC_KEY, privateKey: bwMock.PRIVATE_KEY, allowHttp: true })
  const sageOptions = { baseUrl: `http://127.0.0.1:${sage.address().port}/`, clientId: 'synthetic-client', clientSecret: 'synthetic-secret', allowHttp: true, timeoutMs: 1000 }
  const sharedVendor = { vendorId: 'V001', vendorName: 'Example Company Ltd' }
  mappings = new Map(['T010', 'A210'].map(entityId => [fixtureMappingKey(entityId), sharedVendor]))
  entries = new Map()
  repository = {
    getMapping: vi.fn(async filter => mappings.get(mappingKey(filter))),
    saveMapping: vi.fn(async (filter, data) => { mappings.set(mappingKey(filter), data) }),
    getEntry: vi.fn(async filter => entries.get(entryKey(filter))),
    claimEntry: vi.fn(async (filter, data) => {
      const key = entryKey(filter)
      const entry = entries.get(key)
      if (entry && entry.status !== 'failed') return { claimed: false, entry }
      const claimed = { ...data, status: 'creating' }
      entries.set(key, claimed)
      return { claimed: true, entry: claimed }
    }),
    updateEntry: vi.fn(async (filter, data) => {
      const key = entryKey(filter)
      entries.set(key, { ...entries.get(key), ...data })
    }),
    reclaimEntry: vi.fn(async (filter, oldBillKey, data) => {
      const key = entryKey(filter)
      const entry = entries.get(key)
      if (entry?.status !== 'created' || entry.billKey !== oldBillKey) return null
      const { billKey, ...rest } = entry
      const taken = { ...rest, ...data, status: 'creating', previousBillKeys: [...(entry.previousBillKeys || []), oldBillKey] }
      entries.set(key, taken)
      return taken
    }),
  }
  app = express().use(express.json()).use('/api/bookworks', createRouter(client, options => {
    const { entityId } = resolveIntacctEntity(options.entityId)
    const api = createSageClient({ ...sageOptions, entityId })
    return createIntegration({ ...options, sage: api, repository, sourceKey })
  }))
})
afterEach(async () => {
  for (const server of [bw, sage]) server.closeAllConnections()
  await Promise.all([bw, sage].map(server => new Promise(resolve => server.close(resolve))))
})

it('defaults to a T010 draft with correct CAD debits and automatic AP credit', async () => {
  const context = await call('get', '/invoices/501/intacct-context')
  expect(context.body).toMatchObject({ entityId: 'T010', company: 'Test company' })
  expect(repository.getMapping).toHaveBeenCalledWith({ sourceKey, entityId: 'T010', vendorCode: 'EXAMPLE' })
  expect(repository.getEntry).toHaveBeenCalledWith({ sourceKey, entityId: 'T010', invoiceId: 501 })
  const p = await preview()
  expect(p.status).toBe(200)
  expect(p.body).toMatchObject({ entityId: 'T010', company: 'Test company', costCents: 7292380, hstCents: 948009, hstAccount: '20302', totalCents: 8240389, cogsAccount: '50200', currency: 'CAD', postingDate: '2026-10-20', dueDate: '2026-10-28' })
  const result = await create(p.body.hash)
  expect(result.status).toBe(200)
  expect(result.body).toMatchObject({ billKey: '9001', entityId: 'T010', state: 'draft' })
  expect(repository.claimEntry).toHaveBeenCalledWith({ sourceKey, entityId: 'T010', invoiceId: 501 }, expect.any(Object))
  const queries = sageState.requests.filter(r => r.path === '/services/core/query')
  expect(queries.map(r => r.body.object)).toEqual(['accounts-payable/vendor', 'accounts-payable/vendor', 'accounts-payable/bill'])
  expect(queries.every(r => r.entity === 'T010')).toBe(true)
  expect(queries[0].body).not.toHaveProperty('filterExpression')
  expect(queries[1].body).not.toHaveProperty('filterExpression')
  expect(queries[2].body.filterExpression).toBe('1 and 2')
  const sent = sageState.requests.find(r => r.path === '/objects/accounts-payable/bill')
  expect(sent.entity).toBe('T010')
  expect(sent.body.state).toBe('draft')
  expect(sent.body.lines.map(line => [line.glAccount.id, line.txnAmount])).toEqual([['50200', '72923.80'], ['20302', '9480.09']])
  expect(sent.body.currency).toEqual({ baseCurrency: 'CAD', txnCurrency: 'CAD' })
  expect(sent.body.lines.every(line => line.dimensions.location.id === 'T010' && line.taxEntries[0].txnTaxAmount === '0')).toBe(true)
  expect(testEntry().status).toBe('created')
})

it('supports Freight and a zero-HST invoice without inventing tax', async () => {
  const source = invoice(); source.distributions = [{ glAccountCode: '29999', debitOrCredit: 'D', amount: source.totalAmount }]
  const p = buildPreview(source, { id: 'V001' }, 'freight')
  expect(buildBill(p).lines.map(line => line.glAccount.id)).toEqual(['51050'])
  expect(p.hstCents).toBe(0)
})

it('enforces update permission for mapping, preview, and draft creation', async () => {
  for (const [method, path, body] of [
    ['put', '/invoices/501/vendor-mapping', { vendorId: 'V001' }],
    ['post', '/invoices/501/draft-preview', { cogsType: 'fuel' }],
    ['post', '/invoices/501/intacct-draft', {}],
  ]) expect((await call(method, path, body, false)).status).toBe(403)
  expect(bwState.requests).toHaveLength(0)
  expect(sageState.requests).toHaveLength(0)
})

it('looks up shared vendors in the selected entity and saves isolated mappings', async () => {
  const productionKey = fixtureMappingKey('A210')
  mappings.delete(productionKey)
  const testMapping = mappings.get(fixtureMappingKey('T010'))
  const lookups = await Promise.all([
    call('get', '/intacct/vendors?q=Example'),
    call('get', '/intacct/vendors?q=Example', undefined, true, 'A210'),
  ])
  expect(lookups.map(res => res.status)).toEqual([200, 200])
  expect(lookups.map(res => res.body.vendors[0].id)).toEqual(['V001', 'V001'])
  expect(sageState.requests.map(req => req.entity).sort()).toEqual(['A210', 'T010'])
  const context = await call('get', '/invoices/501/intacct-context', undefined, true, 'A210')
  expect(context.body).toMatchObject({ entityId: 'A210', company: 'Gen7 LP', mapping: null })
  expect((await call('put', '/invoices/501/vendor-mapping', { vendorId: 'INVALID' }, true, 'A210')).status).toBe(400)
  expect(repository.saveMapping).not.toHaveBeenCalled()
  expect((await call('put', '/invoices/501/vendor-mapping', { vendorId: 'V001' }, true, 'A210')).status).toBe(200)
  expect(repository.saveMapping).toHaveBeenCalledWith({ sourceKey, entityId: 'A210', vendorCode: 'EXAMPLE' }, expect.objectContaining({ vendorId: 'V001', updatedBy: 'reviewer@example.test' }))
  expect(mappings.get(productionKey)).toMatchObject({ vendorId: 'V001' })
  expect(mappings.get(fixtureMappingKey('T010'))).toBe(testMapping)
  expect(sageState.requests.slice(-2).map(req => req.entity)).toEqual(['A210', 'A210'])
})

it('rejects cross-entity previews and keeps the same invoice independent in each entity', async () => {
  const testPreview = await preview()
  const prodPreview = await preview('fuel', 'A210')
  expect(testPreview.status).toBe(200)
  expect(prodPreview.status).toBe(200)
  expect(prodPreview.body).toMatchObject({ entityId: 'A210', company: 'Gen7 LP', vendor: { id: testPreview.body.vendor.id } })
  expect(testPreview.body.hash).not.toBe(prodPreview.body.hash)
  expect((await create(testPreview.body.hash, 'A210')).status).toBe(409)
  expect((await create(prodPreview.body.hash)).status).toBe(409)
  expect(repository.claimEntry).not.toHaveBeenCalled()
  expect(sageState.bills).toHaveLength(0)

  // Create one draft then the other to prove each duplicate search only sees its own entity.
  const testDraft = await create(testPreview.body.hash)
  const prodDraft = await create(prodPreview.body.hash, 'A210')
  expect(testDraft.status).toBe(200)
  expect(prodDraft.status).toBe(200)
  expect(testDraft.body).toMatchObject({ entityId: 'T010', state: 'draft', alreadyCreated: false })
  expect(prodDraft.body).toMatchObject({ entityId: 'A210', state: 'draft', alreadyCreated: false })
  expect(repository.claimEntry.mock.calls.map(([filter]) => filter.entityId)).toEqual(['T010', 'A210'])
  expect(sageState.bills.map(bill => [bill.entityId, bill.billNumber])).toEqual([
    ['T010', 'TEST-AP-501'], ['A210', 'TEST-AP-501'],
  ])
  const writes = sageState.requests.filter(req => req.path === '/objects/accounts-payable/bill')
  expect(writes.every(req => req.body.lines.every(line => line.dimensions.location.id === req.entity))).toBe(true)
  expect(writes.map(req => [req.entity, req.body.lines[1].glAccount.id])).toEqual([
    ['T010', '20302'], ['A210', '20302'],
  ])
  const productionContext = await call('get', '/invoices/501/intacct-context', undefined, true, 'A210')
  expect(productionContext.body.entry).toMatchObject({ entityId: 'A210', billKey: prodDraft.body.billKey })
  expect(testEntry().billKey).toBe(testDraft.body.billKey)
})

it('rejects invalid, blank, repeated, and structured entities across Intacct endpoints before side effects', async () => {
  const attempts = [
    ['get', '/intacct/vendors?q=Example&entityId=other'],
    ['get', '/invoices/501/intacct-context?entityId='],
    ['put', '/invoices/501/vendor-mapping?entityId=T010&entityId=A210', { vendorId: 'V001' }],
    ['post', '/invoices/501/draft-preview?entityId%5B%5D=A210', { cogsType: 'fuel' }],
    ['post', '/invoices/501/intacct-draft?entityId=%20T010', { cogsType: 'fuel', previewHash: 'a'.repeat(64) }],
  ]
  for (const [method, path, body] of attempts) {
    const res = await call(method, path, body)
    expect(res.status).toBe(400)
    expect(res.body.message).toContain('T010 or A210')
  }
  expect(bwState.requests).toHaveLength(0)
  expect(sageState.requests).toHaveLength(0)
  expect(repository.getMapping).not.toHaveBeenCalled()
  expect(repository.saveMapping).not.toHaveBeenCalled()
  expect(repository.claimEntry).not.toHaveBeenCalled()
})

it('rejects unposted invoices, missing mappings, and inactive Intacct vendors', async () => {
  bwState.invoices[0].posted = false
  expect((await preview()).status).toBe(400)
  expect(sageState.requests).toHaveLength(0)
  bwState.invoices[0].posted = true; mappings.delete(fixtureMappingKey('T010'))
  expect((await preview()).status).toBe(400)
  mappings.set(fixtureMappingKey('T010'), { vendorId: 'V001' }); sageState.mode = 'inactive'
  expect((await preview()).status).toBe(400)
})

it('rejects changed source data and prevents stale preview submission', async () => {
  const p = await preview()
  bwState.invoices[0].dueDate = '2026-10-29T00:00:00'
  expect((await create(p.body.hash)).status).toBe(409)
  expect(repository.claimEntry).not.toHaveBeenCalled()
  expect(sageState.bills).toHaveLength(0)
})

it('rejects previews generated before the Intacct HST destination was included', async () => {
  const p = await preview()
  expect(p.status).toBe(200)
  const { hash, hstAccount, ...previousPreview } = p.body
  const source = await loadInvoice(501, client)
  const previousHash = createHash('sha256')
    .update(JSON.stringify({ invoice: source, preview: previousPreview }))
    .digest('hex')
  expect(hstAccount).toBe('20302')
  expect(previousHash).not.toBe(hash)
  expect((await create(previousHash)).status).toBe(409)
  expect(repository.claimEntry).not.toHaveBeenCalled()
  expect(sageState.bills).toHaveLength(0)
})

it('rejects missing previews, bad IDs, invalid COGS, and unbalanced distributions', async () => {
  expect((await create('invalid')).status).toBe(400)
  expect((await call('post', '/invoices/nope/draft-preview', { cogsType: 'fuel' })).status).toBe(400)
  expect((await preview('other')).status).toBe(400)
  bwState.invoices[0].distributions[1].amount = 1
  expect((await preview()).status).toBe(400)
  expect(sageState.bills).toHaveLength(0)
})

it('does not create a second bill on repeated submission', async () => {
  const p = await preview()
  expect((await create(p.body.hash)).status).toBe(200)
  const second = await create(p.body.hash)
  expect(second.body.alreadyCreated).toBe(true)
  expect(sageState.bills).toHaveLength(1)
})

const contextBillState = async () => (await call('get', '/invoices/501/intacct-context')).body.entry.billState
async function createFirstDraft() {
  const p = await preview()
  const made = await create(p.body.hash)
  expect(made.status).toBe(200)
  return made.body.billKey
}

it('shows where the created bill is in Intacct: draft, then posted', async () => {
  await createFirstDraft()
  expect(await contextBillState()).toBe('draft')
  sageState.bills[0].state = 'posted'
  expect(await contextBillState()).toBe('posted')
})

it('does not create a second bill once the draft has been posted', async () => {
  const key = await createFirstDraft()
  sageState.bills[0].state = 'posted'
  const p = await preview()
  const again = await create(p.body.hash)
  expect(again.status).toBe(200)
  expect(again.body).toMatchObject({ billKey: key, alreadyCreated: true, state: 'posted' })
  expect(sageState.bills).toHaveLength(1)
  expect(repository.reclaimEntry).not.toHaveBeenCalled()
})

it('reports a bill deleted in Intacct as deleted and lets the draft be created again', async () => {
  const oldKey = await createFirstDraft()
  sageState.bills.length = 0
  expect(await contextBillState()).toBe('deleted')
  const p = await preview()
  const again = await create(p.body.hash)
  expect(again.status).toBe(200)
  expect(again.body).toMatchObject({ alreadyCreated: false, state: 'draft' })
  expect(sageState.bills).toHaveLength(1)
  expect(testEntry()).toMatchObject({ status: 'created', billKey: again.body.billKey, previousBillKeys: [oldKey] })
  expect(await contextBillState()).toBe('draft')
})

it('never creates a new bill when Intacct cannot be asked about the earlier draft', async () => {
  await createFirstDraft()
  sageState.mode = 'lookup-error'
  expect(await contextBillState()).toBe('unknown')
  const p = await preview()
  const again = await create(p.body.hash)
  expect(again.status).toBe(502)
  expect(sageState.bills).toHaveLength(1)
  expect(repository.reclaimEntry).not.toHaveBeenCalled()
  expect(testEntry().status).toBe('created')
})

it('refuses to recreate when the deleted draft was replaced by a bill with the same number', async () => {
  await createFirstDraft()
  sageState.bills.length = 0
  sageState.bills.push({ key: 'manual', entityId: 'T010', billNumber: 'TEST-AP-501', state: 'draft' })
  const p = await preview()
  const again = await create(p.body.hash)
  expect(again.status).toBe(409)
  expect(again.body.error || again.body.message).toMatch(/already exists in Intacct/)
  expect(sageState.bills).toHaveLength(1)
})

it('rejects a bill number already present in Intacct before any write', async () => {
  sageState.bills.push({ key: 'old', entityId: 'T010', billNumber: 'TEST-AP-501', state: 'posted' })
  const p = await preview()
  expect((await create(p.body.hash)).status).toBe(409)
  expect(sageState.requests.filter(r => r.path === '/objects/accounts-payable/bill')).toHaveLength(0)
})

it('marks a timed-out creation uncertain and blocks another POST, including concurrent submissions', async () => {
  sageState.mode = 'timeout'
  const p = await preview()
  const results = await Promise.all([create(p.body.hash), create(p.body.hash)])
  expect(results.map(res => res.status).sort()).toEqual([409, 502])
  expect(testEntry().status).toBe('uncertain')
  expect(sageState.bills).toHaveLength(1)
  expect((await create(p.body.hash)).status).toBe(409)
  expect(sageState.bills).toHaveLength(1)
})

it('allows retry after an explicit validation rejection without exposing upstream diagnostics', async () => {
  sageState.mode = 'reject'
  const p = await preview()
  const result = await create(p.body.hash)
  expect(result.status).toBe(502)
  expect(JSON.stringify(result.body)).not.toContain('Private validation diagnostic')
  expect(testEntry().status).toBe('failed')
  sageState.mode = 'default'
  expect((await create(p.body.hash)).status).toBe(200)
})

it('retains the reference when Intacct succeeds but saving the local result fails', async () => {
  const update = repository.updateEntry.getMockImplementation()
  repository.updateEntry.mockImplementation(async (filter, data) => {
    if (data.status === 'created') throw new Error('Database unavailable')
    return update(filter, data)
  })
  const p = await preview()
  const result = await create(p.body.hash)
  expect(result.status).toBe(502)
  expect(result.body.message).toContain('9001')
  expect(testEntry()).toMatchObject({ status: 'uncertain', billKey: '9001' })
})

it('normalizes invoice ID lookups and handles missing IDs', async () => {
  expect((await loadInvoice(501, client)).invoiceNumber).toBe('TEST-AP-501')
  await expect(loadInvoice(999, client)).rejects.toMatchObject({ status: 404 })
})

// Synthetic consolidated invoice: a fuel record, a freight record, and an
// adjustment that exists only in the ledger.
const fuelRecord = () => ({ ...invoice(), description: 'Supplier Invoice', totalAmount: 1130, distributions: [
  { glAccountCode: '22000', debitOrCredit: 'D', description: 'Sales Tax', amount: 130 },
  { glAccountCode: '29999', debitOrCredit: 'D', description: 'Purchases Clearing', amount: 1000 },
] })
const freightRecord = () => ({ ...invoice(), id: 502, description: 'Freight Invoice', totalAmount: 200,
  distributions: [{ glAccountCode: '29999', debitOrCredit: 'D', description: 'Freight Charges', amount: 200 }] })
function consolidated(records, adjustments = [[50]]) {
  bwState.invoices = records
  bwState.ledger = bwMock.ledgerFor(records, adjustments)
}
const sentLines = () => sageState.requests.find(r => r.path === '/objects/accounts-payable/bill').body.lines.map(l => [l.glAccount.id, l.txnAmount])

it('combines fuel, freight and the ledger adjustment on one bill', async () => {
  consolidated([fuelRecord(), freightRecord()])
  const p = await preview()
  expect(p.status).toBe(200)
  expect(p.body).toMatchObject({ recordIds: [501, 502], costCents: 100000, hstCents: 13000, totalCents: 138000, extraLines: [
    { kind: 'freight', account: '51050', cents: 20000 }, { kind: 'adjustment', account: '20302', cents: 5000 },
  ] })
  expect((await create(p.body.hash)).status).toBe(200)
  expect(sentLines()).toEqual([['50200', '1000.00'], ['51050', '200.00'], ['20302', '50.00'], ['20302', '130.00']])
})

it('treats either record as the same bill and never creates a second one', async () => {
  consolidated([fuelRecord(), freightRecord()])
  const first = await preview()
  expect((await create(first.body.hash)).status).toBe(200)
  const other = await call('post', '/invoices/502/draft-preview', { cogsType: 'fuel' })
  expect(other.body.hash).toBe(first.body.hash)
  expect((await call('get', '/invoices/502/intacct-context')).body.entry).toMatchObject({ status: 'created' })
  const again = await call('post', '/invoices/502/intacct-draft', { cogsType: 'fuel', previewHash: other.body.hash })
  expect(again.body).toMatchObject({ alreadyCreated: true })
  expect(sageState.bills).toHaveLength(1)
})

it('adds the adjustment to 20302 on a fuel-only invoice, matching the word in any case', async () => {
  consolidated([fuelRecord()])
  bwState.ledger.find(line => line.description === 'Adjustment').description = 'Price ADJUSTMENT'
  const p = await preview()
  expect(p.body).toMatchObject({ costCents: 100000, hstCents: 13000, totalCents: 118000, extraLines: [{ kind: 'adjustment', cents: 5000 }] })
})

it('keeps an adjustment on the HST account with HST', async () => {
  consolidated([fuelRecord()], [[5, '22000']])
  expect((await preview()).body).toMatchObject({ hstCents: 13500, totalCents: 113500, extraLines: [] })
})

it('takes a credit adjustment off the HST line and leaves fuel and freight alone', async () => {
  consolidated([fuelRecord(), freightRecord()], [[-50]])
  const p = await preview()
  expect(p.body).toMatchObject({ costCents: 100000, hstCents: 8000, adjustmentCreditCents: 5000, totalCents: 128000,
    extraLines: [{ kind: 'freight', cents: 20000 }] })
  expect((await create(p.body.hash)).status).toBe(200)
  expect(sentLines()).toEqual([['50200', '1000.00'], ['51050', '200.00'], ['20302', '80.00']])
  consolidated([fuelRecord()], [[-500]])
  expect((await preview()).status).toBe(400)
})

it('blocks drafts when the ledger is missing, ambiguous, or does not match the records', async () => {
  consolidated([fuelRecord()])
  const good = bwState.ledger
  for (const ledger of [
    [],
    good.map((line, index) => index ? line : { ...line, sourceID: 1 }),
    good.map(line => line.description === 'Adjustment' ? { ...line, description: 'Rounding' } : line),
    good.filter(line => line.accountID !== 909),
  ]) {
    bwState.ledger = ledger
    expect((await preview()).status).toBe(400)
  }
  expect(sageState.bills).toHaveLength(0)
})

it('rejects a preview made before an adjustment appeared', async () => {
  consolidated([fuelRecord()], [])
  const p = await preview()
  consolidated([fuelRecord()])
  expect((await create(p.body.hash)).status).toBe(409)
  expect(sageState.bills).toHaveLength(0)
})
