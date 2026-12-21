const { TEMPLATES, escapeHtml, isEmailReady, renderEmail } = require('./fleet-application.emails')

describe('emails', () => {
  it('can send all three emails', () => {
    for (const kind of ['approved', 'declined', 'extended']) expect(isEmailReady(kind, TEMPLATES)).toBe(true)
    expect(renderEmail('nothing', {}, TEMPLATES)).toBeNull()
  })

  it('with no cards the approval email has no letter and does not mention one', () => {
    const email = renderEmail('approved', { app: { name: 'Jane Example', companyName: 'Example Haulage Ltd', approval: { station: 'Springfield', creditLimit: null, cards: [] } } })
    expect(email.html).toContain('has been approved and activated')
    expect(email.html).not.toContain('attached letter')
    expect(email.attachments.map((a) => a.name)).toEqual(['image001.png'])
  })

  it('writes the approval email with the logo and this customer\'s welcome letter', () => {
    const app = {
      name: 'Jane Example',
      companyName: 'Example Haulage Ltd',
      approval: { station: 'Springfield', creditLimit: 5000, cards: [{ number: '7776890000001901', driverName: 'Jane', vehicle: 'AB1', makeModel: 'Ford' }] },
    }
    const email = renderEmail('approved', { app })
    expect(email.subject).toBe('New Gen7 LP BAP Customer Account Information')
    expect(email.html).toContain('Good Day Jane Example,')
    expect(email.html).toContain('has been approved and activated')
    expect(email.attachments.map((a) => a.name)).toEqual(['image001.png', 'Station Fleet Customer Welcome Letter.docx'])
    expect(Buffer.from(email.attachments[1].contentBytes, 'base64').subarray(0, 2).toString()).toBe('PK')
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
