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

    // When each decision email was sent. A value means it must never be sent again.
    emailsSent: {
      approved: { type: Date, default: null },
      declined: { type: Date, default: null },
      extended: { type: Date, default: null },
    },

    status: { type: String, enum: ['new', 'approved', 'rejected'], default: 'new' },
    notes: { type: String, default: '' },
    reviewedBy: { type: String, default: '' },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true },
)

module.exports = mongoose.model('FleetApplication', FleetApplicationSchema)
