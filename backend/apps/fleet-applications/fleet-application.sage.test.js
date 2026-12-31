const {
  buildCustomerPayload,
  createSageCustomerClient,
  ensureSageCustomer,
  splitName,
} = require('./fleet-application.sage')

const APP = {
  name: 'Jane Example',
  email: 'jane@example.test',
  phone: '555-0100',
  companyName: 'Example Haulage Ltd',
  firstNations: true,
  bandNumber: '123',
  vehicles: 8,
  mainStation: 'Springfield, BC',
}

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

function fakeFetch(handlers) {
  return vi.fn(async (url, init) => {
    const path = String(url).replace('https://api.intacct.com/ia/api/v1/', '')
    const handler = handlers[path]
    if (!handler) throw new Error(`unexpected request to ${path}`)
    return handler(init)
  })
}

const TOKEN = () => json({ access_token: 'tok' })

describe('splitName', () => {
  it.each([
    ['Kevin Lance', { firstName: 'Kevin', lastName: 'Lance' }],
    ['Mary Jane Watson', { firstName: 'Mary', lastName: 'Jane Watson' }],
    ['Cher', { firstName: '', lastName: 'Cher' }],
    ['  ', { firstName: '', lastName: '' }],
  ])('%s', (input, expected) => expect(splitName(input)).toEqual(expected))
})

describe('buildCustomerPayload', () => {
  it('sets the agreed defaults and no id', () => {
    const p = buildCustomerPayload(APP)
    expect(p).toMatchObject({
      name: 'Example Haulage Ltd',
      status: 'active',
      customerType: { id: 'Station Customer Account' },
      term: { id: '7 Days' },
      customerRestriction: 'unrestricted',
      'nsp::FN': true,
    })
    expect(p).not.toHaveProperty('id')
  })

  it('puts the contact on both the default and primary contact', () => {
    const p = buildCustomerPayload(APP)
    expect(p.contacts.default).toEqual({
      printAs: 'Example Haulage Ltd',
      companyName: 'Example Haulage Ltd',
      firstName: 'Jane',
      lastName: 'Example',
      email1: 'jane@example.test',
      phone1: '555-0100',
    })
    expect(p.contacts).not.toHaveProperty('primary')
  })

  it('keeps the band number, vehicles and station in the notes', () => {
    const { notes } = buildCustomerPayload(APP)
    expect(notes).toContain('Band number: 123')
    expect(notes).toContain('Vehicles: 8')
    expect(notes).toContain('Springfield, BC')
  })

  it('marks First Nations false for a No answer and leaves it out when unknown', () => {
    expect(buildCustomerPayload({ ...APP, firstNations: false })['nsp::FN']).toBe(false)
    expect(buildCustomerPayload({ ...APP, firstNations: null })).not.toHaveProperty('nsp::FN')
  })

  it('selects the no-tax invoice template for First Nations customers only', () => {
    expect(buildCustomerPayload(APP).printTemplates).toEqual({
      arInvoice: { id: 'AR Invoice - Gen7 LP NO TAX FLEET' },
    })
    for (const firstNations of [false, null]) {
      expect(buildCustomerPayload({ ...APP, firstNations })).not.toHaveProperty('printTemplates')
    }
  })

  it('omits empty contact fields rather than sending blanks', () => {
    const p = buildCustomerPayload({ ...APP, phone: '' })
    expect(p.contacts.default).not.toHaveProperty('phone1')
  })
})

describe('ensureSageCustomer', () => {
  const client = (over = {}) => ({
    findByName: vi.fn().mockResolvedValue([]),
    create: vi.fn().mockResolvedValue({ key: '99', id: 'C00411' }),
    ...over,
  })

  it('creates the customer when the name is new', async () => {
    const c = client()
    const result = await ensureSageCustomer(APP, { client: c })
    expect(result).toEqual({ outcome: 'created', customerId: 'C00411', customerKey: '99' })
    expect(c.create).toHaveBeenCalledOnce()
  })

  it('does not create a second customer when the application is already linked', async () => {
    const c = client()
    const result = await ensureSageCustomer({ ...APP, sageCustomerId: 'C00410' }, { client: c })
    expect(result.outcome).toBe('linked')
    expect(c.findByName).not.toHaveBeenCalled()
    expect(c.create).not.toHaveBeenCalled()
  })

  it('stops and reports when a customer with the same name already exists', async () => {
    const c = client({ findByName: vi.fn().mockResolvedValue([{ id: 'C00410', key: '410', name: 'Example Haulage Ltd' }]) })
    const result = await ensureSageCustomer(APP, { client: c })
    expect(result.outcome).toBe('exists')
    expect(result.customerId).toBe('C00410')
    expect(c.create).not.toHaveBeenCalled()
  })

  it('links the existing customer only when asked to', async () => {
    const c = client({ findByName: vi.fn().mockResolvedValue([{ id: 'C00410', key: '410' }]) })
    const result = await ensureSageCustomer(APP, { client: c, linkExisting: true })
    expect(result).toEqual({ outcome: 'adopted', customerId: 'C00410', customerKey: '410' })
    expect(c.create).not.toHaveBeenCalled()
  })

  it('refuses to guess between several customers with the same name', async () => {
    const c = client({ findByName: vi.fn().mockResolvedValue([{ id: 'C1' }, { id: 'C2' }]) })
    await expect(ensureSageCustomer(APP, { client: c, linkExisting: true })).rejects.toThrow(/More than one/)
  })

  it('needs a company name', async () => {
    await expect(ensureSageCustomer({ ...APP, companyName: '' }, { client: client() })).rejects.toThrow(/no company name/)
  })
})

describe('createSageCustomerClient', () => {
  const opts = (fetchImpl) => ({ clientId: 'id', clientSecret: 'secret', fetchImpl })

  it('searches by name with a case-insensitive exact match', async () => {
    const f = fakeFetch({
      'oauth2/token': TOKEN,
      'services/core/query': () => json({ 'ia::result': [{ key: '410', id: 'C00410', name: '0993106 BC Ltd', status: 'active' }] }),
    })
    const rows = await createSageCustomerClient(opts(f)).findByName('0993106 BC Ltd')
    expect(rows).toEqual([{ key: '410', id: 'C00410', name: '0993106 BC Ltd', status: 'active' }])
    const body = JSON.parse(f.mock.calls[1][1].body)
    expect(body.filters).toEqual([{ $eq: { name: '0993106 BC Ltd' } }])
    expect(body.filterParameters.caseSensitiveComparison).toBe(false)
  })

  it('creates the customer and returns its Intacct-assigned id', async () => {
    const f = fakeFetch({
      'oauth2/token': TOKEN,
      'objects/accounts-receivable/customer': () => json({ 'ia::result': { key: '411', id: 'C00411' } }, 201),
    })
    const created = await createSageCustomerClient(opts(f)).create(APP)
    expect(created).toEqual({ key: '411', id: 'C00411' })
    const [url, init] = f.mock.calls[1]
    expect(String(url)).toMatch(/objects\/accounts-receivable\/customer$/)
    expect(init.method).toBe('POST')
    expect(init.headers['X-IA-API-Param-Entity']).toBe('A210')
    expect(init.headers.Authorization).toBe('Bearer tok')
    expect(JSON.parse(init.body)).not.toHaveProperty('id')
  })

  it('reads the id back when Intacct only returns the key', async () => {
    const f = fakeFetch({
      'oauth2/token': TOKEN,
      'objects/accounts-receivable/customer': () => json({ 'ia::result': { key: '411' } }, 201),
      'services/core/query': () => json({ 'ia::result': [{ key: '411', id: 'C00411' }] }),
    })
    expect(await createSageCustomerClient(opts(f)).create(APP)).toEqual({ key: '411', id: 'C00411' })
  })

  it('says it is not safe to retry when Intacct answers with something unexpected', async () => {
    const f = fakeFetch({
      'oauth2/token': TOKEN,
      'objects/accounts-receivable/customer': () => json({}, 201),
    })
    const err = await createSageCustomerClient(opts(f)).create(APP).catch((e) => e)
    expect(err.safeToRetry).toBe(false)
  })

  it('reports Intacct\'s reason and that a rejected request is safe to retry', async () => {
    const f = fakeFetch({
      'oauth2/token': TOKEN,
      'objects/accounts-receivable/customer': () => json({ 'ia::error': { message: 'Term not found' } }, 400),
    })
    const err = await createSageCustomerClient(opts(f)).create(APP).catch((e) => e)
    expect(err.message).toContain('Term not found')
    expect(err.safeToRetry).toBe(true)
  })

  it('reads Intacct\'s reason when it is nested in the result, with its details', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const f = fakeFetch({
      'oauth2/token': TOKEN,
      'objects/accounts-receivable/customer': () => json({ 'ia::result': { 'ia::error': { message: 'Invalid value', details: [{ message: 'term 7 Days not found' }] } } }, 400),
    })
    const err = await createSageCustomerClient(opts(f)).create(APP).catch((e) => e)
    expect(err.message).toContain('Invalid value')
    expect(err.message).toContain('term 7 Days not found')
    expect(err.httpStatus).toBe(400)
  })

  it('treats a network failure as not safe to retry', async () => {
    const f = vi.fn().mockResolvedValueOnce(TOKEN()).mockRejectedValueOnce(new Error('socket hang up'))
    const err = await createSageCustomerClient(opts(f)).create(APP).catch((e) => e)
    expect(err.safeToRetry).toBe(false)
  })

  it('fails clearly when Sage is not configured', async () => {
    const err = await createSageCustomerClient({ clientId: '', clientSecret: '', fetchImpl: vi.fn() }).findByName('x').catch((e) => e)
    expect(err.message).toMatch(/not configured/)
  })

  it('does not leak the client secret in an error', async () => {
    const f = fakeFetch({ 'oauth2/token': () => json({ 'ia::error': { message: 'bad' } }, 401) })
    const err = await createSageCustomerClient(opts(f)).findByName('x').catch((e) => e)
    expect(err.message).not.toContain('secret')
  })
})
