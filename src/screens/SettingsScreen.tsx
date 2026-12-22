import { useMemo, useState } from 'react'
import { useApp } from '../store'
import type { Progression, Settings, Snapshot, Unit, Workout } from '../lib/types'
import { findLift, waveLength } from '../lib/plan'
import { applyWorkoutPatch, newWorkout, num, TABS, UNIT_DEFAULTS, type LiftPatch, type WorkoutPatch } from '../lib/sheetSchema'
import { sundayOf, todayIso } from '../lib/calendar'
import type { QueueOp } from '../lib/offlineQueue'
import { formatWeight } from '../lib/weights'
import { sheetUrl } from '../lib/google/sheets'
import { discardHead } from '../lib/offlineQueue'
import { Banner, Button } from '../components/Banner'

interface LiftForm {
  lift: string
  progression: Progression
  tm: string
  inc: string
  origProgression: Progression
  origTm: number | null
  origInc: number
  inSheet: boolean
}

function liftForms(snapshot: Snapshot): LiftForm[] {
  const forms: LiftForm[] = snapshot.lifts.map((l) => ({
    lift: l.lift,
    progression: l.progression,
    tm: l.trainingMax != null ? formatWeight(l.trainingMax) : '',
    inc: formatWeight(l.increment),
    origProgression: l.progression,
    origTm: l.trainingMax,
    origInc: l.increment,
    inSheet: true,
  }))
  // Lifts that programs take a percentage of but that have no row in Lifts yet.
  for (const r of snapshot.plan) {
    if (r.pct == null) continue
    const name = r.baseLift || r.lift
    if (!findLift(snapshot.lifts, name) && !forms.some((f) => f.lift.toLowerCase() === name.toLowerCase())) {
      forms.push({ lift: name, progression: 'cycle', tm: '', inc: '0', origProgression: 'cycle', origTm: null, origInc: 0, inSheet: false })
    }
  }
  return forms
}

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

    const { ops: workoutOps, local: workoutLocal, problem } = workoutChanges(workouts)
    if (problem) {
      setMessage(problem)
      return
    }

    const patches: LiftPatch[] = []
    const history: { lift: string; old_tm: number | string; new_tm: number }[] = []
    for (const f of lifts) {
      const tm = num(f.tm)
      const inc = num(f.inc) ?? 0
      if (!f.inSheet && tm == null) continue
      const p: LiftPatch = { lift: f.lift }
      if (tm != null && tm !== f.origTm) {
        p.trainingMax = tm
        history.push({ lift: f.lift, old_tm: f.origTm ?? '', new_tm: tm })
      }
      if (inc !== f.origInc || !f.inSheet) p.increment = inc
      if (f.progression !== f.origProgression || !f.inSheet) p.progression = f.progression
      if (p.trainingMax !== undefined || p.increment !== undefined || p.progression !== undefined) patches.push(p)
    }

    if (!settingsChanged && patches.length === 0 && workoutOps.length === 0) {
      setMessage('Nothing changed.')
      return
    }
    const date = new Date().toLocaleDateString('en-CA')
    commit(
      [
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
        ...(patches.length ? [{ type: 'lifts' as const, patches }] : []),
        ...(history.length
          ? [{ type: 'append' as const, tab: TABS.tmHistory, objects: history.map((h) => ({ date, ...h, reason: 'manual' })) }]
          : []),
        ...workoutOps,
      ],
      (snap) => {
        const updated = snap.lifts.map((l) => {
          const p = patches.find((x) => x.lift.toLowerCase() === l.lift.toLowerCase())
          return p
            ? {
                ...l,
                trainingMax: p.trainingMax ?? l.trainingMax,
                increment: p.increment ?? l.increment,
                progression: p.progression ?? l.progression,
              }
            : l
        })
        for (const p of patches) {
          if (!findLift(updated, p.lift)) {
            updated.push({
              lift: p.lift,
              progression: p.progression ?? 'cycle',
              trainingMax: p.trainingMax ?? null,
              increment: p.increment ?? 0,
              notes: '',
            })
          }
        }
        return workoutLocal({ ...snap, settings: newSettings, lifts: updated })
      },
    )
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
          <b>Cycle</b>: TM-based percentages, + added when a workout finishes its wave (5/3/1). <b>Reps</b>: the weight is
          your top set (100% in a workout), + added each time you hit all its reps.
        </p>
        <div className="grid grid-cols-[1fr_6rem_5rem] items-center gap-2 text-sm">
          <span className="text-xs font-medium text-muted">Lift</span>
          <span className="text-xs font-medium text-muted">Weight ({unit})</span>
          <span className="text-xs font-medium text-muted">+ increment</span>
          {lifts.map((f, i) => (
            <LiftRow key={f.lift} f={f} input={input} onChange={(p) => setLifts(lifts.map((x, j) => (j === i ? { ...x, ...p } : x)))} />
          ))}
        </div>
        <p className="mt-3 text-xs text-faint">
          To add a lift, give it a row in the Lifts tab, or use it with a % in a workout and it will show up here.
        </p>
      </section>

      <section className="card p-4" aria-label="workouts">
        <h2 className="mb-1 text-lg font-bold">Workouts</h2>
        <p className="mb-3 text-xs text-faint">
          Each workout repeats on its days. Its exercises are edited from Today (✎ Edit) or in the Exercises tab; a
          workout with week numbers there has a wave that moves on each time you do it.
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
                  if (f.orig && !confirm(`Delete ${f.orig.name} and its exercises? (Logged sessions stay in the Log.)`)) return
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
              setWorkouts([...workouts, { ...formOf(newWorkout(newName.trim(), { days: [] })), orig: null }])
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
          Workouts and their schedules are in the <b>Workouts</b> tab; what you do in each is in <b>Exercises</b> (workout,
          week, order, lift, sets, reps, pct, amrap, weight, base_lift, notes; a blank week means every week). After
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
      <span className={`font-semibold ${f.inSheet ? '' : 'text-warn'}`}>
        {f.lift}
        {!f.inSheet && <span className="block text-xs font-medium text-warn">missing TM</span>}
        <select
          aria-label={`${f.lift} progression`}
          className="field mt-1 block rounded-lg px-1.5 py-0.5 text-xs font-medium text-muted"
          value={f.progression}
          onChange={(e) => onChange({ progression: e.target.value as Progression })}
        >
          <option value="cycle">cycle (TM %)</option>
          <option value="reps">reps (top set)</option>
        </select>
      </span>
      <input className={input} inputMode="decimal" value={f.tm} onChange={(e) => onChange({ tm: e.target.value })} />
      <input className={input} inputMode="decimal" value={f.inc} onChange={(e) => onChange({ inc: e.target.value })} />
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

/** Queue ops + local effect for the Workouts section's changes. */
function workoutChanges(forms: WorkoutFormState[]): {
  ops: QueueOp[]
  local: (s: Snapshot) => Snapshot
  problem?: string
} {
  const names = forms.filter((f) => !f.removed).map((f) => f.name.trim().toLowerCase())
  if (names.some((n) => !n)) return { ops: [], local: (s) => s, problem: 'Every workout needs a name.' }
  if (new Set(names).size !== names.length) return { ops: [], local: (s) => s, problem: 'Two workouts have the same name.' }
  const patches: WorkoutPatch[] = []
  const removed: string[] = []
  for (const f of forms) {
    const o = f.orig
    if (f.removed) {
      if (o) removed.push(o.name)
      continue
    }
    const name = f.name.trim()
    const p: WorkoutPatch = { name: o?.name ?? name }
    if (o && name !== o.name) p.rename = name
    if (!o || f.days.join() !== o.days.join()) p.days = [...f.days].sort()
    if (!o || f.every !== o.every) {
      p.every = f.every
      // "Every 2 weeks" counts from a start week: this one, unless it has one.
      if (f.every > 1 && !o?.start) p.start = sundayOf(todayIso())
    }
    if (!o || f.active !== o.active) p.active = f.active
    if (o && f.week !== o.week) p.week = f.week
    if (Object.keys(p).length > 1) patches.push(p)
  }
  const ops: QueueOp[] = [
    ...(patches.length ? [{ type: 'workouts' as const, patches }] : []),
    ...removed.map((name) => ({ type: 'deleteWorkout' as const, name })),
  ]
  const local = (s: Snapshot): Snapshot => {
    let workouts = s.workouts.filter((w) => !removed.includes(w.name))
    let plan = s.plan.filter((r) => !removed.includes(r.workout))
    let pins = s.pins
    for (const p of patches) {
      const i = workouts.findIndex((w) => w.name === p.name)
      if (i >= 0) workouts = workouts.map((w, j) => (j === i ? applyWorkoutPatch(w, p) : w))
      else workouts = [...workouts, applyWorkoutPatch(newWorkout(p.name), p)]
      if (p.rename) {
        plan = plan.map((r) => (r.workout === p.name ? { ...r, workout: p.rename! } : r))
        pins = pins.map((x) => (x.workout === p.name ? { ...x, workout: p.rename! } : x))
      }
    }
    return { ...s, workouts, plan, pins }
  }
  return { ops, local }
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
