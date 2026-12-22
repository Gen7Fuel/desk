// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Route as Appbar } from '@/routes/_appbar'
import { Route as Sidebar } from '@/routes/_appbar/_sidebar'

vi.mock('@/lib/hubSocket', () => ({ disconnectHubSupportSocket: vi.fn() }))
vi.mock('@/components/support-panel', () => ({
  SupportPanel: () => null,
  useSupportTickets: () => ({ openCount: 0 }),
}))

const fleetPages = {
  '/hub/fleet-cards': 'Fleet Cards',
  '/hub/fleet-customers': 'Fleet Customers',
  '/hub/fleet-applications': 'Fleet Applications',
  '/hub/ar-customers': 'AR Customers',
  '/hub/fleet-card-compliance': 'Fleet Card Compliance',
  '/hub/po-card-check-log': 'PO Card Check Log',
}

afterEach(() => {
  cleanup()
  localStorage.removeItem('token')
  vi.restoreAllMocks()
})

function renderDesk(
  pathname: string,
  grants: Array<string>,
  fleet?: Record<string, { read: boolean } | boolean>,
) {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  const hub = Object.fromEntries(grants.map((grant) => [grant, { read: true }]))
  const payload = btoa(
    JSON.stringify({ permissions: { hub: { read: true, ...hub }, fleet } }),
  )
  localStorage.setItem('token', `test.${payload}.test`)

  const root = createRootRoute()
  const appbar = createRoute({
    getParentRoute: () => root,
    id: 'appbar',
    component: Appbar.options.component,
  })
  const sidebar = createRoute({
    getParentRoute: () => appbar,
    id: 'sidebar',
    component: Sidebar.options.component,
  })
  const pages = Object.keys({ '/hub/cdn': 'CDN Panel', ...fleetPages }).map(
    (path) => createRoute({ getParentRoute: () => sidebar, path }),
  )
  const router = createRouter({
    routeTree: root.addChildren([
      appbar.addChildren([sidebar.addChildren(pages)]),
    ]),
    history: createMemoryHistory({ initialEntries: [pathname] }),
  })
  render(<RouterProvider router={router} />)
  return router
}

describe('Fleet navigation', () => {
  it('moves all six modules from the Hub pane to the Fleet pane', async () => {
    const router = renderDesk('/hub/cdn', [
      'cdn',
      'fleetCards',
      'fleetCustomers',
      'fleetApplications',
      'arCustomers',
      'fleetCardCompliance',
    ])
    const hubPane = await screen.findByRole('complementary')
    expect(
      within(hubPane)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['CDN Panel'])

    fireEvent.click(screen.getByRole('link', { name: 'Fleet' }))
    await screen.findByRole('link', { name: 'Fleet Cards' })
    expect(router.state.location.pathname).toBe('/hub/fleet-cards')
    expect(
      within(screen.getByRole('complementary'))
        .getAllByRole('link')
        .map((link) => [link.getAttribute('href'), link.textContent]),
    ).toEqual(Object.entries(fleetPages))
  })

  it('selects Fleet on a direct link and lists the permitted modules', async () => {
    renderDesk('/hub/po-card-check-log', ['fleetCardCompliance'])
    const pane = await screen.findByRole('complementary')
    const fleet = screen.getByRole('link', { name: 'Fleet' })
    expect(fleet.getAttribute('href')).toBe('/hub/fleet-card-compliance')
    expect(fleet.classList.contains('bg-accent/80')).toBe(true)
    expect(
      within(pane)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Fleet Card Compliance', 'PO Card Check Log'])
  })

  it('hides Fleet when the user cannot read any of its modules', async () => {
    renderDesk('/hub/cdn', ['cdn'])
    await screen.findByRole('link', { name: 'CDN Panel' })
    expect(screen.queryByRole('link', { name: 'Fleet' })).toBeNull()
  })

  it('shows the PO log independently and honors a canonical compliance denial', async () => {
    renderDesk(
      '/hub/po-card-check-log',
      ['fleetCards', 'fleetCardCompliance'],
      {
        fleetCards: false,
        fleetCardCompliance: { read: false },
        poCardCheckLog: { read: true },
      },
    )
    const pane = await screen.findByRole('complementary')
    expect(
      screen.getByRole('link', { name: 'Fleet' }).getAttribute('href'),
    ).toBe('/hub/po-card-check-log')
    expect(
      within(pane)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['PO Card Check Log'])
  })
})
