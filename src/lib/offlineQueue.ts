// Every write goes through this queue: it's saved to localStorage first, then flushed to
// Sheets in order. Bad gym signal or an expired token just leaves ops queued until later.
// Settings/Lifts/Workouts/Exercises ops are read-modify-write when flushed, so edits made directly in the
// sheet in the meantime aren't overwritten.

import type { Cell } from './types'
import {
  patchCalendarValues, patchLiftValues, patchSettingsValues, patchWorkoutValues,
  renameLiftInPlan, renameWorkoutIn, replaceWorkoutRows,
  type CalendarEdit, type LiftPatch, type RenameLift, type TabName, type WorkoutPatch,
} from './sheetSchema'
import { appendObjects, ensureTabs, readTab, writeTab } from './google/sheets'
import { applyWorkoutEditToValues, type WorkoutEdit } from './workoutEdit'

export type QueueOp =
  | { type: 'append'; tab: TabName; objects: Record<string, Cell>[] }
  | { type: 'settings'; patch: Record<string, string | number> }
  | { type: 'lifts'; patches: LiftPatch[] }
  | { type: 'calendar'; edit: CalendarEdit }
  | { type: 'renameLift'; rename: RenameLift }
  | { type: 'editWorkout'; edit: WorkoutEdit }
  | { type: 'workouts'; patches: WorkoutPatch[] }
  /** Remove a workout and its Exercises rows. */
  | { type: 'deleteWorkout'; name: string }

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
  switch (op.type) {
    case 'append':
      await appendObjects(spreadsheetId, op.tab, op.objects)
      return
    case 'settings': {
      const values = await readTab(spreadsheetId, 'Settings')
      await writeTab(spreadsheetId, 'Settings', patchSettingsValues(values, op.patch))
      return
    }
    case 'lifts': {
      const values = await readTab(spreadsheetId, 'Lifts')
      await writeTab(spreadsheetId, 'Lifts', patchLiftValues(values, op.patches))
      return
    }
    case 'renameLift': {
      const values = await readTab(spreadsheetId, 'Exercises')
      const r = renameLiftInPlan(values, op.rename)
      if (r.count > 0) await writeTab(spreadsheetId, 'Exercises', r.values)
      return
    }
    case 'editWorkout': {
      const values = await readTab(spreadsheetId, 'Exercises')
      await writeTab(spreadsheetId, 'Exercises', applyWorkoutEditToValues(values, op.edit))
      return
    }
    case 'workouts': {
      const values = await readTab(spreadsheetId, 'Workouts')
      await writeTab(spreadsheetId, 'Workouts', patchWorkoutValues(values, op.patches))
      // A rename carries over to the workout's exercises and moves.
      for (const p of op.patches.filter((x) => x.rename && x.rename !== x.name)) {
        for (const tab of ['Exercises', 'Calendar'] as const) {
          const v = await readTab(spreadsheetId, tab)
          await writeTab(spreadsheetId, tab, renameWorkoutIn(v, p.name, p.rename!))
        }
      }
      return
    }
    case 'deleteWorkout': {
      const values = await readTab(spreadsheetId, 'Workouts')
      await writeTab(spreadsheetId, 'Workouts', patchWorkoutValues(values, [{ name: op.name, remove: true }]))
      const ex = await readTab(spreadsheetId, 'Exercises')
      await writeTab(spreadsheetId, 'Exercises', replaceWorkoutRows(ex, op.name, []))
      return
    }
    case 'calendar': {
      await ensureTabs(spreadsheetId) // sheets created before the calendar existed have no Calendar tab
      const values = await readTab(spreadsheetId, 'Calendar')
      await writeTab(spreadsheetId, 'Calendar', patchCalendarValues(values, op.edit))
      return
    }
  }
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
