const { ingestMessage } = require('./fleet-application.ingest')

const BODY = [
  'Submission summary:',
  'Your Name:\n\nJane Example',
  'Your Email:\n\njane@example.test',
  'Company name:\n\nExample Ltd',
  'Number of Vehicles:\n\n3',
  'View Submissions',
].join('\n\n')

function message(overrides = {}) {
  return {
    id: 'graph-id-1',
    internetMessageId: '<abc@example.test>',
    subject: 'Fleet got a new submission',
    from: { emailAddress: { address: 'info@wix-forms.com' } },
    receivedDateTime: '2026-12-17T17:54:07Z',
    body: { content: BODY },
    ...overrides,
  }
}

function fakeModel({ existing = false, createError = null } = {}) {
  return {
    exists: vi.fn().mockResolvedValue(existing ? { _id: 'x' } : null),
    create: vi.fn().mockImplementation(async () => {
      if (createError) throw createError
    }),
  }
}

describe('ingestMessage', () => {
  it('creates an application from a matching email', async () => {
    const model = fakeModel()
    expect(await ingestMessage(message(), { model })).toBe('created')
    const doc = model.create.mock.calls[0][0]
    expect(doc).toMatchObject({
      messageId: '<abc@example.test>',
      name: 'Jane Example',
      email: 'jane@example.test',
      companyName: 'Example Ltd',
      vehicles: 3,
    })
    expect(doc.receivedAt).toEqual(new Date('2026-12-17T17:54:07Z'))
  })

  it('ignores mail from anyone else', async () => {
    const model = fakeModel()
    const other = message({ from: { emailAddress: { address: 'someone@example.test' } } })
    expect(await ingestMessage(other, { model })).toBe('ignored')
    expect(model.create).not.toHaveBeenCalled()
  })

  it('ignores a different subject from the same sender', async () => {
    const model = fakeModel()
    expect(await ingestMessage(message({ subject: 'Contact got a new submission' }), { model })).toBe('ignored')
    expect(model.create).not.toHaveBeenCalled()
  })

  it('matches the sender regardless of letter case', async () => {
    const model = fakeModel()
    const upper = message({ from: { emailAddress: { address: 'Info@Wix-Forms.com' } } })
    expect(await ingestMessage(upper, { model })).toBe('created')
  })

  it('skips an email it has already stored', async () => {
    const model = fakeModel({ existing: true })
    expect(await ingestMessage(message(), { model })).toBe('duplicate')
    expect(model.create).not.toHaveBeenCalled()
  })

  it('treats a race on the unique id as a duplicate', async () => {
    const model = fakeModel({ createError: Object.assign(new Error('dup'), { code: 11000 }) })
    expect(await ingestMessage(message(), { model })).toBe('duplicate')
  })

  it('falls back to the Graph id when there is no internet message id', async () => {
    const model = fakeModel()
    await ingestMessage(message({ internetMessageId: undefined }), { model })
    expect(model.create.mock.calls[0][0].messageId).toBe('graph-id-1')
  })

  it('still creates the application, with warnings, when the body is unreadable', async () => {
    const model = fakeModel()
    expect(await ingestMessage(message({ body: { content: 'nothing useful' } }), { model })).toBe('created')
    expect(model.create.mock.calls[0][0].warnings.length).toBeGreaterThan(0)
  })

  it('passes other database errors up', async () => {
    const model = fakeModel({ createError: new Error('db down') })
    await expect(ingestMessage(message(), { model })).rejects.toThrow('db down')
  })
})
