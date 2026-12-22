import { describe, expect, it } from 'vitest'
import { cycleLiftsOf, getWorkout, groupRows, nextWeek, waveLength, weekView } from './plan'
import { parseBook } from './book'
import { seedBook } from './seed'
import type { PlanRow } from './types'

const snap = parseBook(seedBook())
const { plan, lifts, settings } = snap

describe('seed data', () => {
  it('parses without warnings', () => {
    expect(snap.warnings).toEqual([])
    expect(snap.workouts.map((w) => `${w.name}:${w.days.join()}`)).toEqual(['Squat day:1', 'Upper:3', 'Pull:5'])
  })
})

describe('waves', () => {
  it('a workout with week numbers has a wave; one without repeats', () => {
    expect(waveLength(plan, 'Squat day')).toBe(4)
    expect(waveLength(plan, 'Upper')).toBe(1)
  })

  it('week view = that week’s rows + every-week rows, in order', () => {
    expect(weekView(plan, 'Squat day', 4).map((r) => `${r.lift} ${r.pct ?? r.weight}`)).toEqual([
      'Squat 40', 'Squat 50', 'Squat 60', 'Leg Curl 50',
    ])
  })

  it('moves through the wave and wraps into the next cycle', () => {
    expect(nextWeek(1, 1, 4)).toEqual({ week: 2, cycle: 1, cycleComplete: false })
    expect(nextWeek(4, 1, 4)).toEqual({ week: 1, cycle: 2, cycleComplete: true })
    expect(nextWeek(1, 3, 1)).toEqual({ week: 1, cycle: 3, cycleComplete: false })
  })

  it('knows which cycle lifts a workout uses', () => {
    expect(cycleLiftsOf(plan, 'Squat day', lifts)).toEqual(['Squat'])
    expect(cycleLiftsOf(plan, 'Upper', lifts)).toEqual([]) // bench is a top-set lift
  })
})

describe('getWorkout', () => {
  it('computes 5/3/1 week 1 squat day from the TM', () => {
    // Squat TM 275: 65/75/85% -> 180/205/235, BBB 50% -> 140
    const day = getWorkout(plan, 'Squat day', 1, lifts, settings)
    expect(day.map((e) => e.lift)).toEqual(['Squat', 'Leg Curl'])
    expect(day[0].sets.map((s) => s.targetWeight)).toEqual([180, 205, 235, 140, 140, 140, 140, 140])
    expect(day[0].sets[2]).toMatchObject({ amrap: true, reps: '5' })
    expect(day[1].sets.map((s) => s.targetWeight)).toEqual([50, 50, 50])
  })

  it('top set at the working weight, back-offs typed in', () => {
    const [bench] = getWorkout(plan, 'Upper', 1, lifts, settings, { bench: [[185, 155, 150]] })
    expect(bench.sets.map((s) => [s.targetWeight, s.defaultWeight, s.drivesProgression])).toEqual([
      [185, 185, true], [null, 155, false], [null, 150, false], [null, 150, false],
    ])
  })

  it('swaps for today use the new lift', () => {
    const key = getWorkout(plan, 'Upper', 1, lifts, settings)[1].key
    const day = getWorkout(plan, 'Upper', 1, lifts, settings, {}, { [key]: 'Cable Row' })
    expect(day[1]).toMatchObject({ lift: 'Cable Row', swappedFrom: 'DB Row' })
    expect(day[1].sets[0].targetWeight).toBeNull() // fixed weight doesn't carry over
  })
})

describe('groupRows', () => {
  const r = (lift: string, ex?: string): PlanRow => ({ workout: 'W', week: null, order: 0, lift, sets: 1, reps: '5', pct: null, amrap: false, weight: null, baseLift: '', notes: '', ex })
  it('groups neighbours of the same lift, keyed by position', () => {
    expect(groupRows([r('A'), r('a'), r('B'), r('A')]).map((g) => [g.key, g.rows.length])).toEqual([['0-A', 2], ['1-B', 1], ['2-A', 1]])
  })
  it('exercise ids win', () => {
    expect(groupRows([r('A', 'x'), r('A', 'y')]).map((g) => g.key)).toEqual(['x', 'y'])
  })
})
