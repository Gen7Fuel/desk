const { sendApprovalEmailAfterCheck } = require('./fleet-application.manual-email')

const NOW = new Date('2026-12-21T15:00:00Z')
const CARDS = [
  { number: '7776890000009002', driverName: 'Driver #1', gvmCreatedAt: null },
  { number: '7776890000009003', driverName: 'Driver #2', gvmCreatedAt: null },
]

function deps(over = {}, appOver = {}) {
  const app = {
    _id: 'a1', status: 'new', email: 'jane@example.test', companyName: 'Example', sageCustomerId: 'C00411', csoCreatedAt: NOW,
    emailsSent: { approved: null },
    approval: { station: 'Sarnia', csoCode: '30904', gvmAccount: 'Example Haulage', newGvmAccount: true, gvmAccountReadyAt: NOW, cards: CARDS },
    ...appOver,
  }
  const model = {
    findOneAndUpdate: vi.fn().mockResolvedValue(app),
    exists: vi.fn().mockResolvedValue({ _id: 'a1' }),
    updateOne: vi.fn().mockResolvedValue({}),
    findByIdAndUpdate: vi.fn().mockImplementation(async (_id, update) => ({ _id: 'a1', ...update })),
  }
  const ours = (numbers) => numbers.map((cardNumber) => ({ cardNumber, exists: true, accountName: 'Example Haulage' }))
  return {
    model,
    checkCards: vi.fn().mockImplementation(async (n) => ours(n)),
    send: vi.fn().mockResolvedValue(undefined),
    render: vi.fn().mockReturnValue({ subject: 'S', html: '<p>B</p>' }),
    ready: vi.fn().mockReturnValue(true),
    now: () => NOW,
    ...over,
  }
}

describe('sendApprovalEmailAfterCheck', () => {
  it('sends with every card when GVM shows them all on the account, and marks the application approved', async () => {
    const d = deps()
    const result = await sendApprovalEmailAfterCheck({ id: 'a1', reviewer: 'ar@x.test' }, d)
    expect(d.send).toHaveBeenCalledOnce()
    expect(d.render.mock.calls[0][1].app.approval.cards).toHaveLength(2)
    expect(result).toMatchObject({ status: 'approved', 'emailsSent.approved': NOW, reviewedBy: 'ar@x.test' })
    expect(d.model.updateOne).toHaveBeenLastCalledWith({ _id: 'a1' }, { decisionLockedAt: null })
  })

  it('sends nothing and lists the missing cards when some are not on the account', async () => {
    const d = deps({
      checkCards: vi.fn().mockResolvedValue([
        { cardNumber: '7776890000009002', exists: true, accountName: 'Example Haulage' },
        { cardNumber: '7776890000009003', exists: true, accountName: 'Other Co' },
      ]),
    })
    const err = await sendApprovalEmailAfterCheck({ id: 'a1' }, d).catch((e) => e)
    expect(err).toMatchObject({ status: 409, code: 'cards_missing', missing: [{ number: '7776890000009003', accountName: 'Other Co' }], confirmed: ['7776890000009002'] })
    expect(d.send).not.toHaveBeenCalled()
    expect(d.model.findByIdAndUpdate).not.toHaveBeenCalled()
  })

  it('with sendPartial, sends and records only the cards GVM showed', async () => {
    const d = deps({ checkCards: vi.fn().mockResolvedValue([{ cardNumber: '7776890000009002', exists: true, accountName: 'Example Haulage' }, { cardNumber: '7776890000009003', exists: false }]) })
    const result = await sendApprovalEmailAfterCheck({ id: 'a1', sendPartial: true }, d)
    const sent = d.render.mock.calls[0][1].app.approval.cards
    expect(sent.map((c) => c.number)).toEqual(['7776890000009002'])
    expect(result.approval.cards).toHaveLength(1)
    expect(d.send).toHaveBeenCalledOnce()
  })

  it('never sends when none of the cards exist, even with sendPartial', async () => {
    const d = deps({ checkCards: vi.fn().mockResolvedValue([{ cardNumber: '7776890000009002', exists: false }, { cardNumber: '7776890000009003', exists: false }]) })
    await expect(sendApprovalEmailAfterCheck({ id: 'a1', sendPartial: true }, d)).rejects.toMatchObject({ status: 409, code: 'no_cards' })
    expect(d.send).not.toHaveBeenCalled()
  })

  it('sends for an approval with no cards without asking GVM', async () => {
    const d = deps({}, { approval: { station: 'Sarnia', csoCode: '30904', gvmAccount: 'Example Haulage', newGvmAccount: false, cards: [] } })
    await sendApprovalEmailAfterCheck({ id: 'a1' }, d)
    expect(d.checkCards).not.toHaveBeenCalled()
    expect(d.send).toHaveBeenCalledOnce()
  })

  it('refuses before Sage and CStoreOffice are done, or when the GVM account is not made', async () => {
    await expect(sendApprovalEmailAfterCheck({ id: 'a1' }, deps({}, { csoCreatedAt: null }))).rejects.toMatchObject({ code: 'not_ready' })
    const d = deps({}, { approval: { gvmAccount: 'X', newGvmAccount: true, gvmAccountReadyAt: null, cards: [] } })
    await expect(sendApprovalEmailAfterCheck({ id: 'a1' }, d)).rejects.toMatchObject({ code: 'not_ready' })
  })

  it('refuses a second email, and does nothing when GVM cannot be asked', async () => {
    const sent = deps({}, { emailsSent: { approved: NOW } })
    await expect(sendApprovalEmailAfterCheck({ id: 'a1' }, sent)).rejects.toMatchObject({ status: 409 })
    const down = deps({ checkCards: vi.fn().mockRejectedValue(new Error('down')) })
    await expect(sendApprovalEmailAfterCheck({ id: 'a1' }, down)).rejects.toMatchObject({ status: 502, code: 'gvm_failed' })
    expect(down.send).not.toHaveBeenCalled()
  })

  it('does not record the approval when the email fails to send, and frees the lock', async () => {
    const d = deps({ send: vi.fn().mockRejectedValue(new Error('smtp')) })
    await expect(sendApprovalEmailAfterCheck({ id: 'a1' }, d)).rejects.toMatchObject({ status: 502, code: 'email_failed' })
    expect(d.model.findByIdAndUpdate).not.toHaveBeenCalled()
    expect(d.model.updateOne).toHaveBeenLastCalledWith({ _id: 'a1' }, { decisionLockedAt: null })
  })
})
