import { createFileRoute, redirect, useRouter } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { getTokenPayload } from '@/lib/permissions'

export const Route = createFileRoute('/(auth)/login')({
  validateSearch: (search: Record<string, unknown>): { sso?: 'complete' | 'failed' } => ({
    sso: search.sso === 'complete' || search.sso === 'failed' ? search.sso : undefined,
  }),
  beforeLoad: ({ search }) => {
    if (typeof window === 'undefined' || search.sso === 'complete') return
    const payload = getTokenPayload()
    if (payload?.permissions && (!payload.exp || payload.exp > Date.now() / 1000)) {
      throw redirect({ to: '/' })
    }
    localStorage.removeItem('token')
  },
  component: RouteComponent,
})

function RouteComponent() {
  const router = useRouter()
  const { sso } = Route.useSearch()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [ssoEnabled, setSsoEnabled] = useState(false)
  const [finishingSso, setFinishingSso] = useState(sso === 'complete')
  const completingSso = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    void fetch('/api/auth/sso/status', { signal: controller.signal })
      .then(async (response) => {
        if (response.ok) setSsoEnabled((await response.json()).enabled === true)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (sso !== 'complete' || completingSso.current) return
    completingSso.current = true

    async function completeSso() {
      try {
        const response = await fetch('/api/auth/sso/complete', {
          method: 'POST',
          credentials: 'same-origin',
        })
        if (!response.ok) throw new Error('SSO handoff failed')
        const data = await response.json()
        if (typeof data.token !== 'string' || !data.token) {
          throw new Error('Missing Desk session')
        }
        localStorage.setItem('token', data.token)
        await router.navigate({ to: '/', replace: true })
      } catch {
        setFinishingSso(false)
        await router.navigate({ to: '/login', search: { sso: 'failed' }, replace: true })
      }
    }

    void completeSso()
  }, [router, sso])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (finishingSso) return
    setError(null)
    setLoading(true)
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        setError(body?.message ?? 'Invalid email or password.')
        return
      }
      const data = await res.json()
      localStorage.setItem('token', data.token)
      await router.navigate({ to: '/' })
    } catch {
      setError('Network error. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="w-full max-w-sm rounded-lg border bg-card p-8 shadow-sm">
        <h1 className="mb-6 text-2xl font-semibold tracking-tight">Sign in</h1>
        {finishingSso && <p role="status">Finishing sign-in with TheHub…</p>}
        {sso === 'failed' && !error && (
          <p role="alert" className="mb-4 text-sm text-destructive">
            TheHub sign-in could not be completed. Try again or sign in with your password.
          </p>
        )}
        {ssoEnabled && !finishingSso && (
          <a
            href="/api/auth/sso/start"
            className="mb-5 block rounded-md border px-4 py-2 text-center text-sm font-medium hover:bg-accent"
          >
            Continue with TheHub
          </a>
        )}
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="email" className="text-sm font-medium">
              Email
            </label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="rounded-md border bg-background px-3 py-2 text-sm outline-none ring-offset-background focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="password" className="text-sm font-medium">
              Password
            </label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="rounded-md border bg-background px-3 py-2 text-sm outline-none ring-offset-background focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <button
            type="submit"
            disabled={loading || finishingSso}
            className="mt-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          >
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  )
}
