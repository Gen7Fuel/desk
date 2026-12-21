const mongoose = require('mongoose')

const FleetApplicationSchema = new mongoose.Schema(
  {
    // Stable id of the source email. Stops the same email creating two applications.
    messageId: { type: String, required: true, unique: true },
    receivedAt: { type: Date, required: true },

    name: { type: String, default: '' },
    email: { type: String, default: '' },
    phone: { type: String, default: '' },
    companyName: { type: String, default: '' },
    firstNations: { type: Boolean, default: null },
    bandNumber: { type: String, default: '' },
    vehicles: { type: Number, default: null },
    vehiclesRaw: { type: String, default: '' },
    mainStation: { type: String, default: '' },

    extraFields: [{ _id: false, label: String, value: String }],
    warnings: { type: [String], default: [] },

    // Set when Approve creates (or links) the customer in Sage Intacct.
    sageCustomerId: { type: String, default: '' },
    sageCustomerKey: { type: String, default: '' },
    sageCustomerCreatedAt: { type: Date, default: null },

    // Typed by AR in the Approve modal (the Wix form does not collect them);
    // needed to create the customer in CStoreOffice.
    address: { type: String, default: '' },
    province: { type: String, default: '' },
    // Set when Hub has created the customer in CStoreOffice (customer # = digits of the Sage id).
    csoCustomerNumber: { type: String, default: '' },
    csoCreatedAt: { type: Date, default: null },

    // The "New Customer Account Request" email sent when the application arrives.
    // 'none' = not sent (the switch was off when it arrived), 'pending' = waiting, 'sending' = in progress,
    // 'sent', 'failed' (will retry) or 'unsure' (may have been sent: check Sent Items, never resent by itself).
    welcomeEmail: {
      state: { type: String, enum: ['none', 'pending', 'sending', 'sent', 'failed', 'unsure'], default: 'none' },
      attempts: { type: Number, default: 0 },
      lastAttemptAt: { type: Date, default: null },
      sentAt: { type: Date, default: null },
      error: { type: String, default: '' },
    },

    // Set when AR clears a line off the list (for example a repeat submission). The record is kept, so the
    // mailbox check still knows the message and does not bring it back or email the applicant again.
    clearedAt: { type: Date, default: null },
    clearedBy: { type: String, default: '' },

    // What AR typed to approve: station, credit limit, GVM account and the new cards.
    // A card with gvmCreatedAt exists in GVM and is not created again.
    approval: {
      station: { type: String, default: '' },
      csoCode: { type: String, default: '' },
      creditLimit: { type: Number, default: null },
      gvmAccount: { type: String, default: '' },
      // The account is made in GVM by the approval, not picked from the list.
      newGvmAccount: { type: Boolean, default: false },
      gvmAccountReadyAt: { type: Date, default: null },
      cards: [
        {
          _id: false,
          number: String,
          driverName: String,
          vehicle: String,
          makeModel: String,
          gvmCreatedAt: { type: Date, default: null },
        },
      ],
    },
    // The price book push to the station's registers. It runs in CStoreOffice for 2 to 10 minutes after
    // Hub starts it, so Desk asks Hub how it is going. 'unknown' means Hub lost track of it.
    pricebook: {
      jobId: { type: String, default: '' },
      state: { type: String, enum: ['idle', 'running', 'done', 'failed', 'unknown'], default: 'idle' },
      startedAt: { type: Date, default: null },
      finishedAt: { type: Date, default: null },
      checkedAt: { type: Date, default: null },
      warned: { type: Boolean, default: false },
      // false when CStoreOffice had nothing waiting to push.
      pushed: { type: Boolean, default: true },
      error: { type: String, default: '' },
    },
    // The part of an approval that runs in the background.
    approvalProgress: {
      state: { type: String, enum: ['idle', 'running', 'failed'], default: 'idle' },
      step: { type: String, default: '' },
      error: { type: String, default: '' },
      updatedAt: { type: Date, default: null },
    },

    // When each decision email was sent. A value means it must never be sent again.
    emailsSent: {
      approved: { type: Date, default: null },
      declined: { type: Date, default: null },
      extended: { type: Date, default: null },
    },

    status: { type: String, enum: ['new', 'extended', 'approved', 'declined'], default: 'new' },
    // Held briefly while a decision runs, so a double click cannot run it twice.
    decisionLockedAt: { type: Date, default: null },
    notes: { type: String, default: '' },
    reviewedBy: { type: String, default: '' },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true },
)

module.exports = mongoose.model('FleetApplication', FleetApplicationSchema)
