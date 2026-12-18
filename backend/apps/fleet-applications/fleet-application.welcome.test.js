const { sendWelcomeEmail, ATTACHMENTS, SUBJECT, BODY_HTML, loadFiles } = require('./fleet-application.welcome')

const cfg = { mailbox: 'ar@example.test', tenantId: 't', clientId: 'c', clientSecret: 's' }
const MB = 1024 * 1024

// Small stand-ins for the real files, with one above Graph's 3 MB direct limit.
const files = [
  { name: 'small.pdf', contentType: 'application/pdf', bytes: Buffer.alloc(1000, 1) },
  { name: 'big.pdf', contentType: 'application/pdf', bytes: Buffer.alloc(3 * MB + 5000, 2) },
  { name: 'image001.png', contentType: 'image/png', bytes: Buffer.alloc(50, 3), inline: true, contentId: 'gen7-logo' },
]

// A fake Microsoft Graph that records what it was asked and can fail at a chosen call.
function graph({ failOn } = {}) {
  const calls = []
  const fetchImpl = vi.fn(async (url, init = {}) => {
    const method = init.method || 'GET'
    const call = { method, url: String(url), body: init.body }
    calls.push(call)
    const key = `${method} ${String(url).replace(/^https:\/\/[^/]+/, '').replace(/\/users\/[^/]+/, '/users/U').replace(/\/messages\/[^/]+/, '/messages/M')}`
    if (failOn && failOn(key, call)) {
      if (failOn.network) throw new Error('socket hang up')
      return { ok: false, status: failOn.status || 500, json: async () => ({}) }
    }
    if (String(url).includes('login.microsoftonline.com')) return { ok: true, status: 200, json: async () => ({ access_token: 'tok' }) }
    if (key === 'POST /v1.0/users/U/messages') return { ok: true, status: 201, json: async () => ({ id: 'M1' }) }
    if (key.endsWith('/attachments/createUploadSession')) return { ok: true, status: 200, json: async () => ({ uploadUrl: 'https://upload.example.test/u1' }) }
    if (String(url).startsWith('https://upload.example.test')) return { ok: true, status: 200, json: async () => ({}) }
    if (key.endsWith('/send')) return { ok: true, status: 202, json: async () => ({}) }
    return { ok: true, status: 200, json: async () => ({}) }
  })
  return { fetchImpl, calls }
}
const sendFails = (key) => key.endsWith('/send')
const names = (calls) => calls.map((c) => `${c.method} ${c.url.replace(/^https:\/\/[^/]+/, '').replace(/\/users\/[^/]+/, '/users/U').replace(/\/messages\/[^/]+/, '/messages/M')}`)

describe('sendWelcomeEmail', () => {
  it('creates a draft, attaches the files, then sends it', async () => {
    const { fetchImpl, calls } = graph()
    await sendWelcomeEmail({ to: 'jane@example.test' }, { cfg, fetchImpl, files })
    const sequence = names(calls.filter((c) => c.url.startsWith('https://graph.microsoft.com')))
    expect(sequence).toEqual([
      'POST /v1.0/users/U/messages',
      'POST /v1.0/users/U/messages/M/attachments',
      'POST /v1.0/users/U/messages/M/attachments/createUploadSession',
      'POST /v1.0/users/U/messages/M/attachments',
      'POST /v1.0/users/U/messages/M/send',
    ])
  })

  it('addresses the draft to the applicant with ar@ as reply-to, using the subject and body', async () => {
    const { fetchImpl, calls } = graph()
    await sendWelcomeEmail({ to: 'jane@example.test' }, { cfg, fetchImpl, files })
    const draft = JSON.parse(calls.find((c) => c.method === 'POST' && c.url.endsWith('/messages')).body)
    expect(draft.subject).toBe('New Customer Account Request')
    expect(draft.toRecipients).toEqual([{ emailAddress: { address: 'jane@example.test' } }])
    expect(draft.replyTo).toEqual([{ emailAddress: { address: 'ar@example.test' } }])
    expect(draft.body.content).toBe(BODY_HTML)
    expect(SUBJECT).toBe('New Customer Account Request')
  })

  it('attaches the logo inline under the id the body refers to', async () => {
    const { fetchImpl, calls } = graph()
    await sendWelcomeEmail({ to: 'jane@example.test' }, { cfg, fetchImpl, files })
    const logo = calls.map((c) => c.body).filter((b) => typeof b === 'string' && b.includes('image001.png')).map((b) => JSON.parse(b))[0]
    expect(logo).toMatchObject({ isInline: true, contentId: 'gen7-logo', contentType: 'image/png' })
    expect(BODY_HTML).toContain('cid:gen7-logo')
  })

  it('uploads a file over 3 MB in pieces that cover every byte in order', async () => {
    const { fetchImpl, calls } = graph()
    await sendWelcomeEmail({ to: 'jane@example.test' }, { cfg, fetchImpl, files })
    const puts = fetchImpl.mock.calls.filter(([, init]) => init?.method === 'PUT')
    const total = files[1].bytes.length
    expect(puts.length).toBeGreaterThan(1)
    let expectedStart = 0
    for (const [, init] of puts) {
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(init.headers['Content-Range'])
      expect(Number(m[1])).toBe(expectedStart)
      expect(Number(m[3])).toBe(total)
      expect(Number(init.headers['Content-Length'])).toBe(Number(m[2]) - Number(m[1]) + 1)
      expectedStart = Number(m[2]) + 1
    }
    expect(expectedStart).toBe(total)
    const session = calls.find((c) => c.url.endsWith('createUploadSession'))
    expect(JSON.parse(session.body).AttachmentItem).toMatchObject({ name: 'big.pdf', size: total })
  })

  it('carries all five forms and the logo from the real files', () => {
    const real = loadFiles()
    expect(real.map((f) => f.name)).toEqual([...ATTACHMENTS.map((a) => a.name), 'image001.png'])
    for (const f of real.filter((x) => x.contentType === 'application/pdf')) {
      expect(f.bytes.subarray(0, 5).toString()).toBe('%PDF-')
    }
    expect(real.at(-1).bytes.subarray(1, 4).toString()).toBe('PNG')
  })

  it('is safe to retry, and removes the draft, when an attachment fails before sending', async () => {
    const fail = (key) => key.endsWith('/attachments') && true
    fail.status = 500
    const { fetchImpl, calls } = graph({ failOn: fail })
    const err = await sendWelcomeEmail({ to: 'jane@example.test' }, { cfg, fetchImpl, files }).catch((e) => e)
    expect(err.safe).toBe(true)
    expect(names(calls)).toContain('DELETE /v1.0/users/U/messages/M')
    expect(names(calls).some((n) => n.endsWith('/send'))).toBe(false)
  })

  it('is safe to retry when Microsoft refuses to send, and removes the draft', async () => {
    const fail = sendFails
    fail.status = 400
    const { fetchImpl, calls } = graph({ failOn: fail })
    const err = await sendWelcomeEmail({ to: 'jane@example.test' }, { cfg, fetchImpl, files }).catch((e) => e)
    expect(err.safe).toBe(true)
    expect(names(calls)).toContain('DELETE /v1.0/users/U/messages/M')
  })

  it('is NOT safe to retry when the answer to the send never arrives', async () => {
    const fail = sendFails
    fail.network = true
    const { fetchImpl, calls } = graph({ failOn: fail })
    const err = await sendWelcomeEmail({ to: 'jane@example.test' }, { cfg, fetchImpl, files }).catch((e) => e)
    expect(err.safe).toBe(false)
    expect(err.message).toMatch(/Sent Items/)
    expect(names(calls)).not.toContain('DELETE /v1.0/users/U/messages/M')
    sendFails.network = false
  })

  it('names the permission problem when Microsoft refuses', async () => {
    const fail = (key) => key === 'POST /v1.0/users/U/messages'
    fail.status = 403
    const { fetchImpl } = graph({ failOn: fail })
    const err = await sendWelcomeEmail({ to: 'jane@example.test' }, { cfg, fetchImpl, files }).catch((e) => e)
    expect(err.message).toMatch(/refused permission/)
    expect(err.safe).toBe(true)
  })

  it('refuses without calling Microsoft when the mailbox is not set up or the address is bad', async () => {
    const { fetchImpl } = graph()
    await expect(sendWelcomeEmail({ to: 'jane@example.test' }, { cfg: {}, fetchImpl, files })).rejects.toMatchObject({ stage: 'config', safe: true })
    await expect(sendWelcomeEmail({ to: 'not an email' }, { cfg, fetchImpl, files })).rejects.toMatchObject({ stage: 'recipient', safe: true })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
