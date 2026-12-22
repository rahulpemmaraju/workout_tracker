import type {
  Cell, LastWeights, Lift, LoggedSession, Pin, PlanRow, Progression, Settings, Snapshot, Unit, Workout,
} from './types'

export const TABS = {
  settings: 'Settings',
  lifts: 'Lifts',
  workouts: 'Workouts',
  exercises: 'Exercises',
  log: 'Log',
  tmHistory: 'TMHistory',
  calendar: 'Calendar',
} as const

export type TabName = (typeof TABS)[keyof typeof TABS]

/** Sheets made before named workouts keep their program in this tab (read once to convert). */
export const LEGACY_PROGRAMS = 'Programs'

export const HEADERS: Record<TabName, string[]> = {
  Settings: ['key', 'value'],
  Lifts: ['lift', 'progression', 'training_max', 'increment', 'notes'],
  Workouts: ['workout', 'days', 'every', 'start', 'active', 'cycle', 'week', 'notes'],
  Exercises: ['workout', 'week', 'order', 'lift', 'sets', 'reps', 'pct', 'amrap', 'weight', 'base_lift', 'notes'],
  Log: [
    'timestamp', 'date', 'session_id', 'workout', 'cycle', 'week', 'lift', 'set_no',
    'target_weight', 'target_reps', 'actual_weight', 'actual_reps', 'amrap', 'notes',
  ],
  TMHistory: ['date', 'lift', 'old_tm', 'new_tm', 'reason'],
  Calendar: ['workout', 'from', 'date', 'note'],
}

export const UNIT_DEFAULTS: Record<Unit, Pick<Settings, 'roundTo' | 'barWeight' | 'plates'>> = {
  lb: { roundTo: 5, barWeight: 45, plates: [45, 35, 25, 10, 5, 2.5] },
  kg: { roundTo: 2.5, barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25] },
}

export const DEFAULT_SETTINGS: Settings = { unit: 'lb', ...UNIT_DEFAULTS.lb }

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

/** "mon,thu" / "Mon Thu" / "monday" -> [1, 4]. Null if nothing recognizable. */
export function parseDays(c: Cell): number[] | null {
  const parts = str(c).toLowerCase().split(/[,;\s/]+/).filter(Boolean)
  if (parts.length === 0) return null
  const days = parts.map((p) => WEEKDAYS.indexOf(p.slice(0, 3))).filter((d) => d >= 0)
  if (days.length === 0) return null
  return [...new Set(days)].sort()
}

export const formatDays = (days: number[]) => days.map((d) => WEEKDAYS[d]).join(',')

/** Normalize a date cell: "2026-12-21" strings, or Sheets serial numbers if someone typed a date. */
export function isoDate(c: Cell): string {
  if (typeof c === 'number' && c > 20000 && c < 80000) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(c) * 86400000)
    return d.toISOString().slice(0, 10)
  }
  const s = str(c)
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`
  const t = Date.parse(s)
  if (!s || Number.isNaN(t)) return ''
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// ---------- cell helpers ----------

export function str(c: Cell): string {
  if (c == null) return ''
  return String(c).trim()
}

export function num(c: Cell): number | null {
  if (c == null || c === '') return null
  if (typeof c === 'number') return Number.isFinite(c) ? c : null
  if (typeof c === 'boolean') return null
  const n = Number(String(c).replace(/[,\s]/g, ''))
  return Number.isFinite(n) ? n : null
}

export function bool(c: Cell): boolean {
  if (typeof c === 'boolean') return c
  if (typeof c === 'number') return c !== 0
  return ['true', 'yes', 'y', 'x', '1', '+', 'amrap'].includes(str(c).toLowerCase())
}

/**
 * Percent of TM. Accepts 65, "65", "65%", or 0.65 (a %-formatted cell read unformatted).
 * Values <= 2 are treated as fractions, since nobody programs 1.5% of a TM.
 */
export function pct(c: Cell): number | null {
  if (c == null || c === '') return null
  const s = String(c).trim()
  const hadPercent = s.endsWith('%')
  const n = num(hadPercent ? s.slice(0, -1) : c)
  if (n == null) return null
  if (!hadPercent && n <= 2) return +(n * 100).toFixed(4)
  return n
}

/** Map a header row to column indices by (case-insensitive) name, so columns can be reordered. */
export function headerIndex(header: Cell[]): Map<string, number> {
  const m = new Map<string, number>()
  header.forEach((h, i) => {
    const k = str(h).toLowerCase().replace(/\s+/g, '_')
    if (k && !m.has(k)) m.set(k, i)
  })
  return m
}

function rowReader(header: Cell[]) {
  const idx = headerIndex(header)
  return (row: Cell[], key: string): Cell => {
    const i = idx.get(key)
    return i == null ? undefined : row[i]
  }
}

const isBlankRow = (row: Cell[]) => row.every((c) => str(c) === '')
const norm = (s: string) => s.trim().toLowerCase()

// ---------- parsers ----------

export function parseSettings(values: Cell[][], warnings: string[]): Settings {
  const kv = new Map<string, Cell>()
  for (const row of values.slice(1)) {
    const k = str(row[0]).toLowerCase()
    if (k) kv.set(k, row[1])
  }
  const unitRaw = str(kv.get('unit')).toLowerCase()
  const unit: Unit = unitRaw === 'kg' ? 'kg' : 'lb'
  if (unitRaw && unitRaw !== 'kg' && unitRaw !== 'lb') warnings.push(`Settings: unknown unit "${unitRaw}", using lb.`)
  const d = UNIT_DEFAULTS[unit]
  const plates = str(kv.get('plates'))
    .split(/[,;\s]+/)
    .map((p) => num(p))
    .filter((p): p is number => p != null && p > 0)
  return {
    unit,
    roundTo: num(kv.get('round_to')) ?? d.roundTo,
    barWeight: num(kv.get('bar_weight')) ?? d.barWeight,
    plates: plates.length ? plates : d.plates,
  }
}

/** Older sheets call the increment column `cycle_increment`. */
const INCREMENT_KEYS = ['increment', 'cycle_increment']

export function parseProgression(c: Cell, where: string, warnings: string[]): Progression {
  const v = str(c).toLowerCase()
  if (['reps', 'rep', 'linear', 'double', 'topset', 'top_set', 'top set'].includes(v)) return 'reps'
  if (!['', 'cycle', 'tm', '531', '5/3/1', 'percent', '%'].includes(v)) {
    warnings.push(`${where}: unknown progression "${str(c)}" (use "cycle" or "reps"), using cycle.`)
  }
  return 'cycle'
}

export function parseLifts(values: Cell[][], warnings: string[]): Lift[] {
  if (values.length === 0) return []
  const get = rowReader(values[0])
  const idx = headerIndex(values[0])
  const incKey = INCREMENT_KEYS.find((k) => idx.has(k)) ?? 'increment'
  const out: Lift[] = []
  values.slice(1).forEach((row, i) => {
    if (isBlankRow(row)) return
    const lift = str(get(row, 'lift'))
    if (!lift) {
      warnings.push(`Lifts row ${i + 2}: missing lift name, skipped.`)
      return
    }
    const tmRaw = get(row, 'training_max')
    const trainingMax = num(tmRaw)
    if (str(tmRaw) && trainingMax == null) warnings.push(`Lifts row ${i + 2}: training_max "${str(tmRaw)}" isn't a number.`)
    out.push({
      lift,
      progression: parseProgression(get(row, 'progression'), `Lifts row ${i + 2}`, warnings),
      trainingMax,
      increment: num(get(row, incKey)) ?? 0,
      notes: str(get(row, 'notes')),
    })
  })
  return out
}

export function parseWorkouts(values: Cell[][], warnings: string[]): Workout[] {
  if (values.length === 0) return []
  const get = rowReader(values[0])
  const out: Workout[] = []
  values.slice(1).forEach((row, i) => {
    if (isBlankRow(row)) return
    const where = `Workouts row ${i + 2}`
    const name = str(get(row, 'workout'))
    if (!name) {
      warnings.push(`${where}: missing workout name, skipped.`)
      return
    }
    if (out.some((w) => norm(w.name) === norm(name))) {
      warnings.push(`${where}: "${name}" is listed twice, using the first.`)
      return
    }
    const daysRaw = get(row, 'days')
    const days = parseDays(daysRaw) ?? []
    if (str(daysRaw) && days.length === 0) warnings.push(`${where}: days "${str(daysRaw)}" not understood (use e.g. mon,thu).`)
    const every = Math.max(1, Math.floor(num(get(row, 'every')) ?? 1))
    const activeRaw = get(row, 'active')
    out.push({
      name,
      days,
      every,
      start: isoDate(get(row, 'start')),
      active: str(activeRaw) === '' ? true : bool(activeRaw),
      cycle: Math.max(1, Math.floor(num(get(row, 'cycle')) ?? 1)),
      week: Math.max(1, Math.floor(num(get(row, 'week')) ?? 1)),
      notes: str(get(row, 'notes')),
    })
  })
  return out
}

export function parsePlan(values: Cell[][], warnings: string[]): PlanRow[] {
  if (values.length === 0) return []
  const get = rowReader(values[0])
  const out: PlanRow[] = []
  values.slice(1).forEach((row, i) => {
    if (isBlankRow(row)) return
    const where = `Exercises row ${i + 2}`
    const workout = str(get(row, 'workout'))
    const lift = str(get(row, 'lift'))
    if (!workout || !lift) {
      warnings.push(`${where}: needs workout and lift, skipped.`)
      return
    }
    const weekRaw = get(row, 'week')
    const week = num(weekRaw)
    if (str(weekRaw) && (week == null || week < 1)) warnings.push(`${where}: week "${str(weekRaw)}" isn't a week number (leave blank for every week).`)
    const pctRaw = get(row, 'pct')
    const p = pct(pctRaw)
    if (str(pctRaw) && p == null) warnings.push(`${where}: pct "${str(pctRaw)}" isn't a number.`)
    const weightRaw = get(row, 'weight')
    const weight = num(weightRaw)
    if (str(weightRaw) && weight == null) warnings.push(`${where}: weight "${str(weightRaw)}" isn't a number.`)

    // "5+" in reps is shorthand for an AMRAP set.
    let reps = str(get(row, 'reps'))
    let amrap = bool(get(row, 'amrap'))
    if (reps.endsWith('+')) {
      amrap = true
      reps = reps.slice(0, -1).trim()
    }
    out.push({
      workout,
      week: week != null && week >= 1 ? Math.floor(week) : null,
      order: num(get(row, 'order')) ?? 0,
      lift,
      sets: Math.max(1, Math.floor(num(get(row, 'sets')) ?? 1)),
      reps,
      pct: p,
      amrap,
      weight,
      baseLift: str(get(row, 'base_lift')),
      notes: str(get(row, 'notes')),
    })
  })
  return out
}

/**
 * For each lift, the actual weights from its most recent logged session, by set order, counting only
 * sets with no programmed weight (back-offs typed in by hand, accessories). Used to pre-fill inputs.
 */
export function parseLastWeights(values: Cell[][]): LastWeights {
  if (values.length < 2) return {}
  const get = rowReader(values[0])
  const latest = new Map<string, { session: string; weights: { setNo: number; w: number }[] }>()
  for (const row of values.slice(1)) {
    const lift = str(get(row, 'lift')).toLowerCase()
    const w = num(get(row, 'actual_weight'))
    if (!lift || w == null || str(get(row, 'target_weight')) !== '') continue
    const session = str(get(row, 'session_id')) || str(get(row, 'timestamp'))
    const cur = latest.get(lift)
    // The Log is append-only, so a later row from a different session is newer.
    if (!cur || cur.session !== session) latest.set(lift, { session, weights: [] })
    latest.get(lift)!.weights.push({ setNo: num(get(row, 'set_no')) ?? 0, w })
  }
  const out: LastWeights = {}
  for (const [lift, { weights }] of latest) out[lift] = weights.sort((a, b) => a.setNo - b.setNo).map((x) => x.w)
  return out
}

/** Group Log rows into sessions (by session_id), in the order they were logged. */
export function parseSessions(values: Cell[][]): LoggedSession[] {
  if (values.length < 2) return []
  const get = rowReader(values[0])
  const byId = new Map<string, LoggedSession>()
  for (const row of values.slice(1)) {
    if (isBlankRow(row)) continue
    const id = str(get(row, 'session_id')) || str(get(row, 'timestamp')) || isoDate(get(row, 'date'))
    let s = byId.get(id)
    if (!s) {
      // Rows logged before named workouts have program + day instead.
      const legacy = str(get(row, 'program'))
      s = {
        id,
        date: isoDate(get(row, 'date')) || isoDate(get(row, 'timestamp')),
        workout: str(get(row, 'workout')) || (legacy ? `${legacy} day ${str(get(row, 'day'))}` : ''),
        cycle: num(get(row, 'cycle')) ?? 1,
        week: num(get(row, 'week')) ?? 1,
        notes: '',
        sets: [],
      }
      byId.set(id, s)
    }
    const note = str(get(row, 'notes'))
    if (note) s.notes = s.notes ? `${s.notes} · ${note}` : note
    s.sets.push({
      lift: str(get(row, 'lift')),
      setNo: num(get(row, 'set_no')) ?? s.sets.length + 1,
      targetWeight: num(get(row, 'target_weight')),
      targetReps: str(get(row, 'target_reps')),
      weight: num(get(row, 'actual_weight')),
      reps: num(get(row, 'actual_reps')),
      amrap: bool(get(row, 'amrap')),
    })
  }
  return [...byId.values()]
}

export function parsePins(values: Cell[][], warnings: string[]): Pin[] {
  if (values.length < 2) return []
  const idx = headerIndex(values[0])
  if (!idx.has('workout') && idx.has('program')) return [] // moves from before named workouts no longer apply
  const get = rowReader(values[0])
  const out: Pin[] = []
  values.slice(1).forEach((row, i) => {
    if (isBlankRow(row)) return
    const workout = str(get(row, 'workout'))
    const from = isoDate(get(row, 'from'))
    if (!workout || !from) {
      warnings.push(`Calendar row ${i + 2}: needs workout and from (the date it was scheduled), skipped.`)
      return
    }
    out.push({ workout, from, date: isoDate(get(row, 'date')), note: str(get(row, 'note')) })
  })
  return out
}

export function parseSnapshot(tabs: Partial<Record<string, Cell[][]>>): Snapshot {
  const warnings: string[] = []
  const settings = parseSettings(tabs.Settings ?? [], warnings)
  const lifts = parseLifts(tabs.Lifts ?? [], warnings)
  const workouts = parseWorkouts(tabs.Workouts ?? [], warnings)
  const plan = parsePlan(tabs.Exercises ?? [], warnings)
  const known = new Set(workouts.map((w) => norm(w.name)))
  const orphans = [...new Set(plan.filter((r) => !known.has(norm(r.workout))).map((r) => r.workout))]
  for (const o of orphans) warnings.push(`Exercises: "${o}" has no row in Workouts, so it's never scheduled. Add it there.`)
  // Workouts tab names win over the spelling in Exercises.
  const canonical = new Map(workouts.map((w) => [norm(w.name), w.name]))
  for (const r of plan) r.workout = canonical.get(norm(r.workout)) ?? r.workout
  return {
    settings,
    lifts,
    workouts,
    plan,
    lastWeights: parseLastWeights(tabs.Log ?? []),
    sessions: parseSessions(tabs.Log ?? []),
    pins: parsePins(tabs.Calendar ?? [], warnings),
    warnings,
  }
}

// ---------- writers ----------

/** Order objects into a row following a header row (missing keys become blank). */
export function objectToRow(header: Cell[], obj: Record<string, Cell>): Cell[] {
  const idx = headerIndex(header)
  const row: Cell[] = new Array(header.length).fill('')
  for (const [k, v] of Object.entries(obj)) {
    const i = idx.get(k)
    if (i != null) row[i] = v ?? ''
  }
  return row
}

/** A copy of a tab's grid whose header has (at least) these columns. */
function withColumns(values: Cell[][], cols: string[]) {
  const out = values.length ? values.map((r) => r.slice()) : [cols.slice()]
  const header = out[0]
  const idx = headerIndex(header)
  for (const k of cols) {
    if (!idx.has(k)) {
      idx.set(k, header.length)
      header.push(k)
    }
  }
  return { out, header, col: (k: string) => idx.get(k)! }
}

/** Pad rows to the header's width, plus blank rows so a rewrite clears rows that were removed. */
function padded(rows: Cell[][], minRows: number): Cell[][] {
  const width = Math.max(...rows.map((r) => r.length), rows[0]?.length ?? 0)
  const out = rows.map((r) => {
    const row = r.map((c) => c ?? '')
    while (row.length < width) row.push('')
    return row
  })
  while (out.length < minRows) out.push(new Array(width).fill(''))
  return out
}

export function settingsToKv(s: Settings): Record<string, string | number> {
  return { unit: s.unit, round_to: s.roundTo, bar_weight: s.barWeight, plates: s.plates.join(',') }
}

/**
 * Apply a key/value patch to the Settings tab's values, keeping unknown keys and row order.
 * Returns the full A:B grid to write back (never shorter than the input).
 */
export function patchSettingsValues(values: Cell[][], patch: Record<string, string | number>): Cell[][] {
  const out = values.length ? values.map((r) => [r[0] ?? '', r[1] ?? '']) : [HEADERS.Settings.slice()]
  for (const [k, v] of Object.entries(patch)) {
    const row = out.findIndex((r, i) => i > 0 && str(r[0]).toLowerCase() === k)
    if (row >= 0) out[row][1] = v
    else out.push([k, v])
  }
  return out
}

export interface LiftPatch {
  lift: string
  trainingMax?: number
  increment?: number
  progression?: Progression
}

/** Apply TM / increment changes to the Lifts tab's values by header name. Unknown lifts are appended. */
export function patchLiftValues(values: Cell[][], patches: LiftPatch[]): Cell[][] {
  const out = values.length ? values.map((r) => r.slice()) : [HEADERS.Lifts.slice()]
  const idx = headerIndex(out[0])
  const width = Math.max(...out.map((r) => r.length), out[0].length)
  const incKey = INCREMENT_KEYS.find((k) => idx.has(k)) ?? 'increment'
  const needed = ['lift', 'training_max', incKey]
  if (patches.some((p) => p.progression !== undefined)) needed.push('progression')
  for (const key of needed) {
    if (!idx.has(key)) {
      idx.set(key, out[0].length)
      out[0].push(key)
    }
  }
  const col = (k: string) => idx.get(k)!
  for (const p of patches) {
    let r = out.findIndex((row, i) => i > 0 && str(row[col('lift')]).toLowerCase() === p.lift.trim().toLowerCase())
    if (r < 0) {
      out.push(new Array(Math.max(width, out[0].length)).fill(''))
      r = out.length - 1
      out[r][col('lift')] = p.lift
    }
    if (p.trainingMax !== undefined) out[r][col('training_max')] = p.trainingMax
    if (p.increment !== undefined) out[r][col(incKey)] = p.increment
    if (p.progression !== undefined) out[r][col('progression')] = p.progression
  }
  return padded(out, 0)
}

/** Changes to one Workouts row. A name that isn't there yet adds the workout. */
export interface WorkoutPatch {
  name: string
  rename?: string
  remove?: boolean
  days?: number[]
  every?: number
  start?: string
  active?: boolean
  cycle?: number
  week?: number
  notes?: string
}

export function workoutToObject(w: Workout): Record<string, Cell> {
  return {
    workout: w.name,
    days: formatDays(w.days),
    every: w.every,
    start: w.start,
    active: w.active ? 'TRUE' : 'FALSE',
    cycle: w.cycle,
    week: w.week,
    notes: w.notes,
  }
}

export const newWorkout = (name: string, p: Partial<Workout> = {}): Workout => ({
  name, days: [], every: 1, start: '', active: true, cycle: 1, week: 1, notes: '', ...p,
})

/** Apply a patch to a parsed workout (the app's local copy). */
export function applyWorkoutPatch(w: Workout, p: WorkoutPatch): Workout {
  return {
    ...w,
    name: p.rename ?? w.name,
    days: p.days ?? w.days,
    every: p.every ?? w.every,
    start: p.start ?? w.start,
    active: p.active ?? w.active,
    cycle: p.cycle ?? w.cycle,
    week: p.week ?? w.week,
    notes: p.notes ?? w.notes,
  }
}

/** Upsert / rename / remove rows of the Workouts tab, keeping other columns and rows. */
export function patchWorkoutValues(values: Cell[][], patches: WorkoutPatch[]): Cell[][] {
  const { out, header, col } = withColumns(values, HEADERS.Workouts)
  let rows = out.slice(1)
  for (const p of patches) {
    const i = rows.findIndex((r) => norm(str(r[col('workout')])) === norm(p.name))
    if (p.remove) {
      if (i >= 0) rows = rows.filter((_, j) => j !== i)
      continue
    }
    const cur = i >= 0 ? parseWorkouts([header, rows[i]], [])[0] : undefined
    const next = applyWorkoutPatch(cur ?? newWorkout(p.name), p)
    const row = i >= 0 ? rows[i].slice() : new Array(header.length).fill('')
    const obj = workoutToObject(next)
    for (const k of HEADERS.Workouts) row[col(k)] = obj[k] ?? ''
    if (i >= 0) rows[i] = row
    else rows.push(row)
  }
  return padded([header, ...rows], values.length)
}

export interface RenameLift {
  from: string
  to: string
  /** Only in this workout; omit for every workout. */
  workout?: string
}

/** Swap an exercise permanently: rename `from` to `to` in matching Exercises rows. */
export function renameLiftInPlan(values: Cell[][], r: RenameLift): { values: Cell[][]; count: number } {
  if (values.length === 0) return { values, count: 0 }
  const idx = headerIndex(values[0])
  const [wc, lc] = ['workout', 'lift'].map((k) => idx.get(k))
  if (lc == null) return { values, count: 0 }
  let count = 0
  const out = values.map((row, i) => {
    if (i === 0) return row
    const match = norm(str(row[lc])) === norm(r.from) && (r.workout == null || (wc != null && norm(str(row[wc])) === norm(r.workout)))
    if (!match) return row
    count++
    const copy = row.slice()
    copy[lc] = r.to
    return copy
  })
  return { values: out, count }
}

export const planRowToObject = (r: PlanRow): Record<string, Cell> => ({
  workout: r.workout,
  week: r.week ?? '',
  order: r.order,
  lift: r.lift,
  sets: r.sets,
  reps: r.reps,
  pct: r.pct ?? '',
  amrap: r.amrap ? 'TRUE' : '',
  weight: r.weight ?? '',
  base_lift: r.baseLift,
  notes: r.notes,
})

/**
 * Replace one workout's rows in the Exercises tab (keeping every other row and any extra columns).
 * New rows go where the old ones started, or at the end for a new workout.
 */
export function replaceWorkoutRows(values: Cell[][], workout: string, rows: Record<string, Cell>[]): Cell[][] {
  const { out, header, col } = withColumns(values, HEADERS.Exercises)
  const body = out.slice(1)
  const isOld = (r: Cell[]) => norm(str(r[col('workout')])) === norm(workout)
  const firstOld = body.findIndex(isOld)
  const kept = body.filter((r) => !isOld(r))
  const insertAt = firstOld < 0 ? kept.length : body.slice(0, firstOld).filter((r) => !isOld(r)).length
  const fresh = rows.map((r) => objectToRow(header, { ...r, workout }))
  return padded([header, ...kept.slice(0, insertAt), ...fresh, ...kept.slice(insertAt)], values.length)
}

/** Rename a workout in a tab with a `workout` column (Exercises, Calendar). */
export function renameWorkoutIn(values: Cell[][], from: string, to: string): Cell[][] {
  if (values.length === 0) return values
  const c = headerIndex(values[0]).get('workout')
  if (c == null) return values
  return values.map((r, i) => (i > 0 && norm(str(r[c])) === norm(from) ? Object.assign(r.slice(), { [c]: to }) : r))
}

export type CalendarEdit = { pin: Pin } | { unpin: { workout: string; from: string } }

const pinKey = (p: { workout: string; from: string }) => `${norm(p.workout)}|${p.from}`

/** Upsert or remove a pin (one per scheduled occurrence) in the Calendar tab's values. */
export function patchCalendarValues(values: Cell[][], edit: CalendarEdit): Cell[][] {
  // A Calendar tab from before named workouts: its moves no longer apply, start fresh.
  const legacy = values.length > 0 && !headerIndex(values[0]).has('workout')
  const { out, header, col } = withColumns(legacy ? [] : values, HEADERS.Calendar)
  const ref = 'pin' in edit ? edit.pin : edit.unpin
  const rows = out.slice(1).filter((r) => pinKey({ workout: str(r[col('workout')]), from: isoDate(r[col('from')]) }) !== pinKey(ref))
  if ('pin' in edit) rows.push(objectToRow(header, { ...edit.pin }))
  return padded([header, ...rows], values.length)
}
