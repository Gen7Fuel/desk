const { config, isConfigured, pollOnce, startPoller, messagesUrl } = require('./fleet-application.mailbox')

const CFG = { mailbox: 'ar@example.test', tenantId: 't', clientId: 'c', clientSecret: 's', intervalMs: 1000 }
const json = (body, ok = true, status = 200) => ({ ok, status, json: async () => body })

describe('config', () => {
  it('is off without a mailbox', () => {
    expect(isConfigured(config({ AZURE_TENANT_ID: 't', AZURE_CLIENT_ID: 'c', AZURE_CLIENT_SECRET: 's' }))).toBe(false)
  })

  it('is on with a mailbox and the Azure credentials', () => {
    const cfg = config({ FLEET_APPLICATIONS_MAILBOX: 'ar@example.test', AZURE_TENANT_ID: 't', AZURE_CLIENT_ID: 'c', AZURE_CLIENT_SECRET: 's' })
    expect(isConfigured(cfg)).toBe(true)
  })
})

describe('messagesUrl', () => {
  it('asks only for the inbox of the configured mailbox, from the form sender, in the last 14 days', () => {
    const url = decodeURIComponent(messagesUrl(CFG, new Date('2026-12-17T00:00:00Z')).replace(/\+/g, ' '))
    expect(url).toContain('/users/ar%40example.test/mailFolders/inbox/messages'.replace('%40', '@'))
    expect(url).toContain("from/emailAddress/address eq 'info@wix-forms.com'")
    expect(url).toContain('receivedDateTime ge 2026-12-03T00:00:00.000Z')
  })
})

describe('pollOnce', () => {
  it('signs in, reads messages, and counts what ingest reports', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json({ access_token: 'tok' }))
      .mockResolvedValueOnce(json({ value: [{ id: '1' }, { id: '2' }, { id: '3' }] }))
    const ingest = vi.fn().mockResolvedValueOnce('created').mockResolvedValueOnce('duplicate').mockResolvedValueOnce('ignored')

    const counts = await pollOnce({ cfg: CFG, fetchImpl, ingest })

    expect(counts).toEqual({ created: 1, duplicate: 1, ignored: 1 })
    const [, readInit] = fetchImpl.mock.calls[1]
    expect(readInit.headers.Authorization).toBe('Bearer tok')
  })

  it('only ever reads: no request after sign-in changes mail', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json({ access_token: 'tok' }))
      .mockResolvedValueOnce(json({ value: [{ id: '1' }] }))
    await pollOnce({ cfg: CFG, fetchImpl, ingest: vi.fn().mockResolvedValue('created') })
    for (const [, init] of fetchImpl.mock.calls.slice(1)) {
      expect(init.method ?? 'GET').toBe('GET')
    }
  })

  it('follows paging up to a limit', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(json({ access_token: 'tok' }))
    fetchImpl.mockResolvedValue(json({ value: [], '@odata.nextLink': 'https://graph.microsoft.com/next' }))
    await pollOnce({ cfg: CFG, fetchImpl, ingest: vi.fn() })
    expect(fetchImpl).toHaveBeenCalledTimes(1 + 5)
  })

  it('fails with a clear message when sign-in is refused', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(json({}, false, 401))
    await expect(pollOnce({ cfg: CFG, fetchImpl, ingest: vi.fn() })).rejects.toThrow('Microsoft sign-in failed (401)')
  })

  it('fails with a clear message when the mailbox cannot be read', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(json({ access_token: 'tok' })).mockResolvedValueOnce(json({}, false, 403))
    await expect(pollOnce({ cfg: CFG, fetchImpl, ingest: vi.fn() })).rejects.toThrow('Reading the mailbox failed (403)')
  })
})

describe('startPoller', () => {
  it('does nothing when the mailbox is not configured', () => {
    const log = { log: vi.fn(), error: vi.fn() }
    expect(startPoller({ cfg: { ...CFG, mailbox: '' }, log })).toBeNull()
    expect(log.log).toHaveBeenCalled()
  })
})

describe('mailbox status', () => {
  const { getStatus, recordSuccess, recordFailure, explainFailure } = require('./fleet-application.mailbox')

  it('reports a successful check with its counts', () => {
    recordSuccess({ created: 1, duplicate: 4, ignored: 2 }, new Date('2026-12-17T20:00:00Z'))
    expect(getStatus()).toMatchObject({ configured: true, ok: true, created: 1, duplicate: 4, ignored: 2, error: '', lastCheckedAt: '2026-12-17T20:00:00.000Z' })
  })

  it('reports a failed check and clears the counts', () => {
    recordFailure(Object.assign(new Error('x'), { stage: 'read', httpStatus: 403 }))
    expect(getStatus()).toMatchObject({ ok: false, created: 0 })
    expect(getStatus().error).toMatch(/refused access to the mailbox/)
  })

  it('tells a sign-in problem apart from a mailbox permission problem', async () => {
    const signin = await pollOnce({ cfg: CFG, fetchImpl: vi.fn().mockResolvedValue(json({}, false, 401)), ingest: vi.fn() }).catch((e) => e)
    expect(explainFailure(signin)).toMatch(/sign-in failed \(401\).*client secret/)

    const fetchImpl = vi.fn().mockResolvedValueOnce(json({ access_token: 'tok' })).mockResolvedValueOnce(json({}, false, 403))
    const read = await pollOnce({ cfg: CFG, fetchImpl, ingest: vi.fn() }).catch((e) => e)
    expect(explainFailure(read)).toMatch(/refused access to the mailbox \(403\)/)
  })

  it('explains a missing mailbox and passes other errors through', () => {
    expect(explainFailure(Object.assign(new Error('x'), { stage: 'read', httpStatus: 404 }))).toMatch(/could not find the mailbox/)
    expect(explainFailure(new Error('network down'))).toBe('network down')
  })
})

describe('app wiring', () => {
  const fs = require('fs')
  const path = require('path')
  const indexSource = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8')

  it('starts the mailbox check when the server starts', () => {
    expect(indexSource).toMatch(/fleet-application\.mailbox'\)\.startPoller\(\)/)
  })

  it('mounts the fleet applications routes', () => {
    expect(indexSource).toMatch(/apiRouter\.use\(fleetApplicationRoutes\)/)
  })
})
