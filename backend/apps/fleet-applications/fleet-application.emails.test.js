const { TEMPLATES, escapeHtml, isEmailReady, renderEmail } = require('./fleet-application.emails')

describe('emails', () => {
  it('can send the decline and extend emails; approve has no wording yet', () => {
    for (const kind of ['declined', 'extended']) expect(isEmailReady(kind, TEMPLATES)).toBe(true)
    expect(isEmailReady('approved', TEMPLATES)).toBe(false)
    expect(renderEmail('approved', {}, TEMPLATES)).toBeNull()
  })

  it('writes the decline email to the applicant by name, with the logo inside it', () => {
    const email = renderEmail('declined', { app: { name: 'Rebekah <Ryan>' } })
    expect(email.subject).toBe('Your Gen7 Account Application')
    expect(email.html).toContain('Good Day Rebekah &lt;Ryan&gt;,')
    expect(email.html).toContain('we are unable to offer you a credit account')
    expect(email.html).toContain('cid:gen7-logo')
    expect(email.attachments).toEqual([expect.objectContaining({ contentId: 'gen7-logo', isInline: true })])
  })

  it('greets "Applicant" when no name was given', () => {
    expect(renderEmail('declined', { app: { name: '  ' } }).html).toContain('Good Day Applicant,')
  })

  it('writes the extension email to the applicant by name', () => {
    const email = renderEmail('extended', { app: { name: 'Cameron' } })
    expect(email.subject).toBe('New Customer Account - Application')
    expect(email.html).toContain('Good Day Cameron,')
    expect(email.html).toContain('due to some delays')
    expect(email.html).toContain('Please allow us additional time')
    expect(email.html).toContain('cid:gen7-logo')
    expect(email.attachments).toHaveLength(1)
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
