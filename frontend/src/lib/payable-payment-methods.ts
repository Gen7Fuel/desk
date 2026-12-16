const CASH_ACCOUNT_METHODS: ReadonlyArray<string> = ['safe', 'till', 'bank']
const STANDARD_METHODS: ReadonlyArray<string> = [
  'safe',
  'till',
  'cheque',
  'on_account',
  'other',
]

export function getPayablePaymentMethods(vendorName: string) {
  return vendorName.trimStart().toLowerCase().startsWith('cash account')
    ? CASH_ACCOUNT_METHODS
    : STANDARD_METHODS
}
