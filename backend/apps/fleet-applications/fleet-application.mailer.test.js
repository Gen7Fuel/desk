const { sendDecisionEmail } = require('./fleet-application.mailer')

const CFG = { mailbox: 'ar@example.test', tenantId: 't', clientId: 'c', clientSecret: 's' }
const res = (status, body = {}) => ({ ok: status < 400, status, json: async () => body })
const MAIL = { to: 'jane@example.test', subject: 'Hello', html: '<p>Hi</p>' }

describe('sendDecisionEmail', () => {
  it('sends from the ar@ mailbox, to the applicant, with replies going back to ar@', async () => {
    const f = vi.fn().mockResolvedValueOnce(res(200, { access_token: 'tok' })).mockResolvedValueOnce(res(202))
    await sendDecisionEmail(MAIL, { cfg: CFG, fetchImpl: f })
    const [url, init] = f.mock.calls[1]
    expect(url).toContain('/users/ar%40example.test/sendMail')
    expect(init.headers.Authorization).toBe('Bearer tok')
    const body = JSON.parse(init.body)
    expect(body.message.toRecipients).toEqual([{ emailAddress: { address: 'jane@example.test' } }])
    expect(body.message.replyTo).toEqual([{ emailAddress: { address: 'ar@example.test' } }])
    expect(body.message.subject).toBe('Hello')
    expect(body.saveToSentItems).toBe(true)
  })

  it('includes inline files when the email has them', async () => {
    const f = vi.fn().mockResolvedValueOnce(res(200, { access_token: 'tok' })).mockResolvedValueOnce(res(202))
    const logo = { name: 'image001.png', contentType: 'image/png', contentBytes: 'eA==', isInline: true, contentId: 'gen7-logo' }
    await sendDecisionEmail({ ...MAIL, attachments: [logo] }, { cfg: CFG, fetchImpl: f })
    expect(JSON.parse(f.mock.calls[1][1].body).message.attachments).toEqual([{ '@odata.type': '#microsoft.graph.fileAttachment', ...logo }])
  })

  it('refuses to send without a valid recipient', async () => {
    const f = vi.fn()
    await expect(sendDecisionEmail({ ...MAIL, to: 'not an email' }, { cfg: CFG, fetchImpl: f })).rejects.toThrow(/no valid email/)
    expect(f).not.toHaveBeenCalled()
  })

  it('refuses when the mailbox is not set up', async () => {
    await expect(sendDecisionEmail(MAIL, { cfg: { ...CFG, mailbox: '' }, fetchImpl: vi.fn() })).rejects.toThrow(/not set up/)
  })

  it('explains a permission refusal', async () => {
    const f = vi.fn().mockResolvedValueOnce(res(200, { access_token: 'tok' })).mockResolvedValueOnce(res(403))
    await expect(sendDecisionEmail(MAIL, { cfg: CFG, fetchImpl: f })).rejects.toThrow(/refused permission to send/)
  })

  it('tells the user to check Sent Items when the network drops mid-send', async () => {
    const f = vi.fn().mockResolvedValueOnce(res(200, { access_token: 'tok' })).mockRejectedValueOnce(new Error('reset'))
    await expect(sendDecisionEmail(MAIL, { cfg: CFG, fetchImpl: f })).rejects.toThrow(/Sent Items/)
  })
})
