// Dates for named workouts. Each workout repeats on its weekdays every N weeks. Its "(next)" column
// can put the next occurrence on another date: that occurrence counts as moved (and any scheduled
// dates it jumped over as skipped). A logged session counts for the nearest occurrence of its workout
// (within 3 days), so doing Monday's workout on Tuesday, or on Sunday, ticks it off.
// Each workout's wave moves on when it's done, so upcoming occurrences are numbered from its
// current week; missed ones don't use up a wave week.

import type { LoggedSession, Pin, Snapshot, Workout, WorkoutRef } from './types'
import { nextWeek, waveLength } from './plan'

// ---------- dates (local, YYYY-MM-DD) ----------

export function todayIso(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

const parse = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d, 12) // noon: no DST edge cases
}

export function addDays(iso: string, n: number): string {
  const d = parse(iso)
  d.setDate(d.getDate() + n)
  return todayIso(d)
}

export const weekday = (iso: string) => parse(iso).getDay()

const dayNum = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return Math.round(Date.UTC(y, m - 1, d) / 86400000)
}
export const daysBetween = (a: string, b: string) => dayNum(b) - dayNum(a)

export const sundayOf = (iso: string) => addDays(iso, -weekday(iso))

/** Weeks for "every N weeks" are counted from the start date's week, else from this Sunday. */
const ANCHOR = '2026-01-04'

const norm = (s: string) => s.trim().toLowerCase()

/** Is the workout scheduled on this date by its own rule (before any moves)? */
export function isScheduled(w: Workout, date: string): boolean {
  if (!w.active || !w.days.includes(weekday(date))) return false
  if (w.start && date < w.start) return false
  if (w.every <= 1) return true
  const weeks = Math.round(daysBetween(sundayOf(w.start || ANCHOR), sundayOf(date)) / 7)
  return ((weeks % w.every) + w.every) % w.every === 0
}

// ---------- occurrences ----------

export interface Occurrence {
  workout: string
  date: string
  /** The date its schedule put it on (differs when it was moved). */
  from: string
  moved: boolean
}

type Sched = Pick<Snapshot, 'workouts' | 'sessions'>

/** A workout's scheduled dates in [from, until], by its own rule (even if it's turned off). */
function ruleDates(w: Workout, from: string, until: string): Occurrence[] {
  const on = { ...w, active: true }
  const out: Occurrence[] = []
  for (let d = from; d <= until; d = addDays(d, 1)) if (isScheduled(on, d)) out.push({ workout: w.name, date: d, from: d, moved: false })
  return out
}

/**
 * The moves a workout's "(next)" column date implies. The scheduled occurrence it replaces is the
 * first one after the last session that the session didn't tick off; scheduled dates between that
 * and the new date are skipped.
 */
export function pinsFromNext(w: Workout, sessions: LoggedSession[], next: string, today?: string): Pin[] {
  const pin = (from: string, date: string): Pin => ({ workout: w.name, from, date, note: '' })
  if (w.days.length === 0) return [pin(next, next)] // not scheduled: it's just on that date
  const mine = sessions.filter((x) => norm(x.workout) === norm(w.name))
  const last = mine.reduce<string | null>((m, x) => (!m || x.date > m ? x.date : m), null)
  const span = 7 * w.every
  // Scheduled dates it can stand for: after the last session (else from today, or a period back).
  const lo = last ? addDays(last, -CLAIM_DAYS) : (today && today < next ? today : addDays(next, -span))
  const rule = ruleDates(w, lo, addDays(next > lo ? next : lo, 2 * span + 7))
  const claimed = doneOccurrences(rule, mine.filter((x) => x.date >= addDays(lo, -CLAIM_DAYS)))
  // With the next date still ahead, scheduled dates already past were missed, not moved.
  const current = (d: string) => !today || next < today || d >= today
  const open = rule.filter((o) => !claimed.has(o) && (!last || o.date > last) && current(o.date)).map((o) => o.date)
  if (open.length === 0) return [pin(next, next)]
  const before = open.filter((d) => d < next)
  if (open.includes(next)) return before.map((d) => pin(d, ''))
  if (before.length) return [pin(before[0], next), ...before.slice(1).map((d) => pin(d, ''))]
  return [pin(open[0], next)]
}

/** Every move implied by the workouts' "(next)" columns. */
export const pinsOf = (s: Sched, today?: string): Pin[] =>
  s.workouts.flatMap((w) => (w.active && w.nextDate ? pinsFromNext(w, s.sessions, w.nextDate, today) : []))

/**
 * The date to plan a workout's next session on, after a session on `after`: its first scheduled date
 * after that one which that session doesn't tick off. Null if it has no days.
 */
export function scheduledAfter(s: Sched, workout: string, after: string): string | null {
  const w = s.workouts.find((x) => norm(x.name) === norm(workout))
  if (!w || w.days.length === 0) return null
  const lo = addDays(after, -CLAIM_DAYS)
  const rule = ruleDates(w, lo, addDays(after, 14 * w.every + 7))
  const claimed = doneOccurrences(rule, s.sessions.filter((x) => norm(x.workout) === norm(w.name) && x.date >= addDays(lo, -CLAIM_DAYS)))
  return rule.find((o) => o.date > after && !claimed.has(o))?.date ?? null
}

/** Occurrences of active workouts dated within [from, until], with moves applied. */
export function occurrences(s: Sched, from: string, until: string, today?: string): Occurrence[] {
  const active = new Map(s.workouts.filter((w) => w.active).map((w) => [norm(w.name), w]))
  const order = new Map(s.workouts.map((w, i) => [norm(w.name), i]))
  const pins = pinsOf(s, today)
  const pinned = new Set(pins.map((p) => `${norm(p.workout)}|${p.from}`))
  const out: Occurrence[] = []
  for (let d = from; d <= until; d = addDays(d, 1)) {
    for (const w of active.values()) {
      if (isScheduled(w, d) && !pinned.has(`${norm(w.name)}|${d}`)) out.push({ workout: w.name, date: d, from: d, moved: false })
    }
  }
  for (const p of pins) {
    const w = active.get(norm(p.workout))
    if (w && p.date && p.date >= from && p.date <= until) out.push({ workout: w.name, date: p.date, from: p.from, moved: p.from !== p.date })
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || (order.get(norm(a.workout)) ?? 0) - (order.get(norm(b.workout)) ?? 0))
}

export const CLAIM_DAYS = 3

/** Occurrences ticked off by a logged session of the same workout (nearest one, within 3 days). */
export function doneOccurrences(occs: Occurrence[], sessions: LoggedSession[]): Set<Occurrence> {
  const done = new Set<Occurrence>()
  for (const s of [...sessions].sort((a, b) => a.date.localeCompare(b.date))) {
    let best: Occurrence | null = null
    for (const o of occs) {
      if (done.has(o) || norm(o.workout) !== norm(s.workout)) continue
      const d = Math.abs(daysBetween(o.date, s.date))
      if (d > CLAIM_DAYS) continue
      if (!best || d < Math.abs(daysBetween(best.date, s.date))) best = o
    }
    if (best) done.add(best)
  }
  return done
}

export const refOf = (w: Workout): WorkoutRef => ({ workout: w.name, cycle: w.cycle, week: w.week })

// ---------- calendar ----------

export type DayEntry =
  | { kind: 'logged'; session: LoggedSession }
  /** Today or later, not done yet. `ref` is the wave week it'll be, counting from the workout's current week. */
  | { kind: 'planned'; occ: Occurrence; ref: WorkoutRef }
  /** Before today and not done. */
  | { kind: 'missed'; occ: Occurrence }
  /** The usual slot of an occurrence that was moved (to '' = skipped). */
  | { kind: 'moved'; workout: string; from: string; to: string }

/** Everything on the calendar from `from` to `until` (inclusive). */
export function buildCalendar(s: Snapshot, today: string, from: string, until: string): Map<string, DayEntry[]> {
  const out = new Map<string, DayEntry[]>()
  const add = (date: string, e: DayEntry) => {
    if (date < from || date > until) return
    out.set(date, [...(out.get(date) ?? []), e])
  }
  for (const session of s.sessions) add(session.date, { kind: 'logged', session })

  const lo = addDays(from < today ? from : today, -CLAIM_DAYS - 1)
  const hi = addDays(until > today ? until : today, CLAIM_DAYS + 1)
  const occs = occurrences(s, lo, hi, today)
  const done = doneOccurrences(occs, s.sessions.filter((x) => x.date >= lo && x.date <= hi))

  // A workout can only be missed once it has started: from its Start date if it has one (its dates begin
  // there anyway), otherwise from its first logged session. Without either, nothing before today counts.
  const firstSession = new Map<string, string>()
  for (const x of s.sessions) {
    const k = norm(x.workout)
    if (!firstSession.has(k) || x.date < firstSession.get(k)!) firstSession.set(k, x.date)
  }
  const started = (o: Occurrence) => {
    const w = s.workouts.find((x) => norm(x.name) === norm(o.workout))
    if (w?.start) return true
    const first = firstSession.get(norm(o.workout))
    return first != null && o.date >= first
  }

  // Number upcoming occurrences through each workout's wave.
  const next = new Map(s.workouts.map((w) => [norm(w.name), refOf(w)]))
  for (const o of occs) {
    if (done.has(o)) continue
    if (o.date < today) {
      if (started(o)) add(o.date, { kind: 'missed', occ: o })
      continue
    }
    const k = norm(o.workout)
    const ref = next.get(k)
    if (!ref) continue
    add(o.date, { kind: 'planned', occ: o, ref })
    const n = nextWeek(ref.week, ref.cycle, waveLength(s.plan, o.workout))
    next.set(k, { workout: ref.workout, cycle: n.cycle, week: n.week })
  }
  for (const p of pinsOf(s, today)) {
    if (p.from !== p.date) add(p.from, { kind: 'moved', workout: p.workout, from: p.from, to: p.date })
  }
  return out
}

export type Planned = Extract<DayEntry, { kind: 'planned' }>

/** Workouts still to do on `date`. */
export function plannedOn(s: Snapshot, date: string, today = todayIso()): Planned[] {
  return (buildCalendar(s, today, date, date).get(date) ?? []).filter((e): e is Planned => e.kind === 'planned')
}

/** A workout's next occurrence still to do, from today on (within 8 weeks): the one its "(next)" column is for. */
export function nextOccurrenceOf(s: Snapshot, workout: string, today = todayIso()): Planned | null {
  const until = addDays(today, 56)
  const cal = buildCalendar(s, today, today, until)
  for (let d = today; d <= until; d = addDays(d, 1)) {
    const p = (cal.get(d) ?? []).find((e): e is Planned => e.kind === 'planned' && norm(e.occ.workout) === norm(workout))
    if (p) return p
  }
  return null
}

/** The next workout still to do, from today on (within 8 weeks). */
export function nextPlanned(s: Snapshot, today = todayIso()): Planned | null {
  const cal = buildCalendar(s, today, today, addDays(today, 56))
  for (let d = today; d <= addDays(today, 56); d = addDays(d, 1)) {
    const p = (cal.get(d) ?? []).find((e): e is Planned => e.kind === 'planned')
    if (p) return p
  }
  return null
}

/** "Week 2/4 · cycle 1", or "" for a workout without a wave. */
export function waveLabel(s: Pick<Snapshot, 'plan'>, ref: WorkoutRef): string {
  const n = waveLength(s.plan, ref.workout)
  return n > 1 ? `week ${ref.week}/${n} · cycle ${ref.cycle}` : ''
}

export type TodayView =
  /** Show the workout screen (in progress, picked by hand, or scheduled today and not done yet). */
  | { kind: 'workout' }
  /** Nothing to do now: what was done today (maybe nothing: a rest day) and what's next. */
  | { kind: 'overview'; done: LoggedSession[]; next: Planned | null }

/**
 * What the Today tab shows: a workout in progress (or picked by hand) first; else, if something was
 * logged today, that; else today's scheduled workout; else a rest day with what's next.
 */
export function todayView(s: Snapshot, busy: boolean, today = todayIso()): TodayView {
  if (busy) return { kind: 'workout' }
  const done = s.sessions.filter((x) => x.date === today)
  const todays = plannedOn(s, today, today)[0]
  if (done.length === 0 && todays) return { kind: 'workout' }
  return { kind: 'overview', done, next: todays ?? nextPlanned(s, today) }
}
