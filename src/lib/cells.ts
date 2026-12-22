// Between the app and the sheet's cells: what a finished workout writes, what the planned "(next)"
// column says, and a workout edited for today as rows to save.

import type { PlanRow, Snapshot } from './types'
import { getWorkout, groupRows, type PlannedExercise } from './plan'
import { formatLog, formatPrescription, parsePrescription, type Part } from './notation'
import type { DesiredRow, LogCell, Op } from './edits'
import { scheduledAfter } from './calendar'

const norm = (s: string) => s.trim().toLowerCase()

export interface Performed {
  done: boolean
  weight: number | null
  reps: number | null
}

/**
 * Log cells for a finished workout: one per sheet row, its done sets in shorthand. A swap is written
 * in the original row ("Nordic Curl: x8,8,6"); an exercise added today gets a row of its own.
 */
export function loggedCells(exercises: PlannedExercise[], performed: (ex: PlannedExercise, setNo: number) => Performed | undefined, week: number): LogCell[] {
  const out: LogCell[] = []
  for (const ex of exercises) {
    const bySrc = new Map<string, { src: string | null; wave: boolean; sets: { weight: number | null; reps: number | null; amrap: boolean }[] }>()
    for (const s of ex.sets) {
      const p = performed(ex, s.setNo)
      if (!p?.done) continue
      const k = s.src ?? ''
      if (!bySrc.has(k)) bySrc.set(k, { src: s.src ?? null, wave: false, sets: [] })
      const g = bySrc.get(k)!
      g.wave ||= !!s.wave
      g.sets.push({ weight: p.weight, reps: p.reps, amrap: false })
    }
    for (const g of bySrc.values()) {
      const swapped = !!ex.swappedFrom && g.src != null
      out.push({
        src: g.src,
        name: swapped ? ex.swappedFrom! : ex.lift,
        text: formatLog(g.sets, { week: g.wave ? week : null, swap: swapped ? ex.lift : null }),
      })
    }
  }
  return out
}

/** The planned cells for a workout's wave week: target weights (or last time's), tagged with the week. */
export function plannedCells(s: Snapshot, workout: string, week: number): { src: string; text: string }[] {
  const exercises = getWorkout(s.plan, workout, week, s.lifts, s.settings, s.lastWeights)
  const bySrc = new Map<string, { wave: boolean; sets: { weight: number | null; reps: string; amrap: boolean }[] }>()
  for (const ex of exercises) {
    for (const set of ex.sets) {
      if (!set.src) continue
      if (!bySrc.has(set.src)) bySrc.set(set.src, { wave: false, sets: [] })
      const g = bySrc.get(set.src)!
      g.wave ||= !!set.wave
      g.sets.push({ weight: set.defaultWeight, reps: set.reps, amrap: set.amrap })
    }
  }
  // A row with neither weights nor reps (e.g. "1x?") has nothing worth writing: leave its cell blank.
  const empty = (g: { wave: boolean; sets: { weight: number | null; reps: string }[] }) => !g.wave && g.sets.every((x) => x.weight == null && !x.reps)
  return [...bySrc].map(([src, g]) => ({ src, text: empty(g) ? '' : formatLog(g.sets, { week: g.wave ? week : null }) }))
}

/**
 * The "(next)" column for a workout at `week`, dated with its next scheduled day after `after`
 * (or `date` if given).
 */
export function nextOp(s: Snapshot, workout: string, week: number, opts: { after?: string; date?: string | null } = {}): Op {
  const date = opts.date !== undefined ? opts.date : opts.after ? scheduledAfter(s, workout, opts.after) : null
  return { type: 'next', workout, date, cells: plannedCells(s, workout, week) }
}

const toPart = (r: PlanRow): Part => ({ sets: r.sets, reps: r.reps, amrap: r.amrap, pct: r.pct, weight: r.weight, baseLift: r.baseLift })
const samePart = (a: Part, b: Part) =>
  a.sets === b.sets && a.reps === b.reps && a.amrap === b.amrap && a.pct === b.pct && a.weight === b.weight && norm(a.baseLift) === norm(b.baseLift)

export interface SaveResult {
  rows: DesiredRow[]
  /** Exercises whose wave sets were changed: those come from the Progressions tab and aren't saved. */
  waveChanged: string[]
}

/** A workout as edited for today -> its planned rows, for "Save to <workout>". */
export function rowsToSave(s: Snapshot, workout: string, edited: PlanRow[], original: PlanRow[]): SaveResult {
  const sheet = s.rows.filter((r) => norm(r.workout) === norm(workout))
  const rows: DesiredRow[] = []
  const waveChanged: string[] = []
  // Group by sheet row (an exercise added today: by its id), in order of first appearance.
  const keys: string[] = []
  const by = new Map<string, PlanRow[]>()
  for (const g of groupRows(edited)) {
    for (const r of g.rows) {
      const k = r.src ?? `new:${r.ex ?? g.key}`
      if (!by.has(k)) {
        by.set(k, [])
        keys.push(k)
      }
      by.get(k)!.push(r)
    }
  }
  for (const k of keys) {
    const rs = by.get(k)!
    const own = rs[0].src ? sheet.find((x) => x.key === rs[0].src) : undefined
    const parts = rs.filter((r) => !r.wave).map(toPart)
    if (!own) {
      rows.push({ src: null, name: rs[0].lift, sets: formatPrescription(parts) })
      continue
    }
    const wave = rs.filter((r) => r.wave).map(toPart)
    const wasWave = original.filter((r) => r.src === own.key && r.wave).map(toPart)
    if (wave.length !== wasWave.length || wave.some((p, i) => !samePart(p, wasWave[i]))) waveChanged.push(own.name)
    // Leave Sets × Reps alone unless it means something different now.
    const implicitTop = own.max != null && !own.template
    const before = parsePrescription(own.sets).parts.map((p, i) => (implicitTop && i === 0 && !parsePrescription(own.sets).explicit ? { ...p, pct: 100 } : p))
    const same = own.template && parts.length === 0 && (before.length === 0 || norm(own.sets) === norm(own.template))
      ? true
      : before.length === parts.length && before.every((p, i) => samePart(p, parts[i]))
    rows.push({ src: own.key, name: own.name, ...(same ? {} : { sets: formatPrescription(parts, implicitTop) }) })
  }
  return { rows, waveChanged }
}
