export const fleetLinks = [
  {
    label: 'Fleet Cards',
    path: '/hub/fleet-cards',
    permission: 'hub.fleetCards',
  },
  {
    label: 'Fleet Customers',
    path: '/hub/fleet-customers',
    permission: 'hub.fleetCustomers',
  },
  {
    label: 'Fleet Applications',
    path: '/hub/fleet-applications',
    permission: 'hub.fleetApplications',
  },
  {
    label: 'AR Customers',
    path: '/hub/ar-customers',
    permission: 'hub.arCustomers',
  },
  {
    label: 'Fleet Card Compliance',
    path: '/hub/fleet-card-compliance',
    permission: 'hub.fleetCardCompliance',
  },
  {
    label: 'PO Card Check Log',
    path: '/hub/po-card-check-log',
    permission: 'hub.fleetCardCompliance',
  },
] as const

export function isFleetPath(pathname: string) {
  return fleetLinks.some(
    ({ path }) => pathname === path || pathname.startsWith(`${path}/`),
  )
}
