import { describe, expect, it } from 'vitest'
import type { PlanRow } from './types'
import {
  addExercise, addSet, applyWorkoutEdit, applyWorkoutEditToValues, editedFrom, editSet, mergeWeek, moveExercise,
  removeExercise, removeSet, sameAsPlan, shiftLogged, withIds, type WorkoutEdit,
} from './workoutEdit'
import { resolveDay, weekView } from './plan'
import { HEADERS, parsePlan, parseSnapshot, planRowToObject } from './sheetSchema'
import { seedTabs } from './seed'

const { plan, lifts } = parseSnapshot(seedTabs())
const W = 'Squat day'
const week1 = () => weekView(plan, W, 1)
const describeRows = (rows: PlanRow[]) => rows.map((r) => `${r.lift} ${r.sets}x${r.reps}${r.amrap ? '+' : ''}${r.pct != null ? `@${r.pct}%` : r.weight != null ? `@${r.weight}` : ''}`)
const sets = (rows: PlanRow[]) => resolveDay(rows, lifts, { roundTo: 5 }).map((e) => `${e.key}:${e.sets.length}`)

describe('editing today’s copy', () => {
  it('adds a set like the last one; removes a set from the right row', () => {
    let rows = addSet(week1(), '0-Squat')
    expect(describeRows(rows)).toEqual(['Squat 1x5@65%', 'Squat 1x5@75%', 'Squat 1x5+@85%', 'Squat 6x10@50%', 'Leg Curl 3x12@50'])
    rows = removeSet(rows, '0-Squat', 2) // the 75% set
    expect(describeRows(rows).slice(0, 3)).toEqual(['Squat 1x5@65%', 'Squat 1x5+@85%', 'Squat 6x10@50%'])
    rows = removeSet(rows, '1-Leg Curl', 1)
    expect(describeRows(rows).at(-1)).toBe('Leg Curl 2x12@50')
  })

  it('edits one set, splitting and re-merging rows', () => {
    let rows = editSet(week1(), '0-Squat', 5, { pct: 55 }) // 2nd BBB set
    expect(describeRows(rows).slice(3)).toEqual(['Squat 1x10@50%', 'Squat 1x10@55%', 'Squat 3x10@50%', 'Leg Curl 3x12@50'])
    rows = editSet(rows, '0-Squat', 5, { pct: 50 })
    expect(describeRows(rows).slice(3)).toEqual(['Squat 5x10@50%', 'Leg Curl 3x12@50'])
    expect(sameAsPlan(rows, week1())).toBe(true)
    rows = editSet(rows, '1-Leg Curl', 1, { weight: null, pct: null, reps: '15' })
    expect(describeRows(rows).slice(4)).toEqual(['Leg Curl 1x15', 'Leg Curl 2x12@50'])
  })

  it('reorders, adds after the last exercise and removes, keeping keys stable', () => {
    let rows = moveExercise(week1(), '1-Leg Curl', -1)
    expect(sets(rows)).toEqual(['1-Leg Curl:3', '0-Squat:8'])
    const added = addExercise(rows, 'Back Extension', W)
    rows = added.rows
    expect(sets(rows).at(-1)).toBe(`${added.key}:3`)
    rows = removeExercise(rows, '0-Squat')
    expect(sets(rows)).toEqual(['1-Leg Curl:3', `${added.key}:3`])
    expect(sameAsPlan(rows, week1())).toBe(false)
  })

  it('logged sets move up when a set before them is removed', () => {
    expect(shiftLogged({ 'a#1': 1, 'a#2': 2, 'a#3': 3, 'b#2': 9 }, 'a', 2)).toEqual({ 'a#1': 1, 'a#2': 3, 'b#2': 9 })
  })

  it('withIds keeps the current keys', () => {
    expect(sets(withIds(week1()))).toEqual(sets(week1()))
  })
})

describe('saving to the workout', () => {
  const edit = (rows: PlanRow[], allWeeks: boolean, week = 1): WorkoutEdit => ({
    workout: W, week, allWeeks, original: weekView(plan, W, week), edited: editedFrom(rows, weekView(plan, W, week)),
  })

  it('only this week', () => {
    const rows = removeExercise(week1(), '1-Leg Curl')
    const r = applyWorkoutEdit(plan, edit(rows, false))
    expect(r.weeks).toEqual([1])
    expect(describeRows(weekView(r.plan, W, 1))).toEqual(describeRows(rows))
    expect(describeRows(weekView(r.plan, W, 2)).at(-1)).toBe('Leg Curl 3x12@50')
  })

  it('all weeks: accessories change everywhere, the squat wave only where it matched', () => {
    let rows = addSet(week1(), '0-Squat') // extra BBB set (week 1's squat only)
    rows = editSet(rows, '1-Leg Curl', 1, { reps: '15' })
    rows = editSet(rows, '1-Leg Curl', 2, { reps: '15' })
    rows = editSet(rows, '1-Leg Curl', 3, { reps: '15' })
    rows = addExercise(rows, 'Back Extension', W).rows
    const r = applyWorkoutEdit(plan, edit(rows, true))
    expect(r.weeks).toEqual([1, 2, 3, 4])
    expect([...r.kept]).toEqual([['Squat', [2, 3, 4]]])
    expect(describeRows(weekView(r.plan, W, 1))).toEqual(describeRows(rows))
    expect(describeRows(weekView(r.plan, W, 2))).toEqual([
      'Squat 1x3@70%', 'Squat 1x3@80%', 'Squat 1x3+@90%', 'Squat 5x10@50%', 'Leg Curl 3x15@50', 'Back Extension 3x10',
    ])
    // Accessories are the same every week, so they're stored once with a blank week.
    const own = r.plan.filter((x) => x.workout === W && x.lift !== 'Squat')
    expect(own.map((x) => [x.lift, x.week])).toEqual([['Leg Curl', null], ['Back Extension', null]])
    // Other workouts untouched and still after it.
    expect(r.plan.filter((x) => x.workout !== W)).toEqual(plan.filter((x) => x.workout !== W))
  })

  it('a removed exercise goes from every week; a rename applies even where the rows differ', () => {
    const others = mergeWeek(weekView(plan, W, 2), week1(), editedFrom(removeExercise(week1(), '1-Leg Curl'), week1()))
    expect(describeRows(others.rows).every((x) => x.startsWith('Squat'))).toBe(true)
    const renamed = withIds(week1()).map((x) => (x.lift === 'Squat' ? { ...x, lift: 'Front Squat' } : x))
    const m = mergeWeek(weekView(plan, W, 3), week1(), editedFrom(renamed, week1()))
    expect(describeRows(m.rows)[0]).toBe('Front Squat 1x5@75%')
    expect(m.kept).toEqual([])
  })

  it('writes the sheet: only this workout’s rows change, other rows and columns stay', () => {
    const values = [[...HEADERS.Exercises, 'mine'], ...plan.map((r) => [...HEADERS.Exercises.map((h) => planRowToObject(r)[h]), 'x'])]
    const rows = removeExercise(week1(), '1-Leg Curl')
    const out = applyWorkoutEditToValues(values, edit(rows, true))
    const parsed = parsePlan(out, [])
    expect(parsed.filter((x) => x.workout === W && x.lift === 'Leg Curl')).toEqual([])
    expect(parsed.filter((x) => x.workout !== W)).toEqual(plan.filter((x) => x.workout !== W))
    expect(out.find((r) => r[0] === 'Upper')?.at(-1)).toBe('x')
    expect(out.length).toBe(values.length) // blanks where rows were removed
  })
})
