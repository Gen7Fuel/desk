// Kardpoll ar_rows store the customer as a leading numeric code plus the
// name, e.g. "000325 GMR Construct" — strip the code before comparing.
export function kardpollCustomerName(raw: string): string {
  return raw.replace(/^\d+\s*/, '').trim()
}

// Sage, Hub and Kardpoll names are typed separately, and HTML hides a stray
// double space, so two names that look identical on screen can differ.
function comparableName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().toLowerCase()
}

export function matchesPurchaseOrderCustomer(
  orderCustomer: string | null,
  sageCustomerName: string,
): boolean {
  return (
    comparableName(orderCustomer ?? '') === comparableName(sageCustomerName)
  )
}

export function matchesKardpollCustomer(
  rawCustomer: string,
  sageCustomerName: string,
): boolean {
  const stripped = comparableName(kardpollCustomerName(rawCustomer))
  const sageName = comparableName(sageCustomerName)
  if (!stripped || !sageName) return false
  return (
    stripped === sageName ||
    stripped.includes(sageName) ||
    sageName.includes(stripped)
  )
}
