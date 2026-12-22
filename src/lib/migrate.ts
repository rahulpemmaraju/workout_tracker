// One-time conversion of a sheet from before named workouts (a Programs tab with program/week/day
// rows and a global schedule in Settings) into Workouts + Exercises. The Programs tab is left as is.

import type { Cell, PlanRow, Workout } from './types'
import { compressWeeks, expandWeeks, waveLength } from './plan'
import {
  HEADERS, LEGACY_PROGRAMS, headerIndex, newWorkout, num, parseDays, parsePlan, planRowToObject, str, workoutToObject,
} from './sheetSchema'

export interface Migration {
  Workouts: Cell[][]
  Exercises: Cell[][]
  summary: string
}

const hasRows = (v: Cell[][] | undefined) => !!v && v.slice(1).some((r) => r.some((c) => str(c) !== ''))

export function migrateLegacy(tabs: Partial<Record<string, Cell[][]>>): Migration | null {
  const legacy = tabs[LEGACY_PROGRAMS]
  if (!hasRows(legacy) || hasRows(tabs.Workouts) || hasRows(tabs.Exercises)) return null
  const idx = headerIndex(legacy![0])
  if (!idx.has('program') || !idx.has('day')) return null

  const kv = new Map((tabs.Settings ?? []).slice(1).map((r) => [str(r[0]).toLowerCase(), r[1]]))
  const active = str(kv.get('active_program'))
  const schedule = parseDays(kv.get('schedule')) ?? [1, 2, 4, 5]
  const pos = { cycle: num(kv.get('cycle')) ?? 1, week: num(kv.get('week')) ?? 1, day: num(kv.get('day')) ?? 1 }

  // Name each (program, day) after its first lift, e.g. "Squat day".
  const get = (r: Cell[], k: string) => (idx.has(k) ? r[idx.get(k)!] : '')
  const body = legacy!.slice(1).filter((r) => r.some((c) => str(c) !== ''))
  const keys: { program: string; day: number }[] = []
  for (const r of body) {
    const program = str(get(r, 'program'))
    const day = num(get(r, 'day'))
    if (program && day != null && !keys.some((k) => k.program === program && k.day === day)) keys.push({ program, day })
  }
  const programs = [...new Set(keys.map((k) => k.program))]
  const mainProgram = programs.includes(active) ? active : programs[0]
  const names = new Map<string, string>()
  const used = new Set<string>()
  for (const k of keys.sort((a, b) => a.day - b.day)) {
    const rows = body
      .filter((r) => str(get(r, 'program')) === k.program && num(get(r, 'day')) === k.day)
      .sort((a, b) => (num(get(a, 'week')) ?? 0) - (num(get(b, 'week')) ?? 0) || (num(get(a, 'order')) ?? 0) - (num(get(b, 'order')) ?? 0))
    let name = `${str(get(rows[0], 'lift'))} day`
    if (k.program !== mainProgram) name = `${k.program}: ${name}`
    if (used.has(name.toLowerCase())) name = `${name} ${k.day}`
    used.add(name.toLowerCase())
    names.set(`${k.program}|${k.day}`, name)
  }

  const grid: Cell[][] = [
    HEADERS.Exercises,
    ...body.map((r) => {
      const name = names.get(`${str(get(r, 'program'))}|${num(get(r, 'day'))}`) ?? ''
      return HEADERS.Exercises.map((h) => (h === 'workout' ? name : get(r, h)))
    }),
  ]
  const parsed = parsePlan(grid, [])
  const plan: PlanRow[] = []
  const workouts: Workout[] = []
  const mainDays = keys.filter((k) => k.program === mainProgram).map((k) => k.day).sort((a, b) => a - b)
  for (const k of keys.sort((a, b) => (a.program === mainProgram ? 0 : 1) - (b.program === mainProgram ? 0 : 1) || a.day - b.day)) {
    const name = names.get(`${k.program}|${k.day}`)!
    const length = waveLength(parsed, name)
    plan.push(...compressWeeks(name, expandWeeks(parsed, name, length)))
    const isMain = k.program === mainProgram
    let week = isMain ? (k.day >= pos.day ? pos.week : pos.week + 1) : 1
    let cycle = isMain ? pos.cycle : 1
    if (week > length) {
      week = 1
      cycle++
    }
    const slot = mainDays.indexOf(k.day)
    workouts.push(newWorkout(name, { days: isMain && slot >= 0 && slot < schedule.length ? [schedule[slot]] : [], active: isMain, week, cycle }))
  }

  const list = workouts.map((w) => `${w.name}${w.active ? '' : ' (off)'}`).join(', ')
  return {
    Workouts: [HEADERS.Workouts, ...workouts.map((w) => HEADERS.Workouts.map((h) => workoutToObject(w)[h] ?? ''))],
    Exercises: [HEADERS.Exercises, ...plan.map((r) => HEADERS.Exercises.map((h) => planRowToObject(r)[h] ?? ''))],
    summary: `Converted your program into named workouts: ${list}. Your old Programs tab was left untouched; you can delete it.`,
  }
}
