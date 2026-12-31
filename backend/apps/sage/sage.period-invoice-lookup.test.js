const express = require('express')
const request = require('supertest')
const { authHeader } = require('../../tests/helpers/auth')

const app = express()
app.use('/sage', require('./sage.routes'))

const auth = authHeader({ permissions: { hub: { intacct: { read: true } } } })
const lookup = (query) =>
  request(app).get('/sage/period-invoice-lookup').query(query).set('Authorization', auth).set('X-Sage-Token', 't')
const valid = { customerId: 'C1', from: '2026-12-28', to: '2027-01-03', referenceContains: 'charges on account' }

beforeEach(() => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ 'ia::result': [] }) })))
afterEach(() => vi.unstubAllGlobals())

it('searches that customer, week and reference in the default entity', async () => {
  expect((await lookup(valid)).body).toEqual({ invoice: null })
  const [, init] = fetch.mock.calls[0]
  expect(init.headers['X-IA-API-Param-Entity']).toBe('A210')
  expect(JSON.parse(init.body).filterExpression).toBe('1 and 2 and 3 and 4')
})

it.each(['customerId', 'from', 'to', 'referenceContains'])('requires %s', async (field) => {
  expect((await lookup({ ...valid, [field]: '' })).status).toBe(400)
  expect(fetch).not.toHaveBeenCalled()
})
