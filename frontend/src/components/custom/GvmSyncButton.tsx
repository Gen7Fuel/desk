import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { getGvmSync, startGvmSync } from '@/lib/fleet-card-api'
import { Button } from '@/components/ui/button'

const FINISHED = ['completed', 'failed']

// Runs the Hub's GVM fleet card sync on demand and reports the result.
export function GvmSyncButton({ onFinished }: { onFinished: () => void }) {
  const [jobId, setJobId] = useState<string | null>(null)
  const start = useMutation({ mutationFn: startGvmSync, onSuccess: setJobId })
  const status = useQuery({
    queryKey: ['gvm-card-sync', jobId],
    queryFn: () => getGvmSync(jobId!),
    enabled: !!jobId,
    refetchInterval: (query) =>
      query.state.data && FINISHED.includes(query.state.data.state)
        ? false
        : 3000,
  })
  const state = status.data?.state
  const done = !!state && FINISHED.includes(state)
  const running = start.isPending || (!!jobId && !done && !status.isError)

  useEffect(() => {
    if (state === 'completed') onFinished()
    // run once per finished job
  }, [state, jobId])

  const summary = status.data?.summary
  const removed = summary?.removed
  const removalMessage = removed === undefined ? '' : `${removed} removed, `
  const message = start.error
    ? start.error.message
    : status.isError
      ? status.error.message
      : state === 'failed'
        ? `Sync failed: ${status.data?.error ?? 'see the email report'}`
        : state === 'completed' && summary
          ? `${summary.created} added, ${summary.updated} updated, ${removalMessage}${summary.review} to review`
          : running
            ? 'Reading GVM…'
            : ''

  return (
    <>
      <span className="text-xs text-muted-foreground" role="status">
        {message}
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={running}
        title="Match the shared fleet list to GVM and remove cards missing from GVM"
        onClick={() => {
          setJobId(null)
          start.mutate()
        }}
      >
        <RefreshCw className={`h-4 w-4 ${running ? 'animate-spin' : ''}`} />
        Sync from GVM
      </Button>
    </>
  )
}
