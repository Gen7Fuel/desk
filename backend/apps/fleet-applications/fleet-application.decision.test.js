const { decide } = require('./fleet-application.decision')

const NOW = new Date('2026-12-18T15:00:00Z')

function app(over = {}) {
  return {
    _id: 'a1',
    status: 'new',
    name: 'Jane Example',
    email: 'jane@example.test',
    companyName: 'Example Haulage Ltd',
    sageCustomerId: '',
    emailsSent: { approved: null, declined: null, extended: null },
    ...over,
  }
}

function deps(over = {}) {
  const model = {
    findOneAndUpdate: vi.fn().mockResolvedValue(app(over.app)),
    exists: vi.fn().mockResolvedValue({ _id: 'a1' }),
    updateOne: vi.fn().mockResolvedValue({}),
    findByIdAndUpdate: vi.fn().mockImplementation(async (_id, update) => ({ _id: 'a1', ...update })),
  }
  return {
    model,
    ensureCustomer: vi.fn().mockResolvedValue({ outcome: 'created', customerId: 'C00411', customerKey: '99' }),
    createCso: vi.fn().mockResolvedValue({ customerNumber: '411', alreadyExists: false }),
    ensureCard: vi.fn().mockResolvedValue({ ok: true }),
    startBook: vi.fn().mockResolvedValue({ id: 'job1', state: 'running' }),
    checkCards: vi.fn().mockImplementation(async (numbers) => numbers.map((cardNumber) => ({ cardNumber, exists: false }))),
    ensureAccount: vi.fn().mockResolvedValue({ ok: true, created: true }),
    send: vi.fn().mockResolvedValue(undefined),
    render: vi.fn().mockReturnValue({ subject: 'Subject', html: '<p>Body</p>' }),
    ready: vi.fn().mockReturnValue(true),
    now: () => NOW,
    ...over.deps,
  }
}

const APPROVAL = { station: 'Springfield', csoCode: '30900', creditLimit: '5000', gvmAccount: 'Example Haulage', cards: [{ ending: '1901', driverName: 'Jane' }, { ending: '1902' }] }

const call = (decision, d, extra = {}) =>
  decide({ id: 'a1', decision, reviewer: 'ar@example.test', address: '12 Main St', province: 'Ontario', approval: APPROVAL, ...extra }, d)

describe('decide: approve', () => {
  it('creates the Sage customer, saves it, emails, then marks the application approved', async () => {
    const d = deps()
    const result = await call('approve', d)

    expect(d.ensureCustomer).toHaveBeenCalledOnce()
    expect(d.model.updateOne).toHaveBeenCalledWith({ _id: 'a1' }, expect.objectContaining({ sageCustomerId: 'C00411', sageCustomerKey: '99' }))
    expect(d.send).toHaveBeenCalledWith({ to: 'jane@example.test', subject: 'Subject', html: '<p>Body</p>', attachments: undefined })
    expect(d.render).toHaveBeenCalledWith('approved', expect.objectContaining({ customerId: 'C00411' }))
    expect(result).toMatchObject({ status: 'approved', reviewedBy: 'ar@example.test', 'emailsSent.approved': NOW })

    // the customer is saved before the email goes out
    const savedAt = d.model.updateOne.mock.invocationCallOrder[0]
    expect(savedAt).toBeLessThan(d.send.mock.invocationCallOrder[0])
  })

  it('stops, creating nothing and sending nothing, when a same-named customer exists in Sage', async () => {
    const d = deps({ deps: { ensureCustomer: vi.fn().mockResolvedValue({ outcome: 'exists', customerId: 'C00410', existing: [{ id: 'C00410', name: 'Example Haulage Ltd', status: 'active' }] }) } })
    const err = await call('approve', d).catch((e) => e)
    expect(err.status).toBe(409)
    expect(err.code).toBe('sage_customer_exists')
    expect(err.existing).toEqual([{ id: 'C00410', name: 'Example Haulage Ltd', status: 'active' }])
    expect(d.send).not.toHaveBeenCalled()
  })

  it('passes linkExisting through to Sage', async () => {
    const d = deps()
    await call('approve', d, { linkExisting: true })
    expect(d.ensureCustomer).toHaveBeenCalledWith(expect.anything(), { linkExisting: true })
  })

  it('keeps the Sage customer and does not change the status when the email fails', async () => {
    const d = deps({ deps: { send: vi.fn().mockRejectedValue(new Error('Microsoft refused permission')) } })
    const err = await call('approve', d).catch((e) => e)
    expect(err.status).toBe(502)
    expect(err.code).toBe('email_failed')
    expect(err.sageCustomerId).toBe('C00411')
    expect(d.model.updateOne).toHaveBeenCalledWith({ _id: 'a1' }, expect.objectContaining({ sageCustomerId: 'C00411' }))
    expect(d.model.findByIdAndUpdate).not.toHaveBeenCalled()
  })

  it('on retry reuses the saved customer and only sends the email', async () => {
    const d = deps({ app: { sageCustomerId: 'C00411' }, deps: { ensureCustomer: vi.fn().mockResolvedValue({ outcome: 'linked', customerId: 'C00411' }) } })
    await call('approve', d)
    expect(d.model.updateOne).not.toHaveBeenCalledWith({ _id: 'a1' }, expect.objectContaining({ sageCustomerId: expect.anything() }))
    expect(d.send).toHaveBeenCalledOnce()
  })

  it('does nothing in Sage when Sage fails', async () => {
    const d = deps({ deps: { ensureCustomer: vi.fn().mockRejectedValue(Object.assign(new Error('Sage rejected'), { status: 502 })) } })
    await expect(call('approve', d)).rejects.toThrow('Sage rejected')
    expect(d.send).not.toHaveBeenCalled()
  })

  it('can approve an extended application', async () => {
    const d = deps({ app: { status: 'extended', emailsSent: { approved: null, declined: null, extended: NOW } } })
    expect((await call('approve', d)).status).toBe('approved')
  })
})

describe('decide: approve and CStoreOffice', () => {
  it('creates the CSO customer after Sage and before the email, using the Sage number', async () => {
    const d = deps()
    await call('approve', d)
    expect(d.createCso).toHaveBeenCalledWith({
      app: expect.objectContaining({ companyName: 'Example Haulage Ltd', address: '12 Main St', province: 'Ontario' }),
      sageCustomerId: 'C00411',
    })
    expect(d.model.updateOne).toHaveBeenCalledWith(
      { _id: 'a1' },
      expect.objectContaining({ csoCustomerNumber: '411', csoCreatedAt: NOW, address: '12 Main St', province: 'Ontario' }),
    )
    expect(d.ensureCustomer.mock.invocationCallOrder[0]).toBeLessThan(d.createCso.mock.invocationCallOrder[0])
    expect(d.createCso.mock.invocationCallOrder[0]).toBeLessThan(d.send.mock.invocationCallOrder[0])
  })

  it('sends no email and changes no status when CSO fails, but keeps the Sage customer and the typed address', async () => {
    const d = deps({ deps: { createCso: vi.fn().mockRejectedValue(new Error('CStoreOffice: login failed')) } })
    const err = await call('approve', d).catch((e) => e)
    expect(err.status).toBe(502)
    expect(err.code).toBe('cso_failed')
    expect(err.sageCustomerId).toBe('C00411')
    expect(d.send).not.toHaveBeenCalled()
    expect(d.model.findByIdAndUpdate).not.toHaveBeenCalled()
    expect(d.model.updateOne).toHaveBeenCalledWith({ _id: 'a1' }, expect.objectContaining({ sageCustomerId: 'C00411' }))
    expect(d.model.updateOne).toHaveBeenCalledWith({ _id: 'a1' }, { address: '12 Main St', province: 'Ontario' })
  })

  it('on retry after CSO failed, reuses Sage and the saved address and only repeats CSO and the email', async () => {
    const d = deps({
      app: { sageCustomerId: 'C00411', address: '12 Main St', province: 'Ontario' },
      deps: { ensureCustomer: vi.fn().mockResolvedValue({ outcome: 'linked', customerId: 'C00411' }) },
    })
    await decide({ id: 'a1', decision: 'approve', approval: APPROVAL }, d)
    expect(d.createCso).toHaveBeenCalledOnce()
    expect(d.send).toHaveBeenCalledOnce()
  })

  it('does not create the CSO customer again once it is done, and needs no address then', async () => {
    const d = deps({ app: { sageCustomerId: 'C00411', csoCreatedAt: NOW }, deps: { ensureCustomer: vi.fn().mockResolvedValue({ outcome: 'linked', customerId: 'C00411' }) } })
    await decide({ id: 'a1', decision: 'approve', approval: APPROVAL }, d)
    expect(d.createCso).not.toHaveBeenCalled()
    expect(d.send).toHaveBeenCalledOnce()
  })

  it('refuses before touching Sage when the address or province is missing', async () => {
    for (const extra of [{ address: '' }, { province: ' ' }]) {
      const d = deps()
      const err = await call('approve', d, extra).catch((e) => e)
      expect(err.status).toBe(400)
      expect(err.code).toBe('address_required')
      expect(d.ensureCustomer).not.toHaveBeenCalled()
      expect(d.createCso).not.toHaveBeenCalled()
      expect(d.send).not.toHaveBeenCalled()
    }
  })

  it('does not use the CSO step for extend or decline', async () => {
    const d = deps()
    await call('extend', d)
    await call('decline', d, {})
    expect(d.createCso).not.toHaveBeenCalled()
  })
})

describe('decide: extend and decline', () => {
  it('extend sends only its email, with no Sage call, and sets Extended', async () => {
    const d = deps()
    const result = await call('extend', d)
    expect(d.ensureCustomer).not.toHaveBeenCalled()
    expect(d.render).toHaveBeenCalledWith('extended', expect.anything())
    expect(result).toMatchObject({ status: 'extended', 'emailsSent.extended': NOW })
  })

  it('decline sends only its email, with no Sage call, and sets Declined', async () => {
    const d = deps()
    const result = await call('decline', d)
    expect(d.ensureCustomer).not.toHaveBeenCalled()
    expect(result).toMatchObject({ status: 'declined', 'emailsSent.declined': NOW })
  })

  it('can decline an extended application', async () => {
    const d = deps({ app: { status: 'extended' } })
    expect((await call('decline', d)).status).toBe('declined')
  })

  it('cannot extend an application twice', async () => {
    const d = deps({ app: { status: 'extended' } })
    const err = await call('extend', d).catch((e) => e)
    expect(err.status).toBe(409)
    expect(d.send).not.toHaveBeenCalled()
  })
})

describe('decide: safety', () => {
  it.each(['approved', 'declined'])('cannot change an application that is already %s', async (status) => {
    for (const decision of ['approve', 'decline', 'extend']) {
      const d = deps({ app: { status } })
      const err = await call(decision, d).catch((e) => e)
      expect(err.status).toBe(409)
      expect(d.send).not.toHaveBeenCalled()
      expect(d.ensureCustomer).not.toHaveBeenCalled()
    }
  })

  it('never sends an email that was already sent', async () => {
    const d = deps({ app: { emailsSent: { approved: NOW, declined: null, extended: null } } })
    const err = await call('approve', d).catch((e) => e)
    expect(err.status).toBe(409)
    expect(d.send).not.toHaveBeenCalled()
  })

  it('does nothing at all, not even in Sage, while the email wording is not set up', async () => {
    const d = deps({ deps: { ready: vi.fn().mockReturnValue(false) } })
    const err = await call('approve', d).catch((e) => e)
    expect(err.status).toBe(503)
    expect(d.model.findOneAndUpdate).not.toHaveBeenCalled()
    expect(d.ensureCustomer).not.toHaveBeenCalled()
    expect(d.send).not.toHaveBeenCalled()
  })

  it('refuses a second click while the first is still running', async () => {
    const d = deps()
    d.model.findOneAndUpdate.mockResolvedValue(null)
    const err = await call('approve', d).catch((e) => e)
    expect(err.status).toBe(409)
    expect(err.message).toMatch(/already being processed/)
    expect(d.send).not.toHaveBeenCalled()
    expect(d.model.updateOne).not.toHaveBeenCalled() // did not take the lock, so does not release it
  })

  it('reports not found', async () => {
    const d = deps()
    d.model.findOneAndUpdate.mockResolvedValue(null)
    d.model.exists.mockResolvedValue(null)
    expect((await call('approve', d).catch((e) => e)).status).toBe(404)
  })

  it('rejects an unknown decision', async () => {
    expect((await call('reopen', deps()).catch((e) => e)).status).toBe(400)
  })

  it('releases the lock after success and after failure', async () => {
    const ok = deps()
    await call('extend', ok)
    expect(ok.model.updateOne).toHaveBeenLastCalledWith({ _id: 'a1' }, { decisionLockedAt: null })

    const bad = deps({ deps: { send: vi.fn().mockRejectedValue(new Error('x')) } })
    await call('extend', bad).catch(() => {})
    expect(bad.model.updateOne).toHaveBeenLastCalledWith({ _id: 'a1' }, { decisionLockedAt: null })
  })
})

describe('decide: approve and GVM cards', () => {
  const linked = () => vi.fn().mockResolvedValue({ outcome: 'linked', customerId: 'C00411' })

  it('creates every card after CStoreOffice and before the email, with full numbers', async () => {
    const d = deps()
    await call('approve', d)
    expect(d.ensureCard.mock.calls.map((c) => c[0])).toEqual([
      { accountName: 'Example Haulage', cardNumber: '7776890000001901', driverName: 'Jane' },
      { accountName: 'Example Haulage', cardNumber: '7776890000001902', driverName: 'Driver #2' },
    ])
    expect(d.createCso.mock.invocationCallOrder[0]).toBeLessThan(d.ensureCard.mock.invocationCallOrder[0])
    expect(d.ensureCard.mock.invocationCallOrder[1]).toBeLessThan(d.send.mock.invocationCallOrder[0])
    expect(d.render).toHaveBeenCalledWith('approved', expect.objectContaining({ app: expect.objectContaining({ approval: expect.objectContaining({ station: 'Springfield', creditLimit: 5000 }) }) }))
  })

  it('starts the price book push for the chosen station after CStoreOffice, once', async () => {
    const d = deps()
    await call('approve', d)
    expect(d.startBook).toHaveBeenCalledExactlyOnceWith('30900')
    expect(d.model.updateOne).toHaveBeenCalledWith({ _id: 'a1' }, { pricebook: expect.objectContaining({ jobId: 'job1', state: 'running', startedAt: NOW }) })
    expect(d.createCso.mock.invocationCallOrder[0]).toBeLessThan(d.startBook.mock.invocationCallOrder[0])
    expect(d.startBook.mock.invocationCallOrder[0]).toBeLessThan(d.ensureCard.mock.invocationCallOrder[0])
  })

  it('does not start the push again on a retry that already started it', async () => {
    const d = deps({ app: { sageCustomerId: 'C00411', csoCreatedAt: NOW, pricebook: { jobId: 'job1', state: 'running' } }, deps: { ensureCustomer: linked() } })
    await call('approve', d)
    expect(d.startBook).not.toHaveBeenCalled()
  })

  it('still approves, creates the cards and emails when the push cannot be started', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const d = deps({ deps: { startBook: vi.fn().mockRejectedValue(new Error('Hub down')) } })
    const result = await call('approve', d)
    expect(result).toMatchObject({ status: 'approved' })
    expect(d.ensureCard).toHaveBeenCalledTimes(2)
    expect(d.send).toHaveBeenCalledOnce()
    expect(d.model.updateOne).toHaveBeenCalledWith({ _id: 'a1' }, { pricebook: expect.objectContaining({ jobId: '', state: 'failed', error: 'not_started' }) })
  })

  it('does not start a push for a decline or an extension', async () => {
    const d = deps()
    await call('decline', d)
    expect(d.startBook).not.toHaveBeenCalled()
  })

  it('sends no email when a card fails, and records why', async () => {
    const d = deps({ deps: { ensureCard: vi.fn().mockResolvedValueOnce({ ok: true }).mockRejectedValue(new Error('GVM: card list unclear')) } })
    const err = await call('approve', d).catch((e) => e)
    expect(err.code).toBe('gvm_failed')
    expect(err.message).toContain('7776890000001902')
    expect(d.send).not.toHaveBeenCalled()
    expect(d.model.updateOne).toHaveBeenCalledWith({ _id: 'a1' }, { approvalProgress: expect.objectContaining({ state: 'failed', error: err.message }) })
  })

  it('on retry only creates the cards that are still missing', async () => {
    const done = { number: '7776890000001901', driverName: 'Jane', gvmCreatedAt: NOW }
    const d = deps({ app: { sageCustomerId: 'C00411', csoCreatedAt: NOW, approval: { gvmAccount: 'Example Haulage', cards: [done] } }, deps: { ensureCustomer: linked() } })
    await call('approve', d)
    expect(d.ensureCard).toHaveBeenCalledOnce()
    expect(d.ensureCard.mock.calls[0][0].cardNumber).toBe('7776890000001902')
  })

  it('will not drop a card that already exists in GVM, or move it to another account', async () => {
    const done = { number: '7776890000009999', driverName: 'Old', gvmCreatedAt: NOW }
    for (const account of ['Example Haulage', 'Another account']) {
      const d = deps({ app: { approval: { gvmAccount: account, cards: [done] } } })
      expect((await call('approve', d).catch((e) => e)).status).toBe(400)
      expect(d.ensureCustomer).not.toHaveBeenCalled()
    }
  })

  it('refuses incomplete card details before touching Sage', async () => {
    for (const approval of [undefined, { ...APPROVAL, station: '' }, { ...APPROVAL, csoCode: '' }, { ...APPROVAL, csoCode: '309/00' }, { ...APPROVAL, gvmAccount: '' }, { ...APPROVAL, cards: [{ ending: '12' }] }, { ...APPROVAL, cards: [{ ending: '1901' }, { ending: '1901' }] }, { ...APPROVAL, creditLimit: 'lots' }]) {
      const d = deps()
      expect((await call('approve', d, { approval }).catch((e) => e)).status).toBe(400)
      expect(d.ensureCustomer).not.toHaveBeenCalled()
    }
  })

  it('answers straight away in the background, then finishes and releases the lock', async () => {
    let finishCard
    const d = deps({ deps: { background: true, ensureCard: vi.fn().mockImplementationOnce(() => new Promise((r) => { finishCard = r })).mockResolvedValue({}) } })
    await call('approve', d)
    expect(d.send).not.toHaveBeenCalled()
    expect(d.model.updateOne).not.toHaveBeenCalledWith({ _id: 'a1' }, { decisionLockedAt: null })
    await vi.waitFor(() => expect(finishCard).toBeTypeOf('function'))
    finishCard({})
    await vi.waitFor(() => expect(d.model.updateOne).toHaveBeenLastCalledWith({ _id: 'a1' }, { decisionLockedAt: null }))
    expect(d.send).toHaveBeenCalledOnce()
  })

  describe('no cards, new GVM account, cards owned by someone else', () => {
    it('approves with no cards: no GVM card work, price book still starts, email is sent', async () => {
      const d = deps()
      await call('approve', d, { approval: { ...APPROVAL, cards: [] } })
      expect(d.checkCards).not.toHaveBeenCalled()
      expect(d.ensureCard).not.toHaveBeenCalled()
      expect(d.startBook).toHaveBeenCalledOnce()
      expect(d.send).toHaveBeenCalledOnce()
    })

    it('creates a new GVM account after the CStoreOffice customer, with the Sage number as its code, once', async () => {
      const d = deps()
      await call('approve', d, { approval: { ...APPROVAL, cards: [], newGvmAccount: true, gvmAccount: 'Brand New Haulage' } })
      expect(d.ensureAccount).toHaveBeenCalledExactlyOnceWith({ name: 'Brand New Haulage', code: '00411', numbered: true })
      expect(d.createCso.mock.invocationCallOrder[0]).toBeLessThan(d.ensureAccount.mock.invocationCallOrder[0])
    })

    it('uses the name GVM really created (numbered) for the account and the cards', async () => {
      const d = deps({ deps: { ensureAccount: vi.fn().mockResolvedValue({ ok: true, created: true, name: 'Brand New Haulage 2' }) } })
      await call('approve', d, { approval: { ...APPROVAL, newGvmAccount: true, gvmAccount: 'Brand New Haulage' } })
      expect(d.ensureCard).toHaveBeenCalledWith(expect.objectContaining({ accountName: 'Brand New Haulage 2' }))
      expect(d.model.updateOne).toHaveBeenCalledWith({ _id: 'a1' }, { approval: expect.objectContaining({ gvmAccount: 'Brand New Haulage 2' }) })
    })

    it('does not create the account when an existing one was picked', async () => {
      const d = deps()
      await call('approve', d)
      expect(d.ensureAccount).not.toHaveBeenCalled()
    })

    it('stops before anything is created when a card belongs to another account, naming the account', async () => {
      const d = deps({ deps: { checkCards: vi.fn().mockResolvedValue([{ cardNumber: '7776890000001901', exists: true, accountName: 'Other Trucking' }, { cardNumber: '7776890000001902', exists: false }]) } })
      await expect(call('approve', d)).rejects.toMatchObject({ status: 409, code: 'card_conflict', message: expect.stringContaining('Other Trucking') })
      expect(d.ensureCustomer).not.toHaveBeenCalled()
      expect(d.ensureCard).not.toHaveBeenCalled()
      expect(d.send).not.toHaveBeenCalled()
    })

    it('treats a card that already exists as a conflict when the account is new', async () => {
      const d = deps({ deps: { checkCards: vi.fn().mockResolvedValue([{ cardNumber: '7776890000001901', exists: true, accountName: 'Example Haulage' }, { cardNumber: '7776890000001902', exists: false }]) } })
      await expect(call('approve', d, { approval: { ...APPROVAL, newGvmAccount: true } })).rejects.toMatchObject({ code: 'card_conflict' })
    })

    it('lets a card that is already on the chosen account through', async () => {
      const d = deps({ deps: { checkCards: vi.fn().mockResolvedValue([{ cardNumber: '7776890000001901', exists: true, accountName: 'example haulage' }, { cardNumber: '7776890000001902', exists: false }]) } })
      await call('approve', d)
      expect(d.send).toHaveBeenCalledOnce()
    })

    it('does nothing at all when GVM cannot be asked', async () => {
      const d = deps({ deps: { checkCards: vi.fn().mockRejectedValue(new Error('down')) } })
      await expect(call('approve', d)).rejects.toMatchObject({ status: 502 })
      expect(d.ensureCustomer).not.toHaveBeenCalled()
    })
  })
})
