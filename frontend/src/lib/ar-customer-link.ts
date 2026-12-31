// Which Intacct customer each sale belongs to. Sales carry only a name (from
// CStoreOffice on purchase orders, from the card on Kardpoll), so a saved link
// is used first and an unambiguous name match second.
import {
  comparableName,
  kardpollCustomerName,
  matchesKardpollCustomer,
} from './ar-customer-match'

export interface SageCustomerRef {
  id: string
  name: string
}

export interface ArCustomerLink {
  _id: string
  name: string
  csoCustomerId: string
  sageCustomerId: string
}

// An entry in Hub's copy of the CStoreOffice customer list.
export interface HubCustomerRef {
  customerId: string
  name: string
}

export type SaleSource = 'PO' | 'Kardpoll'

export function buildResolver(
  customers: Array<SageCustomerRef>,
  links: Array<ArCustomerLink>,
  hubCustomers: Array<HubCustomerRef>,
) {
  const hubById = new Map(hubCustomers.map((c) => [c.customerId, c.name]))
  const linked = new Map<string, string>()
  // A renamed CStoreOffice record keeps its link under the new name.
  links.forEach((link) => {
    const current = hubById.get(link.csoCustomerId)
    if (current) linked.set(comparableName(current), link.sageCustomerId)
  })
  // A link saved for a name always wins over one carried over by a rename.
  links.forEach((link) =>
    linked.set(comparableName(link.name), link.sageCustomerId),
  )
  const known = new Set(customers.map((c) => c.id))

  // The Intacct customer id, or null when a person has to choose.
  return function resolve(
    saleName: string | null,
    source: SaleSource,
  ): string | null {
    const name =
      source === 'Kardpoll'
        ? kardpollCustomerName(saleName ?? '')
        : (saleName ?? '')
    const key = comparableName(name)
    if (!key) return null
    const saved = linked.get(key)
    if (saved) return known.has(saved) ? saved : null

    const exact = customers.filter((c) => comparableName(c.name) === key)
    if (exact.length || source === 'PO')
      return exact.length === 1 ? exact[0].id : null

    // Cards cut long names short, so a Kardpoll name may be only part of an
    // Intacct name or of a linked name.
    const partial = new Set(
      customers
        .filter((c) => matchesKardpollCustomer(name, c.name))
        .map((c) => c.id),
    )
    linked.forEach((id, linkedName) => {
      if (known.has(id) && matchesKardpollCustomer(name, linkedName))
        partial.add(id)
    })
    return partial.size === 1 ? [...partial][0] : null
  }
}
