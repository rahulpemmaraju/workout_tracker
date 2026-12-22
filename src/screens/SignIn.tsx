import { useApp } from '../store'
import { clientId } from '../lib/google/auth'
import { Banner, Button } from '../components/Banner'

export function SignIn() {
  const { signIn, phase, error } = useApp()
  return (
    <div className="flex min-h-[70vh] flex-col items-center justify-center text-center">
      <img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" className="mb-5 h-24 w-24 -rotate-6 drop-shadow-[4px_4px_0_var(--shadow)]" />
      <h1 className="text-4xl font-bold tracking-tight">Workout Tracker</h1>
      <p className="mt-2 max-w-sm text-muted">
        Program tracker backed by Google Sheets
      </p>
      {error && (
        <div className="mt-6 w-full max-w-sm text-left">
          <Banner tone="error">{error}</Banner>
        </div>
      )}
      {!clientId ? (
        <div className="mt-6 max-w-sm text-left">
          <Banner tone="warn">
            <code>VITE_GOOGLE_CLIENT_ID</code> isn't set. Copy <code>.env.example</code> to <code>.env.local</code> and add
            your OAuth client ID (see README).
          </Banner>
        </div>
      ) : (
        <Button onClick={signIn} disabled={phase === 'connecting'} className="mt-8 px-6 py-3 text-base">
          {phase === 'connecting' ? 'Connecting…' : 'Sign in with Google'}
        </Button>
      )}
      <p className="mt-8 max-w-sm text-xs text-faint">
        The app can only see spreadsheets it creates. It never sees the rest of your Drive. If Google says the app
        isn't verified, that's expected for a personal app: click Continue.
      </p>
    </div>
  )
}
