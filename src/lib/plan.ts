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
  /** The sheet row it's logged in (unset for an exercise added today). */
  src?: string
  /** From the row's wave template: its log cell gets the week tag. */
  wave?: boolean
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
        ex.warning = `No Max for "${tmName}". Fill in its Max column in the sheet.`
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
        defaultWeight: targetWeight ?? (pct == null ? lastWeight(lastWeights, lift, ex.sets.length) : null),
        drivesProgression,
        src: r.src,
        wave: r.wave,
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

const sameRow = (a: PlanRow, b: PlanRow) =>
  norm(a.lift) === norm(b.lift) &&
  a.sets === b.sets &&
  String(a.reps) === String(b.reps) &&
  a.pct === b.pct &&
  a.amrap === b.amrap &&
  a.weight === b.weight &&
  norm(a.baseLift) === norm(b.baseLift) &&
  a.notes === b.notes &&
  a.src === b.src &&
  !!a.wave === !!b.wave
export const sameRows = (a: PlanRow[], b: PlanRow[]) => a.length === b.length && a.every((r, i) => sameRow(r, b[i]))

/**
 * Set k (0-based) of this lift from the latest session that had that many sets (so skipping the
 * back-offs one day doesn't pre-fill them with the top set's weight), else the latest one's last set.
 */
function lastWeight(last: LastWeights, lift: string, k: number): number | null {
  const prev = last[norm(lift)]
  if (!prev?.length) return null
  const had = prev.find((w) => w.length > k && w[k] != null)
  if (had) return had[k]
  const latest = prev[0]
  return latest[latest.length - 1] ?? null
}
