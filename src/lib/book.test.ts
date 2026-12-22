import { describe, expect, it } from 'vitest'
import { parseBook } from './book'
import { seedBook } from './seed'
import { parseWorkoutTab } from './layout'
import { book, legDay, tab } from './testing'

describe('layout', () => {
  it('finds the schedule, header, exercise rows and session columns', () => {
    const l = parseWorkoutTab(legDay())!
    expect(l.headerRow).toBe(3)
    expect(l.cols).toEqual({ name: 0, sets: 1, progression: 2, max: 3, notes: 4 })
    expect(l.rows.map((r) => r.key)).toEqual(['back squat#1', 'leg curl#1', 'walking lunge#1', 'calf raise#1'])
    expect(l.sessions.map((s) => s.date)).toEqual(['2026-12-05', '2026-12-12'])
    expect(l.next).toEqual({ col: 7, date: '2027-01-02', next: true })
    expect(l.meta.get('days')?.value).toBe('Sat')
  })
  it('columns in any order, typed dates, and a missing Progression column', () => {
    const l = parseWorkoutTab(tab('X', [['Lift', 'Notes', 'Sets', 46000], ['Row', '', '3x10', '100x10x3']]))!
    expect(l.cols).toEqual({ name: 0, sets: 2, progression: null, max: null, notes: 1 })
    expect(l.sessions[0].date).toBe('2025-12-09')
  })
  it('ignores tabs without an Exercise header, and the old format’s tabs', () => {
    expect(parseWorkoutTab(tab('Scratch', [['hello']]))).toBeNull()
    expect(parseWorkoutTab(tab('Log', [['Exercise']]))).toBeNull()
  })
})

describe('parseBook', () => {
  const s = parseBook(book(legDay()))

  it('reads the workout and its schedule', () => {
    expect(s.warnings).toEqual([])
    expect(s.workouts).toEqual([
      { name: 'Leg Day', days: [6], every: 1, start: '', active: true, cycle: 1, week: 3, notes: '', nextDate: '2027-01-02' },
    ])
  })

  it('a wave row expands per week, plus its Sets × Reps every week', () => {
    const squat = s.plan.filter((r) => r.lift === 'Back Squat')
    expect(squat.filter((r) => r.week === 1).map((r) => `${r.pct}x${r.reps}${r.amrap ? '+' : ''}`)).toEqual(['65x5', '75x5', '85x5+'])
    expect(squat.filter((r) => r.week == null).map((r) => `${r.sets}x${r.reps}`)).toEqual(['3x8'])
    expect(s.lifts).toEqual([{ lift: 'Back Squat', progression: 'cycle', trainingMax: 217.8, increment: 10, template: '5/3/1' }])
  })

  it('log-only rows aren’t planned', () => {
    expect([...new Set(s.plan.map((r) => r.lift))]).toEqual(['Back Squat', 'Leg Curl', 'Walking Lunge'])
  })

  it('sessions: sets by exercise, swaps under the new name, week tags, comments as notes', () => {
    expect(s.sessions.map((x) => [x.date, x.week, x.cycle])).toEqual([['2026-12-05', 1, 1], ['2026-12-12', 2, 1]])
    const second = s.sessions[1]
    expect([...new Set(second.sets.map((x) => x.lift))]).toEqual(['Back Squat', 'Nordic Curl', 'Calf Raise'])
    expect(second.notes).toBe('Calf Raise: felt it')
    expect(s.lastWeights['back squat']).toEqual([[150, 175, 195], [140, 165, 185, 155, 155, 155]])
    expect(s.lastWeights['leg curl']).toEqual([[70, 70, 70]])
  })

  it('without a tag, the wave follows on from the last session; a lower tag starts a new cycle', () => {
    const t = legDay()
    t.values[4][6] = '150x3, 175x3, 195x6' // untagged: week 2
    t.values[4][7] = ''
    const a = parseBook(book(t))
    expect(a.sessions.map((x) => x.week)).toEqual([1, 2])
    expect(a.workouts[0]).toMatchObject({ week: 3, cycle: 1 })
    t.values[4][7] = 'W1 145x5'
    expect(parseBook(book(t)).workouts[0]).toMatchObject({ week: 1, cycle: 2 })
  })

  it('top set rows: the first part is 100% of the Max, "+5" makes it go up', () => {
    const t = tab('Upper', [['Exercise', 'Sets × Reps', 'Progression', 'Max'], ['Bench', '1x5, 3x8', '+5', 225]])
    const u = parseBook(book(t))
    expect(u.plan.map((r) => [r.sets, r.reps, r.pct])).toEqual([[1, '5', 100], [3, '8', null]])
    expect(u.lifts[0]).toMatchObject({ progression: 'reps', increment: 5, trainingMax: 225 })
  })

  it('warns about what it can’t use', () => {
    const t = tab('Bad', [
      ['Days', 'Someday'],
      ['Exercise', 'Sets × Reps', 'Progression', 'Max'],
      ['Squat', '', 'Smolov', 300],
      ['Row', 'lots', '', ''],
      ['Press', '', '5/3/1', ''],
    ])
    expect(parseBook(book(t)).warnings).toEqual([
      'Bad, Squat: progression "Smolov" isn\'t in the Progressions tab.',
      'Bad, Row: "lots" in Sets × Reps not understood (write e.g. 3x8, 1x5 @100%, 5x10 @50%).',
      'Bad, Press: 5/3/1 needs a Max (training max).',
      'Bad, Squat: no sets (fill in Sets × Reps, e.g. 3x8).',
      'Bad, Row: no sets (fill in Sets × Reps, e.g. 3x8).',
      'Bad: days "Someday" not understood (write e.g. Mon, Thu).',
    ])
  })

  it('the seed sheet parses cleanly', () => {
    const seed = parseBook(seedBook())
    expect(seed.warnings).toEqual([])
    expect(seed.workouts.map((w) => w.name)).toEqual(['Squat day', 'Upper', 'Pull'])
  })
})
