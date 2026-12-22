import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configureSheets } from '../src/lib/google/sheets'
import { parseSnapshot } from '../src/lib/sheetSchema'
import { seedTabs } from '../src/lib/seed'
import { getWorkout } from '../src/lib/plan'
import { diffWorkout, validateWorkoutRows } from './planEdit'
import { fakeFetch, type FakeDb } from './fakeSheets'
import * as cmd from './commands'

describe('planEdit', () => {
  const s = parseSnapshot(seedTabs())

  it('rejects unknown columns and incomplete rows', () => {
    const v = validateWorkoutRows('X', [{ lift: 'Squat', percent: 80 }, { sets: 3 }], s.lifts)
    expect(v.errors.join('\n')).toMatch(/unknown column "percent"/)
    expect(v.errors.join('\n')).toMatch(/Row 2: needs workout and lift/)
  })

  it('warns about lifts without a TM', () => {
    const v = validateWorkoutRows('X', [{ lift: 'Row', reps: 5, pct: 80 }], s.lifts)
    expect(v.errors).toEqual([])
    expect(v.warnings[0]).toMatch(/"Row" has no row in Lifts/)
  })

  it('describes changes week by week', () => {
    const after = s.plan.map((r) => (r.workout === 'Squat day' && r.week === 1 && r.pct === 65 ? { ...r, pct: 67.5 } : r))
    expect(diffWorkout(s.plan, after, 'Squat day')).toEqual(['~ week 1:', '    - Squat 1x5 @65%', '    + Squat 1x5 @67.5%'])
    expect(diffWorkout(s.plan, s.plan.filter((r) => r.lift !== 'DB Row'), 'Upper')).toEqual(['~ every week:', '    - DB Row 4x10 @60'])
  })
})

describe('commands (fake Google API)', () => {
  let db: FakeDb
  let lines: string[]
  let ctx: cmd.Ctx
  beforeEach(() => {
    db = { id: 'sheet1', tabs: structuredClone(seedTabs()) as FakeDb['tabs'] }
    vi.stubGlobal('fetch', fakeFetch(db))
    configureSheets({ getToken: () => 'tok' })
    lines = []
    ctx = { spreadsheetId: 'sheet1', dryRun: false, backupDir: mkdtempSync(join(tmpdir(), 'wt-')), out: (s) => lines.push(s), today: '2026-12-21' }
  })
  afterEach(() => vi.unstubAllGlobals())
  const snap = () => parseSnapshot(db.tabs as never)

  it('put-workout --dry-run reports the diff and writes nothing', async () => {
    const before = JSON.stringify(db.tabs)
    await cmd.putWorkout({ ...ctx, dryRun: true }, {
      name: 'Arms',
      days: 'sat',
      rows: [
        { order: 1, lift: 'Curl', sets: 3, reps: 12 },
        { order: 2, lift: 'Pushdown', sets: 3, reps: 12, notes: 'cable' },
      ],
    })
    expect(lines[0]).toBe('New workout "Arms": 2 rows.')
    expect(lines).toContain('+ every week: Curl 3x12; Pushdown 3x12 (cable)')
    expect(lines.at(-1)).toBe('(dry run: nothing written)')
    expect(JSON.stringify(db.tabs)).toBe(before)
  })

  it('put-workout writes exercises + schedule, backs up, and can be restored', async () => {
    await cmd.putWorkout(ctx, { name: 'Arms', days: 'sat', rows: [{ lift: 'Curl', sets: 3, reps: 12 }] })
    expect(snap().workouts.find((w) => w.name === 'Arms')).toMatchObject({ days: [6], active: true })
    await cmd.putWorkout(ctx, { name: 'squat day', rows: [{ week: 1, lift: 'Squat', sets: 5, reps: 5, pct: 70 }, { week: 2, lift: 'Squat', sets: 5, reps: 3, pct: 80 }] })
    expect(snap().plan.filter((r) => r.workout === 'Squat day')).toHaveLength(2)
    const backup = readdirSync(ctx.backupDir).filter((f) => f.endsWith('Exercises.json')).sort().at(-1)!
    await cmd.restore(ctx, { file: join(ctx.backupDir, backup) })
    expect(snap().plan.filter((r) => r.workout === 'Squat day')).toHaveLength(16)
  })

  it('put-workout refuses invalid rows', async () => {
    await expect(cmd.putWorkout(ctx, { name: 'X', rows: [{ lift: 'Squat', pcnt: 70 }] })).rejects.toThrow(/unknown column/)
  })

  it('schedule changes days, interval, wave position, and renames everywhere', async () => {
    await cmd.schedule(ctx, { name: 'squat day', days: 'mon,thu', every: 2, week: 3 })
    expect(snap().workouts[0]).toMatchObject({ name: 'Squat day', days: [1, 4], every: 2, start: '2026-12-20', week: 3 })
    await expect(cmd.schedule(ctx, { name: 'Squat day', week: 9 })).rejects.toThrow(/1\.\.4/)
    await cmd.move(ctx, { name: 'Squat day', from: '2026-12-21', to: '2026-12-22' })
    await cmd.schedule(ctx, { name: 'Squat day', rename: 'Legs' })
    const s = snap()
    expect(s.workouts[0].name).toBe('Legs')
    expect(s.plan.filter((r) => r.workout === 'Legs')).toHaveLength(16)
    expect(s.pins[0].workout).toBe('Legs')
  })

  it('set-lift switches progression, sets the weight and logs TM history', async () => {
    await cmd.setLift(ctx, { lift: 'squat', tm: 285, progression: 'reps', reason: 'switch to top sets' })
    expect(snap().lifts.find((l) => l.lift === 'Squat')).toMatchObject({ progression: 'reps', trainingMax: 285 })
    expect(db.tabs.TMHistory.at(-1)).toEqual(['2026-12-21', 'Squat', 275, 285, 'switch to top sets'])
  })

  it('log-session appends a past session like the app does, and refuses duplicates', async () => {
    await expect(cmd.logSession(ctx, { name: 'Squat day', date: '2026-12-19', sets: [{ lift: 'Squat', weight: 200, reps: 5 }] })).rejects.toThrow(/--week/)
    await expect(cmd.logSession(ctx, { name: 'Squat day', date: '2026-12-19', week: 1, sets: [{ lift: 'Squat', wt: 200 }] })).rejects.toThrow(/unknown key "wt"[\s\S]*reps is required/)
    await cmd.logSession(ctx, {
      name: 'squat day', date: '2026-12-19', week: 3, note: 'ported',
      sets: [
        { lift: 'squat', weight: 205, reps: 6, target_weight: 205, target_reps: '1+' },
        { lift: 'Leg Curl', weight: 50, reps: 12 },
        { lift: 'Leg Curl', weight: 55, reps: 10 },
      ],
    })
    expect(lines).toContain('  Leg Curl: 50×12, 55×10')
    const s = snap()
    expect(s.sessions.at(-1)).toMatchObject({ workout: 'Squat day', date: '2026-12-19', week: 3, notes: 'ported' })
    expect(s.sessions.at(-1)!.sets[0]).toMatchObject({ lift: 'Squat', setNo: 1, targetWeight: 205, weight: 205, reps: 6, amrap: true })
    expect(s.lastWeights['leg curl']).toEqual([50, 55])
    expect(s.lastWeights.squat).toBeUndefined()
    await expect(cmd.logSession(ctx, { name: 'Squat day', date: '2026-12-19', week: 3, sets: [{ lift: 'Squat', weight: 1, reps: 1 }] })).rejects.toThrow(/already logged/)
  })

  it('log-session adds missing columns to an old-format Log header', async () => {
    db.tabs.Log = [['timestamp', 'date', 'session_id', 'program', 'cycle', 'week', 'day', 'lift', 'set_no', 'target_weight', 'target_reps', 'actual_weight', 'actual_reps', 'amrap', 'notes']]
    await cmd.logSession(ctx, { name: 'Squat day', date: '2026-12-19', week: 1, sets: [{ lift: 'Leg Curl', weight: 50, reps: 12 }] })
    expect(db.tabs.Log[0]).toContain('workout')
    expect(snap().sessions.at(-1)).toMatchObject({ workout: 'Squat day', date: '2026-12-19' })
  })

  it('set validates keys and points per-workout keys to schedule', async () => {
    await expect(cmd.set(ctx, { pairs: ['colour=red'] })).rejects.toThrow(/Unknown setting/)
    await expect(cmd.set(ctx, { pairs: ['schedule=mon'] })).rejects.toThrow(/per workout/)
    await cmd.set(ctx, { pairs: ['unit=kg', 'bar_weight=20'] })
    expect(snap().settings).toMatchObject({ unit: 'kg', barWeight: 20 })
  })

  it('move, skip and unmove one occurrence', async () => {
    await cmd.move(ctx, { name: 'Pull', from: '2026-12-25', to: '2026-12-26' })
    await cmd.move(ctx, { name: 'upper', from: '2026-12-23', to: '' })
    expect(snap().pins).toEqual([
      { workout: 'Pull', from: '2026-12-25', date: '2026-12-26', note: '' },
      { workout: 'Upper', from: '2026-12-23', date: '', note: '' },
    ])
    lines = []
    await cmd.calendar(ctx, { from: '2026-12-21', days: 7 })
    expect(lines).toEqual([
      '2026-12-21 (today)  planned: Squat day (week 1/4 · cycle 1)',
      '2026-12-23  (Upper skipped)',
      '2026-12-25  (Pull moved to 2026-12-26)',
      '2026-12-26  moved here from 2026-12-25: Pull',
    ])
    await expect(cmd.move(ctx, { name: 'Pull', from: '2026-12-24', to: '2026-12-27' })).rejects.toThrow(/isn't scheduled/)
    await cmd.unmove(ctx, { name: 'Pull', from: '2026-12-25' })
    expect(snap().pins.map((p) => p.workout)).toEqual(['Upper'])
  })

  it('workout prints computed weights (default: today’s)', async () => {
    await cmd.workout(ctx, {})
    expect(lines).toEqual([
      'Squat day · week 1/4 · cycle 1 (lb)',
      '  Squat [TM 275]: 180×5, 205×5, 235×5+, 140×10 ×5',
      '  Leg Curl: 50×12 ×3',
    ])
    lines = []
    await cmd.workout(ctx, { name: 'upper' })
    expect(lines[1]).toBe('  Bench [top set 185]: 185×5, —×8 ×3')
    const s = snap()
    expect(getWorkout(s.plan, 'Squat day', 1, s.lifts, s.settings)[0].sets[0].targetWeight).toBe(180)
  })

  it('swap renames in one workout or all, and needs a weight for %-based work', async () => {
    await cmd.swap(ctx, { from: 'Leg Curl', to: 'Seated Leg Curl' })
    expect(snap().plan.filter((r) => r.lift === 'Seated Leg Curl')).toHaveLength(1)
    expect(lines[0]).toBe('Swap Leg Curl → Seated Leg Curl in every workout: 1 rows.')
    await expect(cmd.swap(ctx, { from: 'Squat', to: 'Front Squat', workout: 'Squat day' })).rejects.toThrow(/--tm/)
    await cmd.swap(ctx, { from: 'Squat', to: 'Front Squat', workout: 'Squat day', tm: 225 })
    const s = snap()
    expect(s.plan.filter((r) => r.lift === 'Front Squat')).toHaveLength(15)
    expect(s.lifts.find((l) => l.lift === 'Front Squat')).toMatchObject({ trainingMax: 225, increment: 10, progression: 'cycle' })
  })

  it('delete-workout removes its row and exercises', async () => {
    await cmd.deleteWorkout(ctx, { name: 'pull' })
    const s = snap()
    expect(s.workouts.map((w) => w.name)).toEqual(['Squat day', 'Upper'])
    expect(s.plan.some((r) => r.workout === 'Pull')).toBe(false)
  })

  it('old-format sheets: commands ask to convert, migrate converts', async () => {
    db.tabs = {
      Settings: [['key', 'value'], ['active_program', 'P'], ['schedule', 'mon']],
      Lifts: [['lift', 'training_max'], ['Squat', 300]],
      Programs: [['program', 'week', 'day', 'lift', 'sets', 'reps', 'pct'], ['P', 1, 1, 'Squat', 5, 5, 75]],
    }
    await expect(cmd.status(ctx)).rejects.toThrow(/old Programs format/)
    await cmd.migrate(ctx)
    expect(snap().workouts.map((w) => [w.name, w.days])).toEqual([['Squat day', [1]]])
    expect(db.tabs.Programs).toHaveLength(2) // left as is
  })

  it('similar and exercises work without Google', async () => {
    await cmd.similar(ctx, { lift: 'Leg Curl' })
    expect(lines[0]).toMatch(/^Leg Curl ≈ Lying Leg Curls/)
    expect(lines[1]).toMatch(/Seated Leg Curl/)
  })
})
