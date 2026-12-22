import { createFileRoute, redirect } from '@tanstack/react-router'
import { can } from '@/lib/permissions'
import { FleetApplicationsPanel } from '@/components/custom/FleetApplicationsPanel'

export const Route = createFileRoute('/_appbar/_sidebar/hub/fleet-applications')(
  {
    component: FleetApplicationsPanel,
    beforeLoad: () => {
      if (
        typeof window !== 'undefined' &&
        !can('fleet.fleetApplications', 'read')
      ) {
        throw redirect({ to: '/' })
      }
    },
  },
)
