// @vitest-environment jsdom
import { StrictMode } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Route } from '@/routes/(auth)/login'

const { navigate, search } = vi.hoisted(() => ({
  navigate: vi.fn(),
  search: { sso: undefined as 'complete' | 'failed' | undefined },
}))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useSearch: () => search,
  }),
  useRouter: () => ({ navigate }),
}))

function renderLogin() {
  const Login = Route.options.component!
  return render(
    <StrictMode>
      <Login />
    </StrictMode>,
  )
}

beforeEach(() => {
  navigate.mockReset()
  localStorage.clear()
  search.sso = undefined
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('offers TheHub as the only way to sign in', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => Response.json({ enabled: true })))
  renderLogin()

  const link = await screen.findByRole('link', { name: 'Continue with TheHub' })
  expect(link.getAttribute('href')).toBe('/api/auth/sso/start')
  expect(screen.queryByLabelText('Password')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})

it('consumes the browser handoff once under StrictMode', async () => {
  search.sso = 'complete'
  const fetch = vi.fn((url: string, _init?: RequestInit) => Promise.resolve(
    url === '/api/auth/sso/complete'
      ? Response.json({ token: 'synthetic-desk-token' })
      : Response.json({ enabled: true }),
  ))
  vi.stubGlobal('fetch', fetch)
  renderLogin()

  await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/', replace: true }))
  expect(fetch.mock.calls.filter(([url]) => url === '/api/auth/sso/complete')).toEqual([
    ['/api/auth/sso/complete', { method: 'POST', credentials: 'same-origin' }],
  ])
  expect(localStorage.getItem('token')).toBe('synthetic-desk-token')
})

it('returns to an actionable login state when the handoff has expired', async () => {
  search.sso = 'complete'
  vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(
    url === '/api/auth/sso/complete'
      ? new Response(null, { status: 401 })
      : Response.json({ enabled: true }),
  )))
  renderLogin()

  await waitFor(() => expect(navigate).toHaveBeenCalledWith({
    to: '/login',
    search: { sso: 'failed' },
    replace: true,
  }))
  expect(localStorage.getItem('token')).toBeNull()
})

it('says so when sign-in is unavailable', async () => {
  vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => Response.json({ enabled: false })))
  renderLogin()

  expect((await screen.findByRole('alert')).textContent).toContain('Sign-in is unavailable')
  expect(screen.queryByRole('link')).toBeNull()
})
