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
  const [ssoStatus, setSsoStatus] = useState<'checking' | 'enabled' | 'unavailable'>('checking')
  const [finishingSso, setFinishingSso] = useState(sso === 'complete')
  const completingSso = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    void fetch('/api/auth/sso/status', { signal: controller.signal })
      .then(async (response) => {
        const enabled = response.ok && (await response.json()).enabled === true
        setSsoStatus(enabled ? 'enabled' : 'unavailable')
      })
      .catch(() => {
        if (!controller.signal.aborted) setSsoStatus('unavailable')
      })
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

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="w-full max-w-sm rounded-lg border bg-card p-8 shadow-sm">
        <h1 className="mb-6 text-2xl font-semibold tracking-tight">Sign in</h1>
        {finishingSso && <p role="status">Finishing sign-in with TheHub…</p>}
        {sso === 'failed' && (
          <p role="alert" className="mb-4 text-sm text-destructive">
            TheHub sign-in could not be completed. Try again. If it keeps failing, ask an
            administrator to check that you are in Desk with a role.
          </p>
        )}
        {ssoStatus === 'unavailable' && !finishingSso && (
          <p role="alert" className="text-sm text-destructive">
            Sign-in is unavailable right now. Try again in a few minutes.
          </p>
        )}
        {ssoStatus === 'enabled' && !finishingSso && (
          <a
            href="/api/auth/sso/start"
            className="block rounded-md bg-primary px-4 py-2 text-center text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Continue with TheHub
          </a>
        )}
      </div>
    </div>
  )
}
