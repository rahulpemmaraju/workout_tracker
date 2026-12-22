// Read the whole spreadsheet into the app's model: workouts (with their schedule and place in their
// wave), the plan rows each one prescribes, lifts (from the Max column), and logged sessions.

import type { Cell, LastWeights, Lift, LoggedSession, LoggedSet, PlanRow, SheetRow, Snapshot, Template, Workout } from './types'
import {
  findTab, isPlanned, norm, parseProgressionBlocks, parseWorkoutTab, PROGRESSIONS_TAB, SETTINGS_TAB, str,
  type Book, type ExerciseRow, type WorkoutLayout,
} from './layout'
import { isoDate, isOn, num, parseDays, parseEvery, parseSettings } from './sheetSchema'
import { parseLog, parsePrescription, parseProgressionRef, parseTemplateCell, type Part, type ProgressionRef } from './notation'
import { nextWeek } from './plan'

export function parseTemplates(values: Cell[][], warnings: string[]): Template[] {
  return parseProgressionBlocks(values).map((b) => {
    const width = Math.max(b.labels.length, ...b.cells.map((r) => r.reduce<number>((n, c, i) => (str(c) ? i + 1 : n), 0)))
    const weeks: Template['weeks'] = Array.from({ length: width }, () => [])
    for (const row of b.cells) {
      for (let w = 0; w < width; w++) {
        const c = row[w]
        if (str(c) === '') continue
        const p = parseTemplateCell(c)
        if (!p) warnings.push(`Progressions, ${b.name}: "${str(c)}" not understood (write e.g. 65% x5, 85% x5+, 50% x10 x5).`)
        else weeks[w].push({ sets: p.sets, reps: p.reps, amrap: p.amrap, pct: p.pct, weight: p.weight })
      }
    }
    const labels = Array.from({ length: width }, (_, i) => b.labels[i] || `Week ${i + 1}`)
    return { name: b.name, labels, weeks, increment: num(b.increment) }
  })
}

export const findTemplate = (templates: Template[], name: string) => templates.find((t) => norm(t.name) === norm(name))

const META_KEYS = {
  days: ['days', 'day', 'schedule', 'on'],
  every: ['every', 'repeat', 'repeats', 'frequency'],
  start: ['start', 'starts', 'from', 'start date'],
  active: ['active', 'status', 'enabled'],
  notes: ['notes', 'note', 'about'],
}
export function metaValue(l: WorkoutLayout, key: keyof typeof META_KEYS): Cell {
  for (const k of META_KEYS[key]) if (l.meta.has(k)) return l.meta.get(k)!.value
  return undefined
}
export function metaRow(l: WorkoutLayout, key: keyof typeof META_KEYS): number | null {
  for (const k of META_KEYS[key]) if (l.meta.has(k)) return l.meta.get(k)!.row
  return null
}

/** What one exercise row means. */
export interface RowDef {
  row: ExerciseRow
  planned: boolean
  parts: Part[]
  prog: ProgressionRef
  template: Template | null
  max: number | null
}

export function defineRow(r: ExerciseRow, templates: Template[], where: string, warnings: string[]): RowDef {
  const prog = parseProgressionRef(r.progression)
  const template = prog.template ? findTemplate(templates, prog.template) ?? null : null
  if (prog.template && !template) warnings.push(`${where}: progression "${prog.template}" isn't in the Progressions tab.`)
  const setsText = str(r.sets)
  const p = template && norm(setsText) === norm(template.name) ? { parts: [], bad: [], explicit: false } : parsePrescription(r.sets)
  if (p.bad.length) warnings.push(`${where}: "${p.bad.join(', ')}" in Sets × Reps not understood (write e.g. 3x8, 1x5 @100%, 5x10 @50%).`)
  const max = num(r.max)
  if (str(r.max) && max == null) warnings.push(`${where}: Max "${str(r.max)}" isn't a number.`)
  const parts = p.parts.map((x) => ({ ...x }))
  // With a Max and no loads written, the first part is the top set: 100% of the Max.
  if (max != null && !template && !p.explicit && parts.length) parts[0].pct = 100
  return { row: r, planned: isPlanned(r), parts, prog, template, max }
}

export function liftOf(d: RowDef): Lift {
  return {
    lift: d.row.name,
    progression: d.template ? 'cycle' : d.prog.increment != null ? 'reps' : 'none',
    trainingMax: d.max,
    increment: d.prog.increment ?? d.template?.increment ?? 0,
    template: d.template?.name ?? '',
  }
}

/** A row's plan lines: its template's sets for each week, then its Sets × Reps for every week. */
export function planRowsOf(workout: string, d: RowDef, order: number): PlanRow[] {
  const base = { workout, order, lift: d.row.name, notes: str(d.row.notes), src: d.row.key }
  const out: PlanRow[] = []
  d.template?.weeks.forEach((sets, i) => {
    for (const s of sets) out.push({ ...base, week: i + 1, sets: s.sets, reps: s.reps, pct: s.pct, amrap: s.amrap, weight: s.weight, baseLift: '', wave: true })
  })
  for (const p of d.parts) out.push({ ...base, week: null, sets: p.sets, reps: p.reps, pct: p.pct, amrap: p.amrap, weight: p.weight, baseLift: p.baseLift })
  return out
}

export function parseBook(book: Book): Snapshot {
  const warnings: string[] = []
  const settings = parseSettings(findTab(book, SETTINGS_TAB)?.values ?? [], warnings)
  const templates = parseTemplates(findTab(book, PROGRESSIONS_TAB)?.values ?? [], warnings)
  const layouts = book.tabs.flatMap((tab) => {
    const l = parseWorkoutTab(tab)
    return l ? [{ l, values: tab.values }] : []
  })

  const lifts: Lift[] = []
  const plan: PlanRow[] = []
  const sheetRows: SheetRow[] = []
  const workouts: Workout[] = []
  const sessions: LoggedSession[] = []

  for (const { l, values } of layouts) {
    const name = l.title
    const defs = l.rows.map((r) => defineRow(r, templates, `${name}, ${r.name}`, warnings))
    for (const d of defs) {
      sheetRows.push({
        workout: name,
        key: d.row.key,
        name: d.row.name,
        sets: str(d.row.sets),
        progression: str(d.row.progression),
        max: d.max,
        notes: str(d.row.notes),
        planned: d.planned,
        template: d.template?.name ?? '',
      })
    }

    for (const d of defs) {
      if (d.max == null) {
        if (d.template) warnings.push(`${name}, ${d.row.name}: ${d.template.name} needs a Max (training max).`)
        else if (d.prog.increment != null) warnings.push(`${name}, ${d.row.name}: "+${d.prog.increment}" needs a Max (the top-set weight).`)
        if (!d.template) continue
      }
      const lift = liftOf(d)
      const cur = lifts.find((x) => norm(x.lift) === norm(lift.lift))
      if (!cur) lifts.push(lift)
      else if (lift.trainingMax != null && cur.trainingMax !== lift.trainingMax) {
        if (cur.trainingMax == null) Object.assign(cur, lift)
        else warnings.push(`${lift.lift} has a different Max in ${name} (${lift.trainingMax}) than elsewhere (${cur.trainingMax}); using ${cur.trainingMax}.`)
      }
    }

    const rows: PlanRow[] = []
    defs.filter((d) => d.planned).forEach((d, i) => {
      const out = planRowsOf(name, d, i + 1)
      if (out.length === 0) warnings.push(`${name}, ${d.row.name}: no sets (fill in Sets × Reps, e.g. 3x8).`)
      rows.push(...out)
    })
    plan.push(...rows)
    const length = Math.max(1, ...rows.map((r) => r.week ?? 1))
    const waveSrc = new Set(rows.filter((r) => r.wave).map((r) => r.src))
    const lengths = new Set(defs.filter((d) => d.planned && d.template).map((d) => d.template!.weeks.length))
    if (lengths.size > 1) warnings.push(`${name}: its progressions have different numbers of weeks; the wave is ${length} weeks.`)

    // Sessions, left to right. A wave week comes from a "W2" tag, else follows on from the last one.
    let week = 0
    let cycle = 1
    l.sessions.forEach((col, i) => {
      const sets: LoggedSet[] = []
      const notes: string[] = []
      let tag: number | null = null
      let touched = false
      const setNo = new Map<string, number>()
      for (const r of l.rows) {
        const c = values[r.row]?.[col.col]
        if (str(c) === '') continue
        touched = true
        const p = parseLog(c)
        if (p.bad.length) warnings.push(`${name} ${col.date}, ${r.name}: couldn't read "${p.bad.join(' ')}".`)
        if (p.week != null && waveSrc.has(r.key)) tag ??= p.week
        if (p.comment) notes.push(`${p.swap ?? r.name}: ${p.comment}`)
        const lift = p.swap ?? r.name
        for (const s of p.sets) {
          const n = (setNo.get(norm(lift)) ?? 0) + 1
          setNo.set(norm(lift), n)
          sets.push({ lift, setNo: n, targetWeight: null, targetReps: '', weight: s.weight, reps: s.reps, amrap: s.amrap })
        }
      }
      const note = l.notesRow != null ? str(values[l.notesRow]?.[col.col]) : ''
      if (!touched && !note) return
      if (length > 1) {
        if (tag != null) {
          if (week > 0 && tag < week) cycle++
          week = Math.min(tag, length)
        } else if (week === 0) week = 1
        else ({ week, cycle } = nextWeek(week, cycle, length))
      }
      sessions.push({
        id: `${name}|${col.date}|${i}`,
        date: col.date,
        workout: name,
        cycle,
        week: Math.max(week, 1),
        notes: [note, ...notes].filter(Boolean).join(' · '),
        sets,
      })
    })

    // Where the wave is next: the "(next)" column's tag, else after the last session.
    let nextW = 1
    let nextC = cycle
    if (length > 1) {
      const nextTag = l.next ? l.rows.map((r) => (waveSrc.has(r.key) ? parseLog(values[r.row]?.[l.next!.col]).week : null)).find((w) => w != null) : null
      if (nextTag != null) {
        nextW = Math.min(nextTag, length)
        if (week > 0 && nextW < week) nextC = cycle + 1
      } else if (week > 0) ({ week: nextW, cycle: nextC } = nextWeek(week, cycle, length))
    }

    const daysRaw = metaValue(l, 'days')
    const days = parseDays(daysRaw) ?? []
    if (str(daysRaw) && days.length === 0) warnings.push(`${name}: days "${str(daysRaw)}" not understood (write e.g. Mon, Thu).`)
    const everyRaw = metaValue(l, 'every')
    const every = parseEvery(everyRaw) ?? 1
    if (str(everyRaw) && parseEvery(everyRaw) == null) warnings.push(`${name}: every "${str(everyRaw)}" not understood (write e.g. 1 week, 2 weeks).`)
    workouts.push({
      name,
      days,
      every,
      start: isoDate(metaValue(l, 'start')),
      active: isOn(metaValue(l, 'active')),
      cycle: nextC,
      week: nextW,
      notes: str(metaValue(l, 'notes')),
      nextDate: l.next ? l.next.date || null : undefined,
    })
  }

  // Chronological (stable for sessions on the same day).
  sessions.sort((a, b) => a.date.localeCompare(b.date))
  return { settings, lifts, workouts, plan, rows: sheetRows, templates, lastWeights: lastWeightsOf(sessions), sessions, warnings }
}

/** Each lift's set weights from its recent sessions (up to 8), most recent first. */
export function lastWeightsOf(sessions: LoggedSession[]): LastWeights {
  const out: LastWeights = {}
  for (const s of sessions) {
    const by = new Map<string, (number | null)[]>()
    for (const set of s.sets) {
      const k = norm(set.lift)
      by.set(k, [...(by.get(k) ?? []), set.weight])
    }
    for (const [k, w] of by) if (w.some((x) => x != null)) out[k] = [w, ...(out[k] ?? [])].slice(0, 8)
  }
  return out
}
