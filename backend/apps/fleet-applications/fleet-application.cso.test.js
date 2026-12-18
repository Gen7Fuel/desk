const { createCsoCustomer, customerNumberFromSageId, PROVINCES } = require('./fleet-application.cso')

const app = { companyName: 'Example Haulage Ltd', phone: '705-555-0100', email: 'jane@example.test', address: '12 Main St', province: 'Ontario' }
const env = { DESK_SERVICE_KEY: 'k', HUB_BASE_URL: 'https://hub.example.test/' }
const reply = (status, body) => vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body })

describe('customerNumberFromSageId', () => {
  it.each([
    ['C00408', '408'],
    ['c00005', '5'],
    ['C12345', '12345'],
  ])('%s -> %s', (id, n) => expect(customerNumberFromSageId(id)).toBe(n))
  it.each(['', 'X1', 'C', 'C000', undefined])('has no number for %j', (id) => expect(customerNumberFromSageId(id)).toBeNull())
})

describe('createCsoCustomer', () => {
  it('posts the customer to Hub with the service key', async () => {
    const fetchImpl = reply(200, { ok: true, customerNumber: '408', alreadyExists: false })
    const result = await createCsoCustomer({ app, sageCustomerId: 'C00408' }, { env, fetchImpl })
    expect(result).toEqual({ customerNumber: '408', alreadyExists: false })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe('https://hub.example.test/api/cso-customers')
    expect(init.headers['x-service-key']).toBe('k')
    expect(JSON.parse(init.body)).toEqual({
      customerNumber: '408',
      name: 'Example Haulage Ltd',
      phone: '705-555-0100',
      address: '12 Main St',
      province: 'Ontario',
      email: 'jane@example.test',
    })
  })

  it('reports an already existing CSO customer as success', async () => {
    const fetchImpl = reply(200, { ok: true, alreadyExists: true })
    expect((await createCsoCustomer({ app, sageCustomerId: 'C00408' }, { env, fetchImpl })).alreadyExists).toBe(true)
  })

  it('refuses without a service key or a usable Sage id, without calling Hub', async () => {
    const fetchImpl = vi.fn()
    await expect(createCsoCustomer({ app, sageCustomerId: 'C00408' }, { env: {}, fetchImpl })).rejects.toMatchObject({ code: 'cso_not_configured' })
    await expect(createCsoCustomer({ app, sageCustomerId: 'ABC' }, { env, fetchImpl })).rejects.toMatchObject({ code: 'cso_bad_customer_id' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('turns a Hub error into a readable one, keeping the code', async () => {
    const fetchImpl = reply(502, { error: 'CStoreOffice stayed on the add-customer form', code: 'not_saved' })
    await expect(createCsoCustomer({ app, sageCustomerId: 'C00408' }, { env, fetchImpl })).rejects.toMatchObject({
      code: 'not_saved',
      message: expect.stringContaining('stayed on the add-customer form'),
    })
  })

  it('explains a refused service key', async () => {
    const fetchImpl = reply(401, { error: 'Invalid service key' })
    await expect(createCsoCustomer({ app, sageCustomerId: 'C00408' }, { env, fetchImpl })).rejects.toMatchObject({ code: 'cso_unauthorized' })
  })

  it('says retrying is safe when Hub cannot be reached', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'))
    await expect(createCsoCustomer({ app, sageCustomerId: 'C00408' }, { env, fetchImpl })).rejects.toMatchObject({
      code: 'cso_unreachable',
      message: expect.stringContaining('retrying is safe'),
    })
  })
})

it('lists the Canadian provinces and territories', () => {
  expect(PROVINCES).toHaveLength(13)
  expect(PROVINCES).toContain('Ontario')
})
