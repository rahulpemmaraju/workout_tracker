import { useMemo, useState } from 'react'
import { useApp } from '../store'
import type { Lift, Settings, Snapshot, Unit, Workout } from '../lib/types'
import { waveLength } from '../lib/plan'
import { num, UNIT_DEFAULTS } from '../lib/sheetSchema'
import { nextOccurrenceOf, sundayOf, todayIso } from '../lib/calendar'
import { nextOp } from '../lib/cells'
import type { QueueOp } from '../lib/offlineQueue'
import { formatWeight } from '../lib/weights'
import { sheetUrl } from '../lib/google/sheets'
import { discardHead } from '../lib/offlineQueue'
import { Banner, Button } from '../components/Banner'

interface LiftForm {
  lift: string
  about: string
  tm: string
  origTm: number | null
}

function describeProgression(l: Lift): string {
  if (l.progression === 'cycle') return `${l.template}${l.increment ? ` · +${formatWeight(l.increment)} a cycle` : ''}`
  if (l.progression === 'reps') return `top set · +${formatWeight(l.increment)} when you hit its reps`
  return 'stays the same'
}

const liftForms = (snapshot: Snapshot): LiftForm[] =>
  snapshot.lifts.map((l) => ({ lift: l.lift, about: describeProgression(l), tm: l.trainingMax != null ? formatWeight(l.trainingMax) : '', origTm: l.trainingMax }))

export function SettingsScreen({ snapshot }: { snapshot: Snapshot }) {
  const { commit, refresh, syncing, spreadsheetId, signOut, queue } = useApp()
  const s = snapshot.settings

  const [unit, setUnit] = useState<Unit>(s.unit)
  const [roundTo, setRoundTo] = useState(formatWeight(s.roundTo))
  const [bar, setBar] = useState(formatWeight(s.barWeight))
  const [plates, setPlates] = useState(s.plates.join(', '))
  const initialWorkouts = useMemo(() => workoutForms(snapshot), [snapshot])
  const [workouts, setWorkouts] = useState(initialWorkouts)
  const [newName, setNewName] = useState('')
  const initialLifts = useMemo(() => liftForms(snapshot), [snapshot])
  const [lifts, setLifts] = useState(initialLifts)
  const [message, setMessage] = useState<string | null>(null)

  // When the snapshot changes (reload from sheet), reset the form.
  const [seen, setSeen] = useState(snapshot)
  if (seen !== snapshot) {
    setSeen(snapshot)
    setUnit(s.unit)
    setRoundTo(formatWeight(s.roundTo))
    setBar(formatWeight(s.barWeight))
    setPlates(s.plates.join(', '))
    setWorkouts(initialWorkouts)
    setLifts(initialLifts)
  }

  const changeUnit = (u: Unit) => {
    setUnit(u)
    const d = UNIT_DEFAULTS[u]
    setRoundTo(formatWeight(d.roundTo))
    setBar(formatWeight(d.barWeight))
    setPlates(d.plates.join(', '))
  }

  const save = () => {
    const parsedPlates = plates
      .split(/[,;\s]+/)
      .map((p) => num(p))
      .filter((p): p is number => p != null && p > 0)
    const newSettings: Settings = {
      ...s,
      unit,
      roundTo: num(roundTo) ?? s.roundTo,
      barWeight: num(bar) ?? s.barWeight,
      plates: parsedPlates.length ? parsedPlates : s.plates,
    }
    const settingsChanged =
      newSettings.unit !== s.unit ||
      newSettings.roundTo !== s.roundTo ||
      newSettings.barWeight !== s.barWeight ||
      newSettings.plates.join(',') !== s.plates.join(',')

    const { ops: workoutOps, problem } = workoutChanges(workouts, snapshot)
    if (problem) {
      setMessage(problem)
      return
    }

    const maxOps: QueueOp[] = []
    for (const f of lifts) {
      const tm = num(f.tm)
      if (tm != null && tm !== f.origTm) maxOps.push({ type: 'setMax', lift: f.lift, value: tm })
    }

    if (!settingsChanged && maxOps.length === 0 && workoutOps.length === 0) {
      setMessage('Nothing changed.')
      return
    }
    commit([
      ...(settingsChanged
        ? [{
            type: 'settings' as const,
            patch: {
              unit: newSettings.unit,
              round_to: newSettings.roundTo,
              bar_weight: newSettings.barWeight,
              plates: newSettings.plates.join(','),
            },
          }]
        : []),
      ...maxOps,
      ...workoutOps,
    ])
    setMessage('Saved.')
  }

  const input = 'field mt-0.5 w-full px-3 py-2 tabular-nums'

  return (
    <div className="space-y-6">
      {message && (
        <Banner tone="info" action={<Button variant="ghost" onClick={() => setMessage(null)}>OK</Button>}>
          {message}
        </Banner>
      )}

      <section className="card p-4">
        <h2 className="mb-1 text-lg font-bold">Lifts</h2>
        <p className="mb-3 text-xs text-faint">
          Lifts with a <b>Max</b> in the sheet. Its <b>Progression</b> column decides what happens to it: a wave from the
          Progressions tab (5/3/1: +increment after the wave), or <b>+5</b> (top set: +5 each time you hit all its reps).
        </p>
        <div className="grid grid-cols-[1fr_6rem] items-center gap-2 text-sm">
          <span className="text-xs font-medium text-muted">Lift</span>
          <span className="text-xs font-medium text-muted">Max ({unit})</span>
          {lifts.map((f, i) => (
            <LiftRow key={f.lift} f={f} input={input} onChange={(p) => setLifts(lifts.map((x, j) => (j === i ? { ...x, ...p } : x)))} />
          ))}
        </div>
        {lifts.length === 0 && <p className="text-sm text-muted">No lifts have a Max yet.</p>}
      </section>

      <section className="card p-4" aria-label="workouts">
        <h2 className="mb-1 text-lg font-bold">Workouts</h2>
        <p className="mb-3 text-xs text-faint">
          Each workout is a tab in the sheet and repeats on its days. Its exercises are edited from Today (✎ Edit) or
          in its tab. A workout with a wave (e.g. 5/3/1) moves on to the next week each time you do it.
        </p>
        <div className="space-y-3">
          {workouts.map((f, i) =>
            f.removed ? null : (
              <WorkoutForm
                key={f.key}
                f={f}
                length={waveLength(snapshot.plan, f.orig?.name ?? f.name)}
                onChange={(p) => setWorkouts(workouts.map((x, j) => (j === i ? { ...x, ...p } : x)))}
                onRemove={() => {
                  if (f.orig && !confirm(`Delete the ${f.orig.name} tab, with its exercises AND its logged sessions? To keep its history, turn it off instead.`)) return
                  setWorkouts(f.orig ? workouts.map((x, j) => (j === i ? { ...x, removed: true } : x)) : workouts.filter((_, j) => j !== i))
                }}
              />
            ),
          )}
        </div>
        <div className="mt-3 flex gap-2">
          <input
            className="field min-w-0 flex-1 px-3 py-2 text-sm"
            placeholder="New workout, e.g. Pull"
            aria-label="new workout name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <Button
            variant="secondary"
            disabled={!newName.trim()}
            onClick={() => {
              setWorkouts([...workouts, { ...formOf(blankWorkout(newName.trim())), orig: null }])
              setNewName('')
            }}
          >
            Add
          </Button>
        </div>
        <p className="mt-2 text-xs text-faint">New workouts start empty: open them on Today and add exercises.</p>
      </section>

      <section className="card p-4">
        <h2 className="mb-3 text-lg font-bold">Equipment</h2>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <label className="col-span-2">
            <span className="text-xs font-medium text-muted">Units</span>
            <select className={input} value={unit} onChange={(e) => changeUnit(e.target.value as Unit)}>
              <option value="lb">lb</option>
              <option value="kg">kg</option>
            </select>
            {unit !== s.unit && (
              <span className="mt-1 block text-xs font-medium text-warn">
                Switching units doesn't convert your training maxes. Update them too.
              </span>
            )}
          </label>
          <label>
            <span className="text-xs font-medium text-muted">Round to</span>
            <input className={input} inputMode="decimal" value={roundTo} onChange={(e) => setRoundTo(e.target.value)} />
          </label>
          <label>
            <span className="text-xs font-medium text-muted">Bar weight</span>
            <input className={input} inputMode="decimal" value={bar} onChange={(e) => setBar(e.target.value)} />
          </label>
          <label className="col-span-2">
            <span className="text-xs font-medium text-muted">Plates available (per size, comma-separated)</span>
            <input className={input} value={plates} onChange={(e) => setPlates(e.target.value)} />
          </label>
        </div>
      </section>

      <Button onClick={save} className="w-full py-3 text-base">
        Save changes
      </Button>

      <section className="card p-4 text-sm">
        <h2 className="mb-3 text-lg font-bold">Sheet</h2>
        <p className="mb-3 text-muted">
          Each workout is a tab: its days on top, then one row per exercise (Sets × Reps, Progression, Max, Notes) and one
          column per session. Write sets like <b>225x5, 205x8x3</b>. Waves are in the <b>Progressions</b> tab. After
          editing the sheet, reload here.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => void refresh()} disabled={syncing}>
            {syncing ? 'Reloading…' : 'Reload from sheet'}
          </Button>
          {spreadsheetId && (
            <a href={sheetUrl(spreadsheetId)} target="_blank" rel="noreferrer">
              <Button variant="secondary">Open in Google Sheets ↗</Button>
            </a>
          )}
        </div>
        {queue.pending > 0 && (
          <div className="mt-4">
            <Banner
              tone={queue.lastError ? 'error' : 'warn'}
              action={
                queue.lastError && (
                  <Button
                    variant="ghost"
                    onClick={() => confirm('Discard the oldest unsent change? It will never reach the sheet.') && discardHead()}
                  >
                    Discard
                  </Button>
                )
              }
            >
              {queue.pending} change{queue.pending === 1 ? '' : 's'} waiting to sync.
              {queue.lastError && <span className="block text-xs opacity-80">{queue.lastError.message}</span>}
            </Banner>
          </div>
        )}
      </section>

      {snapshot.warnings.length > 0 && (
        <section className="card p-4 text-sm">
          <h2 className="mb-2 text-lg font-bold">Sheet warnings</h2>
          <ul className="list-disc space-y-1 pl-5 text-warn">
            {snapshot.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </section>
      )}

      <Button
        variant="ghost"
        className="w-full"
        onClick={() => {
          if (queue.pending > 0 && !confirm('You have unsynced changes. Sign out anyway?')) return
          signOut()
        }}
      >
        Sign out
      </Button>
    </div>
  )
}

function LiftRow({ f, input, onChange }: { f: LiftForm; input: string; onChange: (p: Partial<LiftForm>) => void }) {
  return (
    <>
      <span className="font-semibold">
        {f.lift}
        <span className="block text-xs font-medium text-muted">{f.about}</span>
      </span>
      <input className={input} inputMode="decimal" aria-label={`${f.lift} max`} value={f.tm} onChange={(e) => onChange({ tm: e.target.value })} />
    </>
  )
}

// ---------- workouts ----------

interface WorkoutFormState {
  key: string
  name: string
  days: number[]
  every: number
  active: boolean
  week: number
  orig: Workout | null
  removed?: boolean
}

let formSeq = 0
const formOf = (w: Workout): WorkoutFormState => ({
  key: `w${++formSeq}`,
  name: w.name,
  days: w.days,
  every: w.every,
  active: w.active,
  week: w.week,
  orig: w,
})
const workoutForms = (s: Snapshot) => s.workouts.map(formOf)

const blankWorkout = (name: string): Workout => ({ name, days: [], every: 1, start: '', active: true, cycle: 1, week: 1, notes: '' })

/** Sheet changes for the Workouts section. */
function workoutChanges(forms: WorkoutFormState[], snapshot: Snapshot): { ops: QueueOp[]; problem?: string } {
  const names = forms.filter((f) => !f.removed).map((f) => f.name.trim().toLowerCase())
  if (names.some((n) => !n)) return { ops: [], problem: 'Every workout needs a name.' }
  if (new Set(names).size !== names.length) return { ops: [], problem: 'Two workouts have the same name.' }
  const ops: QueueOp[] = []
  for (const f of forms) {
    const o = f.orig
    if (f.removed) {
      if (o) ops.push({ type: 'deleteWorkout', name: o.name })
      continue
    }
    const name = f.name.trim()
    const start = f.every > 1 && !o?.start ? sundayOf(todayIso()) : undefined // "every 2 weeks" counts from this week
    if (!o) {
      ops.push({ type: 'addWorkout', name, days: [...f.days].sort(), every: f.every, ...(start ? { start } : {}), active: f.active })
      continue
    }
    if (name !== o.name) ops.push({ type: 'renameWorkout', from: o.name, to: name })
    const sched: Extract<QueueOp, { type: 'schedule' }> = { type: 'schedule', workout: name }
    if (f.days.join() !== o.days.join()) sched.days = [...f.days].sort()
    if (f.every !== o.every) {
      sched.every = f.every
      if (start) sched.start = start
    }
    if (f.active !== o.active) sched.active = f.active
    if (Object.keys(sched).length > 2) ops.push(sched)
    if (f.week !== o.week) ops.push({ ...nextOp(snapshot, o.name, f.week, { date: o.nextDate ?? nextOccurrenceOf(snapshot, o.name)?.occ.date ?? null }), workout: name } as QueueOp)
  }
  return { ops }
}

function WorkoutForm({
  f,
  length,
  onChange,
  onRemove,
}: {
  f: WorkoutFormState
  length: number
  onChange: (p: Partial<WorkoutFormState>) => void
  onRemove: () => void
}) {
  return (
    <div className={`rounded-2xl border-2 border-line p-3 ${f.active ? 'bg-well/50' : 'bg-well/20 opacity-70'}`} aria-label={`workout ${f.name}`}>
      <div className="mb-2 flex items-center gap-2">
        <input
          aria-label="workout name"
          className="field min-w-0 flex-1 px-2 py-1.5 text-sm font-semibold"
          value={f.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
        <label className="flex items-center gap-1 text-xs font-medium text-muted">
          <input type="checkbox" className="accent-accent" checked={f.active} onChange={(e) => onChange({ active: e.target.checked })} />
          on
        </label>
        <button aria-label={`delete ${f.name}`} onClick={onRemove} className="h-8 w-8 rounded-lg text-faint hover:bg-black/5">
          🗑
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1">
        {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => {
          const on = f.days.includes(i)
          return (
            <button
              key={i}
              aria-label={`${f.name} ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][i]}`}
              aria-pressed={on}
              onClick={() => onChange({ days: on ? f.days.filter((x) => x !== i) : [...f.days, i] })}
              className={`press rounded-xl border-2 border-line py-1.5 text-sm font-bold ${on ? 'bg-accent text-on-accent shadow-toon-sm' : 'bg-card text-faint'}`}
            >
              {d}
            </button>
          )
        })}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <label className="flex items-center gap-1">
          every
          <select
            aria-label={`${f.name} every`}
            className="field px-1 py-1"
            value={f.every}
            onChange={(e) => onChange({ every: Number(e.target.value) })}
          >
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? 'week' : `${n} weeks`}
              </option>
            ))}
          </select>
        </label>
        {length > 1 && f.orig && (
          <label className="flex items-center gap-1">
            next: week
            <select aria-label={`${f.name} next week`} className="field px-1 py-1" value={f.week} onChange={(e) => onChange({ week: Number(e.target.value) })}>
              {Array.from({ length }, (_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1}
                </option>
              ))}
            </select>
            of {length} · cycle {f.orig.cycle}
          </label>
        )}
        {f.days.length === 0 && <span className="font-medium text-warn">no days: never scheduled</span>}
      </div>
    </div>
  )
}
