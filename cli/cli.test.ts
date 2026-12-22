import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configureSheets } from '../src/lib/google/sheets'
import { seedBook } from '../src/lib/seed'
import { parseBook } from '../src/lib/book'
import { findTab, findLayout } from '../src/lib/layout'
import { tab } from '../src/lib/testing'
import { fakeFetch, type FakeDb } from './fakeSheets'
import * as cmd from './commands'

describe('commands (fake Google API)', () => {
  let db: FakeDb
  let lines: string[]
  let ctx: cmd.Ctx
  beforeEach(() => {
    db = { id: 'sheet1', book: structuredClone(seedBook()), calls: [] }
    vi.stubGlobal('fetch', fakeFetch(db))
    configureSheets({ getToken: () => 'tok' })
    lines = []
    // A Monday: Squat day is today.
    ctx = { spreadsheetId: 'sheet1', dryRun: false, backupDir: mkdtempSync(join(tmpdir(), 'wt-')), out: (s) => lines.push(s), today: '2026-12-21' }
  })
  afterEach(() => vi.unstubAllGlobals())
  const snap = () => parseBook(db.book)
  const cells = (title: string) => findTab(db.book, title)!.values.map((r) => r.map((c) => String(c ?? '')).join('|').replace(/\|+$/, ''))
  const rowsOf = (w: string) => snap().rows.filter((r) => r.workout === w).map((r) => [r.name, r.sets, r.progression, r.max ?? ''])

  it('put-workout --dry-run shows each cell it would write and writes nothing', async () => {
    const before = JSON.stringify(db.book)
    await cmd.putWorkout({ ...ctx, dryRun: true }, { name: 'Arms', days: 'sat', rows: [{ exercise: 'Curl', sets: '3x12' }, { exercise: 'Pushdown', sets: '3x12', notes: 'cable' }] })
    expect(lines.some((l) => l.includes('add tab "Arms"'))).toBe(true)
    expect(lines).toContain('  Arms!A6: "Pushdown"')
    expect(lines.at(-1)).toBe('(dry run: nothing written)')
    expect(JSON.stringify(db.book)).toBe(before)
  })

  it('put-workout creates a workout tab', async () => {
    await cmd.putWorkout(ctx, { name: 'Arms', days: 'sat', rows: [{ exercise: 'Curl', sets: '3x12 @30' }, { exercise: 'Pushdown', sets: '3x12', notes: 'cable' }] })
    expect(snap().workouts.find((w) => w.name === 'Arms')).toMatchObject({ days: [6], active: true })
    expect(rowsOf('Arms')).toEqual([['Curl', '3x12 @30', '', ''], ['Pushdown', '3x12', '', '']])
  })

  it('put-workout edits rows in place, keeps logged history, backs up, and restores', async () => {
    await cmd.logSession(ctx, { name: 'Upper', date: '2026-12-16', cells: { 'DB Row': '60x10x4', Bench: '185x5, 160x8x3' } })
    lines = []
    await cmd.putWorkout(ctx, {
      name: 'upper',
      rows: [
        { exercise: 'Bench', sets: '1x5, 3x8', progression: '+5', max: 190 },
        { exercise: 'Face Pull', sets: '3x15' },
        { exercise: 'Chin-up', sets: '3x10' },
      ],
    })
    const s = snap()
    // DB Row has history, so its row stays (log-only); Face Pull is new.
    expect(s.rows.filter((r) => r.workout === 'Upper' && r.planned).map((r) => r.name)).toEqual(['Bench', 'Face Pull', 'Chin-up'])
    expect(s.rows.find((r) => r.name === 'DB Row')).toMatchObject({ planned: false })
    expect(s.lifts.find((l) => l.lift === 'Bench')).toMatchObject({ trainingMax: 190, progression: 'reps' })
    expect(s.sessions.find((x) => x.workout === 'Upper')!.sets.filter((x) => x.lift === 'DB Row')).toHaveLength(4)
    const backup = lines.find((l) => l.startsWith('Saved.'))!.split(': ').at(-1)!
    expect(readdirSync(ctx.backupDir)).toHaveLength(2)
    await cmd.restore(ctx, { file: backup })
    expect(snap().rows.filter((r) => r.workout === 'Upper' && r.planned).map((r) => r.name)).toEqual(['Bench', 'DB Row', 'Chin-up'])
  })

  it('put-workout refuses rows it can’t read', async () => {
    await expect(cmd.putWorkout(ctx, { name: 'X', rows: [{ exercise: 'Squat', reps: 5 }] })).rejects.toThrow(/unknown key "reps"/)
    await expect(cmd.putWorkout(ctx, { name: 'X', rows: [{ exercise: 'Squat', sets: 'lots' }] })).rejects.toThrow(/not understood/)
    await expect(cmd.putWorkout(ctx, { name: 'X', rows: [{ exercise: 'Squat', progression: 'Smolov', max: 300 }] })).rejects.toThrow(/no progression "Smolov"/)
  })

  it('schedule changes days, interval, wave week, and renames the tab', async () => {
    await cmd.schedule(ctx, { name: 'squat day', days: 'mon,thu', every: 2, week: 3 })
    expect(snap().workouts.find((w) => w.name === 'Squat day')).toMatchObject({ days: [1, 4], every: 2, start: '2026-12-20', week: 3 })
    expect(findLayout(db.book, 'Squat day')!.next?.date).toBe('2026-12-21')
    await expect(cmd.schedule(ctx, { name: 'Squat day', week: 9 })).rejects.toThrow(/1\.\.4/)
    await cmd.schedule(ctx, { name: 'Squat day', rename: 'Legs' })
    const s = snap()
    expect(s.workouts.map((w) => w.name)).toEqual(['Legs', 'Upper', 'Pull'])
    expect(s.workouts[0].week).toBe(3)
  })

  it('set-lift sets the Max and switches progression', async () => {
    await cmd.setLift(ctx, { lift: 'squat', max: 285 })
    expect(snap().lifts.find((l) => l.lift === 'Squat')).toMatchObject({ progression: 'cycle', trainingMax: 285 })
    await cmd.setLift(ctx, { lift: 'Squat', progression: '+5' })
    expect(snap().lifts.find((l) => l.lift === 'Squat')).toMatchObject({ progression: 'reps', increment: 5, trainingMax: 285 })
    await expect(cmd.setLift(ctx, { lift: 'Squat', progression: 'Smolov' })).rejects.toThrow(/No progression "Smolov"/)
  })

  it('log-session writes a date column in order, and refuses duplicates and bad cells', async () => {
    await expect(cmd.logSession(ctx, { name: 'Squat day', date: '2026-12-14', cells: { Squat: 'heavy' } })).rejects.toThrow(/not understood/)
    await cmd.logSession(ctx, { name: 'squat day', date: '2026-12-14', note: 'ported', cells: { Squat: 'W2 195x3, 220x3, 250x5', 'Leg Curl': '50x12, 55x10' } })
    await cmd.logSession(ctx, { name: 'squat day', date: '2026-12-07', cells: { Squat: 'W1 180x5, 205x5, 235x8', 'Back Extension': 'BWx15x2' } })
    const t = cells('Squat day')
    expect(t[3]).toBe('Exercise|Sets × Reps|Progression|Max|Notes|2026-12-07|2026-12-14')
    expect(t).toContain('Back Extension|||||BWx15x2')
    const s = snap()
    expect(s.sessions.filter((x) => x.workout === 'Squat day').map((x) => [x.date, x.week, x.notes])).toEqual([['2026-12-07', 1, ''], ['2026-12-14', 2, 'ported']])
    expect(s.lastWeights['leg curl']).toEqual([[50, 55]])
    // Logging past sessions doesn't change the Max.
    expect(s.lifts.find((l) => l.lift === 'Squat')!.trainingMax).toBe(275)
    await expect(cmd.logSession(ctx, { name: 'Squat day', date: '2026-12-14', cells: { Squat: '1x1' } })).rejects.toThrow(/already logged/)
    await expect(cmd.logSession(ctx, { name: 'Squat day', date: '2027-01-14', cells: { Squat: '1x1' } })).rejects.toThrow(/future/)
  })

  it('set validates settings keys', async () => {
    await expect(cmd.set(ctx, { pairs: ['colour=red'] })).rejects.toThrow(/Unknown setting/)
    await cmd.set(ctx, { pairs: ['unit=kg', 'bar_weight=20'] })
    expect(snap().settings).toMatchObject({ unit: 'kg', barWeight: 20 })
  })

  it('move, skip and unmove the next session (via the "(next)" column)', async () => {
    await cmd.move(ctx, { name: 'Pull', from: '2026-12-25', to: '2026-12-26' })
    await cmd.move(ctx, { name: 'upper', from: '2026-12-23', to: '' })
    expect(findLayout(db.book, 'Pull')!.next?.date).toBe('2026-12-26')
    expect(findLayout(db.book, 'Upper')!.next?.date).toBe('2026-12-30')
    lines = []
    await cmd.calendar(ctx, { from: '2026-12-21', days: 7 })
    expect(lines).toEqual([
      '2026-12-21 (today)  planned: Squat day (week 1/4 · cycle 1)',
      '2026-12-23  (Upper skipped)',
      '2026-12-25  (Pull moved to 2026-12-26)',
      '2026-12-26  moved here from 2026-12-25: Pull',
    ])
    await expect(cmd.move(ctx, { name: 'Pull', from: '2027-01-01', to: '2027-01-02' })).rejects.toThrow(/Only Pull's next session/)
    await cmd.unmove(ctx, { name: 'Pull' })
    expect(findLayout(db.book, 'Pull')!.next?.date).toBe('2026-12-25')
    await expect(cmd.unmove(ctx, { name: 'Pull' })).rejects.toThrow(/isn't moved/)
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
  })

  it('swap adds the new exercise under the old one, which keeps its history', async () => {
    await expect(cmd.swap(ctx, { from: 'Squat', to: 'Front Squat' })).rejects.toThrow(/--max/)
    await cmd.swap(ctx, { from: 'Squat', to: 'Front Squat', max: 225 })
    expect(rowsOf('Squat day')).toEqual([['Squat', '', '', 275], ['Front Squat', '', '5/3/1 BBB', 225], ['Leg Curl', '3x12 @50', '', '']])
    await cmd.swap(ctx, { from: 'Leg Curl', to: 'Nordic Curl' })
    expect(snap().rows.filter((r) => r.planned && r.workout === 'Squat day').map((r) => r.name)).toEqual(['Front Squat', 'Nordic Curl'])
  })

  it('put-progression adds a wave that a lift can use', async () => {
    await expect(cmd.putProgression(ctx, { name: 'Wave', wave: { weeks: [['70% x5', 'lots']] } })).rejects.toThrow(/"lots" not understood/)
    await cmd.putProgression(ctx, { name: '3 week', wave: { weeks: [['70% x5', '80% x5+'], ['75% x3', '85% x3+'], ['80% x1', '90% x1+']], increment: 5 } })
    expect(snap().templates.find((t) => t.name === '3 week')).toMatchObject({ increment: 5 })
    await cmd.setLift(ctx, { lift: 'Deadlift', progression: '3 week' })
    lines = []
    await cmd.workout(ctx, { name: 'Pull' })
    expect(lines[0]).toBe('Pull · week 1/3 · cycle 1 (lb)')
    expect(lines[1]).toBe('  Deadlift [TM 315]: 220×5, 250×5+, —×5 ×3')
  })

  it('delete-workout removes its tab', async () => {
    await cmd.deleteWorkout(ctx, { name: 'pull' })
    expect(snap().workouts.map((w) => w.name)).toEqual(['Squat day', 'Upper'])
    expect(findTab(db.book, 'Pull')).toBeUndefined()
  })

  it('dump prints a tab with row numbers', async () => {
    await cmd.dump(ctx, { tab: 'pull' })
    expect(lines).toEqual(['  1: Days | Fri', '  2: Every | 1 week', '  4: Exercise | Sets × Reps | Progression | Max | Notes', '  5: Deadlift | 1x5, 2x5 | +10 | 315', '  6: Hanging Leg Raise | 3x15'])
  })

  it('old-format sheets: commands ask to convert, migrate converts and leaves the old tabs', async () => {
    db.book = {
      tabs: [
        tab('Settings', [['key', 'value'], ['unit', 'lb']], 1),
        tab('Lifts', [['lift', 'progression', 'training_max', 'increment'], ['Squat', 'cycle', 300, 10]], 2),
        tab('Workouts', [['workout', 'days', 'every', 'start', 'active', 'cycle', 'week'], ['Legs', 'mon', 1, '', 'TRUE', 1, 1]], 3),
        tab('Exercises', [['workout', 'week', 'order', 'lift', 'sets', 'reps', 'pct'], ['Legs', '', 1, 'Squat', 5, 5, 75]], 4),
        tab('Log', [['timestamp', 'date', 'session_id', 'workout', 'cycle', 'week', 'lift', 'set_no', 'target_weight', 'target_reps', 'actual_weight', 'actual_reps', 'amrap', 'notes']], 5),
      ],
    }
    await expect(cmd.status(ctx)).rejects.toThrow(/migrate/)
    await cmd.migrate({ ...ctx, dryRun: true })
    expect(findTab(db.book, 'Legs')).toBeUndefined()
    await cmd.migrate(ctx)
    expect(snap().workouts.map((w) => [w.name, w.days])).toEqual([['Legs', [1]]])
    expect(rowsOf('Legs')).toEqual([['Squat', '5x5 @75%', '', 300]])
    expect(findTab(db.book, 'Exercises')!.values).toHaveLength(2)
    lines = []
    await cmd.migrate(ctx)
    expect(lines).toEqual(['Nothing to convert.'])
  })

  it('similar and exercises work without Google', async () => {
    await cmd.similar(ctx, { lift: 'Leg Curl' })
    expect(lines[0]).toMatch(/^Leg Curl ≈ Lying Leg Curls/)
    expect(lines[1]).toMatch(/Seated Leg Curl/)
  })
})
