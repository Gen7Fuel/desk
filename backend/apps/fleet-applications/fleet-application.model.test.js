const FleetApplication = require('./fleet-application.model')

describe('FleetApplication model', () => {
  const base = { messageId: '<m@example.test>', receivedAt: new Date() }

  it('starts with no Sage customer and no emails sent', () => {
    const doc = new FleetApplication(base)
    expect(doc.validateSync()).toBeUndefined()
    expect(doc.sageCustomerId).toBe('')
    expect(doc.sageCustomerCreatedAt).toBeNull()
    expect(doc.emailsSent.approved).toBeNull()
    expect(doc.emailsSent.declined).toBeNull()
    expect(doc.emailsSent.extended).toBeNull()
  })

  it('requires the source message id so an email cannot be stored twice', () => {
    const doc = new FleetApplication({ receivedAt: new Date() })
    expect(doc.validateSync().errors.messageId).toBeDefined()
  })
})
