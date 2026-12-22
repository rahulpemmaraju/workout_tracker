import { useApp } from '../store'
import { Banner, Button } from '../components/Banner'

export function Setup() {
  const { createSheet, phase, error, signOut } = useApp()
  const busy = phase === 'connecting'
  return (
    <div className="flex min-h-[70vh] flex-col items-center justify-center text-center">
      <h1 className="text-2xl font-bold">Create your tracker sheet</h1>
      <p className="mt-2 max-w-sm text-muted">
        This creates a Google Sheet called <b>Workout Tracker</b> in your Drive. It comes with a 5/3/1 BBB program and an
        example squat block. Edit the Programs and Lifts tabs whenever you like.
      </p>
      {error && (
        <div className="mt-6 w-full max-w-sm text-left">
          <Banner tone="error">{error}</Banner>
        </div>
      )}
      <Button onClick={() => void createSheet()} disabled={busy} className="mt-8 px-6 py-3 text-base">
        {busy ? 'Creating…' : 'Create sheet'}
      </Button>
      <Button variant="ghost" onClick={signOut} className="mt-3">
        Sign out
      </Button>
    </div>
  )
}
