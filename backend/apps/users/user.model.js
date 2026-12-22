const mongoose = require('mongoose')
const { normalizeFleetPermissions } = require('../../lib/permissions')

const SsoIdentitySchema = new mongoose.Schema({
  issuer: { type: String, required: true, maxlength: 512 },
  subject: { type: String, required: true, maxlength: 255 },
}, { _id: false })

const UserSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, trim: true, lowercase: true },
  role: { type: String, default: null },
  permissionOverrides: { type: mongoose.Schema.Types.Mixed, default: {} },
  ssoIdentity: SsoIdentitySchema,
}, { timestamps: true })

UserSchema.index({ 'ssoIdentity.issuer': 1, 'ssoIdentity.subject': 1 }, {
  unique: true,
  partialFilterExpression: {
    'ssoIdentity.issuer': { $type: 'string' },
    'ssoIdentity.subject': { $type: 'string' },
  },
})

UserSchema.pre('validate', function () {
  const normalized = normalizeFleetPermissions(this.permissionOverrides)
  if (normalized !== this.permissionOverrides) this.permissionOverrides = normalized
})

module.exports = mongoose.model('User', UserSchema)
