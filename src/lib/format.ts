import type { PlannedExercise } from './plan'
import type { LoggedSession, LoggedSet, PlanRow } from './types'
import { formatWeight } from './weights'

/** "180×5, 205×5, 235×8" with runs collapsed: "185×8 ×3". */
export function summarizeSets(sets: { weight: number | null; reps: number | string | null }[]): string {
  const parts: { text: string; n: number }[] = []
  for (const s of sets) {
    const text = `${s.weight != null ? formatWeight(s.weight) : '—'}×${s.reps ?? '?'}`
    const last = parts[parts.length - 1]
    if (last?.text === text) last.n++
    else parts.push({ text, n: 1 })
  }
  return parts.map((p) => (p.n > 1 ? `${p.text} ×${p.n}` : p.text)).join(', ')
}

export const summarizeExercise = (ex: PlannedExercise) =>
  summarizeSets(ex.sets.map((s) => ({ weight: s.defaultWeight, reps: s.amrap ? `${s.reps}+` : s.reps })))

/** One Exercises row as text: "Squat 5x5 @75%", "Front Squat 3x5 @60% of Squat", "DB Row 5x10 @60", "Chin-up 5x10". */
export function describeRow(r: PlanRow): string {
  let s = `${r.lift} ${r.sets}x${r.reps || '?'}${r.amrap ? '+' : ''}`
  if (r.pct != null) s += ` @${formatWeight(r.pct)}%${r.baseLift ? ` of ${r.baseLift}` : ''}`
  else if (r.weight != null) s += ` @${formatWeight(r.weight)}`
  if (r.notes) s += ` (${r.notes})`
  return s
}

export interface LastTime {
  date: string
  workout: string
  sets: LoggedSet[]
}

/** The most recent logged session that has sets of `lift` (name matched case-insensitively), with just those sets. */
export function lastTime(sessions: LoggedSession[], lift: string): LastTime | null {
  const key = lift.trim().toLowerCase()
  let best: LastTime | null = null
  for (const s of sessions) {
    const sets = s.sets.filter((x) => x.lift.trim().toLowerCase() === key && (x.weight != null || x.reps != null))
    // Sessions are in log order, so a later one on the same date wins.
    if (sets.length && (!best || s.date >= best.date)) best = { date: s.date, workout: s.workout, sets }
  }
  if (best) best.sets = [...best.sets].sort((a, b) => a.setNo - b.setNo)
  return best
}
