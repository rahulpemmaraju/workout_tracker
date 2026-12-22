import { useState } from 'react'
import { useApp } from './store'
import { SignIn } from './screens/SignIn'
import { Setup } from './screens/Setup'
import { Today } from './screens/Today'
import { SettingsScreen } from './screens/SettingsScreen'
import { CalendarScreen } from './screens/CalendarScreen'
import { Banner, Button } from './components/Banner'
import { hasProgress, loadSession, newSession, saveSession } from './lib/session'
import { useTheme } from './lib/theme'

type Tab = 'today' | 'calendar' | 'settings'
const TAB_LABELS: Record<Tab, string> = { today: 'Today', calendar: 'Calendar', settings: 'Settings' }

export function App() {
  const app = useApp()
  const [tab, setTab] = useState<Tab>('today')

  if (app.phase === 'signedOut' || (app.phase === 'connecting' && !app.snapshot)) {
    return <Shell><SignIn /></Shell>
  }
  if (app.phase === 'setup') return <Shell><Setup /></Shell>
  const snapshot = app.snapshot!

  const startWorkout = (name: string) => {
    const w = snapshot.workouts.find((x) => x.name.toLowerCase() === name.toLowerCase())
    if (!w) return
    const cur = loadSession()
    const same = cur && cur.workout.toLowerCase() === name.toLowerCase() && cur.week === w.week && cur.cycle === w.cycle
    if (!same) {
      if (hasProgress(cur) && !confirm('Discard what you have logged or changed in the current workout?')) return
      saveSession({ ...newSession(w.name, w.cycle, w.week), manual: true })
    }
    setTab('today')
  }

  return (
    <Shell>
      <header className="mb-5 flex items-center gap-3">
        <h1 className="min-w-0 flex-1 text-2xl font-bold tracking-tight">
          {tab === 'settings' ? 'Lifts & Settings' : TAB_LABELS[tab]}
        </h1>
        <SyncBadge />
        <ThemeToggle />
      </header>

      {app.needsAuth && (
        <Banner tone="warn" action={<Button onClick={app.signIn}>Reconnect</Button>}>
          Google session expired.{app.queue.pending > 0 && ` ${app.queue.pending} change(s) will sync after you reconnect.`}
        </Banner>
      )}
      {app.error && (
        <Banner tone="error" action={<Button variant="ghost" onClick={app.dismissError}>✕</Button>}>
          {app.error}
        </Banner>
      )}

      {snapshot.migrated && (
        <Banner tone="info" action={<Button variant="ghost" onClick={() => app.commit([], (s) => ({ ...s, migrated: undefined }))}>OK</Button>}>
          {snapshot.migrated}
        </Banner>
      )}

      {tab === 'today' && <Today snapshot={snapshot} />}
      {tab === 'calendar' && <CalendarScreen snapshot={snapshot} onStart={startWorkout} />}
      {tab === 'settings' && <SettingsScreen snapshot={snapshot} />}

      <nav className="fixed inset-x-0 bottom-0 z-40 border-t-2 border-line bg-card pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto flex max-w-xl gap-2 px-3 py-2">
          {(['today', 'calendar', 'settings'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              aria-current={tab === t ? 'page' : undefined}
              className={`press flex flex-1 flex-col items-center gap-0.5 rounded-2xl border-2 py-1.5 text-xs font-semibold ${
                tab === t ? 'border-line bg-soft text-on-soft shadow-toon-sm' : 'border-transparent text-muted'
              }`}
            >
              <TabIcon tab={t} />
              {TAB_LABELS[t]}
            </button>
          ))}
        </div>
      </nav>
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return <main className="mx-auto max-w-xl px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-28">{children}</main>
}

function ThemeToggle() {
  const { theme, toggle } = useTheme()
  const dark = theme === 'dark'
  return (
    <button
      onClick={toggle}
      aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      title={dark ? 'Light mode' : 'Dark mode'}
      className="press grid h-10 w-10 shrink-0 place-items-center rounded-full border-2 border-line bg-card text-ink shadow-toon-sm"
    >
      <svg key={theme} viewBox="0 0 24 24" className="animate-boing h-5 w-5" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
        {dark ? (
          <>
            <circle cx="12" cy="12" r="4.5" fill="currentColor" />
            <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
          </>
        ) : (
          <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" fill="currentColor" />
        )}
      </svg>
    </button>
  )
}

function TabIcon({ tab }: { tab: Tab }) {
  const common = { viewBox: '0 0 24 24', className: 'h-6 w-6', fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  if (tab === 'today') {
    return (
      <svg {...common}>
        <rect x="2" y="8" width="3.5" height="8" rx="1.2" />
        <rect x="18.5" y="8" width="3.5" height="8" rx="1.2" />
        <rect x="5.5" y="6" width="3" height="12" rx="1.2" />
        <rect x="15.5" y="6" width="3" height="12" rx="1.2" />
        <path d="M8.5 12h7" />
      </svg>
    )
  }
  if (tab === 'calendar') {
    return (
      <svg {...common}>
        <rect x="3" y="5" width="18" height="16" rx="3" />
        <path d="M3 10h18M8 3v4M16 3v4" />
        <circle cx="8.5" cy="15" r="1" fill="currentColor" />
        <circle cx="12" cy="15" r="1" fill="currentColor" />
      </svg>
    )
  }
  return (
    <svg {...common}>
      <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
      <circle cx="16" cy="7" r="2.2" />
      <circle cx="10" cy="17" r="2.2" />
    </svg>
  )
}

function SyncBadge() {
  const { queue, syncing } = useApp()
  const pill = 'rounded-full border-2 border-line px-2.5 py-0.5 text-xs font-semibold'
  if (syncing || queue.flushing) return <span className={`${pill} bg-well text-muted`}>syncing…</span>
  if (queue.pending > 0) return <span className={`${pill} bg-pop text-on-pop`}>{queue.pending} unsynced</span>
  return <span className={`${pill} bg-soft text-on-soft`}>✓ synced</span>
}
