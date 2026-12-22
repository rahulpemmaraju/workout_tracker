import { describe, expect, it } from 'vitest'
import { migrateLegacy } from './migrate'
import { parseSnapshot } from './sheetSchema'
import { getWorkout, waveLength } from './plan'

// A sheet from before named workouts: two-day, two-week program + an inactive one.
const P = ['program', 'week', 'day', 'order', 'lift', 'sets', 'reps', 'pct', 'amrap', 'weight', 'base_lift', 'notes']
const legacy = {
  Settings: [['key', 'value'], ['active_program', 'Main'], ['cycle', 2], ['week', 2], ['day', 2], ['schedule', 'tue,sat']],
  Lifts: [['lift', 'training_max'], ['Squat', 300], ['Bench', 200]],
  Programs: [
    P,
    ['Main', 1, 1, 1, 'Squat', 1, 5, 80, '', '', '', ''],
    ['Main', 1, 1, 2, 'Curl', 3, 10, '', '', 30, '', ''],
    ['Main', 1, 2, 1, 'Bench', 1, 5, 80, '', '', '', ''],
    ['Main', 2, 1, 1, 'Squat', 1, 3, 85, '', '', '', ''],
    ['Main', 2, 1, 2, 'Curl', 3, 10, '', '', 30, '', ''],
    ['Main', 2, 2, 1, 'Bench', 1, 3, 85, '', '', '', ''],
    ['Other', 1, 1, 1, 'Squat', 5, 5, 70, '', '', '', ''],
  ],
}

describe('migrateLegacy', () => {
  it('turns each program day into a named workout on the old schedule', () => {
    const m = migrateLegacy(legacy)!
    const s = parseSnapshot({ ...legacy, Workouts: m.Workouts, Exercises: m.Exercises })
    expect(s.warnings).toEqual([])
    expect(s.workouts.map((w) => [w.name, w.days, w.active, w.cycle, w.week])).toEqual([
      ['Squat day', [2], true, 3, 1], // day 1 of week 2 was already done: the wave wraps into cycle 3
      ['Bench day', [6], true, 2, 2], // day 2 is next: week 2
      ['Other: Squat day', [], false, 1, 1],
    ])
    expect(waveLength(s.plan, 'Squat day')).toBe(2)
    expect(getWorkout(s.plan, 'Squat day', 2, s.lifts, s.settings).map((e) => `${e.lift}:${e.sets[0].targetWeight}`)).toEqual(['Squat:255', 'Curl:30'])
    // Curl is the same both weeks: one row with a blank week.
    expect(s.plan.filter((r) => r.lift === 'Curl').map((r) => r.week)).toEqual([null])
    expect(m.summary).toMatch(/Squat day, Bench day, Other: Squat day \(off\)/)
  })

  it('does nothing once Workouts/Exercises have rows, or without a Programs tab', () => {
    expect(migrateLegacy({ ...legacy, Workouts: [['workout'], ['X']] })).toBeNull()
    expect(migrateLegacy({ Settings: legacy.Settings })).toBeNull()
  })
})
