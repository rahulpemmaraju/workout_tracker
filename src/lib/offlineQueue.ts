// Every write goes through this queue: it's saved to localStorage first, then flushed to
// Sheets in order. Bad gym signal or an expired token just leaves ops queued until later.
// Each op is planned against the sheet as it is when it's sent (cells are found by name), so edits
// made directly in the sheet in the meantime aren't overwritten or misplaced.

import { execute, readBook } from './google/sheets'
import { planOps, PlanError, type Op } from './edits'

export type QueueOp = Op

const KNOWN = new Set(['log', 'next', 'setMax', 'schedule', 'addWorkout', 'renameWorkout', 'deleteWorkout', 'saveWorkout', 'swap', 'settings', 'progression'])

interface Entry {
  id: string
  op: QueueOp
  createdAt: number
}

export interface QueueState {
  pending: number
  flushing: boolean
  lastError: Error | null
}

const KEY = 'wt.queue'

function load(): Entry[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Entry[]
  } catch {
    return []
  }
}
function save(entries: Entry[]) {
  localStorage.setItem(KEY, JSON.stringify(entries))
}

let state: QueueState = { pending: load().length, flushing: false, lastError: null }
const listeners = new Set<() => void>()
function setState(patch: Partial<QueueState>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}

export const queueStore = {
  subscribe(l: () => void) {
    listeners.add(l)
    return () => listeners.delete(l)
  },
  get: () => state,
}

export function enqueue(...ops: QueueOp[]) {
  const entries = load()
  for (const op of ops) entries.push({ id: crypto.randomUUID(), op, createdAt: Date.now() })
  save(entries)
  setState({ pending: entries.length })
}

async function run(spreadsheetId: string, op: QueueOp) {
  if (!KNOWN.has(op.type)) return // queued by an older version of the app, for tabs that are no longer used
  const book = await readBook(spreadsheetId, 'FORMULA')
  let steps
  try {
    steps = planOps(book, [op]).steps
  } catch (e) {
    // The sheet no longer has what this change was for (e.g. the workout tab was deleted): drop it.
    if (e instanceof PlanError) {
      console.warn('Dropped a queued change:', e.message)
      return
    }
    throw e
  }
  await execute(spreadsheetId, steps)
}

let flushPromise: Promise<void> | null = null

/** Send queued ops in order. Stops at the first failure and keeps it (and later ops) queued. */
export function flush(spreadsheetId: string): Promise<void> {
  // Clear the lock in a .finally() *after* assignment: with an empty queue the body
  // completes synchronously, so clearing inside it would run before the assignment.
  flushPromise ??= drain(spreadsheetId).finally(() => {
    flushPromise = null
  })
  return flushPromise
}

async function drain(spreadsheetId: string): Promise<void> {
  setState({ flushing: true, lastError: null })
  try {
    for (;;) {
      const head = load()[0]
      if (!head) break
      await run(spreadsheetId, head.op)
      // Remove by id: enqueue() may have appended while we were awaiting.
      const rest = load().filter((e) => e.id !== head.id)
      save(rest)
      setState({ pending: rest.length })
    }
  } catch (e) {
    setState({ lastError: e instanceof Error ? e : new Error(String(e)) })
  } finally {
    setState({ flushing: false })
  }
}

/** Drop the op at the head of the queue (escape hatch for a permanently failing write). */
export function discardHead() {
  const rest = load().slice(1)
  save(rest)
  setState({ pending: rest.length, lastError: null })
}
