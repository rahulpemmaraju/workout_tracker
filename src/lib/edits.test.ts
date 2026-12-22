import { describe, expect, it } from 'vitest'
import { applySteps, planOps, type Op } from './edits'
import { parseBook } from './book'
import { findTab, parseWorkoutTab, type Book } from './layout'
import { book, legDay, tab } from './testing'
import type { Cell } from './types'

const run = (b: Book, ...ops: Op[]) => {
  const d = planOps(b, ops)
  // The plan replayed from scratch gives the same result as the working copy.
  expect(applySteps(b, d.steps)).toEqual(d.book)
  return d
}
/** A tab's rows as text, trailing blanks dropped. */
const grid = (b: Book, title: string) =>
  findTab(b, title)!.values.map((r) => {
    const out = r.map((c: Cell) => (c == null ? '' : String(c)))
    while (out.length && out[out.length - 1] === '') out.pop()
    return out.join(' | ')
  })
const col = (b: Book, title: string, c: number) => findTab(b, title)!.values.map((r) => String(r[c] ?? ''))

describe('log', () => {
  it('the planned (next) column becomes the logged one', () => {
    const d = run(book(legDay()), {
      type: 'log',
      workout: 'Leg Day',
      date: '2027-01-02',
      cells: [
        { src: 'back squat#1', name: 'Back Squat', text: 'W3 165x5, 185x3, 205x4' },
        { src: 'leg curl#1', name: 'Leg Curl', text: '70x12,12,12' },
      ],
    })
    expect(col(d.book, 'Leg Day', 7).slice(3, 8)).toEqual(['2027-01-02', 'W3 165x5, 185x3, 205x4', '70x12,12,12', '', ''])
    const s = parseBook(d.book)
    expect(s.sessions.map((x) => x.date)).toEqual(['2026-12-05', '2026-12-12', '2027-01-02'])
    expect(s.workouts[0]).toMatchObject({ week: 4, cycle: 1, nextDate: undefined })
  })

  it('a new column at the end when there is no planned one', () => {
    const t = legDay()
    t.values.forEach((r) => r.splice(7))
    const d = run(book(t), { type: 'log', workout: 'Leg Day', date: '2026-12-19', cells: [{ src: 'leg curl#1', name: 'Leg Curl', text: '75x10x3' }] })
    expect(grid(d.book, 'Leg Day')[3]).toBe('Exercise | Sets × Reps | Progression | Max | Notes | 2026-12-05 | 2026-12-12 | 2026-12-19')
    expect(col(d.book, 'Leg Day', 7)[5]).toBe('75x10x3')
  })

  it('a past date goes in date order', () => {
    const d = run(book(legDay()), { type: 'log', workout: 'Leg Day', date: '2026-12-08', cells: [{ src: 'leg curl#1', name: 'Leg Curl', text: '70x12x3' }] })
    expect(grid(d.book, 'Leg Day')[3]).toBe('Exercise | Sets × Reps | Progression | Max | Notes | 2026-12-05 | 2026-12-08 | 2026-12-12 | 2027-01-02 (next)')
    expect(parseBook(d.book).sessions.map((x) => x.date)).toEqual(['2026-12-05', '2026-12-08', '2026-12-12'])
  })

  it('an exercise added today gets a row; notes get a Session notes row', () => {
    const d = run(book(legDay()), {
      type: 'log',
      workout: 'Leg Day',
      date: '2027-01-02',
      cells: [
        { src: null, name: 'Back Extension', text: 'x15x2' },
        { src: null, name: 'Calf Raise', text: '95x15x3' }, // reuses its log-only row
      ],
      notes: 'short on time',
    })
    const g = grid(d.book, 'Leg Day')
    expect(g.slice(7)).toEqual([
      'Calf Raise |  |  |  |  |  | 90x15x3 (felt it) | 95x15x3',
      'Back Extension |  |  |  |  |  |  | x15x2',
      'Session notes |  |  |  |  |  |  | short on time',
    ])
    // Another one goes above Session notes.
    const e = run(d.book, { type: 'log', workout: 'Leg Day', date: '2027-01-09', cells: [{ src: null, name: 'Plank', text: 'x60' }] })
    expect(grid(e.book, 'Leg Day').slice(9).map((r) => r.split(' | ')[0])).toEqual(['Plank', 'Session notes'])
  })
})

describe('next', () => {
  it('writes the planned column at the end, replacing the old one', () => {
    const d = run(book(legDay()), { type: 'next', workout: 'Leg Day', date: '2027-01-09', cells: [{ src: 'back squat#1', text: 'W4 85x5' }] })
    expect(col(d.book, 'Leg Day', 7).slice(3, 7)).toEqual(['2027-01-09 (next)', 'W4 85x5', '', ''])
    expect(parseBook(d.book).workouts[0]).toMatchObject({ week: 4, nextDate: '2027-01-09' })
  })

  it('a planned column left of a logged one is moved to the end', () => {
    const t = legDay()
    t.values[3][8] = '2027-01-03'
    t.values[5][8] = '70x12x3'
    const d = run(book(t), { type: 'next', workout: 'Leg Day', date: '2027-01-09', cells: [] })
    expect(grid(d.book, 'Leg Day')[3]).toBe('Exercise | Sets × Reps | Progression | Max | Notes | 2026-12-05 | 2026-12-12 | 2027-01-03 | 2027-01-09 (next)')
  })
})

describe('setMax', () => {
  it('writes every Max for the lift, but never over a formula', () => {
    const upper = tab('Upper', [['Exercise', 'Sets × Reps', 'Progression', 'Max'], ['Back Squat', '3x5', '', "='Leg Day'!D5"]])
    const d = run(book(legDay(), upper), { type: 'setMax', lift: 'back squat', value: 227.8 })
    expect(findTab(d.book, 'Leg Day')!.values[4][3]).toBe(227.8)
    expect(findTab(d.book, 'Upper')!.values[1][3]).toBe("='Leg Day'!D5")
    expect(d.summary[1]).toMatch(/formula/)
  })
})

describe('schedule & workouts', () => {
  it('changes schedule rows, adding missing ones under the others', () => {
    const d = run(book(legDay()), { type: 'schedule', workout: 'Leg Day', days: [2, 6], every: 2, start: '2026-12-27' })
    expect(grid(d.book, 'Leg Day').slice(0, 5)).toEqual(['Days | Tue, Sat', 'Every | 2 weeks', 'Start | 2026-12-27', '', 'Exercise | Sets × Reps | Progression | Max | Notes | 2026-12-05 | 2026-12-12 | 2027-01-02 (next)'])
    expect(parseBook(d.book).workouts[0]).toMatchObject({ days: [2, 6], every: 2, start: '2026-12-27' })
  })

  it('a table at the very top gets its schedule above it', () => {
    const d = run(book(tab('X', [['Exercise', 'Sets × Reps'], ['Row', '3x10']])), { type: 'schedule', workout: 'X', days: [1], active: false })
    expect(grid(d.book, 'X')).toEqual(['Days | Mon', 'Active | no', '', 'Exercise | Sets × Reps', 'Row | 3x10'])
    expect(parseBook(d.book).workouts[0]).toMatchObject({ days: [1], active: false })
  })

  it('adds, renames and deletes workout tabs', () => {
    let d = run(book(), { type: 'addWorkout', name: 'Pull: heavy', days: [5], rows: [{ src: null, name: 'Deadlift', sets: '1x5, 2x5', progression: '+10', max: 315 }] })
    expect(grid(d.book, 'Pull- heavy')).toEqual(['Days | Fri', 'Every | 1 week', '', 'Exercise | Sets × Reps | Progression | Max | Notes', 'Deadlift | 1x5, 2x5 | +10 | 315'])
    d = run(d.book, { type: 'renameWorkout', from: 'Pull- heavy', to: 'Pull' })
    expect(parseBook(d.book).workouts.map((w) => w.name)).toEqual(['Pull'])
    d = run(d.book, { type: 'deleteWorkout', name: 'Pull' })
    expect(parseBook(d.book).workouts).toEqual([])
  })
})

describe('saveWorkout', () => {
  const names = (b: Book) =>
    grid(b, 'Leg Day').slice(4).map((r) => {
      const c = r.split(' | ').slice(0, 3)
      while (c.length && !c[c.length - 1]) c.pop()
      return c.join(' | ')
    })

  it('changes Sets × Reps, adds rows, and keeps history', () => {
    const d = run(book(legDay()), {
      type: 'saveWorkout',
      workout: 'Leg Day',
      rows: [
        { src: 'back squat#1', name: 'Back Squat' },
        { src: 'leg curl#1', name: 'Leg Curl', sets: '4x10-12' },
        { src: null, name: 'Back Extension', sets: '2x15' },
      ],
    })
    // Walking Lunge has history: it stays, as a log-only row.
    expect(names(d.book)).toEqual(['Back Squat | 3x8 | 5/3/1', 'Leg Curl | 4x10-12', 'Back Extension | 2x15', 'Walking Lunge', 'Calf Raise'])
    expect(d.summary[1]).toMatch(/Walking Lunge keeps its row/)
    expect(parseBook(d.book).sessions[0].sets.filter((x) => x.lift === 'Walking Lunge')).toHaveLength(2)
  })

  it('reorders by moving whole rows (history included); deletes a row with no history', () => {
    const t = legDay([['Box Jump', '3x3']])
    const d = run(book(t), {
      type: 'saveWorkout',
      workout: 'Leg Day',
      rows: [
        { src: 'walking lunge#1', name: 'Walking Lunge' },
        { src: 'back squat#1', name: 'Back Squat' },
        { src: 'leg curl#1', name: 'Leg Curl' },
      ],
    })
    expect(names(d.book)).toEqual(['Walking Lunge | 2x12', 'Back Squat | 3x8 | 5/3/1', 'Leg Curl | 3x10-12', 'Calf Raise'])
    expect(findTab(d.book, 'Leg Day')!.values[4][5]).toBe('40x12x2') // the lunge's history moved with it
  })
})

describe('swap', () => {
  it('the new exercise gets a row below; the old row keeps its history', () => {
    const d = run(book(legDay()), { type: 'swap', from: 'Leg Curl', to: 'Nordic Curl' })
    expect(grid(d.book, 'Leg Day').slice(5, 7)).toEqual([
      'Leg Curl |  |  |  | seat 4 | 70x12,12,11 | Nordic Curl: x6,6,5 | 70x12x3',
      'Nordic Curl | 3x10-12 |  |  | seat 4',
    ])
    const l = parseWorkoutTab(findTab(d.book, 'Leg Day')!)!
    expect(l.rows.map((r) => r.name)).toEqual(['Back Squat', 'Leg Curl', 'Nordic Curl', 'Walking Lunge', 'Calf Raise'])
  })

  it('a %-based swap takes the new lift’s Max', () => {
    const d = run(book(legDay()), { type: 'swap', from: 'Back Squat', to: 'Front Squat', max: 180 })
    expect(grid(d.book, 'Leg Day')[5]).toBe('Front Squat | 3x8 | 5/3/1 | 180')
    expect(parseBook(d.book).lifts.map((l) => [l.lift, l.trainingMax])).toEqual([['Back Squat', 217.8], ['Front Squat', 180]])
  })
})

describe('settings & progressions', () => {
  it('updates settings in place and adds new keys', () => {
    const d = run(book(), { type: 'settings', patch: { unit: 'kg', round_to: 2.5 } })
    expect(grid(d.book, 'Settings')).toEqual(['key | value', 'unit | kg', 'round_to | 2.5'])
  })

  it('adds and replaces progression blocks', () => {
    let d = run(book(), { type: 'progression', name: 'Squat wave', labels: ['W1', 'W2'], weeks: [['70% x5x5'], ['75% x5x5', '60% x5']], increment: 5 })
    expect(parseBook(d.book).templates.map((t) => [t.name, t.weeks.map((w) => w.length)])).toEqual([['5/3/1', [3, 3, 3, 3]], ['Squat wave', [1, 2]]])
    d = run(d.book, { type: 'progression', name: '5/3/1', labels: ['Week 1'], weeks: [['65% x5']], increment: 10 })
    expect(parseBook(d.book).templates.map((t) => [t.name, t.weeks.length])).toEqual([['5/3/1', 1], ['Squat wave', 2]])
  })
})

describe('the grid', () => {
  it('grows when a write would land outside it', () => {
    const t = legDay()
    t.values.forEach((r) => r.splice(7))
    t.colCount = 7
    const d = run(book(t), { type: 'log', workout: 'Leg Day', date: '2027-01-09', cells: [{ src: 'leg curl#1', name: 'Leg Curl', text: '70x12x3' }] })
    expect(findTab(d.book, 'Leg Day')!.colCount).toBeGreaterThan(8)
    expect(d.steps[0]).toMatchObject({ kind: 'structure', requests: [{ appendDimension: { dimension: 'COLUMNS' } }] })
  })
})
