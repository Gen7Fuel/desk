export const fleetLinks = [
  {
    label: 'Fleet Cards',
    path: '/hub/fleet-cards',
    permission: 'fleet.fleetCards',
  },
  {
    label: 'Fleet Customers',
    path: '/hub/fleet-customers',
    permission: 'fleet.fleetCustomers',
  },
  {
    label: 'Fleet Applications',
    path: '/hub/fleet-applications',
    permission: 'fleet.fleetApplications',
  },
  {
    label: 'AR Customers',
    path: '/hub/ar-customers',
    permission: 'fleet.arCustomers',
  },
  {
    label: 'Fleet Card Compliance',
    path: '/hub/fleet-card-compliance',
    permission: 'fleet.fleetCardCompliance',
  },
  {
    label: 'PO Card Check Log',
    path: '/hub/po-card-check-log',
    permission: 'fleet.poCardCheckLog',
  },
] as const

export function isFleetPath(pathname: string) {
  return fleetLinks.some(
    ({ path }) => pathname === path || pathname.startsWith(`${path}/`),
  )
}
