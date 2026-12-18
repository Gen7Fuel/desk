const { TEMPLATES, escapeHtml, isEmailReady, renderEmail } = require('./fleet-application.emails')

describe('emails', () => {
  it('has no wording yet, so nothing is ready to send', () => {
    for (const kind of ['approved', 'declined', 'extended']) expect(isEmailReady(kind, TEMPLATES)).toBe(false)
    expect(renderEmail('approved', {}, TEMPLATES)).toBeNull()
  })

  it('renders a template once one is provided', () => {
    const templates = { approved: ({ app, customerId }) => ({ subject: `Welcome ${customerId}`, html: `<p>${escapeHtml(app.name)}</p>` }) }
    expect(isEmailReady('approved', templates)).toBe(true)
    expect(renderEmail('approved', { app: { name: 'A & B' }, customerId: 'C1' }, templates)).toEqual({ subject: 'Welcome C1', html: '<p>A &amp; B</p>' })
  })

  it('escapes HTML in applicant-supplied text', () => {
    expect(escapeHtml('<script>"x"</script>')).toBe('&lt;script&gt;&quot;x&quot;&lt;/script&gt;')
  })
})
