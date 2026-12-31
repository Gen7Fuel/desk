// Kardpoll ar_rows store the customer as a leading numeric code plus the
// name, e.g. "000325 GMR Construct" — strip the code before comparing.
export function kardpollCustomerName(raw: string): string {
  return raw.replace(/^\d+\s*/, '').trim()
}

// Sage, Hub and Kardpoll names are typed separately, and HTML hides a stray
// double space, so two names that look identical on screen can differ.
// Hub escapes some characters ("&amp;") that Intacct does not.
export function comparableName(name: string): string {
  return name
    .replace(/&amp;/gi, '&')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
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
