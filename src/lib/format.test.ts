import { describe, expect, it } from 'vitest'
import { lastTime, summarizeSets } from './format'
import type { LoggedSession, LoggedSet } from './types'

const set = (lift: string, setNo: number, weight: number | null, reps: number | null): LoggedSet => ({
  lift, setNo, weight, reps, targetWeight: weight, targetReps: String(reps ?? ''), amrap: false,
})
const session = (id: string, date: string, workout: string, sets: LoggedSet[]): LoggedSession => ({
  id, date, workout, cycle: 1, week: 1, notes: '', sets,
})

describe('lastTime', () => {
  const sessions = [
    session('a', '2026-12-07', 'Squat day', [set('Squat', 1, 180, 5), set('Leg Curl', 1, 50, 12)]),
    session('b', '2026-12-14', 'Squat day', [set('Squat', 2, 205, 3), set('Squat', 1, 185, 3)]),
    session('c', '2026-12-16', 'Upper', [set('Bench', 1, 185, 5)]),
  ]

  it('finds the most recent session with that lift, sets in order', () => {
    const l = lastTime(sessions, 'squat')
    expect(l?.date).toBe('2026-12-14')
    expect(summarizeSets(l!.sets)).toBe('185×3, 205×3')
  })

  it('skips sessions without the lift', () => {
    expect(lastTime(sessions, 'Leg Curl')?.date).toBe('2026-12-07')
    expect(lastTime(sessions, 'Deadlift')).toBeNull()
  })

  it('goes by date, not log order, and a later log wins a tie', () => {
    const s = [...sessions, session('d', '2026-12-01', 'Squat day', [set('Squat', 1, 100, 5)])]
    expect(lastTime(s, 'Squat')?.date).toBe('2026-12-14')
    const tie = [...sessions, session('e', '2026-12-14', 'Extra', [set('Squat', 1, 225, 1)])]
    expect(lastTime(tie, 'Squat')?.workout).toBe('Extra')
  })

  it('ignores sets with nothing recorded', () => {
    expect(lastTime([session('x', '2026-12-20', 'Pull', [set('Chin-up', 1, null, null)])], 'Chin-up')).toBeNull()
  })
})
