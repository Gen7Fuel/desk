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

    status: { type: String, enum: ['new', 'approved', 'rejected'], default: 'new' },
    notes: { type: String, default: '' },
    reviewedBy: { type: String, default: '' },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true },
)

module.exports = mongoose.model('FleetApplication', FleetApplicationSchema)
