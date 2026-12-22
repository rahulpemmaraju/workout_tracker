// Editing a workout from the app.
//
// During a session, edits (add/remove/change sets, add/remove/reorder exercises) apply to today's
// copy of the rows only. Each row carries an exercise id so logged sets stay attached while things
// move around. "Save to <workout>" then writes the edited week back to the Exercises tab: to that
// wave week only, or to every week, where an exercise you changed is only replaced in weeks where it
// matched this week's (so 5/3/1 waves survive), and the weeks that differ are reported.

import type { Cell, PlanRow } from './types'
import { compressWeeks, expandWeeks, groupRows, sameRows, waveLength, workoutRows, type RowGroup } from './plan'
import { parsePlan, planRowToObject, replaceWorkoutRows } from './sheetSchema'

const norm = (s: string) => s.trim().toLowerCase()

// ---------- today's copy ----------

/** Give every row an exercise id (its current key), so keys don't change as rows move. */
export function withIds(rows: PlanRow[]): PlanRow[] {
  if (rows.every((r) => r.ex)) return rows
  return groupRows(rows).flatMap((g) => g.rows.map((r) => ({ ...r, ex: r.ex ?? g.key })))
}

const groupOf = (rows: PlanRow[], key: string) => groupRows(rows).find((g) => g.key === key)

/** Merge neighbouring identical rows of one exercise ("1x5 @100" + "1x5 @100" -> "2x5 @100"). */
export function normalize(rows: PlanRow[]): PlanRow[] {
  const out: PlanRow[] = []
  for (const r of rows) {
    const last = out[out.length - 1]
    if (last && last.ex === r.ex && sameRows([{ ...last, sets: 1 }], [{ ...r, sets: 1 }])) out[out.length - 1] = { ...last, sets: last.sets + r.sets }
    else out.push(r)
  }
  return out
}

/** One more set like the exercise's last one. */
export function addSet(rows: PlanRow[], key: string): PlanRow[] {
  const ids = withIds(rows)
  const last = groupOf(ids, key)?.rows.at(-1)
  return last ? ids.map((r) => (r === last ? { ...r, sets: r.sets + 1 } : r)) : ids
}

/** Where set `setNo` of an exercise lives: the row and how many sets of that row come before it. */
function locate(g: RowGroup, setNo: number): { row: PlanRow; offset: number } | null {
  let n = 0
  for (const row of g.rows) {
    if (setNo <= n + row.sets) return { row, offset: setNo - n - 1 }
    n += row.sets
  }
  return null
}

/** Remove one set. The exercise goes away with its last set. */
export function removeSet(rows: PlanRow[], key: string, setNo: number): PlanRow[] {
  const ids = withIds(rows)
  const g = groupOf(ids, key)
  const at = g && locate(g, setNo)
  if (!at) return ids
  return ids.flatMap((r) => (r !== at.row ? [r] : r.sets > 1 ? [{ ...r, sets: r.sets - 1 }] : []))
}

export type SetChange = Partial<Pick<PlanRow, 'reps' | 'pct' | 'weight' | 'amrap'>>

/** Change one set: its row is split around it if the row has several sets. */
export function editSet(rows: PlanRow[], key: string, setNo: number, change: SetChange): PlanRow[] {
  const ids = withIds(rows)
  const g = groupOf(ids, key)
  const at = g && locate(g, setNo)
  if (!at) return ids
  const { row, offset } = at
  const before = offset
  const after = row.sets - offset - 1
  const replaced = [
    ...(before > 0 ? [{ ...row, sets: before }] : []),
    { ...row, ...change, sets: 1 },
    ...(after > 0 ? [{ ...row, sets: after }] : []),
  ]
  return normalize(ids.flatMap((r) => (r === row ? replaced : [r])))
}

/** Logged sets after removing set `setNo` of an exercise: later sets move up one. */
export function shiftLogged<T>(logged: Record<string, T>, key: string, setNo: number): Record<string, T> {
  const out: Record<string, T> = {}
  for (const [k, v] of Object.entries(logged)) {
    const i = k.lastIndexOf('#')
    const [ex, n] = [k.slice(0, i), Number(k.slice(i + 1))]
    if (ex !== key) out[k] = v
    else if (n < setNo) out[k] = v
    else if (n > setNo) out[`${ex}#${n - 1}`] = v
  }
  return out
}

export function removeExercise(rows: PlanRow[], key: string): PlanRow[] {
  const ids = withIds(rows)
  const g = groupOf(ids, key)
  return g ? ids.filter((r) => !g.rows.includes(r)) : ids
}

export function moveExercise(rows: PlanRow[], key: string, by: -1 | 1): PlanRow[] {
  const groups = groupRows(withIds(rows))
  const i = groups.findIndex((g) => g.key === key)
  const j = i + by
  if (i < 0 || j < 0 || j >= groups.length) return withIds(rows)
  ;[groups[i], groups[j]] = [groups[j], groups[i]]
  return groups.flatMap((g) => g.rows)
}

let seq = 0
/** Add an exercise after the last one: 3 sets of 10, weight typed in at the gym. Returns its key. */
export function addExercise(rows: PlanRow[], lift: string, workout: string): { rows: PlanRow[]; key: string } {
  const ids = withIds(rows)
  const key = `new${Date.now().toString(36)}${++seq}-${lift}`
  const row: PlanRow = { workout, week: null, order: 0, lift, sets: 3, reps: '10', pct: null, amrap: false, weight: null, baseLift: '', notes: '', ex: key }
  return { rows: [...ids, row], key }
}

/** Is today's copy the same as the workout's week (ignoring how rows are split up)? */
export function sameAsPlan(rows: PlanRow[], view: PlanRow[]): boolean {
  const flat = (rs: PlanRow[]) =>
    groupRows(rs).flatMap((g) =>
      normalize(g.rows.map((r) => ({ ...r, ex: g.key }))).map((r) => [norm(r.lift), r.sets, r.reps, r.pct, r.amrap, r.weight, norm(r.baseLift), r.notes].join('|')),
    )
  return flat(rows).join('\n') === flat(view).join('\n')
}

// ---------- saving to the workout ----------

/** Which exercise of the workout this one started as: the k-th exercise of that lift in the week. */
export interface SourceRef {
  lift: string
  occ: number
}

export interface EditedExercise {
  src?: SourceRef
  rows: PlanRow[]
}

const occurrences = (groups: { lift: string }[]) => {
  const seen = new Map<string, number>()
  return groups.map((g) => {
    const n = (seen.get(norm(g.lift)) ?? 0) + 1
    seen.set(norm(g.lift), n)
    return n
  })
}

/**
 * Today's copy as edited exercises, each linked to the exercise of the workout's week it came from
 * (by the key it had before editing). Added exercises have no link.
 */
export function editedFrom(rows: PlanRow[], view: PlanRow[]): EditedExercise[] {
  const orig = groupRows(view)
  const occ = occurrences(orig)
  return groupRows(rows).map((g) => {
    const oi = orig.findIndex((o) => o.key === g.key)
    return {
      src: oi >= 0 ? { lift: orig[oi].lift, occ: occ[oi] } : undefined,
      rows: g.rows.map(({ ex: _ex, ...r }) => r),
    }
  })
}

export interface WorkoutEdit {
  workout: string
  week: number
  /** Also apply to the workout's other wave weeks. */
  allWeeks: boolean
  /** The week's rows before the edit (to tell what changed). */
  original: PlanRow[]
  edited: EditedExercise[]
}

interface Indexed extends RowGroup {
  occ: number
}
const indexGroups = (rows: PlanRow[]): Indexed[] => {
  const g = groupRows(rows)
  const occ = occurrences(g)
  return g.map((x, i) => ({ ...x, occ: occ[i] }))
}
const findRef = (groups: Indexed[], ref: SourceRef) => groups.findIndex((g) => norm(g.lift) === norm(ref.lift) && g.occ === ref.occ)
const sameIgnoringLift = (a: PlanRow[], b: PlanRow[]) => sameRows(a.map((r) => ({ ...r, lift: '' })), b.map((r) => ({ ...r, lift: '' })))

/**
 * Apply this week's edit to another week. Exercises you changed replace that week's only where it
 * matched this week's original (a rename alone applies regardless). Exercises you removed are
 * removed; ones you added are added; ones only that week has stay where they were.
 */
export function mergeWeek(target: PlanRow[], original: PlanRow[], edited: EditedExercise[]): { rows: PlanRow[]; kept: string[] } {
  const tg = indexGroups(target)
  const og = indexGroups(original)
  const placed: { rows: PlanRow[]; ti?: number }[] = []
  const used = new Set<number>()
  const kept: string[] = []

  for (const e of edited) {
    const oi = e.src ? findRef(og, e.src) : -1
    if (oi < 0) {
      placed.push({ rows: e.rows }) // new exercise
      continue
    }
    const ti = findRef(tg, e.src!)
    if (ti < 0) continue // that week never had it
    used.add(ti)
    const t = tg[ti].rows
    const o = og[oi].rows
    if (sameRows(t, o)) placed.push({ rows: e.rows, ti })
    else if (sameIgnoringLift(e.rows, o)) {
      const lift = e.rows[0].lift // renamed only: rename it there too
      placed.push({ rows: t.map((r) => ({ ...r, lift })), ti })
    } else {
      placed.push({ rows: t, ti })
      if (!sameRows(e.rows, o)) kept.push(o[0].lift)
    }
  }

  tg.forEach((g, ti) => {
    if (used.has(ti)) return
    if (findRef(og, g) >= 0) return // in this week's original but not in the edit: removed
    let at = 0
    placed.forEach((p, i) => {
      if (p.ti != null && p.ti < ti) at = i + 1
    })
    placed.splice(at, 0, { rows: g.rows, ti })
  })
  return { rows: placed.flatMap((p) => p.rows), kept }
}

export interface EditResult {
  rows: PlanRow[]
  weeks: number[]
  /** Exercise -> weeks where it was left alone because it differs there. */
  kept: Map<string, number[]>
}

/** The workout's new rows after an edit (from its current rows). */
export function editWorkoutRows(current: PlanRow[], edit: WorkoutEdit): EditResult {
  const length = Math.max(edit.week, waveLength(current, edit.workout))
  const weeks = expandWeeks(current, edit.workout, length)
  const own = edit.edited.flatMap((e) => e.rows)
  const kept = new Map<string, number[]>()
  const touched: number[] = []
  const next = weeks.map((rows, i) => {
    const w = i + 1
    if (w === edit.week) {
      touched.push(w)
      return own
    }
    if (!edit.allWeeks) return rows
    touched.push(w)
    const m = mergeWeek(rows, edit.original, edit.edited)
    for (const l of m.kept) kept.set(l, [...(kept.get(l) ?? []), w])
    return m.rows
  })
  return { rows: compressWeeks(edit.workout, next), weeks: touched, kept }
}

/** Apply an edit to the app's local plan (the workout's rows stay where they were). */
export function applyWorkoutEdit(plan: PlanRow[], edit: WorkoutEdit): EditResult & { plan: PlanRow[] } {
  const r = editWorkoutRows(workoutRows(plan, edit.workout), edit)
  const first = plan.findIndex((p) => norm(p.workout) === norm(edit.workout))
  const rest = plan.filter((p) => norm(p.workout) !== norm(edit.workout))
  const at = first < 0 ? rest.length : plan.slice(0, first).filter((p) => norm(p.workout) !== norm(edit.workout)).length
  return { ...r, plan: [...rest.slice(0, at), ...r.rows, ...rest.slice(at)] }
}

/** Apply an edit to the Exercises tab's values (read-modify-write when the queue flushes). */
export function applyWorkoutEditToValues(values: Cell[][], edit: WorkoutEdit): Cell[][] {
  const current = parsePlan(values, []).filter((r) => norm(r.workout) === norm(edit.workout))
  const { rows } = editWorkoutRows(current, edit)
  return replaceWorkoutRows(values, edit.workout, rows.map(planRowToObject))
}
