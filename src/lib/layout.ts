// Where things are in the sheet. A workout is a tab laid out like a paper log:
//
//   Days      Sat                          <- schedule: key / value rows above the table
//   Every     1 week
//
//   Exercise    Sets × Reps  Progression  Max    Notes  2026-12-05      2026-12-12  2027-01-02 (next)
//   Back Squat               5/3/1        217.8         W1 140x5 …      W2 …        W1 140x5 …
//   Leg Curl    3x10-12                                 70x12,12,11     …
//   Session notes                                       felt good
//
// Columns are found by header name (any order; extra columns are ignored). Session columns are the ones
// whose header is a date; "(next)" marks the planned one the app keeps up to date.
//
// The Progressions tab holds named blocks:
//
//   5/3/1       Week 1    Week 2    Week 3    Deload
//               65% x5    70% x3    75% x5    40% x5
//               …
//   Increment   10

import type { Cell } from './types'

export interface BookTab {
  title: string
  sheetId: number
  values: Cell[][]
  /** Grid size (writes past it need the grid extended first). */
  rowCount: number
  colCount: number
}

/** The whole spreadsheet: its tabs in order. */
export interface Book {
  tabs: BookTab[]
}

export const SETTINGS_TAB = 'Settings'
export const PROGRESSIONS_TAB = 'Progressions'
/** Tabs of the previous (one-row-per-set) format. Left alone; never read as workouts. */
export const OLD_TABS = ['Lifts', 'Workouts', 'Exercises', 'Log', 'TMHistory', 'Calendar', 'Programs']
const RESERVED = new Set([SETTINGS_TAB, PROGRESSIONS_TAB, ...OLD_TABS].map((t) => t.toLowerCase()))

export const isReservedTab = (title: string) => RESERVED.has(title.trim().toLowerCase())

export const str = (c: Cell): string => (c == null ? '' : String(c).trim())
export const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')
const headerKey = (c: Cell) => norm(str(c).replace(/×/g, ' x ').replace(/[_:]/g, ' '))

export const HEADER_NAMES = {
  name: ['exercise', 'exercises', 'lift', 'lifts', 'movement'],
  sets: ['sets x reps', 'sets', 'scheme', 'prescription', 'plan', 'target', 'reps'],
  progression: ['progression', 'prog', 'progress'],
  max: ['max', 'tm', 'training max', 'working weight', 'weight', '1rm'],
  notes: ['notes', 'note', 'cues'],
}
/** Header text the app writes for a new workout. */
export const HEADER_ROW = ['Exercise', 'Sets × Reps', 'Progression', 'Max', 'Notes']
export const SESSION_NOTES = 'Session notes'
const SESSION_NOTES_NAMES = new Set(['session notes', 'session note', 'notes'])

export interface ExerciseRow {
  /** 0-based row in the tab. */
  row: number
  name: string
  /** Stable id within the workout: normalized name + which occurrence of that name it is. */
  key: string
  sets: Cell
  progression: Cell
  max: Cell
  notes: Cell
}

export interface SessionCol {
  col: number
  /** YYYY-MM-DD, or '' (a "next" column without a date). */
  date: string
  next: boolean
}

export interface WorkoutLayout {
  title: string
  sheetId: number
  headerRow: number
  cols: { name: number; sets: number | null; progression: number | null; max: number | null; notes: number | null }
  /** Schedule keys (lowercased) above the table. */
  meta: Map<string, { row: number; value: Cell }>
  rows: ExerciseRow[]
  notesRow: number | null
  /** Logged sessions, left to right. */
  sessions: SessionCol[]
  next: SessionCol | null
  /** Last row with anything in the name column (the table's end), and the last header column in use. */
  lastRow: number
  lastCol: number
}

export const rowKey = (name: string, occ: number) => `${norm(name)}#${occ}`

/** Normalize a date cell: "2026-12-21" strings, or Sheets serial numbers (a typed date). */
export function isoDate(c: Cell): string {
  if (typeof c === 'number' && c > 20000 && c < 80000) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(c) * 86400000)
    return d.toISOString().slice(0, 10)
  }
  const s = str(c)
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (us) return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`
  if (!/\d{4}/.test(s)) return '' // "Dec 5" has no year; don't guess one
  const t = Date.parse(s)
  if (Number.isNaN(t)) return ''
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const NEXT_RE = /\(?\s*next\s*\)?/i

/** A session column header: a date, or "<date> (next)" / "next". Null if it's neither. */
export function parseSessionHeader(c: Cell): { date: string; next: boolean } | null {
  if (typeof c === 'number') {
    const d = isoDate(c)
    return d ? { date: d, next: false } : null
  }
  const s = str(c)
  if (!s) return null
  if (NEXT_RE.test(s)) return { date: isoDate(s.replace(NEXT_RE, '').trim()), next: true }
  const d = isoDate(s)
  return d ? { date: d, next: false } : null
}

export const nextHeader = (date: string | null) => (date ? `${date} (next)` : 'next')

/** Find the table header row: the first row (of the first 40) with an "Exercise" cell. */
function findHeader(values: Cell[][]): { row: number; col: number } | null {
  for (let r = 0; r < Math.min(values.length, 40); r++) {
    const row = values[r] ?? []
    for (let c = 0; c < Math.min(row.length, 6); c++) if (HEADER_NAMES.name.includes(headerKey(row[c]))) return { row: r, col: c }
  }
  return null
}

export function parseWorkoutTab(tab: BookTab): WorkoutLayout | null {
  if (isReservedTab(tab.title)) return null
  const { values } = tab
  const h = findHeader(values)
  if (!h) return null
  const header = values[h.row] ?? []
  const find = (names: string[]) => {
    for (const n of names) {
      const i = header.findIndex((c, j) => j > h.col && headerKey(c) === n)
      if (i >= 0) return i
    }
    return null
  }
  const cols = {
    name: h.col,
    sets: find(HEADER_NAMES.sets),
    progression: find(HEADER_NAMES.progression),
    max: find(HEADER_NAMES.max),
    notes: find(HEADER_NAMES.notes),
  }
  const fixed = new Set(Object.values(cols).filter((x): x is number => x != null))

  const meta = new Map<string, { row: number; value: Cell }>()
  for (let r = 0; r < h.row; r++) {
    const k = norm(str(values[r]?.[h.col])).replace(/:$/, '')
    if (k && !meta.has(k)) meta.set(k, { row: r, value: values[r]?.[h.col + 1] })
  }

  const sessions: SessionCol[] = []
  let next: SessionCol | null = null
  let lastCol = h.col
  header.forEach((c, i) => {
    if (str(c) !== '') lastCol = Math.max(lastCol, i)
    if (i <= h.col || fixed.has(i)) return
    const s = parseSessionHeader(c)
    if (!s) return
    if (s.next) {
      if (!next) next = { col: i, ...s }
    } else sessions.push({ col: i, ...s })
  })

  const rows: ExerciseRow[] = []
  const occ = new Map<string, number>()
  let notesRow: number | null = null
  let lastRow = h.row
  const at = (r: number, c: number | null) => (c == null ? undefined : values[r]?.[c])
  for (let r = h.row + 1; r < values.length; r++) {
    const name = str(at(r, h.col))
    if (!name) continue
    lastRow = r
    if (SESSION_NOTES_NAMES.has(norm(name))) {
      notesRow ??= r
      continue
    }
    const n = (occ.get(norm(name)) ?? 0) + 1
    occ.set(norm(name), n)
    rows.push({
      row: r,
      name,
      key: rowKey(name, n),
      sets: at(r, cols.sets),
      progression: at(r, cols.progression),
      max: at(r, cols.max),
      notes: at(r, cols.notes),
    })
  }
  return { title: tab.title, sheetId: tab.sheetId, headerRow: h.row, cols, meta, rows, notesRow, sessions, next, lastRow, lastCol }
}

/** The workout tabs of a book, in tab order. */
export function workoutLayouts(book: Book): WorkoutLayout[] {
  return book.tabs.map(parseWorkoutTab).filter((l): l is WorkoutLayout => l != null)
}

export const findTab = (book: Book, title: string) => book.tabs.find((t) => norm(t.title) === norm(title))

export function findLayout(book: Book, workout: string): WorkoutLayout | null {
  const t = findTab(book, workout)
  return t ? parseWorkoutTab(t) : null
}

/** Does this row prescribe anything (vs. a row that only holds log history)? */
export const isPlanned = (r: Pick<ExerciseRow, 'sets' | 'progression'>) => str(r.sets) !== '' || str(r.progression) !== ''

// ---------- Progressions tab ----------

export interface TemplateBlock {
  name: string
  /** Header row of the block (its name) and the rows below it (sets, then maybe Increment). */
  row: number
  endRow: number
  labels: string[]
  /** Set rows: one cell per week. */
  cells: Cell[][]
  increment: Cell
}

export function parseProgressionBlocks(values: Cell[][]): TemplateBlock[] {
  const out: TemplateBlock[] = []
  let cur: TemplateBlock | null = null
  values.forEach((row, r) => {
    const a = str(row?.[0])
    const rest = (row ?? []).slice(1)
    const blank = a === '' && rest.every((c) => str(c) === '')
    if (a.startsWith('#')) return
    if (blank) {
      cur = null
      return
    }
    if (a && norm(a) === 'increment' && cur) {
      cur.increment = row[1]
      cur.endRow = r
      return
    }
    if (a) {
      const labels = rest.map(str)
      while (labels.length && !labels[labels.length - 1]) labels.pop()
      cur = { name: a, row: r, endRow: r, labels, cells: [], increment: undefined }
      out.push(cur)
      return
    }
    if (cur) {
      cur.cells.push(rest)
      cur.endRow = r
    }
  })
  return out
}
