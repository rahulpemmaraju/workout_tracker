import type { LastWeights, Lift, PlanRow, Settings } from './types'
import { roundWeight } from './weights'

export interface PlannedSet {
  setNo: number
  reps: string
  amrap: boolean
  pct: number | null
  /** Programmed weight. null = typed in by hand (back-off, accessory) or bodyweight. */
  targetWeight: number | null
  /** Pre-filled weight: the target, else what was logged last time for this lift. */
  defaultWeight: number | null
  /** For "reps" lifts: a set at >=100% of the working weight. Hitting all of them adds weight. */
  drivesProgression: boolean
}

export interface PlannedExercise {
  key: string
  lift: string
  /** Lift whose TM the percentages are based on, if any. */
  tmLift: string | null
  usesPlates: boolean
  notes: string
  sets: PlannedSet[]
  warning?: string
  /** Set when this exercise was swapped in for today, e.g. "Leg Curl". */
  swappedFrom?: string
}

const norm = (s: string) => s.trim().toLowerCase()

export function findLift(lifts: Lift[], name: string): Lift | undefined {
  const n = norm(name)
  return lifts.find((l) => norm(l.lift) === n)
}

/** All of a workout's rows, in sheet order. */
export const workoutRows = (plan: PlanRow[], workout: string) => plan.filter((r) => norm(r.workout) === norm(workout))

/** How many weeks the workout's wave has (its highest week number; 1 if no row has one). */
export function waveLength(plan: PlanRow[], workout: string): number {
  return Math.max(1, ...workoutRows(plan, workout).map((r) => r.week ?? 1))
}

/** The workout's rows for one wave week (rows for every week + that week's), in order. */
export function weekView(plan: PlanRow[], workout: string, week: number): PlanRow[] {
  return workoutRows(plan, workout)
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.week == null || r.week === week)
    .sort((a, b) => a.r.order - b.r.order || a.i - b.i)
    .map(({ r }) => r)
}

export interface RowGroup {
  /** Stable within the workout: the row's exercise id, else position among its exercises + lift name. */
  key: string
  lift: string
  rows: PlanRow[]
}

export const exerciseKey = (index: number, lift: string) => `${index}-${lift}`

/**
 * Consecutive rows for the same lift form one exercise (e.g. 5/3/1 main sets + BBB). Rows edited
 * for today carry an exercise id, which wins (two exercises of the same lift can sit side by side).
 */
export function groupRows(rows: PlanRow[]): RowGroup[] {
  const groups: RowGroup[] = []
  const id = (r: PlanRow) => r.ex ?? `lift:${norm(r.lift)}`
  for (const r of rows) {
    const g = groups[groups.length - 1]
    if (g && id(g.rows[0]) === id(r)) g.rows.push(r)
    else groups.push({ key: r.ex ?? exerciseKey(groups.length, r.lift), lift: r.lift, rows: [r] })
  }
  return groups
}

/** Resolve one week of a workout into exercises with concrete target weights. */
export function getWorkout(
  plan: PlanRow[],
  workout: string,
  week: number,
  lifts: Lift[],
  settings: Pick<Settings, 'roundTo'>,
  lastWeights: LastWeights = {},
  /** Exercise key -> replacement lift, for this workout only. */
  swaps: Record<string, string> = {},
): PlannedExercise[] {
  return resolveDay(weekView(plan, workout, week), lifts, settings, lastWeights, swaps)
}

/** Resolve a day's rows (from the program, or edited for one workout) into exercises. */
export function resolveDay(
  rows: PlanRow[],
  lifts: Lift[],
  settings: Pick<Settings, 'roundTo'>,
  lastWeights: LastWeights = {},
  swaps: Record<string, string> = {},
): PlannedExercise[] {
  return groupRows(rows).map((g) => resolveExercise(g, swaps[g.key], lifts, settings, lastWeights))
}

function resolveExercise(
  g: RowGroup,
  swapTo: string | undefined,
  lifts: Lift[],
  settings: Pick<Settings, 'roundTo'>,
  lastWeights: LastWeights,
): PlannedExercise {
  const swapped = !!swapTo && norm(swapTo) !== norm(g.lift)
  const lift = swapped ? swapTo! : g.lift
  const ex: PlannedExercise = { key: g.key, lift, tmLift: null, usesPlates: false, notes: '', sets: [] }
  if (swapped) ex.swappedFrom = g.lift

  for (const r of g.rows) {
    if (r.notes && !ex.notes.includes(r.notes)) ex.notes = ex.notes ? `${ex.notes} · ${r.notes}` : r.notes
    // A swapped-in lift uses its own TM / top-set weight (the old base_lift no longer applies).
    const tmName = swapped ? lift : r.baseLift || r.lift
    const tmLift = findLift(lifts, tmName)
    if (tmLift) ex.usesPlates = true

    let targetWeight: number | null = swapped ? null : r.weight // a fixed weight doesn't carry over to another lift
    let pct = r.pct
    let drivesProgression = false
    if (r.pct != null) {
      if (tmLift?.trainingMax != null) {
        ex.tmLift = tmLift.lift
        targetWeight = roundWeight((tmLift.trainingMax * r.pct) / 100, settings.roundTo)
        drivesProgression = tmLift.progression === 'reps' && norm(tmName) === norm(lift) && r.pct >= 100
      } else if (swapped) {
        pct = null // typed in by hand
      } else {
        ex.tmLift = tmLift?.lift ?? tmName
        targetWeight = null
        ex.warning = `No training max for "${tmName}". Add it in the Lifts tab.`
      }
    }

    const count = Math.max(1, r.sets)
    for (let s = 0; s < count; s++) {
      ex.sets.push({
        setNo: ex.sets.length + 1,
        reps: r.reps,
        amrap: r.amrap,
        pct,
        targetWeight,
        defaultWeight: targetWeight ?? (pct == null ? lastManualWeight(lastWeights, lift, ex.sets) : null),
        drivesProgression,
      })
    }
  }
  return ex
}

export interface NextWeek {
  week: number
  cycle: number
  /** The workout just finished its last wave week (time to offer TM bumps). */
  cycleComplete: boolean
}

/** Where a workout's wave goes after doing `week` of it. A workout without a wave just repeats. */
export function nextWeek(week: number, cycle: number, length: number): NextWeek {
  if (length <= 1) return { week: 1, cycle, cycleComplete: false }
  if (week >= length) return { week: 1, cycle: cycle + 1, cycleComplete: true }
  return { week: week + 1, cycle, cycleComplete: false }
}

/** "cycle" lifts this workout takes percentages of (the ones whose TM goes up when its wave ends). */
export function cycleLiftsOf(plan: PlanRow[], workout: string, lifts: Lift[]): string[] {
  const names = new Set<string>()
  for (const r of workoutRows(plan, workout)) {
    if (r.pct == null) continue
    const l = findLift(lifts, r.baseLift || r.lift)
    if (l?.progression === 'cycle') names.add(l.lift)
  }
  return [...names]
}

// ---------- per-week <-> sheet rows ----------

const sameRow = (a: PlanRow, b: PlanRow) =>
  norm(a.lift) === norm(b.lift) &&
  a.sets === b.sets &&
  String(a.reps) === String(b.reps) &&
  a.pct === b.pct &&
  a.amrap === b.amrap &&
  a.weight === b.weight &&
  norm(a.baseLift) === norm(b.baseLift) &&
  a.notes === b.notes
export const sameRows = (a: PlanRow[], b: PlanRow[]) => a.length === b.length && a.every((r, i) => sameRow(r, b[i]))

/** Each wave week of a workout as its own list of rows (index 0 = week 1). */
export function expandWeeks(plan: PlanRow[], workout: string, length = waveLength(plan, workout)): PlanRow[][] {
  return Array.from({ length }, (_, i) => weekView(plan, workout, i + 1))
}

/**
 * Per-week lists back into sheet rows, written as compactly as possible: an exercise that's the same
 * in every week becomes one set of rows with a blank week; ones that change (5/3/1 waves) get a row
 * per week. If the weeks don't share the same exercises in the same order, every row gets its week.
 */
export function compressWeeks(workout: string, weeks: PlanRow[][]): PlanRow[] {
  const strip = (r: PlanRow, week: number | null, order: number): PlanRow => {
    const { ex: _ex, ...rest } = r
    return { ...rest, workout, week, order }
  }
  if (weeks.length <= 1) return (weeks[0] ?? []).map((r) => strip(r, null, 0)).map((r, i, all) => ({ ...r, order: orderOf(all, i) }))
  const grouped = weeks.map((w) => groupRows(w.map(({ ex: _ex, ...r }) => r)))
  const shape = (g: RowGroup[]) => g.map((x) => norm(x.lift)).join('|')
  const out: PlanRow[] = []
  if (grouped.every((g) => shape(g) === shape(grouped[0]))) {
    grouped[0].forEach((_, gi) => {
      const variants = grouped.map((g) => g[gi].rows)
      if (variants.every((v) => sameRows(v, variants[0]))) out.push(...variants[0].map((r) => strip(r, null, gi + 1)))
      else variants.forEach((v, wi) => out.push(...v.map((r) => strip(r, wi + 1, gi + 1))))
    })
    return out
  }
  grouped.forEach((g, wi) => g.forEach((x, gi) => out.push(...x.rows.map((r) => strip(r, wi + 1, gi + 1)))))
  return out
}

/** Order = exercise number (rows of one exercise share it). */
function orderOf(rows: PlanRow[], i: number): number {
  return groupRows(rows.slice(0, i + 1)).length
}

/**
 * Last time's weight for the next hand-entered set of this lift. Hand-entered sets are numbered
 * among themselves, so a 1x5 top set + 3x8 back-offs pre-fills back-offs 1-3 from last time's 1-3.
 */
function lastManualWeight(last: LastWeights, lift: string, setsSoFar: PlannedSet[]): number | null {
  const prev = last[norm(lift)]
  if (!prev?.length) return null
  const k = setsSoFar.filter((s) => s.targetWeight == null && s.pct == null).length
  return prev[Math.min(k, prev.length - 1)]
}
