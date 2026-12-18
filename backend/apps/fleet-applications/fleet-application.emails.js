// The three emails sent to the applicant when AR makes a decision.
// Wording is deliberately empty until AR supplies it: while a template is null
// the decision buttons refuse to act, so nothing half-written is ever sent.

const fs = require('fs')
const path = require('path')

const LOGO_ID = 'gen7-logo'

// The signature logo, carried inside the email.
function logoAttachment() {
  return {
    name: 'image001.png',
    contentType: 'image/png',
    contentBytes: fs.readFileSync(path.join(__dirname, 'welcome-email', 'logo.png')).toString('base64'),
    isInline: true,
    contentId: LOGO_ID,
  }
}

const SIGNATURE = `<p style="font-family:Helvetica,Arial,sans-serif;font-size:10pt">Regards,</p>
<p style="font-family:Helvetica,Arial,sans-serif;font-size:10pt">--<br><b>Mario Hamilton</b><br>Accounts Receivable Dept.</p>
<p style="font-family:Helvetica,Arial,sans-serif;font-size:10pt">(289) 812-4634 Ext.110<br><br><b>Gen7 LP</b><br><br><img src="cid:${LOGO_ID}" width="163" height="66" alt="Gen7"></p>
<p style="font-family:Helvetica,Arial,sans-serif;font-size:7.5pt;color:#999999">If you are not the intended recipient, you are hereby notified that any disclosure, copying, distribution or the taking of any action in reliance on the contents of this e-mail and attachments are strictly prohibited.</p>`

// A greeting by name, the paragraphs, then the signature and logo.
function letter(app, subject, paragraphs) {
  const name = String(app.name || '').trim() || 'Applicant'
  return {
    subject,
    html: `<div style="font-family:Aptos,Helvetica,Arial,sans-serif;font-size:11pt;color:#000000">
<p>Good Day ${escapeHtml(name)},</p>
${paragraphs.map((p) => `<p>${p}</p>`).join('\n')}
${SIGNATURE}
</div>`,
    attachments: [logoAttachment()],
  }
}

function declined({ app }) {
  return letter(app, 'Your Gen7 Account Application', [
    'Having gone through our vetting process and being in receipt of your company’s credit report, we regret to inform you that due to your current credit score, which is below what we deem acceptable, we are unable to offer you a credit account with our stations at this time.',
    'We do apologize for this turn of events and wish you all the best with your business endeavors.',
  ])
}

function extended({ app }) {
  return letter(app, 'New Customer Account - Application', [
    'I must first offer my apologies for the lengthy delay in our vetting process. This is not the norm, but due to some delays in receipt of information, we have yet to finalize your account application &amp; status.',
    'Please allow us additional time to get this sorted out, and note that this has nothing to do with the information you provided. We will notify you the minute a verdict has been reached on your account with the station.',
    'Thank you again for your patience and we look forward to getting back to you as soon as possible.',
  ])
}

const TEMPLATES = {
  approved: null, // ({ app, customerId }) => ({ subject, html, attachments })
  declined,
  extended,
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function isEmailReady(kind, templates = TEMPLATES) {
  return typeof templates[kind] === 'function'
}

function renderEmail(kind, context, templates = TEMPLATES) {
  if (!isEmailReady(kind, templates)) return null
  return templates[kind](context)
}

module.exports = { TEMPLATES, escapeHtml, isEmailReady, renderEmail }
