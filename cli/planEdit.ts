// Pure helpers behind the CLI's workout edits (unit-tested).
import type { Cell, Lift, PlanRow } from '../src/lib/types'
import { HEADERS, parsePlan } from '../src/lib/sheetSchema'
import { findLift, waveLength, weekView } from '../src/lib/plan'
import { describeRow } from '../src/lib/format'

export type RowInput = Record<string, Cell>

export interface Validated {
  rows: PlanRow[]
  /** Problems that block the write. */
  errors: string[]
  /** Worth telling the user, but not blocking (e.g. a lift without a TM yet). */
  warnings: string[]
}

/** Validate rows for one workout. `workout` is forced on every row. Unknown keys are errors (typos). */
export function validateWorkoutRows(workout: string, input: unknown, lifts: Lift[], extraColumns: string[] = []): Validated {
  const errors: string[] = []
  const warnings: string[] = []
  if (!Array.isArray(input)) return { rows: [], errors: ['Input must be a JSON array of row objects.'], warnings }
  const allowed = new Set([...HEADERS.Exercises, ...extraColumns.map((c) => c.toLowerCase())])
  const normalized: RowInput[] = input.map((raw, i) => {
    const r: RowInput = {}
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push(`Row ${i + 1}: not an object.`)
      return r
    }
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const key = k.trim().toLowerCase().replace(/\s+/g, '_')
      if (key === 'workout') continue
      if (!allowed.has(key)) errors.push(`Row ${i + 1}: unknown column "${k}". Allowed: ${[...allowed].filter((c) => c !== 'workout').join(', ')}.`)
      else r[key] = v as Cell
    }
    r.workout = workout
    return r
  })
  const parseWarnings: string[] = []
  const grid: Cell[][] = [HEADERS.Exercises, ...normalized.map((r) => HEADERS.Exercises.map((h) => r[h] ?? ''))]
  const rows = parsePlan(grid, parseWarnings)
  // parsePlan numbers rows from 2 (sheet rows); rephrase for input rows.
  errors.push(...parseWarnings.map((w) => w.replace(/^Exercises row (\d+)/, (_, n) => `Row ${Number(n) - 1}`)))
  for (const r of rows) {
    if (r.pct == null) continue
    const tmName = r.baseLift || r.lift
    const l = findLift(lifts, tmName)
    if (!l) warnings.push(`"${tmName}" has no row in Lifts. Add it with: set-lift "${tmName}" --tm <weight>`)
    else if (l.trainingMax == null) warnings.push(`"${tmName}" has no training_max yet.`)
  }
  return { rows, errors: [...new Set(errors)], warnings: [...new Set(warnings)] }
}

/** Text per wave week, e.g. "week 1" -> ["Squat 1x5 @65%", ...] ("every week" for a workout without a wave). */
export function describeWorkout(plan: PlanRow[], workout: string): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const n = waveLength(plan, workout)
  if (!plan.some((r) => r.workout.toLowerCase() === workout.toLowerCase())) return out
  for (let w = 1; w <= n; w++) out.set(n === 1 ? 'every week' : `week ${w}`, weekView(plan, workout, w).map(describeRow))
  return out
}

/** Human-readable diff of a workout, week by week. */
export function diffWorkout(before: PlanRow[], after: PlanRow[], workout: string): string[] {
  const a = describeWorkout(before, workout)
  const b = describeWorkout(after, workout)
  const keys = [...new Set([...a.keys(), ...b.keys()])]
  const lines: string[] = []
  for (const k of keys) {
    const o = a.get(k)
    const n = b.get(k)
    if (!o) lines.push(`+ ${k}: ${n!.join('; ')}`)
    else if (!n) lines.push(`- ${k}: ${o.join('; ')}`)
    else if (o.join('|') !== n.join('|')) {
      lines.push(`~ ${k}:`)
      for (const x of o.filter((x) => !n.includes(x))) lines.push(`    - ${x}`)
      for (const x of n.filter((x) => !o.includes(x))) lines.push(`    + ${x}`)
    }
  }
  return lines
}
