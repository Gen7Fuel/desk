const mongoose = require('mongoose')

const ssoAttemptSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
  state: String,
  nonce: String,
  verifier: String,
  userId: mongoose.Schema.Types.ObjectId,
  issuer: String,
  subject: String,
  externalToken: String,
}, { versionKey: false })

module.exports = mongoose.model('SsoAttempt', ssoAttemptSchema)
