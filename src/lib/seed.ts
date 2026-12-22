// A new tracker spreadsheet: settings, a 5/3/1 wave, and three example workouts to replace with your own.
// Squat day uses 5/3/1 with BBB (no BBB on the deload week); Upper and Pull use a top set that goes up when you hit its reps, plus
// back-off sets you type in.

import type { Cell } from './types'
import { HEADER_ROW, PROGRESSIONS_TAB, SETTINGS_TAB, type Book, type BookTab } from './layout'
import { DEFAULT_SETTINGS, settingsToKv } from './sheetSchema'

const tab = (title: string, sheetId: number, values: Cell[][]): BookTab => ({ title, sheetId, values, rowCount: 200, colCount: 40 })

const workout = (days: string, rows: Cell[][]): Cell[][] => [['Days', days], ['Every', '1 week'], [], HEADER_ROW, ...rows]

export const SEED_HEADER_ROW = 3

export function seedBook(): Book {
  return {
    tabs: [
      tab(SETTINGS_TAB, 1, [['key', 'value'], ...Object.entries(settingsToKv(DEFAULT_SETTINGS))]),
      tab(PROGRESSIONS_TAB, 2, [
        ['# Waves for the Progression column. Cells: % of Max x reps ("+" = as many as possible), optionally x sets.'],
        [],
        ['5/3/1', 'Week 1', 'Week 2', 'Week 3', 'Deload'],
        ['', '65% x5', '70% x3', '75% x5', '40% x5'],
        ['', '75% x5', '80% x3', '85% x3', '50% x5'],
        ['', '85% x5+', '90% x3+', '95% x1+', '60% x5'],
        ['Increment', 10],
        [],
        ['5/3/1 BBB', 'Week 1', 'Week 2', 'Week 3', 'Deload'],
        ['', '65% x5', '70% x3', '75% x5', '40% x5'],
        ['', '75% x5', '80% x3', '85% x3', '50% x5'],
        ['', '85% x5+', '90% x3+', '95% x1+', '60% x5'],
        ['', '50% x10 x5', '50% x10 x5', '50% x10 x5'],
        ['Increment', 10],
      ]),
      tab('Squat day', 3, workout('Mon', [
        ['Squat', '', '5/3/1 BBB', 275, 'Boring But Big: 5x10 after the main sets'],
        ['Leg Curl', '3x12 @50'],
      ])),
      tab('Upper', 4, workout('Wed', [
        ['Bench', '1x5, 3x8', '+5', 185, 'top set, then back-offs'],
        ['DB Row', '4x10 @60'],
        ['Chin-up', '3x8', '', '', 'bodyweight'],
      ])),
      tab('Pull', 5, workout('Fri', [
        ['Deadlift', '1x5, 2x5', '+10', 315],
        ['Hanging Leg Raise', '3x15'],
      ])),
    ],
  }
}
