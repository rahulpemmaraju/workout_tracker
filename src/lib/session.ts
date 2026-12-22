// The workout in progress, saved to localStorage so a refresh or app switch doesn't lose it.
import type { PlanRow } from './types'

export interface SetLog {
  done: boolean
  /** Raw input; blank means "same as target". */
  weight: string
  reps: string
}

export interface Session {
  id: string
  workout: string
  cycle: number
  week: number
  /** Picked by hand (not the scheduled one); the screen won't auto-switch away from it. */
  manual?: boolean
  /** Exercise key -> replacement lift, for this workout only. */
  swaps?: Record<string, string>
  /** The workout's rows as edited for today (instead of the plan's). */
  rows?: PlanRow[]
  startedAt: string
  notes: string
  sets: Record<string, SetLog>
}

const KEY = 'wt.session'

export const setKey = (exerciseKey: string, setNo: number) => `${exerciseKey}#${setNo}`

export function loadSession(): Session | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Session | null
    return s && typeof s.workout === 'string' ? s : null // older versions saved program/day sessions
  } catch {
    return null
  }
}

export function saveSession(s: Session | null) {
  if (s) localStorage.setItem(KEY, JSON.stringify(s))
  else localStorage.removeItem(KEY)
}

export function newSession(workout: string, cycle: number, week: number): Session {
  return { id: crypto.randomUUID(), workout, cycle, week, startedAt: new Date().toISOString(), notes: '', sets: {} }
}

export const hasProgress = (s: Session | null) =>
  !!s &&
  (s.notes.trim() !== '' ||
    Object.keys(s.swaps ?? {}).length > 0 ||
    !!s.rows ||
    Object.values(s.sets).some((l) => l.done || l.weight || l.reps))
