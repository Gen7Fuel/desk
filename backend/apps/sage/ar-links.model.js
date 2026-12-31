const mongoose = require('mongoose')

// Which Intacct customer a CStoreOffice / Kardpoll customer name is billed to.
// csoCustomerId is the CStoreOffice record, which keeps its id when renamed.
const schema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  csoCustomerId: { type: String, default: '' },
  sageCustomerId: { type: String, required: true },
  sageCustomerName: { type: String, default: '' },
  updatedBy: String,
}, { timestamps: true })

module.exports = mongoose.models.ArCustomerLink || mongoose.model('ArCustomerLink', schema)
