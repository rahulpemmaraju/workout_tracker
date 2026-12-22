import { describe, expect, it } from 'vitest'
import { addDays, buildCalendar, isScheduled, nextPlanned, pinsOf, plannedOn, scheduledAfter, todayView, weekday, type DayEntry } from './calendar'
import { parseBook } from './book'
import { seedBook } from './seed'
import type { LoggedSession, Snapshot, Workout } from './types'

const newWorkout = (name: string, p: Partial<Workout> = {}): Workout => ({
  name, days: [], every: 1, start: '', active: true, cycle: 1, week: 1, notes: '', ...p,
})

const MON = '2026-12-21' // a Monday
const base = parseBook(seedBook()) // Squat day mon (4-week wave), Upper wed, Pull fri

const session = (date: string, workout: string, week = 1, cycle = 1): LoggedSession => ({
  id: `${date}-${workout}`, date, workout, cycle, week, notes: '', sets: [],
})
const describeEntries = (m: Map<string, DayEntry[]>) =>
  [...m.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([d, es]) =>
      es.map((e) => {
        const day = d.slice(5)
        if (e.kind === 'logged') return `${day} done ${e.session.workout}`
        if (e.kind === 'moved') return `${day} moved ${e.workout} -> ${e.to || 'skipped'}`
        if (e.kind === 'missed') return `${day} missed ${e.occ.workout}`
        return `${day} ${e.occ.moved ? 'moved-here ' : ''}${e.occ.workout} w${e.ref.week}c${e.ref.cycle}`
      }),
    )

describe('dates', () => {
  it('adds days across months and knows weekdays', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02')
    expect(weekday(MON)).toBe(1)
  })
})

describe('isScheduled', () => {
  it('weekly on its days, from its start date', () => {
    const w = newWorkout('X', { days: [1, 4], start: '2026-12-24' })
    expect([MON, '2026-12-24', '2026-12-28'].map((d) => isScheduled(w, d))).toEqual([false, true, true])
  })
  it('every 2 weeks counts from the start week', () => {
    const w = newWorkout('X', { days: [1], every: 2, start: '2026-12-20' })
    expect([MON, '2026-12-28', '2027-01-04'].map((d) => isScheduled(w, d))).toEqual([true, false, true])
  })
  it('turned off = never', () => {
    expect(isScheduled(newWorkout('X', { days: [1], active: false }), MON)).toBe(false)
  })
})

describe('buildCalendar', () => {
  it('each workout on its days, its wave counted from its current week', () => {
    const cal = buildCalendar(base, MON, MON, addDays(MON, 13))
    expect(describeEntries(cal)).toEqual([
      '12-21 Squat day w1c1', '12-23 Upper w1c1', '12-25 Pull w1c1',
      '12-28 Squat day w2c1', '12-30 Upper w1c1', '01-01 Pull w1c1',
    ])
  })

  it('wraps a wave into the next cycle', () => {
    const s: Snapshot = { ...base, workouts: base.workouts.map((w) => (w.name === 'Squat day' ? { ...w, week: 4 } : w)) }
    const squat = describeEntries(buildCalendar(s, MON, MON, addDays(MON, 7))).filter((x) => x.includes('Squat'))
    expect(squat).toEqual(['12-21 Squat day w4c1', '12-28 Squat day w1c2'])
  })

  it('a session ticks off the nearest occurrence, even a day late; missed ones stay missed', () => {
    const s: Snapshot = { ...base, sessions: [session('2026-12-22', 'Squat day'), session('2026-12-16', 'Upper')] }
    // Seen from Thursday: Monday's squat day was done Tuesday, Wednesday's Upper was missed.
    expect(describeEntries(buildCalendar(s, '2026-12-24', MON, '2026-12-25'))).toEqual([
      '12-22 done Squat day', '12-23 missed Upper', '12-25 Pull w1c1',
    ])
  })

  it('nothing is missed before a workout started (its first session, or its Start date)', () => {
    const s: Snapshot = {
      ...base,
      workouts: base.workouts.map((w) => (w.name === 'Pull' ? { ...w, start: '2026-12-04' } : w)),
      sessions: [session('2026-12-14', 'Squat day')],
    }
    // Squat day: missed only from its first session on. Upper: never done, no Start: never missed.
    // Pull: missed from its Start date.
    expect(describeEntries(buildCalendar(s, MON, '2026-11-30', '2026-12-20'))).toEqual([
      '12-04 missed Pull', '12-11 missed Pull', '12-14 done Squat day', '12-18 missed Pull',
    ])
  })

  it('a missed workout does not use up a wave week', () => {
    // Squat day still at week 1 (never done): next Monday is week 1 again.
    expect(describeEntries(buildCalendar(base, '2026-12-22', '2026-12-28', '2026-12-28'))).toEqual(['12-28 Squat day w1c1'])
  })

  it('the (next) column moves the next occurrence; jumping a scheduled date skips it', () => {
    const next: Record<string, string> = { Upper: '2026-12-24', Pull: '2027-01-01' }
    const s: Snapshot = { ...base, workouts: base.workouts.map((w) => ({ ...w, nextDate: next[w.name] })) }
    expect(describeEntries(buildCalendar(s, MON, '2026-12-23', '2026-12-30'))).toEqual([
      '12-23 moved Upper -> 2026-12-24',
      '12-24 moved-here Upper w1c1',
      '12-25 moved Pull -> skipped',
      '12-28 Squat day w2c1',
      '12-30 Upper w1c1',
    ])
  })
})

describe('the (next) column after sessions', () => {
  const withNext = (name: string, nextDate: string, sessions: LoggedSession[]): Snapshot => ({
    ...base,
    sessions,
    workouts: base.workouts.map((w) => (w.name === name ? { ...w, nextDate } : w)),
  })
  it('dated on its scheduled day: nothing moved', () => {
    expect(pinsOf(withNext('Squat day', '2026-12-28', [session(MON, 'Squat day')]), MON)).toEqual([])
  })
  it('a different day: the first open scheduled date after the last session moved there', () => {
    expect(pinsOf(withNext('Squat day', '2026-12-29', [session(MON, 'Squat day')]), MON)).toEqual([
      { workout: 'Squat day', from: '2026-12-28', date: '2026-12-29', note: '' },
    ])
  })
  it('moved earlier', () => {
    expect(pinsOf(withNext('Squat day', '2026-12-26', [session(MON, 'Squat day')]), MON)).toEqual([
      { workout: 'Squat day', from: '2026-12-28', date: '2026-12-26', note: '' },
    ])
  })
  it('scheduled dates already past were missed, not moved', () => {
    // Last done 12-14; 12-21 passed without it; next is planned for Tuesday 12-29.
    const s = withNext('Squat day', '2026-12-29', [session('2026-12-14', 'Squat day')])
    expect(pinsOf(s, '2026-12-23')).toEqual([{ workout: 'Squat day', from: '2026-12-28', date: '2026-12-29', note: '' }])
  })
  it('the next scheduled date after a session', () => {
    expect(scheduledAfter(base, 'Squat day', MON)).toBe('2026-12-28')
    // Done on Sunday for Monday's: the next one is the Monday after.
    expect(scheduledAfter({ ...base, sessions: [session('2026-12-20', 'Squat day')] }, 'Squat day', '2026-12-20')).toBe('2026-12-28')
  })
})

describe('plannedOn / nextPlanned', () => {
  it('today, or the next one', () => {
    expect(plannedOn(base, MON, MON).map((p) => p.occ.workout)).toEqual(['Squat day'])
    expect(plannedOn(base, '2026-12-22', '2026-12-22')).toEqual([])
    expect(nextPlanned(base, '2026-12-22')?.occ).toMatchObject({ workout: 'Upper', date: '2026-12-23' })
  })
  it('a workout done today is no longer planned', () => {
    const s: Snapshot = { ...base, sessions: [session(MON, 'Squat day')] }
    expect(plannedOn(s, MON, MON)).toEqual([])
  })
})

describe('todayView', () => {
  const TUE = addDays(MON, 1)
  it('scheduled today and not done: the workout', () => {
    expect(todayView(base, false, MON)).toEqual({ kind: 'workout' })
  })
  it('done today: what was done, and what is next', () => {
    const s: Snapshot = { ...base, sessions: [session(MON, 'Squat day')] }
    const v = todayView(s, false, MON)
    expect(v.kind === 'overview' && [v.done.map((x) => x.workout), v.next?.occ.workout, v.next?.occ.date]).toEqual([['Squat day'], 'Upper', '2026-12-23'])
  })
  it('an unscheduled session logged today counts as done today', () => {
    const s: Snapshot = { ...base, sessions: [session(TUE, 'Pull')] }
    const v = todayView(s, false, TUE)
    expect(v.kind === 'overview' && v.done.map((x) => x.workout)).toEqual(['Pull'])
  })
  it('rest day: nothing done, next one coming up', () => {
    const v = todayView(base, false, TUE)
    expect(v.kind === 'overview' && [v.done, v.next?.occ.workout]).toEqual([[], 'Upper'])
  })
  it('a workout in progress or picked by hand wins', () => {
    expect(todayView({ ...base, sessions: [session(TUE, 'Pull')] }, true, TUE)).toEqual({ kind: 'workout' })
  })
})
