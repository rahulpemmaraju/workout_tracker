import { describe, expect, it } from 'vitest'
import { loggedCells, nextOp, plannedCells, rowsToSave } from './cells'
import { parseBook } from './book'
import { getWorkout, resolveDay, weekView } from './plan'
import { addExercise, addSet, removeExercise, withIds } from './workoutEdit'
import { book, legDay } from './testing'

const s = parseBook(book(legDay()))
const week = 3
const day = () => getWorkout(s.plan, 'Leg Day', week, s.lifts, s.settings, s.lastWeights)

describe('loggedCells', () => {
  it('one cell per sheet row: wave rows tagged, swaps in the original row, undone sets left out', () => {
    const exercises = getWorkout(s.plan, 'Leg Day', week, s.lifts, s.settings, s.lastWeights, { [day()[1].key]: 'Nordic Curl' })
    const cells = loggedCells(exercises, (ex, n) => (ex.lift === 'Walking Lunge' ? undefined : { done: n <= 3, weight: ex.sets[n - 1].defaultWeight, reps: 5 }), week)
    expect(cells).toEqual([
      { src: 'back squat#1', name: 'Back Squat', text: 'W3 165x5, 185x5, 205x5' },
      { src: 'leg curl#1', name: 'Leg Curl', text: 'Nordic Curl: x5x3' },
    ])
  })

  it('an exercise added today has no row yet', () => {
    const rows = addExercise(withIds(weekView(s.plan, 'Leg Day', week)), 'Plank', 'Leg Day').rows
    const exercises = resolveDay(rows, s.lifts, s.settings)
    const plank = exercises.at(-1)!
    expect(loggedCells([plank], () => ({ done: true, weight: null, reps: 60 }), week)).toEqual([{ src: null, name: 'Plank', text: 'x60x3' }])
  })
})

describe('planned cells', () => {
  it('targets from the Max, hand-entered sets from last time', () => {
    expect(plannedCells(s, 'Leg Day', 4)).toEqual([
      { src: 'back squat#1', text: 'W4 85x5, 110x5, 130x5, 155x8x3' },
      { src: 'leg curl#1', text: '70x10-12x3' },
      { src: 'walking lunge#1', text: '40x12x2' },
    ])
  })
  it('a row with neither weights nor reps gets a blank cell, not "x"', () => {
    const t = parseBook(book(legDay([['Approach Jumps', '1x?', '', '', '']])))
    expect(plannedCells(t, 'Leg Day', 4).at(-1)).toEqual({ src: 'approach jumps#1', text: '' })
  })
  it('dated on the next scheduled day after the given one', () => {
    expect(nextOp(s, 'Leg Day', 4, { after: '2027-01-02' })).toMatchObject({ type: 'next', date: '2027-01-09' })
  })
})

describe('rowsToSave', () => {
  const view = weekView(s.plan, 'Leg Day', week)
  it('unchanged rows are left alone', () => {
    expect(rowsToSave(s, 'Leg Day', withIds(view), view)).toEqual({
      rows: [
        { src: 'back squat#1', name: 'Back Squat' },
        { src: 'leg curl#1', name: 'Leg Curl' },
        { src: 'walking lunge#1', name: 'Walking Lunge' },
      ],
      waveChanged: [],
    })
  })
  it('a changed row gets its Sets × Reps rewritten; added and removed exercises', () => {
    let rows = addSet(withIds(view), '1-Leg Curl')
    rows = removeExercise(rows, '2-Walking Lunge')
    rows = addExercise(rows, 'Plank', 'Leg Day').rows
    expect(rowsToSave(s, 'Leg Day', rows, view).rows).toEqual([
      { src: 'back squat#1', name: 'Back Squat' },
      { src: 'leg curl#1', name: 'Leg Curl', sets: '4x10-12' },
      { src: null, name: 'Plank', sets: '3x10' },
    ])
  })
  it('wave sets changed today are reported, not saved', () => {
    const r = rowsToSave(s, 'Leg Day', addSet(withIds(view), '0-Back Squat'), view)
    expect(r.rows[0]).toEqual({ src: 'back squat#1', name: 'Back Squat', sets: '4x8' })
    expect(r.waveChanged).toEqual([])
    const wave = withIds(view).map((x, i) => (i === 0 ? { ...x, reps: '3' } : x))
    expect(rowsToSave(s, 'Leg Day', wave, view).waveChanged).toEqual(['Back Squat'])
  })
})
