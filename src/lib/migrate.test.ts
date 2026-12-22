import { describe, expect, it } from 'vitest'
import { needsMigration, planMigration } from './migrate'
import { parseBook } from './book'
import { applySteps } from './edits'
import { findTab, type Book } from './layout'
import { tab } from './testing'

const W = (week: number, sets: [number, number, boolean?][]) =>
  sets.map(([pct, reps, amrap], i) => ['Leg Day', week, i + 1, 'Back Squat', 1, amrap ? `${reps}+` : reps, pct, '', '', '', week === 4 ? 'deload' : ''])

/** The previous format, shaped like the user's sheet. */
const oldBook = (): Book => ({
  tabs: [
    tab('Settings', [['key', 'value'], ['unit', 'lb'], ['round_to', 5]]),
    tab('Lifts', [['lift', 'progression', 'training_max', 'increment', 'notes'], ['Back Squat', 'cycle', 217.8, 10, ''], ['Bench', 'reps', 185, 5, '']]),
    tab('Workouts', [
      ['workout', 'days', 'every', 'start', 'active', 'cycle', 'week', 'notes'],
      ['Leg Day', 'sat', 1, '', 'TRUE', 2, 1, ''],
      ['Upper 1', 'mon', 1, '2027-01-04', 'TRUE', 1, 1, ''],
      ['Squat day', 'mon', 1, '', 'FALSE', 1, 1, ''],
    ]),
    tab('Exercises', [
      ['workout', 'week', 'order', 'lift', 'sets', 'reps', 'pct', 'amrap', 'weight', 'base_lift', 'notes'],
      ...W(1, [[65, 5], [75, 5], [85, 5, true]]),
      ...W(2, [[70, 3], [80, 3], [90, 3, true]]),
      ...W(3, [[75, 5], [85, 3], [95, 1, true]]),
      ...W(4, [[40, 5], [50, 5], [60, 5]]),
      ['Leg Day', '', 10, 'Leg Curl', 3, '10-12', '', '', '', '', 'seat 4'],
      ['Upper 1', '', 1, 'Bench', 1, 5, 100, '', '', '', 'top set'],
      ['Upper 1', '', 2, 'Bench', 3, 8, '', '', '', '', ''],
      ['Upper 1', '', 3, 'Dips', 3, '8-10', '', '', '', '', ''],
      ['Upper 1', '', 4, 'Approach Jumps', 1, '', '', '', '', '', ''],
      ['Squat day', '', 1, 'Squat', 5, 5, 80, '', '', '', ''],
    ]),
    tab('Log', [
      ['timestamp', 'date', 'session_id', 'workout', 'cycle', 'week', 'lift', 'set_no', 'target_weight', 'target_reps', 'actual_weight', 'actual_reps', 'amrap', 'notes'],
      ['t', '2026-12-12', 's1', 'Leg Day', 1, 3, 'Back Squat', 1, 165, '5', 165, 5, '', 'good day'],
      ['t', '2026-12-12', 's1', 'Leg Day', 1, 3, 'Back Squat', 2, 185, '3', 185, 3, '', ''],
      ['t', '2026-12-12', 's1', 'Leg Day', 1, 3, 'Back Squat', 3, 205, '1+', 205, 3, 'TRUE', ''],
      ['t', '2026-12-12', 's1', 'Leg Day', 1, 3, 'Nordic Curl', 1, '', '10-12', '', 6, '', 'instead of Leg Curl'],
      ['t', '2026-12-12', 's1', 'Leg Day', 1, 3, 'Nordic Curl', 2, '', '10-12', '', 5, '', 'instead of Leg Curl'],
      ['t', '2026-12-19', 's2', 'Leg Day', 1, 4, 'Back Squat', 1, 85, '5', 85, 5, '', ''],
      ['t', '2026-12-19', 's2', 'Leg Day', 1, 4, 'Calf Raise', 1, '', '', 90, 15, '', ''],
      ['t', '2026-12-21', 's3', 'Upper 1', 1, 1, 'Bench', 1, 185, '5', 185, 5, '', ''],
      ['t', '2026-12-21', 's3', 'Upper 1', 1, 1, 'Bench', 2, '', '8', 160, 8, '', ''],
    ]),
    tab('TMHistory', [['date', 'lift', 'old_tm', 'new_tm', 'reason']]),
    tab('Calendar', [['workout', 'from', 'date', 'note'], ['Leg Day', '2026-12-26', '', '']]),
  ],
})

describe('migration from the one-row-per-set format', () => {
  const before = oldBook()
  const { draft, summary } = planMigration(before, '2026-12-22')
  const after = draft.book
  const s = parseBook(after)

  it('only runs on an unconverted old sheet', () => {
    expect(needsMigration(before)).toBe(true)
    expect(needsMigration(after)).toBe(false)
    expect(applySteps(before, draft.steps)).toEqual(after)
  })

  it('one tab per workout; unused turned-off ones are skipped; old tabs left alone', () => {
    expect(s.workouts.map((w) => [w.name, w.days, w.start, w.active])).toEqual([
      ['Leg Day', [6], '', true],
      ['Upper 1', [1], '2027-01-04', true],
    ])
    expect(after.tabs.map((t) => t.title)).toEqual([
      'Settings', 'Lifts', 'Workouts', 'Exercises', 'Log', 'TMHistory', 'Calendar', 'Leg Day', 'Upper 1', 'Progressions',
    ])
    for (const t of ['Lifts', 'Workouts', 'Exercises', 'Log']) expect(findTab(after, t)).toEqual(findTab(before, t))
    expect(summary).toMatch(/Skipped unused workouts that were turned off: Squat day/)
    expect(s.warnings).toEqual([])
  })

  it('the 5/3/1 wave becomes the 5/3/1 template; top sets become "+5" rows; a week-only note stays off the row', () => {
    expect(s.templates.map((t) => [t.name, t.labels, t.increment])).toEqual([['5/3/1', ['Week 1', 'Week 2', 'Week 3', 'Deload'], 10]])
    expect(s.rows.map((r) => [r.workout, r.name, r.sets, r.progression, r.max, r.notes])).toEqual([
      ['Leg Day', 'Back Squat', '', '5/3/1', 217.8, ''],
      ['Leg Day', 'Leg Curl', '3x10-12', '', null, 'seat 4'],
      ['Leg Day', 'Calf Raise', '', '', null, ''],
      ['Upper 1', 'Bench', '1x5, 3x8', '+5', 185, 'top set'],
      ['Upper 1', 'Dips', '3x8-10', '', null, ''],
      ['Upper 1', 'Approach Jumps', '1x?', '', null, ''],
    ])
    expect(s.warnings).toEqual([])
    expect(s.plan.find((r) => r.lift === 'Approach Jumps')).toMatchObject({ sets: 1, reps: '' })
  })

  it('history: one column per session, swaps in the original row, wave tags', () => {
    const legDay = findTab(after, 'Leg Day')!.values
    expect(legDay[3].slice(5)).toEqual(['2026-12-12', '2026-12-19', '2027-01-02 (next)'])
    expect(legDay[4].slice(5)).toEqual(['W3 165x5, 185x3, 205x3', 'W4 85x5', 'W1 140x5, 165x5, 185x5+'])
    expect(legDay[5][5]).toBe('Nordic Curl: x6,5')
    expect(legDay[6][6]).toBe('90x15')
    expect(legDay[7].slice(0, 6)).toEqual(['Session notes', '', '', '', '', 'good day'])
    expect(s.sessions.map((x) => [x.workout, x.date, x.week])).toEqual([['Leg Day', '2026-12-12', 3], ['Leg Day', '2026-12-19', 4], ['Upper 1', '2026-12-21', 1]])
  })

  it('the next session keeps the wave position and the old move (12/26 skipped -> 1/2)', () => {
    expect(s.workouts.map((w) => [w.name, w.week, w.cycle, w.nextDate])).toEqual([
      ['Leg Day', 1, 2, '2027-01-02'],
      ['Upper 1', 1, 1, '2027-01-04'],
    ])
    expect(findTab(after, 'Upper 1')!.values[5].slice(5)).toEqual(['185x5, 160x8', '185x5, 160x8x3'])
  })
})
