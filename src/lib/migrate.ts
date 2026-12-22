// One-time conversion from the previous format (Workouts / Exercises / Lifts / Log / Calendar tabs, one
// row per prescription line and one per logged set) to one tab per workout. The old tabs are left as
// they were, so nothing is lost; they're ignored from then on.

import type { Cell, PlanRow } from './types'
import { findTab, HEADER_ROW, norm, SESSION_NOTES, str, workoutLayouts, PROGRESSIONS_TAB, type Book } from './layout'
import { bool, isoDate, num, parseDays, prettyDays, prettyEvery } from './sheetSchema'
import { formatLog, formatPrescription, formatProgressionRef, formatTemplateCell, type Part } from './notation'
import { addTab, Draft, planOp, tabTitle } from './edits'
import { parseBook } from './book'
import { addDays, CLAIM_DAYS, isScheduled } from './calendar'
import { plannedCells } from './cells'

const hasRows = (v: Cell[][] | undefined) => !!v && v.slice(1).some((r) => r.some((c) => str(c) !== ''))

/** An old-format sheet that hasn't been converted yet. */
export function needsMigration(book: Book): boolean {
  return hasRows(findTab(book, 'Workouts')?.values) && workoutLayouts(book).length === 0
}

function objects(values: Cell[][] | undefined): Record<string, Cell>[] {
  if (!values?.length) return []
  const header = values[0].map((h) => str(h).toLowerCase().replace(/\s+/g, '_'))
  return values.slice(1).filter((r) => r.some((c) => str(c) !== '')).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])))
}

interface OldLift {
  lift: string
  progression: 'cycle' | 'reps'
  tm: number | null
  inc: number
}
interface OldWorkout {
  name: string
  days: number[]
  every: number
  start: string
  active: boolean
  cycle: number
  week: number
}
interface OldSet {
  lift: string
  weight: number | null
  reps: number | null
  note: string
}
interface OldSession {
  id: string
  date: string
  workout: string
  week: number
  notes: string[]
  sets: OldSet[]
}

function readOld(book: Book) {
  const lifts: OldLift[] = objects(findTab(book, 'Lifts')?.values).map((o) => ({
    lift: str(o.lift),
    progression: ['reps', 'rep', 'linear', 'topset', 'top_set', 'top set'].includes(str(o.progression).toLowerCase()) ? 'reps' : 'cycle',
    tm: num(o.training_max),
    inc: num(o.increment ?? o.cycle_increment) ?? 0,
  }))
  const workouts: OldWorkout[] = objects(findTab(book, 'Workouts')?.values)
    .filter((o) => str(o.workout))
    .map((o) => ({
      name: str(o.workout),
      days: parseDays(o.days) ?? [],
      every: Math.max(1, Math.floor(num(o.every) ?? 1)),
      start: isoDate(o.start),
      active: str(o.active) === '' ? true : bool(o.active),
      cycle: Math.max(1, Math.floor(num(o.cycle) ?? 1)),
      week: Math.max(1, Math.floor(num(o.week) ?? 1)),
    }))
  const rows: PlanRow[] = objects(findTab(book, 'Exercises')?.values)
    .filter((o) => str(o.workout) && str(o.lift))
    .map((o, i) => {
      let reps = str(o.reps)
      let amrap = bool(o.amrap)
      if (reps.endsWith('+')) {
        amrap = true
        reps = reps.slice(0, -1).trim()
      }
      const p = num(String(o.pct ?? '').replace('%', ''))
      return {
        workout: str(o.workout),
        week: num(o.week),
        order: num(o.order) ?? 0,
        lift: str(o.lift),
        sets: Math.max(1, Math.floor(num(o.sets) ?? 1)),
        reps,
        pct: p == null ? null : p <= 2 && !String(o.pct).includes('%') ? +(p * 100).toFixed(4) : p,
        amrap,
        weight: num(o.weight),
        baseLift: str(o.base_lift),
        notes: str(o.notes),
        ex: String(i),
      }
    })
  const byId = new Map<string, OldSession>()
  for (const o of objects(findTab(book, 'Log')?.values)) {
    const id = str(o.session_id) || str(o.timestamp)
    let s = byId.get(id)
    if (!s) {
      s = { id, date: isoDate(o.date) || isoDate(o.timestamp), workout: str(o.workout), week: num(o.week) ?? 1, notes: [], sets: [] }
      byId.set(id, s)
    }
    const note = str(o.notes)
    s.sets.push({ lift: str(o.lift), weight: num(o.actual_weight), reps: num(o.actual_reps), note })
  }
  const pins = objects(findTab(book, 'Calendar')?.values)
    .filter((o) => str(o.workout) && isoDate(o.from))
    .map((o) => ({ workout: str(o.workout), from: isoDate(o.from), date: isoDate(o.date) }))
  return { lifts, workouts, rows, sessions: [...byId.values()], pins }
}

/** The rows of one week of an old workout, grouped into exercises (consecutive rows of one lift). */
function weekGroups(rows: PlanRow[], week: number) {
  const view = rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.week == null || r.week === week)
    .sort((a, b) => a.r.order - b.r.order || a.i - b.i)
    .map(({ r }) => r)
  const groups: { lift: string; rows: PlanRow[] }[] = []
  for (const r of view) {
    const g = groups[groups.length - 1]
    if (g && norm(g.lift) === norm(r.lift)) g.rows.push(r)
    else groups.push({ lift: r.lift, rows: [r] })
  }
  return groups
}

const toPart = (r: PlanRow): Part => ({ sets: r.sets, reps: r.reps, amrap: r.amrap, pct: r.pct, weight: r.weight, baseLift: r.baseLift })
const sameRow = (a: PlanRow, b: PlanRow) => JSON.stringify(toPart(a)) === JSON.stringify(toPart(b))

interface NewRow {
  name: string
  sets: string
  progression: string
  max: number | string
  notes: string
  wave: boolean
}

const STANDARD_531 = [
  ['65% x5', '75% x5', '85% x5+'],
  ['70% x3', '80% x3', '90% x3+'],
  ['75% x5', '85% x3', '95% x1+'],
  ['40% x5', '50% x5', '60% x5'],
]

export interface MigrationResult {
  draft: Draft
  summary: string
}

/** Plan the conversion. `today` dates each workout's planned "(next)" column. */
export function planMigration(book: Book, today: string): MigrationResult {
  const old = readOld(book)
  const d = new Draft(book)
  const templates: { name: string; weeks: string[][]; increment: number }[] = []
  const findLift = (n: string) => old.lifts.find((l) => norm(l.lift) === norm(n))
  const made: string[] = []
  const skipped: string[] = []

  for (const w of old.workouts) {
    const sessions = old.sessions.filter((s) => norm(s.workout) === norm(w.name)).sort((a, b) => a.date.localeCompare(b.date))
    const rows = old.rows.filter((r) => norm(r.workout) === norm(w.name))
    if (!w.active && sessions.length === 0) {
      skipped.push(w.name)
      continue
    }
    const length = Math.max(1, ...rows.map((r) => r.week ?? 1))
    const weeks = Array.from({ length }, (_, i) => weekGroups(rows, i + 1))

    // Exercises in week 1's order, matched across weeks by lift and occurrence.
    const out: NewRow[] = []
    const occ = (lift: string, groups: { lift: string; rows: PlanRow[] }[], k: number) => groups.filter((g) => norm(g.lift) === norm(lift))[k - 1]
    const exList: { lift: string; k: number }[] = []
    for (const wk of weeks) {
      const count = new Map<string, number>()
      for (const g of wk) {
        const k = (count.get(norm(g.lift)) ?? 0) + 1
        count.set(norm(g.lift), k)
        if (!exList.some((e) => norm(e.lift) === norm(g.lift) && e.k === k)) exList.push({ lift: g.lift, k })
      }
    }
    for (const { lift, k } of exList) {
      const byWeek = weeks.map((wk) => occ(lift, wk, k)?.rows ?? [])
      const l = findLift(lift)
      const notes = [...new Set(byWeek.flat().map((r) => r.notes).filter(Boolean))].join(' · ')
      const allSame = byWeek.every((rs) => rs.length === byWeek[0].length && rs.every((r, i) => sameRow(r, byWeek[0][i])))
      const usesOwnMax = byWeek.flat().some((r) => r.pct != null && !r.baseLift)
      if (allSame || length === 1) {
        const parts = byWeek[0].map(toPart)
        const max = usesOwnMax && l?.tm != null ? l.tm : ''
        const prog = usesOwnMax && l?.progression === 'reps' && l.inc ? formatProgressionRef({ template: '', increment: l.inc }) : ''
        out.push({ name: lift, sets: formatPrescription(parts, max !== ''), progression: prog, max, notes, wave: false })
        continue
      }
      // A wave: rows that are the same at the end of every week stay in Sets × Reps, the rest is the template.
      let tail = 0
      while (byWeek.every((rs) => rs.length > tail) && byWeek.every((rs) => sameRow(rs[rs.length - 1 - tail], byWeek[0][byWeek[0].length - 1 - tail]))) tail++
      const cells = byWeek.map((rs) => rs.slice(0, rs.length - tail).map((r) => formatTemplateCell(toPart(r))))
      const extras = byWeek[0].slice(byWeek[0].length - tail).map(toPart)
      const same = (a: string[][], b: string[][]) => JSON.stringify(a) === JSON.stringify(b)
      let t = templates.find((x) => same(x.weeks, cells))
      if (!t) {
        const name = same(cells, STANDARD_531) && !templates.some((x) => x.name === '5/3/1') ? '5/3/1' : `${lift} wave`
        t = { name, weeks: cells, increment: l?.inc ?? 0 }
        templates.push(t)
      }
      const inc = l?.inc ?? 0
      out.push({
        name: lift,
        sets: formatPrescription(extras),
        progression: formatProgressionRef({ template: t.name, increment: inc !== t.increment ? inc : null }),
        max: l?.tm ?? '',
        // Only notes for every week: a week's own note (e.g. "deload") would read as one for the whole row.
        notes: [...new Set(byWeek[0].map((r) => r.notes).filter((n) => n && byWeek.every((rs) => rs.some((r) => r.notes === n))))].join(' · '),
        wave: true,
      })
    }

    // Logged sessions: one column each, sets in the row of their lift ("instead of X" goes in X's row).
    const logRows = out.map((r) => r.name)
    const columns = sessions.map((s) => {
      const cells = new Map<string, string>()
      const byLift: { lift: string; sets: OldSet[] }[] = []
      for (const set of s.sets) {
        const g = byLift.find((x) => norm(x.lift) === norm(set.lift))
        if (g) g.sets.push(set)
        else byLift.push({ lift: set.lift, sets: [set] })
      }
      const notes = [...new Set(s.sets.map((x) => x.note.replace(/(^|\s·\s)?instead of [^·]+/i, '').trim()).filter(Boolean))]
      for (const g of byLift) {
        const insteadOf = g.sets.map((x) => x.note.match(/instead of ([^·]+)/i)?.[1]?.trim()).find(Boolean)
        let rowName = logRows.find((n) => norm(n) === norm(g.lift))
        let swap: string | null = null
        if (!rowName && insteadOf) {
          rowName = logRows.find((n) => norm(n) === norm(insteadOf))
          if (rowName) swap = g.lift
        }
        if (!rowName) {
          rowName = g.lift
          logRows.push(rowName)
        }
        const wave = out.find((r) => norm(r.name) === norm(rowName!))?.wave ?? false
        const text = formatLog(g.sets.map((x) => ({ weight: x.weight, reps: x.reps, amrap: false })), { week: wave ? s.week : null, swap })
        const k = norm(rowName)
        cells.set(k, cells.has(k) ? `${cells.get(k)}, ${text}` : text)
      }
      return { date: s.date, cells, notes: notes.join(' · ') }
    })
    const hasNotes = columns.some((c) => c.notes)

    const title = tabTitle(w.name)
    const meta: [string, Cell][] = [
      ['Days', prettyDays(w.days)],
      ['Every', prettyEvery(w.every)],
      ...(w.start ? [['Start', w.start] as [string, Cell]] : []),
      ...(!w.active ? [['Active', 'no'] as [string, Cell]] : []),
    ]
    const headerRow = meta.length + 1
    const tableRows = [...logRows, ...(hasNotes ? [SESSION_NOTES] : [])]
    const firstLog = HEADER_ROW.length
    addTab(d, title, {
      rows: headerRow + tableRows.length + 50,
      cols: firstLog + columns.length + 20,
      frozenRows: headerRow + 1,
      frozenCols: HEADER_ROW.length,
    })
    meta.forEach(([k, v], i) => {
      d.write(title, i, 0, k)
      if (str(v)) d.write(title, i, 1, v)
    })
    HEADER_ROW.forEach((h, c) => d.write(title, headerRow, c, h))
    tableRows.forEach((name, i) => {
      const r = headerRow + 1 + i
      d.write(title, r, 0, name)
      const def = i < out.length ? out[i] : undefined
      if (def) {
        if (def.sets) d.write(title, r, 1, def.sets)
        if (def.progression) d.write(title, r, 2, def.progression)
        if (def.max !== '') d.write(title, r, 3, def.max)
        if (def.notes) d.write(title, r, 4, def.notes)
      }
    })
    columns.forEach((c, j) => {
      const col = firstLog + j
      d.write(title, headerRow, col, c.date)
      tableRows.forEach((name, i) => {
        const text = name === SESSION_NOTES ? c.notes : c.cells.get(norm(name))
        if (text) d.write(title, headerRow + 1 + i, col, text)
      })
    })
    made.push(`${title} (${out.length} exercises, ${columns.length} sessions)`)
  }

  if (templates.length) {
    if (!findTab(d.book, PROGRESSIONS_TAB)) {
      addTab(d, PROGRESSIONS_TAB, { rows: 100, cols: 12 })
      d.write(PROGRESSIONS_TAB, 0, 0, '# Waves for the Progression column. Cells: % of Max x reps ("+" = AMRAP), optional x sets.')
    }
    for (const t of templates) {
      planOp(d, {
        type: 'progression',
        name: t.name,
        labels: t.weeks.map((_, i) => (t.name === '5/3/1' && i === 3 ? 'Deload' : `Week ${i + 1}`)),
        weeks: t.weeks,
        increment: t.increment || null,
      })
    }
  }

  // Each workout's planned next session, at its current wave week.
  const snap = parseBook(d.book)
  for (const w of old.workouts) {
    const nw = snap.workouts.find((x) => norm(x.name) === norm(tabTitle(w.name)))
    if (!nw) continue
    const date = nextDate(w, old.sessions, old.pins, today)
    const length = Math.max(1, ...snap.plan.filter((r) => r.workout === nw.name).map((r) => r.week ?? 1))
    planOp(d, { type: 'next', workout: nw.name, date, cells: plannedCells(snap, nw.name, Math.min(w.week, length)) })
  }

  const summary =
    `Converted your sheet to one tab per workout: ${made.join(', ')}.` +
    (templates.length ? ` Waves are in the Progressions tab (${templates.map((t) => t.name).join(', ')}).` : '') +
    (skipped.length ? ` Skipped unused workouts that were turned off: ${skipped.join(', ')}.` : '') +
    ' The old tabs (Workouts, Exercises, Lifts, Log, TMHistory, Calendar) were left as they were; delete them when you\'re happy.'
  d.summary.push(summary)
  return { draft: d, summary }
}

/** The old workout's next date from today: its schedule, with an old Calendar move applied. */
function nextDate(w: OldWorkout, sessions: OldSession[], pins: { workout: string; from: string; date: string }[], today: string): string | null {
  if (w.days.length === 0) return null
  const loggedNear = (d: string) => sessions.some((s) => norm(s.workout) === norm(w.name) && Math.abs(Date.parse(s.date) - Date.parse(d)) <= CLAIM_DAYS * 86400000)
  for (let d = today; d <= addDays(today, 7 * w.every * 3); d = addDays(d, 1)) {
    if (!isScheduled({ ...w, active: true, notes: '' }, d) || loggedNear(d)) continue
    const pin = pins.find((p) => norm(p.workout) === norm(w.name) && p.from === d)
    if (pin && !pin.date) continue
    return pin?.date || d
  }
  return null
}

