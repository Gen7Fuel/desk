const express = require('express')
const request = require('supertest')
const { authHeader } = require('../../tests/helpers/auth')

const app = express()
app.use('/sage', require('./sage.routes'))

const auth = authHeader({ permissions: { fuel: { fuelInvoicing: { create: true } } } })
const lookup = (query) =>
  request(app).get('/sage/invoice-lookup').query(query).set('Authorization', auth).set('X-Sage-Token', 't').set('X-Sage-Entity', 'T010')
const rows = (result, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => ({ 'ia::result': result }) })
const sentQuery = () => JSON.parse(fetch.mock.calls[0][1].body)

beforeEach(() => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(rows([]))))
afterEach(() => vi.unstubAllGlobals())

it('looks for the BookWorks number or the older BOL reference in the chosen entity', async () => {
  fetch.mockResolvedValue(rows([{ key: '1', invoiceNumber: 'A1', state: 'posted' }]))
  const response = await lookup({ reference: 'BOL#7-Site', bookworksNumber: '5490' })
  expect(response.body).toEqual({ invoice: { key: '1', invoiceNumber: 'A1', state: 'posted' } })
  expect(fetch.mock.calls[0][1].headers['X-IA-API-Param-Entity']).toBe('T010')
  expect(sentQuery().filters).toEqual([
    { $eq: { referenceNumber: 'BOL#7-Site' } },
    { $eq: { referenceNumber: '5490' } },
    { $eq: { referenceNumber: 'BW#5490' } },
    { $contains: { referenceNumber: 'BW#5490 ' } },
  ])
  expect(sentQuery().filterExpression).toBe('1 or 2 or 3 or 4')
})

it('sends no filter expression for a single condition', async () => {
  expect((await lookup({ reference: 'BOL#7-Site' })).body).toEqual({ invoice: null })
  expect(sentQuery()).not.toHaveProperty('filterExpression')
})

it('rejects a missing reference or an odd number before calling Intacct', async () => {
  expect((await lookup({ bookworksNumber: '5490' })).status).toBe(400)
  expect((await lookup({ reference: 'x', bookworksNumber: '5 4' })).status).toBe(400)
  expect(fetch).not.toHaveBeenCalled()
})

it('passes on an Intacct failure instead of reporting no invoice', async () => {
  fetch.mockResolvedValue(rows(null, false))
  expect((await lookup({ reference: 'x' })).status).toBe(400)
})
