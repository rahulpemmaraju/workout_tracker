import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Snapshot } from './lib/types'
import type { Book } from './lib/layout'
import { parseBook } from './lib/book'
import { applyOps } from './lib/edits'
import { needsMigration, planMigration } from './lib/migrate'
import { todayIso } from './lib/calendar'
import { seedBook } from './lib/seed'
import {
  AuthRequiredError, getToken, hasValidToken, invalidateToken, loadGis, signIn as gisSignIn, signOut as gisSignOut,
} from './lib/google/auth'
import { configureSheets, createSpreadsheet, execute, findSpreadsheet, NetworkError, readBook } from './lib/google/sheets'
import { enqueue, flush, queueStore, type QueueOp } from './lib/offlineQueue'

configureSheets({ getToken, onUnauthorized: invalidateToken })

const SHEET_KEY = 'wt.sheetId'
/** The sheet as last read (plus changes not sent yet), so the app opens instantly and offline. */
const BOOK_KEY = 'wt.book'

type Phase = 'signedOut' | 'connecting' | 'setup' | 'ready'

interface AppState {
  phase: Phase
  spreadsheetId: string | null
  book: Book | null
  snapshot: Snapshot | null
  error: string | null
  /** Set once after the sheet was converted to the new layout. */
  migrated: string | null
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
  /** Queue changes to the sheet, apply them to the local copy right away, and return the result. */
  commit(ops: QueueOp[]): Snapshot | null
  signOut(): void
  dismissError(): void
  dismissMigrated(): void
}

const Ctx = createContext<AppApi | null>(null)

function loadCachedBook(): Book | null {
  try {
    const b = JSON.parse(localStorage.getItem(BOOK_KEY) ?? 'null') as Book | null
    return b && Array.isArray(b.tabs) ? b : null
  } catch {
    return null
  }
}

function parseSafe(book: Book | null): Snapshot | null {
  if (!book) return null
  try {
    return parseBook(book)
  } catch {
    return null
  }
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState>(() => {
    localStorage.removeItem('wt.snapshot') // the previous version's cache
    const spreadsheetId = localStorage.getItem(SHEET_KEY)
    const book = loadCachedBook()
    const snapshot = parseSafe(book)
    return {
      phase: spreadsheetId && snapshot ? 'ready' : 'signedOut',
      spreadsheetId,
      book: snapshot ? book : null,
      snapshot,
      error: null,
      migrated: null,
      syncing: false,
      needsAuth: false,
    }
  })
  // The latest book, for commit() to build on synchronously.
  const bookRef = useRef<Book | null>(state.book)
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

  const setBook = useCallback((book: Book) => {
    const snapshot = parseBook(book)
    bookRef.current = book
    localStorage.setItem(BOOK_KEY, JSON.stringify(book))
    setState((s) => ({ ...s, book, snapshot }))
    return snapshot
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
        let book = await readBook(id)
        // A sheet in the previous format (Workouts/Exercises/Log tabs): convert it once.
        if (needsMigration(book)) {
          const m = planMigration(await readBook(id, 'FORMULA'), todayIso())
          await execute(id, m.draft.steps)
          book = await readBook(id)
          patch({ migrated: m.summary })
        }
        setBook(book)
        patch({ phase: 'ready', needsAuth: false })
      } catch (e) {
        handleError(e)
      } finally {
        patch({ syncing: false })
      }
    },
    [patch, setBook, handleError],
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
      const id = await createSpreadsheet(seedBook())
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
    (ops: QueueOp[]): Snapshot | null => {
      if (ops.length === 0 || !bookRef.current) return state.snapshot
      enqueue(...ops)
      const snapshot = setBook(applyOps(bookRef.current, ops))
      const id = state.spreadsheetId
      if (!id) return snapshot
      if (!hasValidToken()) {
        patch({ needsAuth: true })
        return snapshot
      }
      flush(id).then(() => {
        const e = queueStore.get().lastError
        if (e) handleError(e)
      })
      return snapshot
    },
    [state.spreadsheetId, state.snapshot, patch, handleError, setBook],
  )

  const signOut = useCallback(() => {
    gisSignOut()
    localStorage.removeItem(SHEET_KEY)
    localStorage.removeItem(BOOK_KEY)
    bookRef.current = null
    setState({ phase: 'signedOut', spreadsheetId: null, book: null, snapshot: null, error: null, migrated: null, syncing: false, needsAuth: false })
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
      dismissMigrated: () => patch({ migrated: null }),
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
