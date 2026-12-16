import { describe, expect, it } from 'vitest'
import { getPayablePaymentMethods } from './payable-payment-methods'

describe('getPayablePaymentMethods', () => {
  it.each(['Cash Account', 'Cash Account - Rankin', '  cAsH aCcOuNt West'])(
    'offers Safe, Till, and Bank for %s',
    (vendorName) => {
      expect(getPayablePaymentMethods(vendorName)).toEqual([
        'safe',
        'till',
        'bank',
      ])
    },
  )

  it.each(['Regular Vendor', 'West Cash Account'])(
    'preserves the standard options for %s',
    (vendorName) => {
      expect(getPayablePaymentMethods(vendorName)).toEqual([
        'safe',
        'till',
        'cheque',
        'on_account',
        'other',
      ])
    },
  )
})
