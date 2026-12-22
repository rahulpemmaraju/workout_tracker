// CLI commands. Each one is a function of (ctx, args) so tests can run them against a fake API.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Cell, Progression, Snapshot, Workout } from '../src/lib/types'
import {
  formatDays, HEADERS, isoDate, LEGACY_PROGRAMS, parseDays, parseLifts, parsePlan, parseProgression, parseSnapshot,
  parseWorkouts, patchCalendarValues, patchLiftValues, patchSettingsValues, patchWorkoutValues, renameLiftInPlan,
  renameWorkoutIn, replaceWorkoutRows, str, TABS, type LiftPatch, type TabName, type WorkoutPatch,
} from '../src/lib/sheetSchema'
import { appendObjects as appendSheetObjects, ensureTabs, readTab, readTabs, replaceTab, sheetUrl } from '../src/lib/google/sheets'
import { findLift, getWorkout, waveLength } from '../src/lib/plan'
import { addDays, buildCalendar, nextPlanned, plannedOn, sundayOf, todayIso, waveLabel } from '../src/lib/calendar'
import { summarizeExercise, summarizeSets } from '../src/lib/format'
import { migrateLegacy } from '../src/lib/migrate'
import { diffWorkout, validateWorkoutRows } from './planEdit'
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

const ALL_TABS = Object.values(TABS) as TabName[]
const isTab = (t: string): t is TabName => (ALL_TABS as string[]).includes(t)
const norm = (s: string) => s.trim().toLowerCase()
const today = (ctx: Ctx) => ctx.today ?? todayIso()

async function snapshot(ctx: Ctx): Promise<Snapshot> {
  const tabs = await readTabs(ctx.spreadsheetId, [...ALL_TABS, LEGACY_PROGRAMS])
  if (migrateLegacy(tabs)) {
    throw new UsageError('This sheet still uses the old Programs format. Open the web app once to convert it, or run: migrate')
  }
  return parseSnapshot(tabs)
}

function findWorkout(s: Snapshot, name: string): Workout {
  const w = s.workouts.find((x) => norm(x.name) === norm(name))
  if (!w) throw new UsageError(`No workout "${name}". Workouts: ${s.workouts.map((x) => x.name).join(', ') || '(none)'}`)
  return w
}

function toObjects(values: Cell[][]): Record<string, Cell>[] {
  if (values.length === 0) return []
  const header = values[0].map((h) => str(h))
  return values
    .slice(1)
    .filter((r) => r.some((c) => str(c) !== ''))
    .map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])))
}

/** Back up the tab as it is now, then rewrite it (or just report, in dry-run mode). */
async function rewrite(ctx: Ctx, tab: TabName, before: Cell[][], after: Cell[][], summary: string[]) {
  for (const l of summary) ctx.out(l)
  if (ctx.dryRun) {
    ctx.out('(dry run: nothing written)')
    return
  }
  ensureDir(ctx.backupDir)
  const file = join(ctx.backupDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${tab}.json`)
  writeFileSync(file, JSON.stringify({ tab, spreadsheetId: ctx.spreadsheetId, values: before }, null, 1))
  await replaceTab(ctx.spreadsheetId, tab, after)
  ctx.out(`Saved ${tab}. Backup: ${file}`)
}

async function appendObjects(ctx: Ctx, tab: TabName, objects: Record<string, Cell>[]) {
  if (ctx.dryRun) return
  await appendSheetObjects(ctx.spreadsheetId, tab, objects)
}

const describeSchedule = (w: Workout) =>
  w.days.length ? `${formatDays(w.days)}${w.every > 1 ? ` every ${w.every} weeks${w.start ? ` from ${w.start}` : ''}` : ''}` : 'no days'

// ---------- read ----------

export async function status(ctx: Ctx) {
  const s = await snapshot(ctx)
  const t = today(ctx)
  const cal = buildCalendar(s, t, t, addDays(t, 56))
  const nextDate = (name: string) =>
    [...cal.entries()].sort(([a], [b]) => a.localeCompare(b)).find(([, es]) => es.some((e) => e.kind === 'planned' && norm(e.occ.workout) === norm(name)))?.[0] ?? null
  ctx.out(
    JSON.stringify(
      {
        sheet: sheetUrl(ctx.spreadsheetId),
        settings: s.settings,
        workouts: s.workouts.map((w) => ({
          name: w.name,
          schedule: describeSchedule(w),
          active: w.active,
          wave: waveLength(s.plan, w.name) > 1 ? `week ${w.week} of ${waveLength(s.plan, w.name)}, cycle ${w.cycle}` : 'no wave',
          next: w.active ? nextDate(w.name) : null,
          exercises: [...new Set(s.plan.filter((r) => r.workout === w.name).map((r) => r.lift))],
        })),
        lifts: s.lifts,
        pins: s.pins,
        loggedSessions: s.sessions.length,
        lastSession: s.sessions.at(-1) ? { ...s.sessions.at(-1), sets: s.sessions.at(-1)!.sets.length } : null,
        warnings: s.warnings,
      },
      null,
      2,
    ),
  )
}

export async function dump(ctx: Ctx, args: { tab?: string; workout?: string; lift?: string; last?: number }) {
  const tab = args.tab ?? ''
  if (!isTab(tab)) throw new UsageError(`dump <tab>: tab must be one of ${ALL_TABS.join(', ')}`)
  let rows = toObjects(await readTab(ctx.spreadsheetId, tab))
  if (args.workout) rows = rows.filter((r) => norm(str(r.workout)) === norm(args.workout!))
  if (args.lift) rows = rows.filter((r) => norm(str(r.lift)) === norm(args.lift!))
  if (args.last) rows = rows.slice(-args.last)
  ctx.out('[\n' + rows.map((r) => '  ' + JSON.stringify(r)).join(',\n') + '\n]')
}

/** A workout with computed weights (default: today's, else the next one; at its current week). */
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
    const basis = base ? ` [${base.progression === 'reps' ? 'top set' : 'TM'} ${base.trainingMax ?? '?'}]` : ''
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

function scheduleArgs(args: { days?: string; every?: number; start?: string; active?: string }): Omit<WorkoutPatch, 'name'> {
  const p: Omit<WorkoutPatch, 'name'> = {}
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

/** Create or replace a workout's exercises (and optionally its schedule). */
export async function putWorkout(ctx: Ctx, args: { name?: string; rows: unknown; days?: string; every?: number; start?: string }) {
  if (!args.name) throw new UsageError('put-workout <name> --file rows.json [--days mon,thu] [--every N]')
  const [planValues, liftValues, workoutValues] = await Promise.all([
    readTab(ctx.spreadsheetId, 'Exercises'),
    readTab(ctx.spreadsheetId, 'Lifts'),
    readTab(ctx.spreadsheetId, 'Workouts'),
  ])
  const existing = parseWorkouts(workoutValues, []).find((w) => norm(w.name) === norm(args.name!))
  const name = existing?.name ?? args.name
  const lifts = parseLifts(liftValues, [])
  const extra = (planValues[0] ?? []).map((h) => str(h)).filter((h) => h && !HEADERS.Exercises.includes(h.toLowerCase()))
  const v = validateWorkoutRows(name, args.rows, lifts, extra)
  if (v.errors.length) throw new UsageError(`Not written, fix these first:\n- ${v.errors.join('\n- ')}`)
  const sched = scheduleArgs(args)
  const before = parsePlan(planValues, [])
  const after = replaceWorkoutRows(planValues, name, args.rows as Record<string, Cell>[])
  const afterRows = parsePlan(after, [])
  const diff = diffWorkout(before, afterRows, name)
  const length = waveLength(afterRows, name)
  const summary = [
    `${existing ? 'Update' : 'New workout'} "${name}": ${v.rows.length} rows${length > 1 ? `, a ${length}-week wave` : ''}.`,
    ...(diff.length ? diff : ['(exercises unchanged)']),
    ...v.warnings.map((w) => `⚠ ${w}`),
  ]
  if (diff.length) await rewrite(ctx, 'Exercises', planValues, after, summary)
  else summary.forEach((l) => ctx.out(l))
  if (!existing || Object.keys(sched).length) {
    const patch: WorkoutPatch = { name, ...sched }
    if (!existing && patch.days === undefined) ctx.out(`⚠ ${name} has no days yet, so it won't be scheduled. Add: schedule "${name}" --days mon`)
    if (existing && existing.week > length) patch.week = 1
    await rewrite(ctx, 'Workouts', workoutValues, patchWorkoutValues(workoutValues, [patch]), [
      existing ? `Schedule ${name}: ${describeSchedule({ ...existing, ...patch } as Workout)}` : `Add ${name} to Workouts.`,
    ])
  }
}

export async function deleteWorkout(ctx: Ctx, args: { name?: string }) {
  if (!args.name) throw new UsageError('delete-workout <name>')
  const [workoutValues, planValues] = await Promise.all([readTab(ctx.spreadsheetId, 'Workouts'), readTab(ctx.spreadsheetId, 'Exercises')])
  const w = parseWorkouts(workoutValues, []).find((x) => norm(x.name) === norm(args.name!))
  const rows = parsePlan(planValues, []).filter((r) => norm(r.workout) === norm(args.name!))
  if (!w && rows.length === 0) throw new UsageError(`No workout named "${args.name}".`)
  const name = w?.name ?? args.name
  await rewrite(ctx, 'Exercises', planValues, replaceWorkoutRows(planValues, name, []), [`Delete ${name}'s exercises (${rows.length} rows).`])
  if (w) await rewrite(ctx, 'Workouts', workoutValues, patchWorkoutValues(workoutValues, [{ name, remove: true }]), [`Remove ${name} from Workouts.`])
}

/** Change a workout's schedule, on/off, place in its wave, or name. */
export async function schedule(
  ctx: Ctx,
  args: { name?: string; days?: string; every?: number; start?: string; active?: string; week?: number; cycle?: number; rename?: string },
) {
  if (!args.name) throw new UsageError('schedule <workout> [--days mon,thu] [--every N] [--start YYYY-MM-DD] [--active true|false] [--week N] [--cycle N] [--rename NEW]')
  const s = await snapshot(ctx)
  const w = findWorkout(s, args.name)
  const patch: WorkoutPatch = { name: w.name, ...scheduleArgs(args) }
  const length = waveLength(s.plan, w.name)
  if (args.week !== undefined) {
    if (!Number.isInteger(args.week) || args.week < 1 || args.week > length) throw new UsageError(`--week must be 1..${length}`)
    patch.week = args.week
  }
  if (args.cycle !== undefined) patch.cycle = args.cycle
  if (patch.every && patch.every > 1 && !w.start && patch.start === undefined) patch.start = sundayOf(today(ctx))
  if (args.rename) {
    if (s.workouts.some((x) => x !== w && norm(x.name) === norm(args.rename!))) throw new UsageError(`There's already a workout "${args.rename}".`)
    patch.rename = args.rename
  }
  if (Object.keys(patch).length === 1) throw new UsageError('schedule: nothing to change')
  const values = await readTab(ctx.spreadsheetId, 'Workouts')
  const next = { ...w, ...patch, name: patch.rename ?? w.name } as Workout
  await rewrite(ctx, 'Workouts', values, patchWorkoutValues(values, [patch]), [
    `${w.name}${patch.rename ? ` → ${patch.rename}` : ''}: ${describeSchedule(next)}${next.active ? '' : ' (off)'}` +
      (length > 1 ? `, next week ${next.week} of ${length}, cycle ${next.cycle}` : ''),
  ])
  if (patch.rename) {
    for (const tab of ['Exercises', 'Calendar'] as const) {
      const v = await readTab(ctx.spreadsheetId, tab)
      const r = renameWorkoutIn(v, w.name, patch.rename)
      if (JSON.stringify(r) !== JSON.stringify(v)) await rewrite(ctx, tab, v, r, [`Rename ${w.name} in ${tab}.`])
    }
  }
}

export async function setLift(
  ctx: Ctx,
  args: { lift?: string; tm?: number; inc?: number; progression?: string; reason?: string },
) {
  if (!args.lift) throw new UsageError('set-lift <lift> [--tm N] [--inc N] [--progression cycle|reps] [--reason TEXT]')
  if (args.tm === undefined && args.inc === undefined && args.progression === undefined) {
    throw new UsageError('set-lift: give at least one of --tm, --inc, --progression')
  }
  const values = await readTab(ctx.spreadsheetId, 'Lifts')
  const lifts = parseLifts(values, [])
  const cur = findLift(lifts, args.lift)
  const warnings: string[] = []
  let progression: Progression | undefined
  if (args.progression !== undefined) {
    progression = parseProgression(args.progression, 'progression', warnings)
    if (warnings.length) throw new UsageError(warnings[0])
  }
  const patch: LiftPatch = { lift: cur?.lift ?? args.lift, trainingMax: args.tm, increment: args.inc, progression }
  const after = patchLiftValues(values, [patch])
  const changes = [
    args.tm !== undefined && `weight ${cur?.trainingMax ?? '—'} → ${args.tm}`,
    args.inc !== undefined && `increment ${cur?.increment ?? '—'} → ${args.inc}`,
    progression !== undefined && `progression ${cur?.progression ?? '—'} → ${progression}`,
  ].filter(Boolean)
  await rewrite(ctx, 'Lifts', values, after, [`${cur ? 'Update' : 'Add'} ${patch.lift}: ${changes.join(', ')}`])
  if (args.tm !== undefined && args.tm !== cur?.trainingMax) {
    await appendObjects(ctx, 'TMHistory', [
      { date: today(ctx), lift: patch.lift, old_tm: cur?.trainingMax ?? '', new_tm: args.tm, reason: args.reason ?? 'cli' },
    ])
  }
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
    if (['schedule', 'active_program', 'week', 'day', 'cycle'].includes(key)) {
      throw new UsageError(`"${key}" is per workout now: schedule "<workout>" --days mon,thu / --week N`)
    }
    if (!SETTING_KEYS.includes(key)) throw new UsageError(`Unknown setting "${key}". Keys: ${SETTING_KEYS.join(', ')}`)
    if (NUMERIC.has(key)) {
      const n = Number(value)
      if (!Number.isFinite(n)) throw new UsageError(`${key} must be a number`)
      value = n
    }
    if (key === 'unit' && value !== 'lb' && value !== 'kg') throw new UsageError('unit must be lb or kg')
    patch[key] = value
  }
  const values = await readTab(ctx.spreadsheetId, 'Settings')
  const old = new Map(values.slice(1).map((r) => [str(r[0]).toLowerCase(), r[1]]))
  await rewrite(
    ctx,
    'Settings',
    values,
    patchSettingsValues(values, patch),
    Object.entries(patch).map(([k, v]) => `${k}: ${str(old.get(k)) || '—'} → ${v}`),
  )
}

const isDate = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d)

/** Move one scheduled occurrence (by the date it's scheduled on) to another date; '' skips it. */
export async function move(ctx: Ctx, args: { name?: string; from?: string; to?: string; note?: string }) {
  if (!args.name || !isDate(args.from) || (args.to !== '' && !isDate(args.to))) {
    throw new UsageError('move <workout> <scheduled YYYY-MM-DD> <new YYYY-MM-DD>   (or: skip <workout> <YYYY-MM-DD>)')
  }
  const s = await snapshot(ctx)
  const w = findWorkout(s, args.name)
  const occ = buildCalendar(s, today(ctx), args.from!, args.from!).get(args.from!)?.find(
    (e) => (e.kind === 'planned' || e.kind === 'missed') && norm(e.occ.workout) === norm(w.name),
  )
  const from = occ && 'occ' in occ ? occ.occ.from : args.from!
  if (!occ && !s.pins.some((p) => norm(p.workout) === norm(w.name) && p.from === args.from)) {
    throw new UsageError(`${w.name} isn't scheduled on ${args.from}. See: calendar`)
  }
  if (!ctx.dryRun) await ensureTabs(ctx.spreadsheetId)
  const values = await readTab(ctx.spreadsheetId, 'Calendar')
  await rewrite(ctx, 'Calendar', values, patchCalendarValues(values, { pin: { workout: w.name, from, date: args.to ?? '', note: args.note ?? '' } }), [
    args.to ? `Move ${w.name} from ${from} to ${args.to}.` : `Skip ${w.name} on ${from}.`,
  ])
}

export async function unmove(ctx: Ctx, args: { name?: string; from?: string }) {
  if (!args.name || !isDate(args.from)) throw new UsageError('unmove <workout> <the date it was scheduled, YYYY-MM-DD>')
  const values = await readTab(ctx.spreadsheetId, 'Calendar')
  await rewrite(ctx, 'Calendar', values, patchCalendarValues(values, { unpin: { workout: args.name, from: args.from! } }), [
    `Put ${args.name} back on ${args.from}.`,
  ])
}

const LOG_SET_KEYS = new Set(['lift', 'weight', 'reps', 'target_weight', 'target_reps', 'amrap', 'notes'])

/**
 * Append a past session to the Log, in the same row format the app writes when a workout is finished.
 * Sets: [{lift, weight, reps, target_weight?, target_reps?, amrap?, notes?}], in the order done.
 * Leave target_weight out for hand-entered sets (accessories, back-offs) so they pre-fill next time.
 * Doesn't move the workout's wave position or change any weights.
 */
export async function logSession(
  ctx: Ctx,
  args: { name?: string; date?: string; cycle?: number; week?: number; note?: string; sets: unknown },
) {
  const usage = 'log-session <workout> --date YYYY-MM-DD [--week N] [--cycle N] [--note TEXT] --file sets.json'
  if (!args.name || !isDate(args.date)) throw new UsageError(usage)
  if (args.date! > today(ctx)) throw new UsageError(`log-session: ${args.date} is in the future`)
  if (!Array.isArray(args.sets) || args.sets.length === 0) throw new UsageError(`log-session: sets must be a non-empty JSON array. ${usage}`)
  const s = await snapshot(ctx)
  const w = findWorkout(s, args.name)
  if (s.sessions.some((x) => norm(x.workout) === norm(w.name) && x.date === args.date)) {
    throw new UsageError(`${w.name} is already logged on ${args.date}. See: history <lift>`)
  }
  const wave = waveLength(s.plan, w.name)
  const week = args.week ?? (wave > 1 ? undefined : w.week)
  if (week === undefined) throw new UsageError(`${w.name} has a ${wave}-week wave: pass --week (1..${wave})`)
  if (wave > 1 && (!Number.isInteger(week) || week < 1 || week > wave)) throw new UsageError(`--week must be 1..${wave}`)
  const cycle = args.cycle ?? w.cycle

  const errors: string[] = []
  const setNo = new Map<string, number>()
  const timestamp = new Date().toISOString()
  const id = crypto.randomUUID()
  const rows = (args.sets as Record<string, unknown>[]).map((r, i) => {
    const at = `set ${i + 1}`
    if (typeof r !== 'object' || r == null || Array.isArray(r)) {
      errors.push(`${at}: not an object`)
      return {}
    }
    for (const k of Object.keys(r)) if (!LOG_SET_KEYS.has(k)) errors.push(`${at}: unknown key "${k}"`)
    const lift = str(r.lift as Cell)
    const numOrBlank = (k: string) => {
      const v = r[k]
      if (v == null || v === '') return ''
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) errors.push(`${at}: ${k} must be a number`)
      return v as number
    }
    const weight = numOrBlank('weight')
    const reps = numOrBlank('reps')
    if (!lift) errors.push(`${at}: lift is required`)
    if (reps === '') errors.push(`${at}: reps is required`)
    const n = (setNo.get(norm(lift)) ?? 0) + 1
    setNo.set(norm(lift), n)
    const amrap = r.amrap === true || /\+$/.test(str(r.target_reps as Cell))
    const notes = [i === 0 ? args.note ?? '' : '', str(r.notes as Cell)].filter(Boolean).join(' · ')
    return {
      timestamp,
      date: args.date!,
      session_id: id,
      workout: w.name,
      cycle,
      week,
      lift: findLift(s.lifts, lift)?.lift ?? lift,
      set_no: n,
      target_weight: numOrBlank('target_weight'),
      target_reps: str(r.target_reps as Cell) || (reps === '' ? '' : String(reps)),
      actual_weight: weight,
      actual_reps: reps,
      amrap: amrap ? 'TRUE' : '',
      notes,
    } satisfies Record<string, Cell>
  })
  if (errors.length) throw new UsageError(`log-session: invalid sets:\n  ${errors.join('\n  ')}`)

  const byLift = new Map<string, { weight: number | null; reps: number | null }[]>()
  for (const r of rows as { lift: string; actual_weight: number | ''; actual_reps: number | '' }[]) {
    if (!byLift.has(r.lift)) byLift.set(r.lift, [])
    byLift.get(r.lift)!.push({ weight: r.actual_weight === '' ? null : r.actual_weight, reps: r.actual_reps === '' ? null : r.actual_reps })
  }
  ctx.out(`Log ${w.name} on ${args.date}${wave > 1 ? ` (week ${week}/${wave} · cycle ${cycle})` : ''}: ${rows.length} sets.`)
  for (const [lift, sets] of byLift) ctx.out(`  ${lift}: ${summarizeSets(sets)}`)
  if (ctx.dryRun) {
    ctx.out('(dry run: nothing written)')
    return
  }
  await ensureTabs(ctx.spreadsheetId)
  await appendObjects(ctx, 'Log', rows)
  ctx.out('Appended to Log.')
}

/** Convert an old-format sheet (Programs tab) into Workouts + Exercises, like the app does. */
export async function migrate(ctx: Ctx) {
  const tabs = await readTabs(ctx.spreadsheetId, [...ALL_TABS, LEGACY_PROGRAMS])
  const m = migrateLegacy(tabs)
  if (!m) return ctx.out('Nothing to convert.')
  if (!ctx.dryRun) await ensureTabs(ctx.spreadsheetId)
  await rewrite(ctx, 'Workouts', tabs.Workouts ?? [], m.Workouts, [m.summary])
  await rewrite(ctx, 'Exercises', tabs.Exercises ?? [], m.Exercises, [])
}

export function backups(ctx: Ctx) {
  if (!existsSync(ctx.backupDir)) return ctx.out('No backups yet.')
  const files = readdirSync(ctx.backupDir).filter((f) => f.endsWith('.json')).sort().slice(-20)
  for (const f of files) ctx.out(join(ctx.backupDir, f))
}

export async function restore(ctx: Ctx, args: { file?: string }) {
  if (!args.file) throw new UsageError('restore <backup-file>')
  const b = JSON.parse(readFileSync(args.file, 'utf8')) as { tab: string; spreadsheetId: string; values: Cell[][] }
  if (!isTab(b.tab)) throw new UsageError(`Backup has unknown tab "${b.tab}"`)
  if (b.spreadsheetId !== ctx.spreadsheetId) throw new UsageError('Backup is from a different spreadsheet.')
  const current = await readTab(ctx.spreadsheetId, b.tab)
  await rewrite(ctx, b.tab, current, b.values, [`Restore ${b.tab} from ${args.file} (${b.values.length - 1} rows).`])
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

/** Permanently swap an exercise, in one workout or all of them. */
export async function swap(ctx: Ctx, args: { from?: string; to?: string; workout?: string; tm?: number }) {
  if (!args.from || !args.to) throw new UsageError('swap "<old lift>" "<new lift>" [--workout X] [--tm N]')
  const [planValues, liftValues, workoutValues] = await Promise.all([
    readTab(ctx.spreadsheetId, 'Exercises'),
    readTab(ctx.spreadsheetId, 'Lifts'),
    readTab(ctx.spreadsheetId, 'Workouts'),
  ])
  let workout: string | undefined
  if (args.workout) {
    workout = parseWorkouts(workoutValues, []).find((w) => norm(w.name) === norm(args.workout!))?.name
    if (!workout) throw new UsageError(`No workout "${args.workout}".`)
  }
  const r = renameLiftInPlan(planValues, { from: args.from, to: args.to, workout })
  if (r.count === 0) throw new UsageError(`"${args.from}" doesn't appear in ${workout ?? 'any workout'}.`)
  const before = parsePlan(planValues, [])
  const after = parsePlan(r.values, [])
  const lifts = parseLifts(liftValues, [])
  const usesPct = after.some((x) => norm(x.lift) === norm(args.to!) && x.pct != null)
  const target = findLift(lifts, args.to)
  if (usesPct && target?.trainingMax == null && args.tm === undefined) {
    const old = findLift(lifts, args.from)
    throw new UsageError(
      `${args.to} is used with percentages but has no ${old?.progression === 'reps' ? 'top-set weight' : 'training max'}. ` +
        `Re-run with --tm <weight>${old?.trainingMax != null ? ` (${args.from} is ${old.trainingMax})` : ''}.`,
    )
  }
  const touched = [...new Set(after.filter((x) => norm(x.lift) === norm(args.to!)).map((x) => x.workout))]
  await rewrite(ctx, 'Exercises', planValues, r.values, [
    `Swap ${args.from} → ${args.to} in ${workout ?? 'every workout'}: ${r.count} rows.`,
    ...touched.flatMap((w) => diffWorkout(before, after, w).map((l) => `${w} ${l}`)),
  ])
  if (args.tm !== undefined) {
    const old = findLift(lifts, args.from)
    await setLift(ctx, {
      lift: args.to,
      tm: args.tm,
      inc: target ? undefined : (old?.increment ?? 5),
      progression: target ? undefined : (old?.progression ?? 'cycle'),
      reason: `swapped in for ${args.from}`,
    })
  }
}

