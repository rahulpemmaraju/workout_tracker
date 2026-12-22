// Sheet fixtures for tests.
import type { Book, BookTab } from './layout'
import type { Cell } from './types'

export const tab = (title: string, values: Cell[][], sheetId = Math.floor(Math.random() * 1e9)): BookTab => ({
  title, sheetId, values, rowCount: 200, colCount: 40,
})

export const PROGRESSIONS = tab('Progressions', [
  ['5/3/1', 'Week 1', 'Week 2', 'Week 3', 'Deload'],
  ['', '65% x5', '70% x3', '75% x5', '40% x5'],
  ['', '75% x5', '80% x3', '85% x3', '50% x5'],
  ['', '85% x5+', '90% x3+', '95% x1+', '60% x5'],
  ['Increment', 10],
])

/** The user's real Leg Day, roughly. */
export const legDay = (extra: Cell[][] = []) =>
  tab('Leg Day', [
    ['Days', 'Sat'],
    ['Every', '1 week'],
    [],
    ['Exercise', 'Sets × Reps', 'Progression', 'Max', 'Notes', '2026-12-05', '2026-12-12', '2027-01-02 (next)'],
    ['Back Squat', '3x8', '5/3/1', 217.8, '', 'W1 140x5, 165x5, 185x9, 155x8x3', 'W2 150x3, 175x3, 195x6', 'W3 165x5, 185x3, 205x1+'],
    ['Leg Curl', '3x10-12', '', '', 'seat 4', '70x12,12,11', 'Nordic Curl: x6,6,5', '70x12x3'],
    ['Walking Lunge', '2x12', '', '', '', '40x12x2', '', '40x12x2'],
    ['Calf Raise', '', '', '', '', '', '90x15x3 (felt it)', ''],
    ...extra,
  ])

export const book = (...tabs: BookTab[]): Book => ({ tabs: [tab('Settings', [['key', 'value'], ['unit', 'lb']]), PROGRESSIONS, ...tabs] })

