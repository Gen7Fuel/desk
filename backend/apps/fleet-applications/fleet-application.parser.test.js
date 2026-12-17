const { isFleetApplicationSubject, parseFleetApplicationBody } = require('./fleet-application.parser')

const ZW = '\u200c \u200c \u200c'

function wixBody(overrides = {}) {
  const f = {
    'Your Name': 'Jane Example',
    'Your Email': 'jane@example.test',
    'Your Phone': '+1 555-010-0100',
    'Company name': 'Example Haulage Ltd',
    'Are you part of a First Nations company, or First Nations Band?': 'Yes',
    'If yes, please include a Band number': '123',
    'Number of Vehicles': '8',
    'Main Station': 'Springfield, BC',
    ...overrides,
  }
  const summary = Object.entries(f)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `${k}:\n\n${v}`)
    .join('\n\n')
  return [
    '\nFrom: Gen7 Website <info@wix-forms.com>',
    'Subject: Fleet got a new submission',
    `A site visitor just submitted your form Fleet ${ZW}`,
    "Can't see this message? View in browser<https://example.test/x?w=abc>",
    'Submission summary:',
    '',
    summary,
    'View Submissions<https://example.test/y>',
    '',
    'If you think this submission is suspicious, report it as spam.',
  ].join('\n')
}

describe('isFleetApplicationSubject', () => {
  it.each([
    'Fleet got a new submission',
    'FW: Fleet got a new submission',
    'Fwd: FW: Fleet got a new submission',
    '  fleet got a new submission ',
  ])('accepts %s', (s) => expect(isFleetApplicationSubject(s)).toBe(true))

  it.each(['Fleet got a new submission - spam', 'Contact got a new submission', '', undefined])(
    'rejects %s',
    (s) => expect(isFleetApplicationSubject(s)).toBe(false),
  )
})

describe('parseFleetApplicationBody', () => {
  it('reads every field from a plain-text body', () => {
    const { fields, extraFields, warnings } = parseFleetApplicationBody(wixBody())
    expect(fields).toEqual({
      name: 'Jane Example',
      email: 'jane@example.test',
      phone: '+1 555-010-0100',
      companyName: 'Example Haulage Ltd',
      firstNations: true,
      bandNumber: '123',
      vehicles: 8,
      vehiclesRaw: '8',
      mainStation: 'Springfield, BC',
    })
    expect(extraFields).toEqual([])
    expect(warnings).toEqual([])
  })

  it('does not take the notification header or footer as field values', () => {
    const { fields } = parseFleetApplicationBody(wixBody())
    expect(fields.mainStation).toBe('Springfield, BC')
    expect(JSON.stringify(fields)).not.toMatch(/wix-forms|spam|View Submissions/i)
  })

  it('reads an HTML body', () => {
    const html =
      '<html><body><p>Submission summary:</p>' +
      '<p><b>Your Name:</b></p><p>Jane &amp; Co</p>' +
      '<p><b>Your Email:</b></p><p>jane@example.test</p>' +
      '<p><b>Company name:</b></p><p>Example Ltd</p>' +
      '<p>View Submissions</p></body></html>'
    const { fields, warnings } = parseFleetApplicationBody(html)
    expect(fields.name).toBe('Jane & Co')
    expect(fields.companyName).toBe('Example Ltd')
    expect(warnings).toEqual([])
  })

  it('reads a forwarded email with quoted headers and an extra signature', () => {
    const body = `Please see below\n\nSent from my phone\n${wixBody()}\n\nThanks,\nMarketing`
    const { fields } = parseFleetApplicationBody(body)
    expect(fields.companyName).toBe('Example Haulage Ltd')
    expect(fields.vehicles).toBe(8)
  })

  it('handles fields in a different order', () => {
    const body = [
      'Submission summary:',
      'Company name:\n\nZed Ltd',
      'Your Email:\n\nz@example.test',
      'Your Name:\n\nZed',
    ].join('\n\n')
    const { fields } = parseFleetApplicationBody(body)
    expect(fields.name).toBe('Zed')
    expect(fields.email).toBe('z@example.test')
    expect(fields.companyName).toBe('Zed Ltd')
  })

  it('treats a No answer as false and keeps the band number blank', () => {
    const { fields } = parseFleetApplicationBody(
      wixBody({
        'Are you part of a First Nations company, or First Nations Band?': 'No',
        'If yes, please include a Band number': null,
      }),
    )
    expect(fields.firstNations).toBe(false)
    expect(fields.bandNumber).toBe('')
  })

  it('warns, and still returns the rest, when a required field is missing', () => {
    const { fields, warnings } = parseFleetApplicationBody(wixBody({ 'Company name': null }))
    expect(fields.companyName).toBe('')
    expect(fields.name).toBe('Jane Example')
    expect(warnings).toContain('Missing Company name')
  })

  it('warns on a vehicle count that is not a number but keeps the raw text', () => {
    const { fields, warnings } = parseFleetApplicationBody(wixBody({ 'Number of Vehicles': 'about ten' }))
    expect(fields.vehicles).toBeNull()
    expect(fields.vehiclesRaw).toBe('about ten')
    expect(warnings.some((w) => w.includes('Number of Vehicles'))).toBe(true)
  })

  it('warns on an unreadable First Nations answer', () => {
    const { fields, warnings } = parseFleetApplicationBody(
      wixBody({ 'Are you part of a First Nations company, or First Nations Band?': 'Maybe' }),
    )
    expect(fields.firstNations).toBeNull()
    expect(warnings.some((w) => w.includes('First Nations'))).toBe(true)
  })

  it('warns on an invalid email address', () => {
    const { warnings } = parseFleetApplicationBody(wixBody({ 'Your Email': 'not-an-email' }))
    expect(warnings.some((w) => w.includes('Email'))).toBe(true)
  })

  it('keeps a new, unknown question instead of dropping it', () => {
    const { fields, extraFields } = parseFleetApplicationBody(wixBody({ 'Preferred Fuel': 'Diesel' }))
    expect(fields.name).toBe('Jane Example')
    expect(extraFields).toEqual([{ label: 'Preferred Fuel', value: 'Diesel' }])
  })

  it('joins an answer that wraps onto several lines', () => {
    const { fields } = parseFleetApplicationBody(wixBody({ 'Main Station': 'Springfield,\nBC' }))
    expect(fields.mainStation).toBe('Springfield, BC')
  })

  it('returns warnings, not an exception, for an empty or unrelated body', () => {
    expect(parseFleetApplicationBody('').warnings.length).toBeGreaterThan(0)
    expect(parseFleetApplicationBody(undefined).fields.name).toBe('')
    expect(parseFleetApplicationBody('hello there').fields.email).toBe('')
  })
})
