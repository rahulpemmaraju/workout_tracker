import type { Cell } from './types'
import { DEFAULT_SETTINGS, HEADERS, settingsToKv, type TabName } from './sheetSchema'

type Row = Record<string, Cell>

// Example workouts showing both progressions; replace them with your own.
// Squat day: 5/3/1 (TM-based waves, TM goes up after week 4). Upper / Pull: a top set at 100% of the
// working weight (goes up when you hit its reps) plus back-off sets you enter by hand.

const WAVES: { pct: number; reps: number; amrap?: boolean }[][] = [
  [{ pct: 65, reps: 5 }, { pct: 75, reps: 5 }, { pct: 85, reps: 5, amrap: true }],
  [{ pct: 70, reps: 3 }, { pct: 80, reps: 3 }, { pct: 90, reps: 3, amrap: true }],
  [{ pct: 75, reps: 5 }, { pct: 85, reps: 3 }, { pct: 95, reps: 1, amrap: true }],
  [{ pct: 40, reps: 5 }, { pct: 50, reps: 5 }, { pct: 60, reps: 5 }], // deload
]

function squatDay(): Row[] {
  const workout = 'Squat day'
  const rows: Row[] = []
  WAVES.forEach((wave, w) => {
    for (const s of wave) rows.push({ workout, week: w + 1, order: 1, lift: 'Squat', sets: 1, reps: String(s.reps), pct: s.pct, amrap: s.amrap ? 'TRUE' : '' })
    if (w < 3) rows.push({ workout, week: w + 1, order: 1, lift: 'Squat', sets: 5, reps: '10', pct: 50, notes: 'BBB' })
  })
  rows.push({ workout, order: 2, lift: 'Leg Curl', sets: 3, reps: '12', weight: 50 })
  return rows
}

const topSet = (workout: string, lift: string, backoffs: number, reps: string, order: number): Row[] => [
  { workout, order, lift, sets: 1, reps: '5', pct: 100, notes: 'top set' },
  { workout, order, lift, sets: backoffs, reps, notes: 'back-off' },
]

/** Initial contents for every tab of a new tracker spreadsheet. */
export function seedTabs(): Record<TabName, Cell[][]> {
  const rows = (header: string[], objs: Row[]) => [header, ...objs.map((r) => header.map((h) => r[h] ?? ''))]
  return {
    Settings: [HEADERS.Settings, ...Object.entries(settingsToKv(DEFAULT_SETTINGS))],
    Lifts: rows(HEADERS.Lifts, [
      { lift: 'Squat', progression: 'cycle', training_max: 275, increment: 10 },
      { lift: 'Bench', progression: 'reps', training_max: 185, increment: 5 },
      { lift: 'Deadlift', progression: 'reps', training_max: 315, increment: 10 },
    ]),
    Workouts: rows(HEADERS.Workouts, [
      { workout: 'Squat day', days: 'mon', every: 1, active: 'TRUE', cycle: 1, week: 1 },
      { workout: 'Upper', days: 'wed', every: 1, active: 'TRUE', cycle: 1, week: 1 },
      { workout: 'Pull', days: 'fri', every: 1, active: 'TRUE', cycle: 1, week: 1 },
    ]),
    Exercises: rows(HEADERS.Exercises, [
      ...squatDay(),
      ...topSet('Upper', 'Bench', 3, '8', 1),
      { workout: 'Upper', order: 2, lift: 'DB Row', sets: 4, reps: '10', weight: 60 },
      { workout: 'Upper', order: 3, lift: 'Chin-up', sets: 3, reps: '8', notes: 'bodyweight' },
      ...topSet('Pull', 'Deadlift', 2, '5', 1),
      { workout: 'Pull', order: 2, lift: 'Hanging Leg Raise', sets: 3, reps: '15', notes: 'bodyweight' },
    ]),
    Log: [HEADERS.Log],
    TMHistory: [HEADERS.TMHistory],
    Calendar: [HEADERS.Calendar],
  }
}
