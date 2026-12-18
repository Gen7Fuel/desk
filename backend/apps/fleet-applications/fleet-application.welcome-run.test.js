const { sendPendingWelcomeEmails, MAX_ATTEMPTS } = require('./fleet-application.welcome-run')
const { ingestMessage } = require('./fleet-application.ingest')

const ON = { FLEET_APPLICATIONS_WELCOME_EMAIL: 'true' }
const NOW = new Date('2026-12-18T15:00:00Z')

// An in-memory stand-in for the application collection, with just the queries the sender uses.
function memory(docs) {
  const get = (doc, path) => path.split('.').reduce((o, k) => o?.[k], doc)
  const set = (doc, path, value) => {
    const keys = path.split('.')
    const last = keys.pop()
    keys.reduce((o, k) => (o[k] ??= {}), doc)[last] = value
  }
  const matches = (doc, filter) =>
    Object.entries(filter).every(([k, v]) => {
      const have = k === '_id' ? doc._id : get(doc, k)
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        if ('$in' in v) return v.$in.includes(have)
        if ('$lt' in v) return have != null && have < v.$lt
      }
      return v === null ? have == null : have === v
    })
  return {
    docs,
    updateMany: async (filter, update) => {
      for (const d of docs.filter((x) => matches(x, filter))) Object.entries(update.$set).forEach(([k, v]) => set(d, k, v))
    },
    find: (filter) => ({
      sort() { return this },
      limit() { return this },
      lean: async () => docs.filter((d) => matches(d, filter)).map((d) => JSON.parse(JSON.stringify(d))),
    }),
    findOneAndUpdate: async (filter, update) => {
      const d = docs.find((x) => matches(x, filter))
      if (!d) return null
      Object.entries(update.$set || {}).forEach(([k, v]) => set(d, k, v))
      Object.entries(update.$inc || {}).forEach(([k, v]) => set(d, k, (get(d, k) || 0) + v))
      return d
    },
    updateOne: async (filter, update) => {
      const d = docs.find((x) => matches(x, filter))
      if (d) Object.entries(update.$set || {}).forEach(([k, v]) => set(d, k, v))
    },
  }
}
const waiting = (over = {}) => ({ _id: 'a1', email: 'jane@example.test', receivedAt: NOW, welcomeEmail: { state: 'pending', attempts: 0, error: '' }, ...over })
const run = (model, send, env = ON) => sendPendingWelcomeEmails({ model, send, env, now: () => NOW })

describe('sendPendingWelcomeEmails', () => {
  it('does nothing at all while the switch is off, leaving applications waiting', async () => {
    const model = memory([waiting()])
    const send = vi.fn()
    expect(await run(model, send, {})).toEqual({ sent: 0, failed: 0, unsure: 0 })
    expect(send).not.toHaveBeenCalled()
    expect(model.docs[0].welcomeEmail.state).toBe('pending')
  })

  it('sends to the applicant once and records it', async () => {
    const model = memory([waiting()])
    const send = vi.fn().mockResolvedValue(undefined)
    expect((await run(model, send)).sent).toBe(1)
    expect(send).toHaveBeenCalledWith({ to: 'jane@example.test' })
    expect(model.docs[0].welcomeEmail).toMatchObject({ state: 'sent', attempts: 1, sentAt: NOW })
    await run(model, send)
    expect(send).toHaveBeenCalledOnce()
  })

  it('never touches applications that did not arrive while the switch was on', async () => {
    const model = memory([waiting({ welcomeEmail: { state: 'none', attempts: 0 } }), waiting({ _id: 'a2', welcomeEmail: { state: 'sent', attempts: 1 } })])
    const send = vi.fn()
    await run(model, send)
    expect(send).not.toHaveBeenCalled()
  })

  it('never emails an application that has been cleared', async () => {
    const model = memory([waiting({ clearedAt: NOW })])
    const send = vi.fn()
    await run(model, send)
    expect(send).not.toHaveBeenCalled()
  })

  it('retries a failure that happened before sending, then gives up after the limit', async () => {
    const model = memory([waiting()])
    const send = vi.fn().mockRejectedValue(Object.assign(new Error('Microsoft could not complete the request (500).'), { safe: true }))
    for (let i = 0; i < MAX_ATTEMPTS + 2; i += 1) await run(model, send)
    expect(send).toHaveBeenCalledTimes(MAX_ATTEMPTS)
    expect(model.docs[0].welcomeEmail).toMatchObject({ state: 'failed', attempts: MAX_ATTEMPTS })
    expect(model.docs[0].welcomeEmail.error).toMatch(/500/)
  })

  it('succeeds on a retry after a failure', async () => {
    const model = memory([waiting()])
    const send = vi.fn().mockRejectedValueOnce(Object.assign(new Error('x'), { safe: true })).mockResolvedValue(undefined)
    await run(model, send)
    expect(model.docs[0].welcomeEmail.state).toBe('failed')
    await run(model, send)
    expect(model.docs[0].welcomeEmail.state).toBe('sent')
  })

  it('marks an uncertain send as unsure and never retries it', async () => {
    const model = memory([waiting()])
    const send = vi.fn().mockRejectedValue(Object.assign(new Error('Check the ar@ Sent Items before sending it again.'), { safe: false }))
    expect((await run(model, send)).unsure).toBe(1)
    await run(model, send)
    await run(model, send)
    expect(send).toHaveBeenCalledOnce()
    expect(model.docs[0].welcomeEmail.state).toBe('unsure')
  })

  it('does not keep retrying an application with no usable email address', async () => {
    const model = memory([waiting({ email: '' })])
    const send = vi.fn().mockRejectedValue(Object.assign(new Error('no address'), { safe: true, stage: 'recipient' }))
    await run(model, send)
    await run(model, send)
    expect(send).toHaveBeenCalledOnce()
  })

  it('turns an old "sending" left by a crash into unsure instead of sending again', async () => {
    const old = new Date(NOW.getTime() - 60 * 60 * 1000)
    const model = memory([waiting({ welcomeEmail: { state: 'sending', attempts: 1, lastAttemptAt: old } })])
    const send = vi.fn()
    await run(model, send)
    expect(send).not.toHaveBeenCalled()
    expect(model.docs[0].welcomeEmail.state).toBe('unsure')
  })

  it('leaves a recent "sending" alone', async () => {
    const model = memory([waiting({ welcomeEmail: { state: 'sending', attempts: 1, lastAttemptAt: new Date(NOW.getTime() - 60 * 1000) } })])
    const send = vi.fn()
    await run(model, send)
    expect(send).not.toHaveBeenCalled()
    expect(model.docs[0].welcomeEmail.state).toBe('sending')
  })
})

describe('ingest and the welcome email', () => {
  const message = {
    internetMessageId: '<m1@example>',
    id: 'm1',
    subject: 'Fleet got a new submission',
    from: { emailAddress: { address: 'info@wix-forms.com' } },
    receivedDateTime: '2026-12-18T14:00:00Z',
    body: { content: 'Submission summary:\nYour Email\njane@example.test\n' },
  }
  const model = () => ({ exists: vi.fn().mockResolvedValue(false), create: vi.fn().mockResolvedValue({}) })

  it('queues the welcome email for a new application only when the switch is on', async () => {
    const on = model()
    await ingestMessage(message, { model: on, welcome: true })
    expect(on.create.mock.calls[0][0].welcomeEmail).toEqual({ state: 'pending' })
    const off = model()
    await ingestMessage(message, { model: off, welcome: false })
    expect(off.create.mock.calls[0][0].welcomeEmail).toEqual({ state: 'none' })
  })

  it('does not queue anything for an application it already has', async () => {
    const seen = { exists: vi.fn().mockResolvedValue(true), create: vi.fn() }
    expect(await ingestMessage(message, { model: seen, welcome: true })).toBe('duplicate')
    expect(seen.create).not.toHaveBeenCalled()
  })
})
