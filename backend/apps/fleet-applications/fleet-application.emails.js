// The three emails sent to the applicant when AR makes a decision.
// Wording is deliberately empty until AR supplies it: while a template is null
// the decision buttons refuse to act, so nothing half-written is ever sent.

const TEMPLATES = {
  approved: null, // ({ app, customerId }) => ({ subject, html })
  declined: null, // ({ app }) => ({ subject, html })
  extended: null, // ({ app }) => ({ subject, html })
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
