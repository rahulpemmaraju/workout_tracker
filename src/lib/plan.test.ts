import { describe, expect, it } from 'vitest'
import { compressWeeks, cycleLiftsOf, expandWeeks, getWorkout, groupRows, nextWeek, waveLength, weekView } from './plan'
import { parseSnapshot } from './sheetSchema'
import { seedTabs } from './seed'
import type { PlanRow } from './types'

const snap = parseSnapshot(seedTabs())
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
    const [bench] = getWorkout(plan, 'Upper', 1, lifts, settings, { bench: [155, 150] })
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

describe('expand / compress', () => {
  it('round-trips a wave compactly', () => {
    const rows = compressWeeks('Squat day', expandWeeks(plan, 'Squat day'))
    const leg = rows.filter((x) => x.lift === 'Leg Curl')
    expect(leg).toHaveLength(1)
    expect(leg[0].week).toBeNull()
    expect(rows.filter((x) => x.lift === 'Squat' && x.week === 2)).toHaveLength(4)
    const again = parseSnapshot({ ...seedTabs() }).plan // sanity: same views from compressed rows
    for (const w of [1, 2, 3, 4]) {
      const a = weekView(rows, 'Squat day', w).map((x) => `${x.lift}${x.sets}x${x.reps}@${x.pct ?? x.weight}`)
      const b = weekView(again, 'Squat day', w).map((x) => `${x.lift}${x.sets}x${x.reps}@${x.pct ?? x.weight}`)
      expect(a).toEqual(b)
    }
  })

  it('weeks with different exercises get every row tagged', () => {
    const base = expandWeeks(plan, 'Squat day')
    base[3] = base[3].filter((x) => x.lift !== 'Leg Curl') // deload without leg curls
    const rows = compressWeeks('Squat day', base)
    expect(rows.every((x) => x.week != null)).toBe(true)
    expect(weekView(rows, 'Squat day', 4).map((x) => x.lift)).toEqual(['Squat', 'Squat', 'Squat'])
    expect(weekView(rows, 'Squat day', 1).at(-1)?.lift).toBe('Leg Curl')
  })
})
