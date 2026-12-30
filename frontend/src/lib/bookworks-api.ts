import { apiFetch } from '@/lib/api'

export type BookworksDistribution = {
  glAccountCode: string | null
  costCenterCode: string | null
  debitOrCredit: string | null
  description: string | null
  amount: number | null
}

export type BookworksInvoice = {
  id: number
  invoiceNumber: string
  vendorCode: string | null
  vendorName: string | null
  invoiceDate: string | null
  dueDate: string | null
  discountDate: string | null
  description: string | null
  totalAmount: number | null
  posted: boolean | null
  distributions: Array<BookworksDistribution>
}

export type BookworksSearch = {
  invoiceNumber: string
  offset: number
  pageSize: number
  hasMore: boolean
  invoices: Array<BookworksInvoice>
  warnings: Array<string>
}

export async function searchBookworksInvoices(
  invoiceNumber: string,
  offset = 0,
  signal?: AbortSignal,
): Promise<BookworksSearch> {
  const query = new URLSearchParams({ invoiceNumber, offset: String(offset) })
  const response = await apiFetch(`/api/bookworks/invoices?${query}`, {
    signal,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(
      body?.message || 'Could not search Bookworks invoices. Please retry.',
    )
  }
  return response.json()
}

export type IntacctVendor = { id: string; key: string; name: string }
export type BookworksEntityId = 'T010' | 'A210'
export type BookworksMapping = { vendorId: string; vendorName: string }
export type BookworksContext = {
  entityId: BookworksEntityId
  company: string
  mapping: BookworksMapping | null
  entry: {
    status: 'creating' | 'created' | 'failed' | 'uncertain'
    billKey: string | null
    entityId: BookworksEntityId
    // Where the bill is in Intacct now (read live): draft, posted, paid ...,
    // 'deleted' when Intacct no longer has it, 'unknown' when Intacct could not be asked.
    billState?: string
  } | null
}

export type BookworksPreview = {
  invoiceId: number
  invoiceNumber: string
  entityId: BookworksEntityId
  company: string
  currency: 'CAD'
  vendor: IntacctVendor
  cogsType: 'fuel' | 'freight'
  cogsAccount: string
  invoiceDate: string
  postingDate: string
  dueDate: string
  costCents: number
  hstCents: number
  hstAccount: string
  totalCents: number
  // Every Bookworks record combined on this bill.
  recordIds?: Array<number>
  // Freight records and ledger adjustments, listed apart from the COGS line.
  // A credit adjustment already subtracted from hstCents.
  adjustmentCreditCents?: number
  extraLines?: Array<{ kind: 'freight' | 'adjustment'; account: string; cents: number }>
  hash: string
}
async function intacctRequest<T>(
  path: string,
  entityId: BookworksEntityId,
  init: RequestInit = {},
  filters: Record<string, string> = {},
): Promise<T> {
  const query = new URLSearchParams({ ...filters, entityId })
  const response = await apiFetch(`/api/bookworks${path}?${query}`, init)
  const body = await response.json().catch(() => null)
  if (!response.ok)
    throw new Error(
      body?.message || 'Bookworks Intacct request failed. Please retry.',
    )
  return body as T
}
export const bookworksIntacct = {
  context: (entityId: BookworksEntityId, id: number, signal?: AbortSignal) =>
    intacctRequest<BookworksContext>(
      '/invoices/' + id + '/intacct-context',
      entityId,
      { signal },
    ),
  vendors: (entityId: BookworksEntityId, q: string) =>
    intacctRequest<{ vendors: Array<IntacctVendor>; hasMore: boolean }>(
      '/intacct/vendors',
      entityId,
      {},
      { q },
    ),
  saveMapping: (entityId: BookworksEntityId, id: number, vendorId: string) =>
    intacctRequest<BookworksMapping>(
      '/invoices/' + id + '/vendor-mapping',
      entityId,
      { method: 'PUT', body: JSON.stringify({ vendorId }) },
    ),
  preview: (entityId: BookworksEntityId, id: number, cogsType: 'fuel' | 'freight') =>
    intacctRequest<BookworksPreview>(
      '/invoices/' + id + '/draft-preview',
      entityId,
      { method: 'POST', body: JSON.stringify({ cogsType }) },
    ),
  createDraft: (
    entityId: BookworksEntityId,
    id: number,
    cogsType: 'fuel' | 'freight',
    previewHash: string,
  ) =>
    intacctRequest<{
      billKey: string
      alreadyCreated: boolean
      entityId: BookworksEntityId
      state: string
    }>('/invoices/' + id + '/intacct-draft', entityId, {
      method: 'POST',
      body: JSON.stringify({ cogsType, previewHash }),
    }),
}
