import type { Lift } from './types'
import type { PlannedExercise } from './plan'
import { findLift } from './plan'

export interface TmChange {
  lift: string
  oldTm: number | null
  newTm: number
}

/** Proposed TM bumps at the end of a wave, for "cycle" lifts (optionally only these): TM + increment. */
export function proposeTmBumps(lifts: Lift[], only?: string[]): TmChange[] {
  const names = only && new Set(only.map((n) => n.toLowerCase()))
  return lifts
    .filter((l) => l.progression === 'cycle' && l.trainingMax != null && l.increment !== 0)
    .filter((l) => !names || names.has(l.lift.toLowerCase()))
    .map((l) => ({ lift: l.lift, oldTm: l.trainingMax, newTm: +(l.trainingMax! + l.increment).toFixed(3) }))
}

export interface PerformedSet {
  done: boolean
  weight: number | null
  reps: number | null
}

export interface RepProgressionResult extends TmChange {
  hit: boolean
  /** e.g. "225×5 ✓" or "225×4 (needed 5)". */
  detail: string
}

/** Target reps to count as a hit: a range ("6-8") needs its top. */
const parseReps = (r: string) => {
  const nums = r.match(/\d+/g)
  return nums ? Number(nums[nums.length - 1]) : null
}

/**
 * For "reps" lifts in a finished session: if every set at >=100% of the working weight was done
 * with at least the target reps (the top of a range like 6-8) at at least the target weight, the working weight goes up by `increment`.
 * Lifts whose progression sets weren't attempted at all are left out (no change, no message).
 */
export function evaluateRepProgression(
  exercises: PlannedExercise[],
  performed: (ex: PlannedExercise, setNo: number) => PerformedSet | undefined,
  lifts: Lift[],
): RepProgressionResult[] {
  const byLift = new Map<string, { lift: Lift; sets: { target: number | null; reps: number | null; p?: PerformedSet }[] }>()
  for (const ex of exercises) {
    for (const s of ex.sets) {
      if (!s.drivesProgression) continue
      const lift = findLift(lifts, ex.lift)
      if (!lift || lift.trainingMax == null) continue
      const key = lift.lift
      if (!byLift.has(key)) byLift.set(key, { lift, sets: [] })
      byLift.get(key)!.sets.push({ target: s.targetWeight, reps: parseReps(s.reps), p: performed(ex, s.setNo) })
    }
  }

  const out: RepProgressionResult[] = []
  for (const { lift, sets } of byLift.values()) {
    if (!sets.some((s) => s.p?.done)) continue
    const misses = sets.filter(
      (s) =>
        !s.p?.done ||
        (s.reps != null && (s.p.reps ?? 0) < s.reps) ||
        (s.target != null && s.p.weight != null && s.p.weight < s.target),
    )
    const hit = misses.length === 0
    const shown = (misses[0] ?? sets[0])
    const detail = hit
      ? `${shown.p?.weight ?? shown.target}×${shown.p?.reps ?? shown.reps} ✓`
      : !misses[0].p?.done
        ? 'not all top sets done'
        : `${misses[0].p!.weight ?? misses[0].target}×${misses[0].p!.reps ?? 0} (needed ${misses[0].reps})`
    const oldTm = lift.trainingMax!
    out.push({
      lift: lift.lift,
      oldTm,
      newTm: hit && lift.increment ? +(oldTm + lift.increment).toFixed(3) : oldTm,
      hit,
      detail,
    })
  }
  return out
}
