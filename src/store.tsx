import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Snapshot } from './lib/types'
import { DEFAULT_SETTINGS, LEGACY_PROGRAMS, parseSnapshot, TABS } from './lib/sheetSchema'
import { migrateLegacy } from './lib/migrate'
import { seedTabs } from './lib/seed'
import {
  AuthRequiredError, getToken, hasValidToken, invalidateToken, loadGis, signIn as gisSignIn, signOut as gisSignOut,
} from './lib/google/auth'
import { configureSheets, createSpreadsheet, ensureTabs, findSpreadsheet, NetworkError, readTabs, writeTab } from './lib/google/sheets'
import { enqueue, flush, queueStore, type QueueOp } from './lib/offlineQueue'

configureSheets({ getToken, onUnauthorized: invalidateToken })

const SHEET_KEY = 'wt.sheetId'
/** Add tabs that newer versions of the app use (e.g. Calendar) once per app start. */
let tabsEnsured = false
const SNAP_KEY = 'wt.snapshot'

type Phase = 'signedOut' | 'connecting' | 'setup' | 'ready'

interface AppState {
  phase: Phase
  spreadsheetId: string | null
  snapshot: Snapshot | null
  error: string | null
  /** True while a reload from the sheet is in progress. */
  syncing: boolean
  /** True when the Google token has expired and a tap is needed to reconnect. */
  needsAuth: boolean
}

interface AppApi extends AppState {
  queue: ReturnType<typeof queueStore.get>
  /** Must be called directly from a click handler (opens Google popup). */
  signIn(): void
  createSheet(): Promise<void>
  refresh(): Promise<void>
  /** Queue writes to the sheet and apply their effect to the local snapshot right away. */
  commit(ops: QueueOp[], local: (s: Snapshot) => Snapshot): void
  signOut(): void
  dismissError(): void
}

const Ctx = createContext<AppApi | null>(null)

function loadCachedSnapshot(): Snapshot | null {
  try {
    const s = JSON.parse(localStorage.getItem(SNAP_KEY) ?? 'null') as Snapshot | null
    // Caches from before named workouts can't be used; the sheet is re-read.
    if (!s || !Array.isArray(s.workouts) || !Array.isArray(s.plan)) return null
    return {
      ...s,
      settings: { ...DEFAULT_SETTINGS, ...s.settings },
      lifts: s.lifts.map((l) => ({ ...l, progression: l.progression ?? 'cycle', increment: l.increment ?? 0 })),
      lastWeights: s.lastWeights ?? {},
      sessions: s.sessions ?? [],
      pins: s.pins ?? [],
    }
  } catch {
    return null
  }
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState>(() => {
    const spreadsheetId = localStorage.getItem(SHEET_KEY)
    const snapshot = loadCachedSnapshot()
    return {
      phase: spreadsheetId && snapshot ? 'ready' : 'signedOut',
      spreadsheetId,
      snapshot,
      error: null,
      syncing: false,
      needsAuth: false,
    }
  })
  const queue = useSyncExternalStore(queueStore.subscribe, queueStore.get)
  const patch = useCallback((p: Partial<AppState>) => setState((s) => ({ ...s, ...p })), [])

  const handleError = useCallback(
    (e: unknown) => {
      if (e instanceof AuthRequiredError) patch({ needsAuth: true })
      else if (e instanceof NetworkError) return // offline: writes stay queued, the badge shows it
      else patch({ error: errMsg(e) })
    },
    [patch],
  )

  const setSnapshot = useCallback((snapshot: Snapshot) => {
    localStorage.setItem(SNAP_KEY, JSON.stringify(snapshot))
    setState((s) => ({ ...s, snapshot }))
  }, [])

  /** Flush pending writes, then re-read the sheet (only if nothing is still pending). */
  const syncWith = useCallback(
    async (id: string) => {
      patch({ syncing: true })
      try {
        await flush(id)
        const q = queueStore.get()
        if (q.lastError) throw q.lastError
        if (q.pending > 0) return // keep local state, it includes the unsent writes
        if (!tabsEnsured) {
          await ensureTabs(id)
          tabsEnsured = true
        }
        let tabs = await readTabs(id, [...Object.values(TABS), LEGACY_PROGRAMS])
        // A sheet from before named workouts: convert its Programs tab once.
        const m = migrateLegacy(tabs)
        if (m) {
          await ensureTabs(id)
          await writeTab(id, TABS.workouts, m.Workouts)
          await writeTab(id, TABS.exercises, m.Exercises)
          tabs = { ...tabs, Workouts: m.Workouts, Exercises: m.Exercises }
        }
        setSnapshot({ ...parseSnapshot(tabs), ...(m ? { migrated: m.summary } : {}) })
        patch({ phase: 'ready', needsAuth: false })
      } catch (e) {
        handleError(e)
      } finally {
        patch({ syncing: false })
      }
    },
    [patch, setSnapshot, handleError],
  )

  const connect = useCallback(async () => {
    patch({ error: null })
    let id = localStorage.getItem(SHEET_KEY)
    if (!id) {
      patch({ phase: 'connecting' })
      try {
        id = await findSpreadsheet()
      } catch (e) {
        patch({ phase: 'signedOut' })
        handleError(e)
        return
      }
      if (!id) {
        patch({ phase: 'setup' })
        return
      }
      localStorage.setItem(SHEET_KEY, id)
      patch({ spreadsheetId: id })
      await ensureTabs(id).catch(() => undefined)
    }
    await syncWith(id)
    setState((s) => (s.snapshot ? s : { ...s, phase: 'signedOut' }))
  }, [patch, syncWith, handleError])

  const signIn = useCallback(() => {
    patch({ error: null })
    // Must call gisSignIn synchronously in the click so the popup isn't blocked.
    gisSignIn()
      .then(() => {
        patch({ needsAuth: false })
        return connect()
      })
      .catch(handleError)
  }, [patch, connect, handleError])

  const createSheet = useCallback(async () => {
    patch({ phase: 'connecting', error: null })
    try {
      const id = await createSpreadsheet(seedTabs())
      localStorage.setItem(SHEET_KEY, id)
      patch({ spreadsheetId: id })
      await syncWith(id)
    } catch (e) {
      patch({ phase: 'setup' })
      handleError(e)
    }
  }, [patch, syncWith, handleError])

  const refresh = useCallback(async () => {
    if (!state.spreadsheetId) return
    if (!hasValidToken()) {
      patch({ needsAuth: true })
      return
    }
    await syncWith(state.spreadsheetId)
  }, [state.spreadsheetId, syncWith, patch])

  const commit = useCallback(
    (ops: QueueOp[], local: (s: Snapshot) => Snapshot) => {
      if (ops.length) enqueue(...ops)
      setState((s) => {
        if (!s.snapshot) return s
        const snapshot = local(s.snapshot)
        localStorage.setItem(SNAP_KEY, JSON.stringify(snapshot))
        return { ...s, snapshot }
      })
      const id = state.spreadsheetId
      if (!id) return
      if (!hasValidToken()) {
        patch({ needsAuth: true })
        return
      }
      flush(id).then(() => {
        const e = queueStore.get().lastError
        if (e) handleError(e)
      })
    },
    [state.spreadsheetId, patch, handleError],
  )

  const signOut = useCallback(() => {
    gisSignOut()
    localStorage.removeItem(SHEET_KEY)
    localStorage.removeItem(SNAP_KEY)
    setState({ phase: 'signedOut', spreadsheetId: null, snapshot: null, error: null, syncing: false, needsAuth: false })
  }, [])

  // Load GIS early so sign-in can open synchronously from a click. Sync on start if we can.
  useEffect(() => {
    loadGis().catch(() => undefined)
    if (state.spreadsheetId && hasValidToken()) void syncWith(state.spreadsheetId)
    else if (state.spreadsheetId && queueStore.get().pending > 0) patch({ needsAuth: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Re-read the sheet when the app comes back to the foreground, so edits made elsewhere
  // (Google Sheets, the CLI, another device) show up without a manual reload.
  const lastSync = useRef(0)
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      const id = localStorage.getItem(SHEET_KEY)
      if (!id || !hasValidToken() || Date.now() - lastSync.current < 30_000) return
      lastSync.current = Date.now()
      void syncWith(id)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [syncWith])

  // Retry queued writes when connectivity returns.
  useEffect(() => {
    const onOnline = () => {
      if (state.spreadsheetId && hasValidToken() && queueStore.get().pending > 0) void flush(state.spreadsheetId)
    }
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [state.spreadsheetId])

  const api = useMemo<AppApi>(
    () => ({
      ...state,
      queue,
      signIn,
      createSheet,
      refresh,
      commit,
      signOut,
      dismissError: () => patch({ error: null }),
    }),
    [state, queue, signIn, createSheet, refresh, commit, signOut, patch],
  )
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}

export function useApp(): AppApi {
  const v = useContext(Ctx)
  if (!v) throw new Error('useApp outside AppProvider')
  return v
}
