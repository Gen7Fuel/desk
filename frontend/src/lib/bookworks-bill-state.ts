// What to call a bill state read from Intacct.
export function billStateLabel(state?: string): string {
  switch (state) {
    case undefined:
    case 'draft':
      return 'Draft (not posted)'
    case 'posted':
      return 'Posted'
    case 'paid':
      return 'Paid'
    case 'partiallyPaid':
      return 'Partially paid'
    case 'reversed':
      return 'Reversed'
    case 'reversal':
      return 'Reversal'
    case 'unknown':
      return 'Status could not be checked right now'
    default:
      return state
  }
}
