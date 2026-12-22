import { describe, expect, it } from 'vitest'
import { proposeTmBumps } from './progression'

describe('proposeTmBumps', () => {
  it('adds the cycle increment and skips lifts without TM or increment', () => {
    expect(
      proposeTmBumps([
        { lift: 'Squat', trainingMax: 275, progression: 'cycle' as const, increment: 10, template: '' },
        { lift: 'Press', trainingMax: 42.5, progression: 'cycle' as const, increment: 1.25, template: '' },
        { lift: 'Curl', trainingMax: 50, progression: 'cycle' as const, increment: 0, template: '' },
        { lift: 'Row', trainingMax: null, progression: 'cycle' as const, increment: 5, template: '' },
      ]),
    ).toEqual([
      { lift: 'Squat', oldTm: 275, newTm: 285 },
      { lift: 'Press', oldTm: 42.5, newTm: 43.75 },
    ])
  })
})

import { evaluateRepProgression } from './progression'
import { getWorkout } from './plan'
import type { Lift, PlanRow } from './types'

describe('evaluateRepProgression (top set + back-offs)', () => {
  const lifts: Lift[] = [
    { lift: 'Bench', progression: 'reps', trainingMax: 225, increment: 5, template: '' },
    { lift: 'Squat', progression: 'cycle', trainingMax: 300, increment: 10, template: '' },
  ]
  const row = (r: Partial<PlanRow>): PlanRow => ({
    workout: 'P', week: null, order: 0, lift: 'Bench', sets: 1, reps: '5', pct: null, amrap: false,
    weight: null, baseLift: '', notes: '', ...r,
  })
  const rows = [
    row({ order: 1, pct: 100, reps: '5' }), // top set
    row({ order: 2, sets: 3, reps: '8' }), // back-offs, typed in
    row({ order: 3, lift: 'Squat', pct: 85, reps: '5' }),
  ]
  const day = getWorkout(rows, 'P', 1, lifts, { roundTo: 5 }, { bench: [[225, 185, 185, 180]] })

  it('marks only >=100% sets of reps lifts as progression sets and pre-fills back-offs', () => {
    const bench = day[0]
    expect(bench.sets.map((s) => s.drivesProgression)).toEqual([true, false, false, false])
    expect(bench.sets[0]).toMatchObject({ targetWeight: 225, defaultWeight: 225 })
    expect(bench.sets.slice(1).map((s) => s.defaultWeight)).toEqual([185, 185, 180])
    expect(day[1].sets[0].drivesProgression).toBe(false) // cycle lift
  })

  it('adds the increment when the top set is hit', () => {
    const r = evaluateRepProgression(day, (_ex, setNo) => (setNo === 1 ? { done: true, weight: 225, reps: 6 } : undefined), lifts)
    expect(r).toEqual([{ lift: 'Bench', oldTm: 225, newTm: 230, hit: true, detail: '225×6 ✓' }])
  })

  it('keeps the weight when reps are missed', () => {
    const r = evaluateRepProgression(day, () => ({ done: true, weight: 225, reps: 4 }), lifts)
    expect(r[0]).toMatchObject({ hit: false, newTm: 225, detail: '225×4 (needed 5)' })
  })

  it('a rep range needs its top to count as hit', () => {
    const ranged = getWorkout([row({ pct: 100, reps: '6-8' })], 'P', 1, lifts, { roundTo: 5 })
    const at = (reps: number) => evaluateRepProgression(ranged, () => ({ done: true, weight: 225, reps }), lifts)[0]
    expect(at(7)).toMatchObject({ hit: false, newTm: 225, detail: '225×7 (needed 8)' })
    expect(at(8)).toMatchObject({ hit: true, newTm: 230 })
  })

  it('does nothing when the top set was not attempted', () => {
    expect(evaluateRepProgression(day, () => undefined, lifts)).toEqual([])
  })

  it('a lighter day (<100%) never drives progression', () => {
    const light = getWorkout([row({ pct: 90 })], 'P', 1, lifts, { roundTo: 5 })
    expect(light[0].sets[0].drivesProgression).toBe(false)
    expect(light[0].sets[0].targetWeight).toBe(205) // 202.5 -> 205
  })
})

describe('proposeTmBumps ignores reps lifts', () => {
  it('only cycle lifts', () => {
    expect(
      proposeTmBumps([
        { lift: 'Bench', progression: 'reps', trainingMax: 225, increment: 5, template: '' },
        { lift: 'Squat', progression: 'cycle', trainingMax: 300, increment: 10, template: '' },
      ]).map((c) => c.lift),
    ).toEqual(['Squat'])
  })
})

describe('proposeTmBumps for one workout', () => {
  it('only the lifts given', () => {
    const lifts: Lift[] = [
      { lift: 'Squat', progression: 'cycle', trainingMax: 300, increment: 10, template: '' },
      { lift: 'Press', progression: 'cycle', trainingMax: 100, increment: 5, template: '' },
    ]
    expect(proposeTmBumps(lifts, ['squat']).map((c) => c.lift)).toEqual(['Squat'])
  })
})
