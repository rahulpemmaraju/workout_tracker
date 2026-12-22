// Changes to the sheet. Each change (an Op) is planned against the sheet as it is right now: a list of
// steps, either structural (insert/move/delete rows and columns, add tabs) or cell writes, in order.
// Cells are found by name (workout tab, exercise row, date column), never by remembered positions, so a
// change queued offline still lands in the right place after the sheet was edited by hand.
//
// The same plan is (1) sent to Google, (2) printed by the CLI's --dry-run, and (3) replayed on the app's
// cached copy of the sheet, so the screen updates before the network round trip.

import type { Cell } from './types'
import {
  findTab, HEADER_ROW, isPlanned, nextHeader, norm, parseProgressionBlocks, parseWorkoutTab, PROGRESSIONS_TAB,
  SESSION_NOTES, SETTINGS_TAB, str, workoutLayouts, type Book, type BookTab, type WorkoutLayout,
} from './layout'
import { metaRow } from './book'
import { prettyDays, prettyEvery } from './sheetSchema'
import { formatWeight } from './weights'

// ---------- ops ----------

/** A log cell: the row it goes in (its key, or a new row named `name`) and its text. */
export interface LogCell {
  src: string | null
  name: string
  text: string
}

/** One exercise row as it should be. Unset fields keep what the sheet has (blank for a new row). */
export interface DesiredRow {
  /** The existing row (its key); null = add a row. */
  src: string | null
  name: string
  sets?: string
  progression?: string
  max?: number | string | null
  notes?: string
}

export interface Schedule {
  days?: number[]
  every?: number
  start?: string
  active?: boolean
}

export type Op =
  /** Log a session in a date column (the "(next)" column becomes it when it's the latest). */
  | { type: 'log'; workout: string; date: string; cells: LogCell[]; notes?: string }
  /** Write the planned "(next)" column (date null = undated). */
  | { type: 'next'; workout: string; date: string | null; cells: { src: string; text: string }[] }
  /** Set a lift's Max wherever it's written (in one workout, or all). */
  | { type: 'setMax'; lift: string; value: number; workout?: string }
  | ({ type: 'schedule'; workout: string } & Schedule)
  | ({ type: 'addWorkout'; name: string; rows?: DesiredRow[] } & Schedule)
  | { type: 'renameWorkout'; from: string; to: string }
  | { type: 'deleteWorkout'; name: string }
  /** The workout's planned rows, in order. Planned rows not listed stop being planned. */
  | { type: 'saveWorkout'; workout: string; rows: DesiredRow[] }
  /** From now on do `to` instead of `from` (its row keeps its history; `to` gets a row below it). */
  | { type: 'swap'; from: string; to: string; workout?: string; max?: number }
  | { type: 'settings'; patch: Record<string, string | number> }
  /** Add or replace a block in the Progressions tab. */
  | { type: 'progression'; name: string; labels: string[]; weeks: string[][]; increment: number | null }

// ---------- steps ----------

export type Request = Record<string, unknown>
export interface CellWrite {
  tab: string
  row: number
  col: number
  value: Cell
}
export type Step = { kind: 'structure'; requests: Request[] } | { kind: 'values'; writes: CellWrite[] }

export class PlanError extends Error {}

const cloneBook = (b: Book): Book => ({ tabs: b.tabs.map((t) => ({ ...t, values: t.values.map((r) => r.slice()) })) })
const byId = (b: Book, sheetId: number) => b.tabs.find((t) => t.sheetId === sheetId)

/** Replay steps on a copy of the book (Google's semantics for the requests used here). */
export function applySteps(book: Book, steps: Step[]): Book {
  const b = cloneBook(book)
  for (const step of steps) {
    if (step.kind === 'values') for (const w of step.writes) writeCell(b, w)
    else for (const r of step.requests) applyRequest(b, r)
  }
  return b
}

function writeCell(b: Book, w: CellWrite) {
  const t = findTab(b, w.tab)
  if (!t) throw new PlanError(`No tab "${w.tab}"`)
  if (w.row >= t.rowCount || w.col >= t.colCount) throw new PlanError(`${w.tab}: cell ${a1(w.row, w.col)} is outside the grid`)
  while (t.values.length <= w.row) t.values.push([])
  const row = t.values[w.row]
  while (row.length <= w.col) row.push('')
  row[w.col] = w.value ?? ''
}

interface DimRange {
  sheetId: number
  dimension: 'ROWS' | 'COLUMNS'
  startIndex: number
  endIndex: number
}

function applyRequest(b: Book, r: Request) {
  const [kind, body] = Object.entries(r)[0] as [string, Record<string, unknown>]
  switch (kind) {
    case 'insertDimension': {
      const { sheetId, dimension, startIndex, endIndex } = body.range as DimRange
      const t = byId(b, sheetId)!
      const n = endIndex - startIndex
      if (dimension === 'ROWS') {
        if (startIndex < t.values.length) t.values.splice(startIndex, 0, ...Array.from({ length: n }, () => []))
        t.rowCount += n
      } else {
        for (const row of t.values) if (startIndex < row.length) row.splice(startIndex, 0, ...new Array(n).fill(''))
        t.colCount += n
      }
      return
    }
    case 'deleteDimension': {
      const { sheetId, dimension, startIndex, endIndex } = body.range as DimRange
      const t = byId(b, sheetId)!
      const n = endIndex - startIndex
      if (dimension === 'ROWS') {
        t.values.splice(startIndex, n)
        t.rowCount -= n
      } else {
        for (const row of t.values) row.splice(startIndex, n)
        t.colCount -= n
      }
      return
    }
    case 'moveDimension': {
      const { sheetId, dimension, startIndex, endIndex } = body.source as DimRange
      const dest = body.destinationIndex as number
      const t = byId(b, sheetId)!
      const n = endIndex - startIndex
      const at = dest > startIndex ? dest - n : dest
      const move = <T>(arr: T[], blank: () => T) => {
        while (arr.length < Math.max(endIndex, dest)) arr.push(blank())
        const items = arr.splice(startIndex, n)
        arr.splice(at, 0, ...items)
      }
      if (dimension === 'ROWS') move(t.values, () => [])
      else for (const row of t.values) move(row, () => '')
      return
    }
    case 'appendDimension': {
      const t = byId(b, body.sheetId as number)!
      if (body.dimension === 'ROWS') t.rowCount += body.length as number
      else t.colCount += body.length as number
      return
    }
    case 'addSheet': {
      const p = body.properties as { sheetId: number; title: string; index?: number; gridProperties?: { rowCount?: number; columnCount?: number } }
      const tab: BookTab = { title: p.title, sheetId: p.sheetId, values: [], rowCount: p.gridProperties?.rowCount ?? 1000, colCount: p.gridProperties?.columnCount ?? 26 }
      if (p.index != null) b.tabs.splice(p.index, 0, tab)
      else b.tabs.push(tab)
      return
    }
    case 'deleteSheet':
      b.tabs = b.tabs.filter((t) => t.sheetId !== body.sheetId)
      return
    case 'updateSheetProperties': {
      const p = body.properties as { sheetId: number; title?: string }
      if (String(body.fields).split(',').includes('title') && p.title) byId(b, p.sheetId)!.title = p.title
      return
    }
    default:
      return // formatting: nothing to replay
  }
}

export const colName = (c: number): string => (c < 26 ? String.fromCharCode(65 + c) : colName(Math.floor(c / 26) - 1) + colName(c % 26))
export const a1 = (row: number, col: number) => `${colName(col)}${row + 1}`

/** Builds a plan while keeping a working copy of the book up to date with it. */
export class Draft {
  book: Book
  steps: Step[] = []
  summary: string[] = []
  constructor(book: Book) {
    this.book = cloneBook(book)
  }
  request(...requests: Request[]) {
    if (requests.length === 0) return
    this.book = applySteps(this.book, [{ kind: 'structure', requests }])
    const last = this.steps[this.steps.length - 1]
    if (last?.kind === 'structure') last.requests.push(...requests)
    else this.steps.push({ kind: 'structure', requests })
  }
  write(tab: string, row: number, col: number, value: Cell) {
    const t = this.tab(tab)
    const grow: Request[] = []
    if (row >= t.rowCount) grow.push({ appendDimension: { sheetId: t.sheetId, dimension: 'ROWS', length: row + 1 - t.rowCount + 20 } })
    if (col >= t.colCount) grow.push({ appendDimension: { sheetId: t.sheetId, dimension: 'COLUMNS', length: col + 1 - t.colCount + 10 } })
    this.request(...grow)
    const w = { tab: t.title, row, col, value }
    this.book = applySteps(this.book, [{ kind: 'values', writes: [w] }])
    const last = this.steps[this.steps.length - 1]
    if (last?.kind === 'values') last.writes.push(w)
    else this.steps.push({ kind: 'values', writes: [w] })
  }
  /** Write only if the cell holds something else. */
  set(tab: string, row: number, col: number, value: Cell) {
    const cur = this.tab(tab).values[row]?.[col]
    if (str(cur) === str(value) && typeof cur === typeof value) return
    if (str(cur) === '' && str(value) === '') return
    this.write(tab, row, col, value)
  }
  tab(title: string): BookTab {
    const t = findTab(this.book, title)
    if (!t) throw new PlanError(`There's no tab called "${title}".`)
    return t
  }
  layout(workout: string): WorkoutLayout {
    const l = parseWorkoutTab(this.tab(workout))
    if (!l) throw new PlanError(`"${workout}" isn't a workout tab (it needs a header row starting with "Exercise").`)
    return l
  }
  insertRows(l: WorkoutLayout, at: number, n: number) {
    this.request({ insertDimension: { range: { sheetId: l.sheetId, dimension: 'ROWS', startIndex: at, endIndex: at + n }, inheritFromBefore: at > 0 } })
  }
  insertCols(l: WorkoutLayout, at: number, n: number) {
    this.request({ insertDimension: { range: { sheetId: l.sheetId, dimension: 'COLUMNS', startIndex: at, endIndex: at + n }, inheritFromBefore: at > 0 } })
  }
}

/** Plan ops in order (each sees the effect of the ones before it). */
export function planOps(book: Book, ops: Op[]): Draft {
  const d = new Draft(book)
  for (const op of ops) planOp(d, op)
  return d
}

/** Apply ops to a book (the app's optimistic local update). Ops that can't be applied are skipped. */
export function applyOps(book: Book, ops: Op[]): Book {
  let b = book
  for (const op of ops) {
    try {
      b = planOps(b, [op]).book
    } catch (e) {
      if (!(e instanceof PlanError)) throw e
    }
  }
  return b
}

export function planOp(d: Draft, op: Op) {
  switch (op.type) {
    case 'log':
      return planLog(d, op)
    case 'next':
      return planNext(d, op)
    case 'setMax':
      return planSetMax(d, op)
    case 'schedule':
      return planSchedule(d, op.workout, op)
    case 'addWorkout':
      return planAddWorkout(d, op)
    case 'renameWorkout': {
      const t = d.tab(op.from)
      const to = tabTitle(op.to)
      if (findTab(d.book, to) && norm(to) !== norm(t.title)) throw new PlanError(`There's already a tab called "${to}".`)
      d.request({ updateSheetProperties: { properties: { sheetId: t.sheetId, title: to }, fields: 'title' } })
      d.summary.push(`Rename ${t.title} → ${to}.`)
      return
    }
    case 'deleteWorkout': {
      const l = d.layout(op.name)
      d.request({ deleteSheet: { sheetId: l.sheetId } })
      d.summary.push(`Delete the ${l.title} tab (${l.rows.length} exercises, ${l.sessions.length} logged sessions).`)
      return
    }
    case 'saveWorkout':
      return planSaveWorkout(d, op.workout, op.rows)
    case 'swap':
      return planSwap(d, op)
    case 'settings':
      return planSettings(d, op.patch)
    case 'progression':
      return planProgression(d, op)
  }
}

// ---------- logging ----------

function planLog(d: Draft, op: Extract<Op, { type: 'log' }>) {
  let l = d.layout(op.workout)
  const latest = l.sessions.reduce((m, s) => (s.date > m ? s.date : m), '')
  let col: number
  let fresh = true
  if (l.next && l.next.col === l.lastCol && op.date >= latest) {
    col = l.next.col // the planned column becomes the logged one
    fresh = false
  } else {
    const later = l.sessions.find((s) => s.date > op.date)
    col = later?.col ?? l.next?.col ?? l.lastCol + 1
    if (col <= l.lastCol) d.insertCols(l, col, 1)
    l = d.layout(op.workout)
  }

  // Rows: the cell's own row, else an unused row with that name, else a new row.
  const used = new Set<number>()
  const target: (number | null)[] = op.cells.map((c) => {
    const own = c.src ? l.rows.find((r) => r.key === c.src) : undefined
    if (own && !used.has(own.row)) {
      used.add(own.row)
      return own.row
    }
    const sameName = l.rows.filter((r) => norm(r.name) === norm(c.name) && !used.has(r.row))
    const pick = sameName.find((r) => !isPlanned(r)) ?? sameName[0]
    if (pick) {
      used.add(pick.row)
      return pick.row
    }
    return null
  })
  const added = op.cells.filter((_, i) => target[i] == null)
  const needNotes = !!op.notes?.trim() && l.notesRow == null
  if (added.length || needNotes) {
    // New exercise rows go at the end of the table, above "Session notes" if that's the last row.
    const notesLast = l.notesRow != null && l.notesRow === l.lastRow
    const at = notesLast ? l.notesRow! : l.lastRow + 1
    if (notesLast && added.length) d.insertRows(l, at, added.length)
    let k = 0
    op.cells.forEach((c, i) => {
      if (target[i] != null) return
      target[i] = at + k++
      d.write(l.title, target[i]!, l.cols.name, c.name)
    })
    if (needNotes) d.write(l.title, at + k, l.cols.name, SESSION_NOTES)
    l = d.layout(op.workout)
  }

  d.write(l.title, l.headerRow, col, op.date)
  const texts = new Map<number, string>()
  op.cells.forEach((c, i) => texts.set(target[i]!, c.text))
  if (l.notesRow != null && op.notes?.trim()) texts.set(l.notesRow, op.notes.trim())
  const rows = [...l.rows.map((r) => r.row), ...(l.notesRow != null ? [l.notesRow] : [])]
  for (const r of rows) {
    const t = texts.get(r) ?? ''
    if (fresh) {
      if (t) d.write(l.title, r, col, t)
    } else d.set(l.title, r, col, t)
  }
  d.summary.push(`${l.title} ${op.date}: logged ${op.cells.length} exercise${op.cells.length === 1 ? '' : 's'}.`)
}

function planNext(d: Draft, op: Extract<Op, { type: 'next' }>) {
  let l = d.layout(op.workout)
  let col: number
  let fresh = true
  if (l.next && l.next.col === l.lastCol) {
    col = l.next.col
    fresh = false
  } else {
    if (l.next) {
      // A stale planned column left of a logged one: drop it, the new one goes at the end.
      d.request({ deleteDimension: { range: { sheetId: l.sheetId, dimension: 'COLUMNS', startIndex: l.next.col, endIndex: l.next.col + 1 } } })
      l = d.layout(op.workout)
    }
    col = l.lastCol + 1
  }
  d.set(l.title, l.headerRow, col, nextHeader(op.date))
  const texts = new Map(op.cells.map((c) => [c.src, c.text]))
  for (const r of l.rows) {
    const t = texts.get(r.key) ?? ''
    if (fresh) {
      if (t) d.write(l.title, r.row, col, t)
    } else d.set(l.title, r.row, col, t)
  }
  d.summary.push(`${l.title}: next ${op.date ?? '(no date)'}.`)
}

// ---------- maxes ----------

function planSetMax(d: Draft, op: Extract<Op, { type: 'setMax' }>) {
  const layouts = op.workout ? [d.layout(op.workout)] : workoutLayouts(d.book)
  const hits = layouts.flatMap((l) => l.rows.filter((r) => norm(r.name) === norm(op.lift)).map((r) => ({ l, r })))
  if (hits.length === 0) throw new PlanError(`"${op.lift}" isn't in ${op.workout ?? 'any workout'}.`)
  const formulas = hits.filter((h) => str(h.r.max).startsWith('='))
  let targets = hits.filter((h) => h.l.cols.max != null && str(h.r.max) !== '' && !str(h.r.max).startsWith('='))
  if (targets.length === 0 && formulas.length === 0) {
    const first = hits.find((h) => isPlanned(h.r)) ?? hits[0]
    if (first.l.cols.max == null) addColumn(d, first.l, 'max')
    targets = [{ l: d.layout(first.l.title), r: d.layout(first.l.title).rows.find((r) => r.key === first.r.key)! }]
  }
  for (const { l, r } of targets) d.set(l.title, r.row, l.cols.max!, op.value)
  d.summary.push(
    `${op.lift}: Max → ${formatWeight(op.value)}${targets.length ? ` (${[...new Set(targets.map((t) => t.l.title))].join(', ')})` : ''}.`,
    ...formulas.map((f) => `${f.l.title}: ${op.lift}'s Max is a formula (${str(f.r.max)}), left as is.`),
  )
}

type Column = 'sets' | 'progression' | 'max' | 'notes'
const COLUMN_HEADER: Record<Column, string> = { sets: HEADER_ROW[1], progression: HEADER_ROW[2], max: HEADER_ROW[3], notes: HEADER_ROW[4] }

/** Add a missing column (e.g. Max) right after the existing program columns. */
function addColumn(d: Draft, l: WorkoutLayout, which: Column): WorkoutLayout {
  const fixed = Object.values(l.cols).filter((c): c is number => c != null)
  const at = Math.max(...fixed) + 1
  d.insertCols(l, at, 1)
  d.write(l.title, l.headerRow, at, COLUMN_HEADER[which])
  return d.layout(l.title)
}

// ---------- schedule & workouts ----------

const META_LABEL = { days: 'Days', every: 'Every', start: 'Start', active: 'Active' } as const

function metaText(key: keyof typeof META_LABEL, s: Schedule): Cell {
  if (key === 'days') return prettyDays(s.days ?? [])
  if (key === 'every') return prettyEvery(s.every ?? 1)
  if (key === 'start') return s.start ?? ''
  return s.active === false ? 'no' : 'yes'
}

function planSchedule(d: Draft, workout: string, s: Schedule) {
  let l = d.layout(workout)
  const keys = (Object.keys(META_LABEL) as (keyof typeof META_LABEL)[]).filter((k) => s[k] !== undefined)
  const missing = keys.filter((k) => metaRow(l, k) == null)
  if (missing.length) {
    // New schedule rows go under the existing ones (plus a spacer row when they'd touch the table).
    const above = [...l.meta.values()].map((m) => m.row)
    const at = above.length ? Math.max(...above) + 1 : l.headerRow
    const spacer = at === l.headerRow ? 1 : 0
    d.insertRows(l, at, missing.length + spacer)
    missing.forEach((k, i) => d.write(l.title, at + i, l.cols.name, META_LABEL[k]))
    l = d.layout(workout)
  }
  for (const k of keys) d.set(l.title, metaRow(l, k)!, l.cols.name + 1, metaText(k, s))
  const parts = keys.map((k) => `${META_LABEL[k].toLowerCase()} ${str(metaText(k, s)) || '(none)'}`)
  if (parts.length) d.summary.push(`${l.title}: ${parts.join(', ')}.`)
}

/** Tab titles can't contain some characters. */
export const tabTitle = (name: string) => name.trim().replace(/[[\]*?/\\:]/g, '-').slice(0, 99)

function newSheetId(book: Book) {
  let id = 1 + Math.floor(Math.random() * 2_000_000_000)
  while (book.tabs.some((t) => t.sheetId === id)) id++
  return id
}

/** Add an empty tab, after the last workout tab. */
export function addTab(d: Draft, title: string, opts: { rows?: number; cols?: number; frozenRows?: number; frozenCols?: number } = {}) {
  if (findTab(d.book, title)) throw new PlanError(`There's already a tab called "${title}".`)
  const sheetId = newSheetId(d.book)
  const gridProperties: Record<string, number> = { rowCount: opts.rows ?? 200, columnCount: opts.cols ?? 40 }
  if (opts.frozenRows) gridProperties.frozenRowCount = opts.frozenRows
  if (opts.frozenCols) gridProperties.frozenColumnCount = opts.frozenCols
  d.request({ addSheet: { properties: { sheetId, title, gridProperties } } })
  return sheetId
}

function planAddWorkout(d: Draft, op: Extract<Op, { type: 'addWorkout' }>) {
  const title = tabTitle(op.name)
  if (!title) throw new PlanError('A workout needs a name.')
  const meta: [string, Cell][] = [
    ['Days', prettyDays(op.days ?? [])],
    ['Every', prettyEvery(op.every ?? 1)],
    ...(op.start ? [['Start', op.start] as [string, Cell]] : []),
    ...(op.active === false ? [['Active', 'no'] as [string, Cell]] : []),
  ]
  const headerRow = meta.length + 1
  const sheetId = addTab(d, title, { frozenRows: headerRow + 1, frozenCols: HEADER_ROW.length })
  meta.forEach(([k, v], i) => {
    d.write(title, i, 0, k)
    d.write(title, i, 1, v)
  })
  HEADER_ROW.forEach((h, c) => d.write(title, headerRow, c, h))
  d.request({
    repeatCell: {
      range: { sheetId, startRowIndex: headerRow, endRowIndex: headerRow + 1 },
      cell: { userEnteredFormat: { textFormat: { bold: true } } },
      fields: 'userEnteredFormat.textFormat.bold',
    },
  })
  d.summary.push(`New workout tab "${title}" (${prettyDays(op.days ?? []) || 'no days'}).`)
  if (op.rows?.length) planSaveWorkout(d, title, op.rows)
}

// ---------- the program (columns A–E) ----------

function hasHistory(l: WorkoutLayout, values: Cell[][], row: number) {
  return l.sessions.some((s) => str(values[row]?.[s.col]) !== '')
}

function planSaveWorkout(d: Draft, workout: string, desired: DesiredRow[]) {
  let l = d.layout(workout)
  const title = l.title
  // Missing columns the new rows need.
  for (const c of ['sets', 'progression', 'max', 'notes'] as Column[]) {
    if (l.cols[c] == null && desired.some((r) => str(r[c] as Cell) !== '')) l = addColumn(d, l, c)
  }

  const byKey = new Map(l.rows.map((r) => [r.key, r]))
  const items = desired.map((r) => {
    const own = r.src ? byKey.get(r.src) : undefined
    return { want: r, row: own && norm(own.name) === norm(r.name) ? own : undefined }
  })
  const keep = new Set(items.flatMap((i) => (i.row ? [i.row.key] : [])))
  const dropped = l.rows.filter((r) => isPlanned(r) && !keep.has(r.key))
  const values = d.tab(title).values

  // Rows that stop being planned: deleted if they have no history, else they keep it as log-only rows.
  const toDelete = dropped.filter((r) => !hasHistory(l, values, r.row))
  const toClear = dropped.filter((r) => hasHistory(l, values, r.row))
  for (const r of toClear) {
    for (const c of [l.cols.sets, l.cols.progression]) if (c != null) d.set(title, r.row, c, '')
  }
  const deleting = new Set(toDelete.map((r) => r.row))
  for (const r of [...toDelete].sort((a, b) => b.row - a.row)) {
    d.request({ deleteDimension: { range: { sheetId: l.sheetId, dimension: 'ROWS', startIndex: r.row, endIndex: r.row + 1 } } })
  }

  // Track the table's rows by identity while moving them around.
  const ids: string[] = []
  for (let r = l.headerRow + 1; r <= l.lastRow; r++) {
    if (deleting.has(r)) continue
    ids.push(l.rows.find((x) => x.row === r)?.key ?? (r === l.notesRow ? '#notes' : `#blank${r}`))
  }
  const start = l.headerRow + 1
  // New rows: at the end of the table, above "Session notes" if it's last.
  const newIds = items.flatMap((it, i) => (it.row ? [] : [`#new${i}`]))
  if (newIds.length) {
    const notesLast = ids[ids.length - 1] === '#notes'
    const at = notesLast ? ids.length - 1 : ids.length
    if (notesLast) d.insertRows(l, start + at, newIds.length)
    ids.splice(at, 0, ...newIds)
  }
  const idOf = (i: number) => items[i].row?.key ?? `#new${i}`
  const t = d.tab(title)
  if (start + ids.length > t.rowCount) d.request({ appendDimension: { sheetId: l.sheetId, dimension: 'ROWS', length: start + ids.length - t.rowCount + 20 } })

  // Order: planned rows one after another in the given order, starting where the first one is now.
  if (items.length) {
    const first = Math.min(...items.map((_, i) => ids.indexOf(idOf(i))))
    items.forEach((_, i) => {
      const id = idOf(i)
      const from = ids.indexOf(id)
      const to = i === 0 ? first : ids.indexOf(idOf(i - 1)) + 1
      if (from === to) return
      d.request({
        moveDimension: {
          source: { sheetId: l.sheetId, dimension: 'ROWS', startIndex: start + from, endIndex: start + from + 1 },
          destinationIndex: start + to, // always above where it is now
        },
      })
      ids.splice(from, 1)
      ids.splice(to, 0, id)
    })
  }

  l = d.layout(title)
  const cols = l.cols
  items.forEach((it, i) => {
    const r = start + ids.indexOf(idOf(i))
    const w = it.want
    if (!it.row) d.write(title, r, cols.name, w.name)
    const put = (c: number | null, v: Cell | undefined) => {
      if (c != null && v !== undefined) d.set(title, r, c, v ?? '')
    }
    put(cols.sets, w.sets)
    put(cols.progression, w.progression)
    put(cols.max, w.max === null ? '' : w.max)
    put(cols.notes, w.notes)
  })
  const added = items.filter((i) => !i.row).map((i) => i.want.name)
  d.summary.push(
    `${title}: ${items.length} planned exercise${items.length === 1 ? '' : 's'}` +
      (added.length ? `, added ${added.join(', ')}` : '') +
      (dropped.length ? `, removed ${dropped.map((r) => r.name).join(', ')}` : '') +
      '.',
    ...toClear.map((r) => `${title}: ${r.name} keeps its row for its history (Sets × Reps cleared).`),
  )
}

function planSwap(d: Draft, op: Extract<Op, { type: 'swap' }>) {
  const layouts = op.workout ? [d.layout(op.workout)] : workoutLayouts(d.book)
  let count = 0
  for (const l0 of layouts) {
    const title = l0.title
    // Bottom-up so inserting a row doesn't move the ones still to do.
    const rows = l0.rows.filter((r) => norm(r.name) === norm(op.from) && isPlanned(r)).sort((a, b) => b.row - a.row)
    for (const old of rows) {
      let l = d.layout(title)
      const cur = l.rows.find((r) => r.key === old.key)!
      const reuse = l.rows.find((r) => norm(r.name) === norm(op.to) && !isPlanned(r))
      let row: number
      if (reuse) row = reuse.row
      else {
        d.insertRows(l, cur.row + 1, 1)
        row = cur.row + 1
        d.write(title, row, l.cols.name, op.to)
      }
      l = d.layout(title)
      const c = l.cols
      const copy = (col: number | null, v: Cell) => {
        if (col != null) d.set(title, row, col, v ?? '')
      }
      copy(c.sets, cur.sets)
      copy(c.progression, cur.progression)
      if (op.max !== undefined) {
        if (c.max == null) l = addColumn(d, l, 'max')
        d.set(title, row, l.cols.max!, op.max)
      }
      copy(l.cols.notes, cur.notes)
      for (const col of [l.cols.sets, l.cols.progression]) if (col != null) d.set(title, cur.row, col, '')
      count++
    }
  }
  if (count === 0) throw new PlanError(`"${op.from}" isn't planned in ${op.workout ?? 'any workout'}.`)
  d.summary.push(`${op.from} → ${op.to} in ${op.workout ?? 'every workout'} (${count} row${count === 1 ? '' : 's'}); ${op.from}'s row keeps its history.`)
}

// ---------- settings & progressions ----------

function planSettings(d: Draft, patch: Record<string, string | number>) {
  if (!findTab(d.book, SETTINGS_TAB)) {
    addTab(d, SETTINGS_TAB, { rows: 50, cols: 5 })
    d.write(SETTINGS_TAB, 0, 0, 'key')
    d.write(SETTINGS_TAB, 0, 1, 'value')
  }
  const t = d.tab(SETTINGS_TAB)
  for (const [k, v] of Object.entries(patch)) {
    const row = t.values.findIndex((r) => str(r[0]).toLowerCase().replace(/\s+/g, '_') === k)
    const at = row >= 0 ? row : t.values.length
    if (row < 0) d.write(SETTINGS_TAB, at, 0, k)
    d.set(SETTINGS_TAB, at, 1, v)
  }
  d.summary.push(`Settings: ${Object.entries(patch).map(([k, v]) => `${k} = ${v}`).join(', ')}.`)
}

function planProgression(d: Draft, op: Extract<Op, { type: 'progression' }>) {
  if (!findTab(d.book, PROGRESSIONS_TAB)) addTab(d, PROGRESSIONS_TAB, { rows: 100, cols: 12 })
  const t = d.tab(PROGRESSIONS_TAB)
  const block = parseProgressionBlocks(t.values).find((b) => norm(b.name) === norm(op.name))
  const height = Math.max(0, ...op.weeks.map((w) => w.length))
  const grid: Cell[][] = [
    [op.name, ...op.labels],
    ...Array.from({ length: height }, (_, i) => ['', ...op.weeks.map((w) => w[i] ?? '')]),
    ...(op.increment != null ? [['Increment', op.increment] as Cell[]] : []),
  ]
  let at: number
  if (block) {
    at = block.row
    const n = block.endRow - block.row + 1
    d.request({ deleteDimension: { range: { sheetId: t.sheetId, dimension: 'ROWS', startIndex: at, endIndex: at + n } } })
    d.request({ insertDimension: { range: { sheetId: t.sheetId, dimension: 'ROWS', startIndex: at, endIndex: at + grid.length }, inheritFromBefore: at > 0 } })
  } else {
    const last = t.values.reduce((m, r, i) => (r.some((c) => str(c) !== '') ? i : m), -1)
    at = last < 0 ? 0 : last + 2
  }
  grid.forEach((r, i) => r.forEach((v, c) => (str(v) !== '' ? d.write(PROGRESSIONS_TAB, at + i, c, v) : undefined)))
  d.summary.push(`${block ? 'Replace' : 'Add'} progression "${op.name}": ${op.weeks.length} weeks${op.increment != null ? `, +${op.increment} per cycle` : ''}.`)
}
