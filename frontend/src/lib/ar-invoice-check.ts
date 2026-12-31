import { apiFetch } from './api'

/**
 * Throws if the customer already has an AR Entries invoice dated in this week.
 * Also throws if Intacct cannot be asked, so that nothing is created blind.
 */
export async function assertWeekNotInvoiced({
  sageToken,
  customerId,
  weekStartDate,
  referenceContains,
  entityId,
}: {
  sageToken: string
  customerId: string
  weekStartDate: string
  referenceContains: string
  entityId?: string
}): Promise<void> {
  const [year, month, day] = weekStartDate.split('-').map(Number)
  const to = new Date(Date.UTC(year, month - 1, day + 6))
    .toISOString()
    .slice(0, 10)
  const params = new URLSearchParams({
    customerId,
    from: weekStartDate,
    to,
    referenceContains,
  })
  const res = await apiFetch(`/api/sage/period-invoice-lookup?${params}`, {
    headers: {
      'X-Sage-Token': sageToken,
      ...(entityId ? { 'X-Sage-Entity': entityId } : {}),
    },
  })
  if (!res.ok)
    throw new Error(
      'Could not check Intacct for an existing invoice, so nothing was created.',
    )
  const { invoice } = (await res.json()) as {
    invoice?: { key: string; invoiceNumber: string; state: string } | null
  }
  if (invoice)
    throw new Error(
      `This customer already has invoice ${invoice.invoiceNumber || invoice.key}${invoice.state ? ` (${invoice.state})` : ''} for this week. Nothing was created.`,
    )
}
