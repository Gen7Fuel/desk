import { Outlet, createFileRoute, useLocation } from '@tanstack/react-router'
import { can } from '@/lib/permissions'
import { SidebarNavLinks } from '@/components/sidebar'

const sidebarLinks: Record<
  string,
  Array<{
    label: string
    path: string
    permission: string
    matchChildren?: boolean
  }>
> = {
  cipher: [
    { label: 'Lock', path: '/cipher/lock', permission: 'cipher.lock' },
    { label: 'Unlock', path: '/cipher/unlock', permission: 'cipher.unlock' },
  ],
  settings: [
    { label: 'Users', path: '/settings/users', permission: 'settings.users' },
    { label: 'Roles', path: '/settings/roles', permission: 'settings.roles' },
    {
      label: 'Activity Log',
      path: '/settings/logs',
      permission: 'settings.logs',
    },
  ],
  hub: [
    { label: 'CDN Panel', path: '/hub/cdn', permission: 'hub.cdn' },
    { label: 'Payables', path: '/hub/payables', permission: 'hub.payables' },
    {
      label: 'Receivables',
      path: '/hub/receivables',
      permission: 'hub.receivables',
    },
    {
      label: 'Cash Management',
      path: '/hub/cash-management',
      permission: 'hub.cashManagement',
    },
    {
      label: 'Cash Rec',
      path: '/hub/cash-rec',
      permission: 'hub.cashRec',
    },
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
    {
      label: 'A/R Paid Report',
      path: '/hub/ar-paid-report',
      permission: 'hub.arPaidReport',
    },
    {
      label: 'Shifts',
      path: '/hub/shifts',
      permission: 'hub.shifts',
    },
    {
      label: 'POS Daily Reports',
      path: '/hub/pos-reports',
      permission: 'hub.shifts',
    },
    {
      label: 'Intacct',
      path: '/hub/intacct',
      permission: 'hub.intacct',
      matchChildren: true,
    },
  ],
  academy: [
    {
      label: 'Courses',
      path: '/academy/courses/',
      permission: 'academy.courses',
    },
    {
      label: 'Employees',
      path: '/academy/employees',
      permission: 'academy.employees',
    },
    {
      label: 'Completions',
      path: '/academy/completions',
      permission: 'academy.completions',
    },
    {
      label: 'Media',
      path: '/academy/media',
      permission: 'academy.courses',
    },
  ],
  reports: [
    {
      label: 'Narrative Summary',
      path: '/reports/narrative',
      permission: 'reports.narrative',
    },
  ],
  projects: [
    {
      label: 'All Projects',
      path: '/projects/',
      permission: 'projects',
    },
  ],
}

export const Route = createFileRoute('/_appbar/_sidebar')({
  component: RouteComponent,
})

function RouteComponent() {
  const location = useLocation()
  const section = location.pathname.split('/')[1] ?? ''
  const links = (sidebarLinks[section] ?? []).filter((l) =>
    can(l.permission, 'read'),
  )

  return (
    <div className="flex h-full">
      <SidebarNavLinks links={links} />
      <div className="flex-1 overflow-auto">
        <Outlet />
      </div>
    </div>
  )
}
