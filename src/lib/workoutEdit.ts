// Editing a workout from the app.
//
// During a session, edits (add/remove/change sets, add/remove/reorder exercises) apply to today's
// copy of the rows only. Each row carries an exercise id so logged sets stay attached while things
// move around. "Save to <workout>" then writes it back to the workout's tab (see rowsToSave in cells.ts).

import type { PlanRow } from './types'
import { groupRows, sameRows, type RowGroup } from './plan'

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
