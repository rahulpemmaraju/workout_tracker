// CLI commands. Each one is a function of (ctx, args) so tests can run them against a fake API.
// Writes go through the same planner as the app (src/lib/edits.ts): planned against the sheet as it is
// now, previewed with --dry-run, and the tabs they touch are backed up first.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Cell, Snapshot, Workout } from '../src/lib/types'
import { findTab, norm, PROGRESSIONS_TAB, str, type Book } from '../src/lib/layout'
import { parseBook } from '../src/lib/book'
import { a1, applySteps, planOps, PlanError, type DesiredRow, type Op, type Step } from '../src/lib/edits'
import { execute, readBook, restoreTab, sheetUrl } from '../src/lib/google/sheets'
import { findLift, getWorkout, waveLength } from '../src/lib/plan'
import {
  addDays, buildCalendar, nextOccurrenceOf, nextPlanned, pinsOf, plannedOn, scheduledAfter, sundayOf, todayIso, waveLabel,
} from '../src/lib/calendar'
import { nextOp } from '../src/lib/cells'
import { formatDays, isoDate, parseDays } from '../src/lib/sheetSchema'
import { summarizeExercise, summarizeSets } from '../src/lib/format'
import { needsMigration, planMigration } from '../src/lib/migrate'
import { parseLog, parsePrescription, parseProgressionRef, parseTemplateCell } from '../src/lib/notation'
import { describeExercise, loadExercises, matchExercise, searchExercises, similarExercises } from '../src/lib/exercises'
import { ensureDir } from './config'

export interface Ctx {
  spreadsheetId: string
  dryRun: boolean
  backupDir: string
  out: (s: string) => void
  /** For tests: fixed "today". */
  today?: string
}

export class UsageError extends Error {}

const today = (ctx: Ctx) => ctx.today ?? todayIso()

async function load(ctx: Ctx): Promise<{ book: Book; s: Snapshot }> {
  const book = await readBook(ctx.spreadsheetId)
  if (needsMigration(book)) {
    throw new UsageError('This sheet still uses the old one-row-per-set format. Run: migrate --dry-run, then migrate (or open the web app).')
  }
  return { book, s: parseBook(book) }
}
const snapshot = async (ctx: Ctx) => (await load(ctx)).s

function findWorkout(s: Snapshot, name: string): Workout {
  const w = s.workouts.find((x) => norm(x.name) === norm(name))
  if (!w) throw new UsageError(`No workout "${name}". Workouts: ${s.workouts.map((x) => x.name).join(', ') || '(none)'}`)
  return w
}

/** Steps in words, with each cell's old value (for --dry-run). */
export function describeSteps(book: Book, steps: Step[]): string[] {
  const lines: string[] = []
  let b = book
  const title = (id: unknown) => b.tabs.find((t) => t.sheetId === id)?.title ?? `sheet ${id}`
  for (const step of steps) {
    if (step.kind === 'values') {
      for (const w of step.writes) {
        const old = str(findTab(b, w.tab)?.values[w.row]?.[w.col])
        const now = str(w.value)
        lines.push(`  ${w.tab}!${a1(w.row, w.col)}: ${old ? `"${old}" → ` : ''}${now ? `"${now}"` : '(cleared)'}`)
      }
    } else {
      for (const r of step.requests) {
        const [kind, body] = Object.entries(r)[0] as [string, Record<string, any>]
        const range = body.range ?? body.source
        if (kind === 'insertDimension') lines.push(`  ${title(range.sheetId)}: insert ${range.endIndex - range.startIndex} ${range.dimension === 'ROWS' ? 'row' : 'column'}(s) at ${range.dimension === 'ROWS' ? range.startIndex + 1 : a1(0, range.startIndex).replace('1', '')}`)
        else if (kind === 'deleteDimension') lines.push(`  ${title(range.sheetId)}: delete ${range.dimension === 'ROWS' ? `row ${range.startIndex + 1}` : `column ${a1(0, range.startIndex).replace('1', '')}`}`)
        else if (kind === 'moveDimension') lines.push(`  ${title(range.sheetId)}: move row ${range.startIndex + 1} to ${body.destinationIndex + 1}`)
        else if (kind === 'addSheet') lines.push(`  add tab "${body.properties.title}"`)
        else if (kind === 'deleteSheet') lines.push(`  delete tab "${title(body.sheetId)}"`)
        else if (kind === 'updateSheetProperties' && body.properties.title) lines.push(`  rename tab "${title(body.properties.sheetId)}" → "${body.properties.title}"`)
      }
    }
    b = applySteps(b, [step])
  }
  return lines
}

/** Plan ops against the sheet, then preview (dry run) or back up the touched tabs and send them. */
async function apply(ctx: Ctx, ops: Op[], extra: string[] = []) {
  const book = await readBook(ctx.spreadsheetId, 'FORMULA')
  let d
  try {
    d = planOps(book, ops)
  } catch (e) {
    if (e instanceof PlanError) throw new UsageError(e.message)
    throw e
  }
  return send(ctx, book, d.steps, [...d.summary, ...extra])
}

async function send(ctx: Ctx, book: Book, steps: Step[], summary: string[]) {
  for (const l of summary) ctx.out(l)
  if (steps.length === 0) return ctx.out('(nothing to change)')
  if (ctx.dryRun) {
    for (const l of describeSteps(book, steps)) ctx.out(l)
    return ctx.out('(dry run: nothing written)')
  }
  const touched = new Set<string>()
  for (const step of steps) {
    if (step.kind === 'values') step.writes.forEach((w) => touched.add(w.tab))
    else for (const r of step.requests) {
      const body = Object.values(r)[0] as Record<string, any>
      const id = body.range?.sheetId ?? body.source?.sheetId ?? body.sheetId ?? body.properties?.sheetId
      const t = book.tabs.find((x) => x.sheetId === id)
      if (t) touched.add(t.title)
    }
  }
  ensureDir(ctx.backupDir)
  const file = join(ctx.backupDir, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  const tabs = book.tabs.filter((t) => touched.has(t.title))
  writeFileSync(file, JSON.stringify({ spreadsheetId: ctx.spreadsheetId, tabs }, null, 1))
  await execute(ctx.spreadsheetId, steps)
  ctx.out(`Saved.${tabs.length ? ` Backup of ${tabs.map((t) => t.title).join(', ')}: ${file}` : ''}`)
}

const describeSchedule = (w: Workout) =>
  w.days.length ? `${formatDays(w.days)}${w.every > 1 ? ` every ${w.every} weeks${w.start ? ` from ${w.start}` : ''}` : ''}` : 'no days'

// ---------- read ----------

export async function status(ctx: Ctx) {
  const s = await snapshot(ctx)
  const t = today(ctx)
  ctx.out(
    JSON.stringify(
      {
        sheet: sheetUrl(ctx.spreadsheetId),
        settings: s.settings,
        workouts: s.workouts.map((w) => {
          const length = waveLength(s.plan, w.name)
          return {
            name: w.name,
            schedule: describeSchedule(w),
            active: w.active,
            wave: length > 1 ? `next: week ${w.week} of ${length}, cycle ${w.cycle}` : 'no wave',
            next: w.active ? nextOccurrenceOf(s, w.name, t)?.occ.date ?? null : null,
            nextColumn: w.nextDate === undefined ? 'none' : w.nextDate ?? 'undated',
            exercises: s.rows.filter((r) => r.workout === w.name && r.planned).map((r) => r.name),
            loggedSessions: s.sessions.filter((x) => x.workout === w.name).length,
          }
        }),
        lifts: s.lifts,
        progressions: s.templates.map((x) => ({ name: x.name, weeks: x.weeks.length, increment: x.increment })),
        moves: pinsOf(s, t),
        lastSession: s.sessions.at(-1) ? { ...s.sessions.at(-1), sets: s.sessions.at(-1)!.sets.length } : null,
        warnings: s.warnings,
      },
      null,
      2,
    ),
  )
}

/** A tab as text, one line per row with its row number. */
export async function dump(ctx: Ctx, args: { tab?: string }) {
  const book = await readBook(ctx.spreadsheetId, 'FORMULA')
  const t = args.tab ? findTab(book, args.tab) : undefined
  if (!t) throw new UsageError(`dump <tab>: tabs are ${book.tabs.map((x) => `"${x.title}"`).join(', ')}`)
  t.values.forEach((r, i) => {
    const cells = r.map((c) => str(c))
    while (cells.length && !cells[cells.length - 1]) cells.pop()
    if (cells.length) ctx.out(`${String(i + 1).padStart(3)}: ${cells.join(' | ')}`)
  })
}

/** A workout with computed weights (default: today's, else the next one; at its next week). */
export async function workout(ctx: Ctx, args: { name?: string; week?: number }) {
  const s = await snapshot(ctx)
  const t = today(ctx)
  const name = args.name || (plannedOn(s, t, t)[0] ?? nextPlanned(s, t))?.occ.workout
  if (!name) throw new UsageError('No workout scheduled. Name one: workout "<name>"')
  const w = findWorkout(s, name)
  const length = waveLength(s.plan, w.name)
  const week = args.week ?? w.week
  if (week < 1 || week > length) throw new UsageError(`${w.name} has ${length} week${length === 1 ? '' : 's'}.`)
  const exercises = getWorkout(s.plan, w.name, week, s.lifts, s.settings, s.lastWeights)
  if (exercises.length === 0) throw new UsageError(`${w.name} has no exercises yet.`)
  const wave = waveLabel(s, { workout: w.name, cycle: w.cycle, week })
  ctx.out(`${w.name}${wave ? ` · ${wave}` : ''} (${s.settings.unit})`)
  for (const ex of exercises) {
    const base = ex.tmLift ? findLift(s.lifts, ex.tmLift) : undefined
    const basis = base ? ` [${base.progression === 'cycle' ? 'TM' : base.progression === 'reps' ? 'top set' : 'max'} ${base.trainingMax ?? '?'}]` : ''
    ctx.out(`  ${ex.lift}${basis}: ${summarizeExercise(ex)}${ex.warning ? `  ⚠ ${ex.warning}` : ''}`)
  }
}

export async function calendar(ctx: Ctx, args: { from?: string; days?: number }) {
  const s = await snapshot(ctx)
  const t = today(ctx)
  const from = args.from ?? addDays(t, -7)
  const until = addDays(from, (args.days ?? 21) - 1)
  const cal = buildCalendar(s, t, from, until)
  for (let d = from; d <= until; d = addDays(d, 1)) {
    const es = cal.get(d) ?? []
    if (es.length === 0) continue
    const parts = es.map((e) => {
      if (e.kind === 'logged') return `done ${e.session.workout}: ${[...new Set(e.session.sets.map((x) => x.lift))].join(', ')}`
      if (e.kind === 'moved') return e.to ? `(${e.workout} moved to ${e.to})` : `(${e.workout} skipped)`
      if (e.kind === 'missed') return `missed ${e.occ.workout}`
      const wave = waveLabel(s, e.ref)
      return `${e.occ.moved ? `moved here from ${e.occ.from}: ` : 'planned: '}${e.occ.workout}${wave ? ` (${wave})` : ''}`
    })
    ctx.out(`${d}${d === t ? ' (today)' : ''}  ${parts.join(' | ')}`)
  }
}

export async function history(ctx: Ctx, args: { lift?: string; last?: number }) {
  if (!args.lift) throw new UsageError('history <lift> [--last N]')
  const s = await snapshot(ctx)
  const lift = norm(args.lift)
  const sessions = s.sessions.filter((x) => x.sets.some((set) => norm(set.lift) === lift)).slice(-(args.last ?? 10))
  for (const x of sessions) {
    const sets = x.sets.filter((set) => norm(set.lift) === lift)
    const wave = waveLabel(s, x)
    ctx.out(`${x.date}  ${x.workout}${wave ? ` (${wave})` : ''}  ${summarizeSets(sets)}`)
  }
  if (sessions.length === 0) ctx.out(`No logged sets for "${args.lift}".`)
}

// ---------- write ----------

function scheduleArgs(args: { days?: string; every?: number; start?: string; active?: string }) {
  const p: { days?: number[]; every?: number; start?: string; active?: boolean } = {}
  if (args.days !== undefined) {
    if (['none', ''].includes(args.days.trim().toLowerCase())) p.days = []
    else {
      const d = parseDays(args.days)
      if (!d) throw new UsageError('--days like: mon,thu (or "none")')
      p.days = d
    }
  }
  if (args.every !== undefined) {
    if (!Number.isInteger(args.every) || args.every < 1) throw new UsageError('--every must be a whole number of weeks (1 = weekly)')
    p.every = args.every
  }
  if (args.start !== undefined) {
    const d = isoDate(args.start)
    if (args.start && !d) throw new UsageError('--start must be YYYY-MM-DD')
    p.start = d
  }
  if (args.active !== undefined) {
    if (!['true', 'false', 'on', 'off'].includes(args.active.toLowerCase())) throw new UsageError('--active true|false')
    p.active = ['true', 'on'].includes(args.active.toLowerCase())
  }
  return p
}

const ROW_KEYS = new Set(['exercise', 'sets', 'progression', 'max', 'notes'])

/** Check put-workout rows: [{exercise, sets?, progression?, max?, notes?}]. */
export function validateRows(input: unknown, s: Snapshot): { rows: DesiredRow[]; errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  if (!Array.isArray(input)) return { rows: [], errors: ['Rows must be a JSON array of {exercise, sets, progression, max, notes}.'], warnings }
  const rows: DesiredRow[] = []
  input.forEach((raw, i) => {
    const at = `Row ${i + 1}`
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return errors.push(`${at}: not an object.`)
    const r = raw as Record<string, unknown>
    for (const k of Object.keys(r)) if (!ROW_KEYS.has(k)) errors.push(`${at}: unknown key "${k}" (use ${[...ROW_KEYS].join(', ')}).`)
    const name = str(r.exercise as Cell)
    if (!name) return errors.push(`${at}: exercise is required.`)
    const sets = str(r.sets as Cell)
    const prog = str(r.progression as Cell)
    const p = parsePrescription(sets)
    const ref = parseProgressionRef(prog)
    const template = ref.template ? s.templates.find((t) => norm(t.name) === norm(ref.template)) : undefined
    if (p.bad.length && !(template && norm(sets) === norm(template.name))) errors.push(`${at} (${name}): sets "${p.bad.join(', ')}" not understood (e.g. 3x8, 1x5, 3x8 @135, 5x10 @50%).`)
    if (ref.template && !template) errors.push(`${at} (${name}): no progression "${ref.template}" in the Progressions tab (${s.templates.map((t) => t.name).join(', ') || 'none yet: add one with put-progression'}).`)
    if (!sets && !prog) warnings.push(`${at} (${name}): no sets or progression, so it's a log-only row (not planned).`)
    const max = r.max
    if (max != null && max !== '' && typeof max !== 'number') errors.push(`${at} (${name}): max must be a number.`)
    if ((template || ref.increment != null) && (max == null || max === '')) {
      const known = s.lifts.find((l) => norm(l.lift) === norm(name))?.trainingMax
      warnings.push(`${at} (${name}): ${template ? template.name : `+${ref.increment}`} needs a max${known != null ? ` (it's ${known} elsewhere)` : ''}.`)
    }
    rows.push({ src: null, name, sets, progression: prog, max: max === undefined ? '' : (max as number | string | null), notes: str(r.notes as Cell) })
  })
  return { rows, errors, warnings }
}

/** Create a workout, or set its planned exercises (columns A–E) to these rows, in this order. */
export async function putWorkout(ctx: Ctx, args: { name?: string; rows: unknown; days?: string; every?: number; start?: string }) {
  if (!args.name) throw new UsageError('put-workout <name> --file rows.json [--days mon,thu] [--every N] [--start YYYY-MM-DD]')
  const s = await snapshot(ctx)
  const v = validateRows(args.rows, s)
  if (v.errors.length) throw new UsageError(`Not written, fix these first:\n- ${v.errors.join('\n- ')}`)
  const existing = s.workouts.find((w) => norm(w.name) === norm(args.name!))
  const sched = scheduleArgs(args)
  if (sched.every && sched.every > 1 && !existing?.start && sched.start === undefined) sched.start = sundayOf(today(ctx))
  const warnings = v.warnings.map((w) => `⚠ ${w}`)
  if (!existing) {
    if (sched.days === undefined) warnings.push(`⚠ ${args.name} has no days yet, so it won't be scheduled. Add: schedule "${args.name}" --days mon`)
    return apply(ctx, [{ type: 'addWorkout', name: args.name, ...sched, rows: v.rows }], warnings)
  }
  // Match rows to the sheet's by name (the k-th row of a name to the k-th one), so history stays put.
  const sheet = s.rows.filter((r) => r.workout === existing.name)
  const used = new Set<string>()
  const rows = v.rows.map((r) => {
    const own = sheet.find((x) => norm(x.name) === norm(r.name) && !used.has(x.key))
    if (own) used.add(own.key)
    return { ...r, src: own?.key ?? null }
  })
  const ops: Op[] = [{ type: 'saveWorkout', workout: existing.name, rows }]
  if (Object.keys(sched).length) ops.push({ type: 'schedule', workout: existing.name, ...sched })
  return apply(ctx, ops, warnings)
}

export async function deleteWorkout(ctx: Ctx, args: { name?: string }) {
  if (!args.name) throw new UsageError('delete-workout <name>')
  const s = await snapshot(ctx)
  const w = findWorkout(s, args.name)
  return apply(ctx, [{ type: 'deleteWorkout', name: w.name }])
}

/** Change a workout's schedule, on/off, next wave week, or name. */
export async function schedule(
  ctx: Ctx,
  args: { name?: string; days?: string; every?: number; start?: string; active?: string; week?: number; rename?: string },
) {
  if (!args.name) throw new UsageError('schedule <workout> [--days mon,thu] [--every N] [--start YYYY-MM-DD] [--active true|false] [--week N] [--rename NEW]')
  const s = await snapshot(ctx)
  const w = findWorkout(s, args.name)
  const sched = scheduleArgs(args)
  if (sched.every && sched.every > 1 && !w.start && sched.start === undefined) sched.start = sundayOf(today(ctx))
  const ops: Op[] = []
  let name = w.name
  if (args.rename) {
    if (s.workouts.some((x) => x !== w && norm(x.name) === norm(args.rename!))) throw new UsageError(`There's already a workout "${args.rename}".`)
    ops.push({ type: 'renameWorkout', from: w.name, to: args.rename })
    name = args.rename
  }
  if (Object.keys(sched).length) ops.push({ type: 'schedule', workout: name, ...sched })
  if (args.week !== undefined) {
    const length = waveLength(s.plan, w.name)
    if (!Number.isInteger(args.week) || args.week < 1 || args.week > length) throw new UsageError(`--week must be 1..${length}`)
    const date = w.nextDate ?? nextOccurrenceOf(s, w.name, today(ctx))?.occ.date ?? null
    ops.push({ ...nextOp(s, w.name, args.week, { date }), workout: name } as Op)
  }
  if (ops.length === 0) throw new UsageError('schedule: nothing to change')
  return apply(ctx, ops)
}

/** Set a lift's Max and/or Progression (in every workout, or one). */
export async function setLift(ctx: Ctx, args: { lift?: string; max?: number; progression?: string; workout?: string }) {
  if (!args.lift) throw new UsageError('set-lift <lift> [--max N] [--progression "5/3/1" | "+5" | none] [--workout X]')
  if (args.max === undefined && args.progression === undefined) throw new UsageError('set-lift: give --max and/or --progression')
  const s = await snapshot(ctx)
  const ops: Op[] = []
  if (args.max !== undefined) ops.push({ type: 'setMax', lift: args.lift, value: args.max, ...(args.workout ? { workout: findWorkout(s, args.workout).name } : {}) })
  if (args.progression !== undefined) {
    const prog = ['none', '-'].includes(args.progression.trim().toLowerCase()) ? '' : args.progression.trim()
    const ref = parseProgressionRef(prog)
    if (ref.template && !s.templates.some((t) => norm(t.name) === norm(ref.template))) {
      throw new UsageError(`No progression "${ref.template}" in the Progressions tab (${s.templates.map((t) => t.name).join(', ') || 'none'}).`)
    }
    const workouts = args.workout ? [findWorkout(s, args.workout).name] : s.workouts.map((w) => w.name)
    for (const wn of workouts) {
      const rows = s.rows.filter((r) => r.workout === wn && r.planned)
      if (!rows.some((r) => norm(r.name) === norm(args.lift!))) continue
      ops.push({
        type: 'saveWorkout',
        workout: wn,
        rows: rows.map((r) => ({ src: r.key, name: r.name, ...(norm(r.name) === norm(args.lift!) ? { progression: prog } : {}) })),
      })
    }
    if (!ops.some((o) => o.type === 'saveWorkout')) throw new UsageError(`"${args.lift}" isn't planned in ${args.workout ?? 'any workout'}.`)
  }
  return apply(ctx, ops)
}

const SETTING_KEYS = ['unit', 'round_to', 'bar_weight', 'plates']
const NUMERIC = new Set(['round_to', 'bar_weight'])

export async function set(ctx: Ctx, args: { pairs: string[] }) {
  if (args.pairs.length === 0) throw new UsageError(`set key=value ... (keys: ${SETTING_KEYS.join(', ')})`)
  const patch: Record<string, string | number> = {}
  for (const p of args.pairs) {
    const m = p.match(/^([a-z_]+)=(.*)$/i)
    if (!m) throw new UsageError(`Expected key=value, got "${p}"`)
    const key = m[1].toLowerCase()
    let value: string | number = m[2].replace(/^(['"])(.*)\1$/, '$2')
    if (!SETTING_KEYS.includes(key)) throw new UsageError(`Unknown setting "${key}". Keys: ${SETTING_KEYS.join(', ')}`)
    if (NUMERIC.has(key)) {
      const n = Number(value)
      if (!Number.isFinite(n)) throw new UsageError(`${key} must be a number`)
      value = n
    }
    if (key === 'unit' && value !== 'lb' && value !== 'kg') throw new UsageError('unit must be lb or kg')
    patch[key] = value
  }
  return apply(ctx, [{ type: 'settings', patch }])
}

/** Add or replace a wave in the Progressions tab: {labels?, weeks: [["65% x5", ...], ...], increment?}. */
export async function putProgression(ctx: Ctx, args: { name?: string; wave: unknown }) {
  if (!args.name) throw new UsageError('put-progression <name> --file wave.json   ({"weeks": [["65% x5","75% x5","85% x5+"], ...], "increment": 10})')
  const w = args.wave as { labels?: unknown; weeks?: unknown; increment?: unknown }
  const errors: string[] = []
  if (!w || typeof w !== 'object' || !Array.isArray(w.weeks) || w.weeks.length === 0) throw new UsageError('wave needs "weeks": an array of weeks, each an array of set cells like "65% x5".')
  const weeks = (w.weeks as unknown[]).map((wk, i) => {
    if (!Array.isArray(wk)) {
      errors.push(`week ${i + 1}: not an array`)
      return []
    }
    return wk.map((c) => {
      const text = str(c as Cell)
      if (!parseTemplateCell(text)) errors.push(`week ${i + 1}: "${text}" not understood (e.g. 65% x5, 85% x5+, 50% x10 x5)`)
      return text
    })
  })
  const labels = Array.isArray(w.labels) ? (w.labels as unknown[]).map((l) => str(l as Cell)) : weeks.map((_, i) => `Week ${i + 1}`)
  if (labels.length !== weeks.length) errors.push(`${labels.length} labels for ${weeks.length} weeks`)
  if (w.increment != null && typeof w.increment !== 'number') errors.push('increment must be a number')
  if (errors.length) throw new UsageError(`Not written:\n- ${errors.join('\n- ')}`)
  return apply(ctx, [{ type: 'progression', name: args.name, labels, weeks, increment: (w.increment as number | undefined) ?? null }])
}

const isDate = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d)

/** Move the workout's next session (its "(next)" column) to another date; '' skips to the one after. */
export async function move(ctx: Ctx, args: { name?: string; from?: string; to?: string }) {
  if (!args.name || !isDate(args.from) || (args.to !== '' && !isDate(args.to))) {
    throw new UsageError('move <workout> <its next date, YYYY-MM-DD> <new YYYY-MM-DD>   (or: skip <workout> <YYYY-MM-DD>)')
  }
  const s = await snapshot(ctx)
  const w = findWorkout(s, args.name)
  const next = nextOccurrenceOf(s, w.name, today(ctx))
  if (!next) throw new UsageError(`${w.name} has nothing coming up. See: calendar`)
  if (next.occ.date !== args.from) throw new UsageError(`Only ${w.name}'s next session can be moved, and that's on ${next.occ.date}.`)
  const date = args.to || scheduledAfter(s, w.name, next.occ.from)
  return apply(ctx, [nextOp(s, w.name, w.week, { date })], [args.to ? `Move ${w.name} from ${args.from} to ${args.to}.` : `Skip ${w.name} on ${args.from} (next: ${date ?? 'no date'}).`])
}

/** Undo a move or skip: the next session goes back to its scheduled date. */
export async function unmove(ctx: Ctx, args: { name?: string }) {
  if (!args.name) throw new UsageError('unmove <workout>')
  const s = await snapshot(ctx)
  const w = findWorkout(s, args.name)
  const pins = pinsOf(s, today(ctx)).filter((p) => norm(p.workout) === norm(w.name) && p.from !== p.date)
  if (pins.length === 0) throw new UsageError(`${w.name} isn't moved.`)
  const from = pins.map((p) => p.from).sort()[0]
  return apply(ctx, [nextOp(s, w.name, w.week, { date: from })], [`Put ${w.name} back on ${from}.`])
}

/**
 * Log a past session in its own date column (in date order): {"Back Squat": "W1 140x5, 165x5, 185x8",
 * "Leg Curl": "70x12,12,11"}. Exercises without a row get one. Doesn't change Maxes.
 */
export async function logSession(ctx: Ctx, args: { name?: string; date?: string; note?: string; cells: unknown }) {
  const usage = 'log-session <workout> --date YYYY-MM-DD [--note TEXT] --file cells.json   ({"Back Squat": "W1 140x5, 165x5, 185x8", ...})'
  if (!args.name || !isDate(args.date)) throw new UsageError(usage)
  if (args.date! > today(ctx)) throw new UsageError(`log-session: ${args.date} is in the future`)
  const c = args.cells
  if (!c || typeof c !== 'object' || Array.isArray(c) || Object.keys(c).length === 0) throw new UsageError(`log-session: cells must be a JSON object of exercise -> sets. ${usage}`)
  const s = await snapshot(ctx)
  const w = findWorkout(s, args.name)
  if (s.sessions.some((x) => x.workout === w.name && x.date === args.date)) throw new UsageError(`${w.name} is already logged on ${args.date}. See: history <lift>`)
  const errors: string[] = []
  const rows = s.rows.filter((r) => r.workout === w.name)
  const cells = Object.entries(c as Record<string, unknown>).map(([name, v]) => {
    const text = str(v as Cell)
    const p = parseLog(text)
    if (p.bad.length || p.sets.length === 0) errors.push(`${name}: "${text}" not understood (e.g. 225x5, 205x8x3, 70x12,12,11, BWx8)`)
    const own = rows.find((r) => norm(r.name) === norm(name))
    return { src: own?.key ?? null, name: own?.name ?? name, text }
  })
  if (errors.length) throw new UsageError(`log-session: not written:\n  ${errors.join('\n  ')}`)
  return apply(ctx, [{ type: 'log', workout: w.name, date: args.date!, cells, notes: args.note }])
}

/** Convert an old-format sheet (Workouts/Exercises/Log tabs) to one tab per workout, like the app does. */
export async function migrate(ctx: Ctx) {
  const book = await readBook(ctx.spreadsheetId, 'FORMULA')
  if (!needsMigration(book)) return ctx.out('Nothing to convert.')
  const m = planMigration(book, today(ctx))
  return send(ctx, book, m.draft.steps, [m.summary])
}

export function backups(ctx: Ctx) {
  if (!existsSync(ctx.backupDir)) return ctx.out('No backups yet.')
  const files = readdirSync(ctx.backupDir).filter((f) => f.endsWith('.json')).sort().slice(-20)
  for (const f of files) ctx.out(join(ctx.backupDir, f))
}

/** Put tabs back the way a backup has them (all of its tabs, or one). */
export async function restore(ctx: Ctx, args: { file?: string; tab?: string }) {
  if (!args.file) throw new UsageError('restore <backup-file> [--tab NAME]')
  const b = JSON.parse(readFileSync(args.file, 'utf8')) as { spreadsheetId: string; tabs: Book['tabs'] }
  if (b.spreadsheetId !== ctx.spreadsheetId) throw new UsageError('Backup is from a different spreadsheet.')
  const tabs = b.tabs.filter((t) => !args.tab || norm(t.title) === norm(args.tab))
  if (tabs.length === 0) throw new UsageError(`Backup has no tab "${args.tab}". It has: ${b.tabs.map((t) => t.title).join(', ')}`)
  const current = await readBook(ctx.spreadsheetId, 'FORMULA')
  for (const t of tabs) {
    const cur = findTab(current, t.title)
    ctx.out(`Restore ${t.title} (${t.values.length} rows)${cur ? '' : ' — the tab no longer exists; re-create it first (e.g. put-workout), then restore'}.`)
    if (!cur || ctx.dryRun) continue
    await restoreTab(ctx.spreadsheetId, t.title, t.values, Math.max(cur.values.length, t.values.length), Math.max(...cur.values.map((r) => r.length), ...t.values.map((r) => r.length), 1))
  }
  if (ctx.dryRun) ctx.out('(dry run: nothing written)')
}

// ---------- exercise library ----------

export async function exercises(ctx: Ctx, args: { query?: string }) {
  if (!args.query) throw new UsageError('exercises <search words>')
  const db = await loadExercises()
  const hits = searchExercises(args.query, db, 25)
  if (hits.length === 0) ctx.out(`No library exercises match "${args.query}".`)
  for (const e of hits) ctx.out(`${e.name}  —  ${describeExercise(e)}`)
}

export async function similar(ctx: Ctx, args: { lift?: string }) {
  if (!args.lift) throw new UsageError('similar <lift>')
  const db = await loadExercises()
  const target = matchExercise(args.lift, db)
  if (!target) throw new UsageError(`Couldn't match "${args.lift}" to the exercise library. Try: exercises <words>`)
  ctx.out(`${args.lift} ≈ ${target.name} (${describeExercise(target)})`)
  for (const e of similarExercises(target, db, 20)) ctx.out(`  ${e.name}  —  ${describeExercise(e)}`)
}

/** From now on, do another exercise instead (in one workout or all). The old row keeps its history. */
export async function swap(ctx: Ctx, args: { from?: string; to?: string; workout?: string; max?: number }) {
  if (!args.from || !args.to) throw new UsageError('swap "<old>" "<new>" [--workout X] [--max N]')
  const s = await snapshot(ctx)
  const workout = args.workout ? findWorkout(s, args.workout).name : undefined
  const rows = s.rows.filter((r) => norm(r.name) === norm(args.from!) && r.planned && (!workout || r.workout === workout))
  if (rows.length === 0) throw new UsageError(`"${args.from}" isn't planned in ${workout ?? 'any workout'}.`)
  const needsMax = rows.some((r) => r.max != null || r.template || parseProgressionRef(r.progression).increment != null)
  const known = s.lifts.find((l) => norm(l.lift) === norm(args.to!))?.trainingMax
  if (needsMax && args.max === undefined && known == null) {
    const old = rows.find((r) => r.max != null)?.max
    throw new UsageError(`${args.from} works off a max, so ${args.to} needs one too. Re-run with --max <weight>${old != null ? ` (${args.from} is ${old})` : ''}.`)
  }
  return apply(ctx, [{ type: 'swap', from: args.from, to: args.to, ...(workout ? { workout } : {}), ...(args.max !== undefined ? { max: args.max } : needsMax && known != null ? { max: known } : {}) }])
}

export { PROGRESSIONS_TAB }
