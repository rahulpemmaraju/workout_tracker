import { describe, expect, it } from 'vitest'
import type { PlanRow } from './types'
import { addExercise, addSet, editSet, moveExercise, removeExercise, removeSet, sameAsPlan, shiftLogged, withIds } from './workoutEdit'
import { resolveDay, weekView } from './plan'
import { parseBook } from './book'
import { seedBook } from './seed'

const { plan, lifts } = parseBook(seedBook())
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
