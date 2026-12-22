import { describe, expect, it } from 'vitest'
import {
  bool, objectToRow, parseLifts, parsePins, parsePlan, parseSessions, parseSettings, parseSnapshot, parseWorkouts,
  patchCalendarValues, patchLiftValues, patchSettingsValues, patchWorkoutValues, pct, renameWorkoutIn, replaceWorkoutRows,
} from './sheetSchema'

describe('cell helpers', () => {
  it('parses percentages in several formats', () => {
    expect(pct(65)).toBe(65)
    expect(pct('65%')).toBe(65)
    expect(pct(0.65)).toBe(65)
    expect(pct(0.925)).toBe(92.5)
    expect(pct('')).toBeNull()
    expect(pct('abc')).toBeNull()
  })
  it('parses booleans loosely', () => {
    expect([true, 'TRUE', 'yes', 'x', 1].map(bool)).toEqual([true, true, true, true, true])
    expect([false, '', 'no', 0, null].map(bool)).toEqual([false, false, false, false, false])
  })
})

describe('parsers', () => {
  it('reads Exercises by header name, in any column order', () => {
    const w: string[] = []
    const rows = parsePlan(
      [
        ['Lift', 'Workout', 'Week', 'pct', 'reps'],
        ['Squat', 'X', 1, '80%', '5+'],
        ['', '', '', '', ''],
        ['Curl', 'X', '', '', 10],
        ['Bench', '', '', 70, 5],
      ],
      w,
    )
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ lift: 'Squat', week: 1, pct: 80, reps: '5', amrap: true, sets: 1, order: 0 })
    expect(rows[1]).toMatchObject({ lift: 'Curl', week: null })
    expect(w).toEqual(['Exercises row 5: needs workout and lift, skipped.'])
  })

  it('reads Workouts with defaults', () => {
    const w: string[] = []
    const ws = parseWorkouts(
      [['workout', 'days', 'every', 'active', 'week'], ['Squat day', 'Mon, Thu', '', '', 3], ['Pull', 'fri', 2, 'FALSE', ''], ['Arms', 'whenever', '', '', ''], ['squat DAY', 'tue', '', '', '']],
      w,
    )
    expect(ws.map((x) => [x.name, x.days, x.every, x.active, x.cycle, x.week])).toEqual([
      ['Squat day', [1, 4], 1, true, 1, 3],
      ['Pull', [5], 2, false, 1, 1],
      ['Arms', [], 1, true, 1, 1],
    ])
    expect(w).toEqual([
      'Workouts row 4: days "whenever" not understood (use e.g. mon,thu).',
      'Workouts row 5: "squat DAY" is listed twice, using the first.',
    ])
  })

  it('reads Settings with defaults per unit', () => {
    const s = parseSettings([['key', 'value'], ['unit', 'kg'], ['week', 3]], [])
    expect(s).toEqual({ unit: 'kg', barWeight: 20, roundTo: 2.5, plates: [25, 20, 15, 10, 5, 2.5, 1.25] })
  })

  it('warns about exercises of a workout that is not in Workouts, and uses the Workouts spelling', () => {
    const s = parseSnapshot({
      Workouts: [['workout', 'days'], ['Squat Day', 'mon']],
      Exercises: [['workout', 'lift'], ['squat day', 'Squat'], ['Ghost', 'Row']],
    })
    expect(s.plan.map((r) => r.workout)).toEqual(['Squat Day', 'Ghost'])
    expect(s.warnings).toEqual(['Exercises: "Ghost" has no row in Workouts, so it\'s never scheduled. Add it there.'])
  })

  it('reads old Log rows (program + day) under a workout name', () => {
    const [x] = parseSessions([['session_id', 'date', 'program', 'week', 'day', 'lift'], ['a', '2026-12-01', '5/3/1', 2, 3, 'Bench']])
    expect(x).toMatchObject({ workout: '5/3/1 day 3', week: 2 })
  })

  it('warns on non-numeric TMs', () => {
    const w: string[] = []
    const l = parseLifts([['lift', 'training_max'], ['Squat', 'heavy']], w)
    expect(l[0].trainingMax).toBeNull()
    expect(w).toHaveLength(1)
  })
})

describe('patchers', () => {
  it('patches Settings keeping unknown keys', () => {
    const out = patchSettingsValues(
      [['key', 'value'], ['week', 1], ['my_note', 'hi']],
      { week: 2, day: 3 },
    )
    expect(out).toEqual([['key', 'value'], ['week', 2], ['my_note', 'hi'], ['day', 3]])
  })

  it('patches Lifts by header and appends new lifts', () => {
    const out = patchLiftValues(
      [['notes', 'lift', 'training_max', 'cycle_increment'], ['n', 'Squat', 275, 10]],
      [{ lift: 'squat', trainingMax: 285 }, { lift: 'Row', trainingMax: 135, increment: 5 }],
    )
    expect(out).toEqual([
      ['notes', 'lift', 'training_max', 'cycle_increment'],
      ['n', 'Squat', 285, 10],
      ['', 'Row', 135, 5],
    ])
  })

  it('orders objects by header', () => {
    expect(objectToRow(['b', 'a', 'c'], { a: 1, b: 2, z: 9 })).toEqual([2, 1, ''])
  })
})

import { parseLastWeights } from './sheetSchema'

describe('progression + last weights', () => {
  it('reads progression and the legacy cycle_increment column', () => {
    const w: string[] = []
    const l = parseLifts(
      [['lift', 'progression', 'training_max', 'cycle_increment'], ['Bench', 'reps', 225, 5], ['Squat', '', 300, 10], ['Row', 'weird', 1, 1]],
      w,
    )
    expect(l.map((x) => [x.progression, x.increment])).toEqual([['reps', 5], ['cycle', 10], ['cycle', 1]])
    expect(w).toHaveLength(1)
  })

  it('writes increment into the legacy column and adds progression when needed', () => {
    const out = patchLiftValues([['lift', 'training_max', 'cycle_increment'], ['Bench', 225, 5]], [{ lift: 'Bench', increment: 2.5, progression: 'reps' }])
    expect(out).toEqual([['lift', 'training_max', 'cycle_increment', 'progression'], ['Bench', 225, 2.5, 'reps']])
  })

  it('keeps the latest session of hand-entered weights per lift', () => {
    const H = ['session_id', 'lift', 'set_no', 'target_weight', 'actual_weight']
    expect(
      parseLastWeights([
        H,
        ['a', 'Bench', 1, 225, 225],
        ['a', 'Bench', 2, '', 180],
        ['a', 'Bench', 3, '', 180],
        ['b', 'Bench', 1, 230, 230],
        ['b', 'Bench', 3, '', 190],
        ['b', 'Bench', 2, '', 185],
        ['b', 'Chin-up', 1, '', ''],
      ]),
    ).toEqual({ bench: [185, 190] })
  })
})

import { renameLiftInPlan } from './sheetSchema'

describe('renameLiftInPlan', () => {
  const v = [
    ['workout', 'week', 'lift'],
    ['A', 1, 'Bench'],
    ['A', '', 'bench'],
    ['B', '', 'Bench'],
  ]
  it('renames in every workout', () => {
    const r = renameLiftInPlan(v, { from: 'Bench', to: 'Incline Bench' })
    expect(r.count).toBe(3)
  })
  it('renames in one workout', () => {
    const r = renameLiftInPlan(v, { from: 'Bench', to: 'Incline Bench', workout: 'a' })
    expect(r.count).toBe(2)
    expect(r.values.map((x) => x[2])).toEqual(['lift', 'Incline Bench', 'Incline Bench', 'Bench'])
  })
})

describe('workout + calendar patchers', () => {
  it('upserts, renames and removes workouts, keeping other columns', () => {
    const v = [['workout', 'days', 'mine'], ['Squat day', 'mon', 'x'], ['Pull', 'fri', 'y']]
    const out = patchWorkoutValues(v, [
      { name: 'squat day', week: 2, days: [1, 4] },
      { name: 'Pull', remove: true },
      { name: 'Upper', days: [3] },
      { name: 'Squat day', rename: 'Legs' },
    ])
    const ws = parseWorkouts(out, [])
    expect(ws.map((w) => [w.name, w.days, w.week])).toEqual([['Legs', [1, 4], 2], ['Upper', [3], 1]])
    expect(out[1][2]).toBe('x')
    expect(out).toHaveLength(3) // a removed row leaves a blank so the rewrite clears it
    expect(out[0]).toEqual(['workout', 'days', 'mine', 'every', 'start', 'active', 'cycle', 'week', 'notes'])
  })

  it('replaces one workout’s exercises in place', () => {
    const v = [['workout', 'lift', 'my_col'], ['A', 'Squat', 'k'], ['B', 'Bench', 'old'], ['B', 'Row', 'old'], ['C', 'Curl', 'k']]
    const out = replaceWorkoutRows(v, 'B', [{ lift: 'Press', sets: 3 }])
    expect(out.map((r) => r[0])).toEqual(['workout', 'A', 'B', 'C', ''])
    expect(out[2].slice(0, 2)).toEqual(['B', 'Press'])
    expect(out[3][2]).toBe('k')
  })

  it('renames a workout in its exercises', () => {
    expect(renameWorkoutIn([['workout', 'lift'], ['A', 'x'], ['B', 'y']], 'a', 'Z').map((r) => r[0])).toEqual(['workout', 'Z', 'B'])
  })

  it('pins and unpins one occurrence; old-format Calendar tabs start over', () => {
    const pin = { workout: 'Pull', from: '2026-12-25', date: '2026-12-26', note: '' }
    let v = patchCalendarValues([['date', 'program', 'cycle', 'week', 'day', 'note'], ['2026-12-01', 'P', 1, 1, 1, '']], { pin })
    expect(parsePins(v, [])).toEqual([pin])
    v = patchCalendarValues(v, { pin: { ...pin, date: '' } })
    expect(parsePins(v, [])).toEqual([{ ...pin, date: '' }])
    v = patchCalendarValues(v, { unpin: { workout: 'pull', from: '2026-12-25' } })
    expect(parsePins(v, [])).toEqual([])
  })
})
