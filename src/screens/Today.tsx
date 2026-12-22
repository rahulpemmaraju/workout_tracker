import { useEffect, useMemo, useState } from 'react'
import { useApp } from '../store'
import type { Cell, LoggedSession, PlanRow, Snapshot, WorkoutRef } from '../lib/types'
import {
  cycleLiftsOf, groupRows, nextWeek, resolveDay, waveLength, weekView, type PlannedExercise, type PlannedSet,
} from '../lib/plan'
import { nextPlanned, plannedOn, refOf, todayIso, todayView, waveLabel, type Planned } from '../lib/calendar'
import { evaluateRepProgression, proposeTmBumps, type TmChange } from '../lib/progression'
import type { QueueOp } from '../lib/offlineQueue'
import { formatWeight } from '../lib/weights'
import { lastTime, summarizeSets } from '../lib/format'
import { hasProgress, loadSession, newSession, saveSession, setKey, type Session, type SetLog } from '../lib/session'
import { applyWorkoutPatch, num, TABS } from '../lib/sheetSchema'
import {
  addExercise, addSet, applyWorkoutEdit, editedFrom, editSet, moveExercise, removeExercise, removeSet, sameAsPlan,
  shiftLogged, type SetChange, type WorkoutEdit,
} from '../lib/workoutEdit'
import { PlateBar } from '../components/PlateBar'
import { Banner, Button } from '../components/Banner'
import { CycleCompleteModal } from '../components/CycleCompleteModal'
import { SwapModal, type SwapChoice } from '../components/SwapModal'
import { ExercisePicker } from '../components/ExercisePicker'
import { LoggedSummary } from '../components/LoggedSummary'

const PENDING_CYCLE_KEY = 'wt.pendingCycle'
const norm = (s: string) => s.trim().toLowerCase()
const prettyDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

export interface DefaultWorkout {
  ref: WorkoutRef
  /** When it's scheduled (today, or the next date), or null if it isn't. */
  when: string | null
}

/** What Today opens on: a workout scheduled today, else the next one coming up. */
export function defaultWorkout(s: Snapshot, today = todayIso()): DefaultWorkout | null {
  const byName = (n: string) => s.workouts.find((w) => norm(w.name) === norm(n))
  const todays = plannedOn(s, today, today)[0] ?? nextPlanned(s, today)
  const w = todays && byName(todays.occ.workout)
  if (w) return { ref: refOf(w), when: todays.occ.date }
  const fallback = s.workouts.find((x) => x.active) ?? s.workouts[0]
  return fallback ? { ref: refOf(fallback), when: null } : null
}

const sessionFor = (r: WorkoutRef) => newSession(r.workout, r.cycle, r.week)
const sameRef = (s: Session, r: WorkoutRef) => norm(s.workout) === norm(r.workout) && s.cycle === r.cycle && s.week === r.week

interface PendingCycle {
  workout: string
  cycle: number
  proposals: TmChange[]
}

export function Today({ snapshot }: { snapshot: Snapshot }) {
  // Shown above either view: what finishing a workout did (it unmounts the workout screen).
  const [flash, setFlash] = useState<string | null>(null)
  const [, rerender] = useState(0)
  const def = defaultWorkout(snapshot)
  if (!def) {
    return (
      <div className="card p-4 text-sm">
        <p className="font-semibold">No workouts yet.</p>
        <p className="mt-1 text-muted">Add one under Settings → Workouts, or in the Workouts and Exercises tabs of the sheet.</p>
      </div>
    )
  }
  const stored = loadSession()
  const busy = !!stored?.manual || hasProgress(stored) || localStorage.getItem(PENDING_CYCLE_KEY) != null
  const view = todayView(snapshot, busy)
  const start = (ref: WorkoutRef) => {
    saveSession({ ...sessionFor(ref), manual: true })
    setFlash(null)
    rerender((n) => n + 1)
  }
  // Leaving a workout picked by hand (nothing logged in it) goes back to today's overview.
  const close = () => {
    saveSession(null)
    rerender((n) => n + 1)
  }
  const overviewWouldShow = todayView(snapshot, false).kind === 'overview'
  return (
    <div>
      {flash && (
        <Banner tone="info" action={<Button variant="ghost" onClick={() => setFlash(null)}>OK</Button>}>
          <span className="whitespace-pre-line">{flash}</span>
        </Banner>
      )}
      {view.kind === 'workout' ? (
        <WorkoutScreen snapshot={snapshot} def={def} onFinished={setFlash} onClose={overviewWouldShow ? close : undefined} />
      ) : (
        <TodayOverview snapshot={snapshot} done={view.done} next={view.next} onStart={start} />
      )}
    </div>
  )
}

function TodayOverview({
  snapshot,
  done,
  next,
  onStart,
}: {
  snapshot: Snapshot
  done: LoggedSession[]
  next: Planned | null
  onStart: (ref: WorkoutRef) => void
}) {
  const today = todayIso()
  const nextToday = next?.occ.date === today
  const nextWave = next ? waveLabel(snapshot, next.ref) : ''
  return (
    <div className="space-y-5">
      <section className="card p-4">
        <h2 className="mb-2 text-lg font-bold">{done.length ? 'Done today' : 'Rest day'}</h2>
        {done.length ? (
          <div className="space-y-4">
            {done.map((s) => (
              <LoggedSummary key={s.id} s={s} snapshot={snapshot} />
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted">Nothing scheduled today.</p>
        )}
      </section>
      {next && (
        <section className="card p-4">
          <p className="text-xs font-medium text-muted">
            {nextToday ? 'Also today' : `Next up · ${prettyDate(next.occ.date)}`}
          </p>
          <p className="mb-3 text-lg font-bold">
            {next.occ.workout}
            {nextWave && <span className="ml-2 text-sm font-medium text-muted">{nextWave}</span>}
          </p>
          <Button variant={nextToday ? 'primary' : 'secondary'} onClick={() => onStart(next.ref)}>
            {nextToday ? `Start ${next.occ.workout}` : 'Start it now'}
          </Button>
        </section>
      )}
      <p className="text-center text-xs text-faint">To do a different workout, pick it on the Calendar and press Start.</p>
    </div>
  )
}

function WorkoutScreen({
  snapshot,
  def,
  onFinished,
  onClose,
}: {
  snapshot: Snapshot
  def: DefaultWorkout
  /** Called with a summary once a workout is logged (or skipped) and the wave has moved on. */
  onFinished: (summary: string) => void
  /** Set when there's somewhere to go back to (today's overview). */
  onClose?: () => void
}) {
  const { commit } = useApp()
  const { settings, lifts, plan, workouts } = snapshot
  const today = todayIso()

  const [session, setSessionState] = useState<Session>(() => loadSession() ?? sessionFor(def.ref))
  const [pendingCycle, setPendingCycleState] = useState<PendingCycle | null>(() => {
    try {
      return JSON.parse(localStorage.getItem(PENDING_CYCLE_KEY) ?? 'null') as PendingCycle | null
    } catch {
      return null
    }
  })
  const setPendingCycle = (p: PendingCycle | null) => {
    setPendingCycleState(p)
    if (p) localStorage.setItem(PENDING_CYCLE_KEY, JSON.stringify(p))
    else localStorage.removeItem(PENDING_CYCLE_KEY)
  }
  const [saved, setSaved] = useState<string | null>(null)
  const [swapping, setSwapping] = useState<PlannedExercise | null>(null)
  const [editing, setEditing] = useState(false)
  const [adding, setAdding] = useState(false)
  const [savingScope, setSavingScope] = useState(false)

  const setSession = (s: Session) => {
    setSessionState(s)
    saveSession(s)
  }
  /** Functional update: an edit committed on blur and a click can land in the same tick. */
  const updateSession = (f: (s: Session) => Session) =>
    setSessionState((prev) => {
      const next = f(prev)
      saveSession(next)
      return next
    })

  // Follow the schedule when it changes (sheet edited, workout moved, another device), unless you
  // picked a workout yourself or already started this one.
  const defKey = `${def.ref.workout}|${def.ref.cycle}|${def.ref.week}`
  useEffect(() => {
    if (hasProgress(session) || pendingCycle || session.manual) return
    if (!sameRef(session, def.ref)) setSession(sessionFor(def.ref))
  }, [defKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const workout = workouts.find((w) => norm(w.name) === norm(session.workout))
  const length = waveLength(plan, session.workout)
  const view = useMemo(() => weekView(plan, session.workout, session.week), [plan, session.workout, session.week])
  const rows = session.rows ?? view
  const exercises = useMemo(
    () => resolveDay(rows, lifts, settings, snapshot.lastWeights, session.swaps),
    [rows, lifts, settings, snapshot.lastWeights, session.swaps],
  )
  const changed = !!session.rows && !sameAsPlan(session.rows, view)
  const scheduledToday = plannedOn(snapshot, today, today).some((p) => norm(p.occ.workout) === norm(session.workout))
  const isDefault = sameRef(session, def.ref)

  const confirmDiscard = () => !hasProgress(session) || confirm('Discard what you have logged or changed in this workout?')
  const jump = (name: string, week?: number) => {
    if (!confirmDiscard()) return
    const w = workouts.find((x) => x.name === name)
    if (!w) return
    setSession({ ...newSession(w.name, w.cycle, week ?? w.week), manual: true })
    setEditing(false)
  }
  const backToDefault = () => {
    if (!confirmDiscard()) return
    setSession(sessionFor(def.ref))
    setEditing(false)
  }

  const updateSet = (key: string, patch: Partial<SetLog>) =>
    updateSession((s) => {
      const cur = s.sets[key] ?? { done: false, weight: '', reps: '' }
      return { ...s, sets: { ...s.sets, [key]: { ...cur, ...patch } } }
    })

  // ---------- editing today's copy ----------

  const editRows = (f: (rows: PlanRow[]) => PlanRow[], sets?: (s: Session['sets']) => Session['sets']) =>
    updateSession((s) => ({ ...s, rows: f(s.rows ?? weekView(plan, s.workout, s.week)), sets: sets ? sets(s.sets) : s.sets }))

  const onAddSet = (ex: PlannedExercise) => editRows((r) => addSet(r, ex.key))
  const onRemoveSet = (ex: PlannedExercise, setNo: number) => {
    if (session.sets[setKey(ex.key, setNo)]?.done && !confirm(`Set ${setNo} of ${ex.lift} is checked. Remove it anyway?`)) return
    editRows((r) => removeSet(r, ex.key, setNo), (sets) => shiftLogged(sets, ex.key, setNo))
  }
  const onEditSet = (ex: PlannedExercise, setNo: number, change: SetChange) => editRows((r) => editSet(r, ex.key, setNo, change))
  const onMove = (ex: PlannedExercise, by: -1 | 1) => editRows((r) => moveExercise(r, ex.key, by))
  const onRemoveExercise = (ex: PlannedExercise) => {
    const logged = Object.entries(session.sets).some(([k, v]) => k.startsWith(`${ex.key}#`) && v.done)
    if (logged && !confirm(`Remove ${ex.lift}? Its checked sets won't be logged.`)) return
    updateSession((s) => {
      const swaps = { ...(s.swaps ?? {}) }
      delete swaps[ex.key]
      return {
        ...s,
        swaps,
        rows: removeExercise(s.rows ?? weekView(plan, s.workout, s.week), ex.key),
        sets: Object.fromEntries(Object.entries(s.sets).filter(([k]) => !k.startsWith(`${ex.key}#`))),
      }
    })
  }
  const onAddExercise = (lift: string) => {
    editRows((r) => addExercise(r, lift, session.workout).rows)
    setAdding(false)
    setEditing(true)
  }
  const resetEdits = () => {
    if (!confirm(`Undo today's changes and go back to ${session.workout} as planned?`)) return
    setSession({ ...session, rows: undefined, swaps: {}, sets: {} })
  }

  const saveToWorkout = (allWeeks: boolean) => {
    if (!session.rows) return
    const edit: WorkoutEdit = {
      workout: session.workout,
      week: session.week,
      allWeeks,
      original: view,
      edited: editedFrom(session.rows, view),
    }
    const applied = applyWorkoutEdit(plan, edit)
    commit([{ type: 'editWorkout', edit }], (snap) => ({ ...snap, plan: applyWorkoutEdit(snap.plan, edit).plan }))
    // Today's rows keep their exercise ids (so logged sets stay put) and now match the plan.
    const weeks = (ws: number[]) => `week${ws.length === 1 ? '' : 's'} ${ws.join(', ')}`
    setSaved(
      [
        length > 1 ? `Saved to ${session.workout}, ${weeks(applied.weeks)}.` : `Saved to ${session.workout}.`,
        ...[...applied.kept].map(([lift, ws]) => `${lift} is different in ${weeks(ws)}, so it was left as is there.`),
      ].join('\n'),
    )
    setSavingScope(false)
    setEditing(false)
  }

  // ---------- finishing ----------

  const finish = () => {
    setEditing(false)
    const timestamp = new Date().toISOString()
    const logRows: Record<string, Cell>[] = []
    for (const ex of exercises) {
      for (const s of ex.sets) {
        const log = session.sets[setKey(ex.key, s.setNo)]
        if (!log?.done) continue
        logRows.push({
          timestamp,
          date: today,
          session_id: session.id,
          workout: session.workout,
          cycle: session.cycle,
          week: session.week,
          lift: ex.lift,
          set_no: s.setNo,
          target_weight: s.targetWeight ?? '',
          target_reps: s.amrap ? `${s.reps}+` : s.reps,
          actual_weight: num(log.weight) ?? s.defaultWeight ?? '',
          actual_reps: num(log.reps) ?? num(s.reps) ?? s.reps,
          amrap: s.amrap ? 'TRUE' : '',
          notes: [logRows.length === 0 ? session.notes : '', ex.swappedFrom ? `instead of ${ex.swappedFrom}` : '']
            .filter(Boolean)
            .join(' · '),
        })
      }
    }
    if (logRows.length === 0 && !confirm(`No sets are checked. Skip this ${session.workout} and move on?`)) return

    const logged: LoggedSession | null = logRows.length
      ? {
          workout: session.workout,
          cycle: session.cycle,
          week: session.week,
          id: session.id,
          date: today,
          notes: session.notes,
          sets: logRows.map((r) => ({
            lift: String(r.lift),
            setNo: Number(r.set_no),
            targetWeight: num(r.target_weight),
            targetReps: String(r.target_reps),
            weight: num(r.actual_weight),
            reps: num(r.actual_reps),
            amrap: r.amrap === 'TRUE',
          })),
        }
      : null
    const ops: QueueOp[] = logRows.length ? [{ type: 'append', tab: TABS.log, objects: logRows }] : []

    // "reps" lifts: add weight if every top set hit its reps.
    const repResults = evaluateRepProgression(
      exercises,
      (ex, setNo) => {
        const l = session.sets[setKey(ex.key, setNo)]
        const set = ex.sets.find((x) => x.setNo === setNo)
        if (!l || !set) return undefined
        return { done: l.done, weight: num(l.weight) ?? set.defaultWeight, reps: num(l.reps) ?? num(set.reps) }
      },
      lifts,
    )
    const bumped = repResults.filter((r) => r.newTm !== r.oldTm)
    if (bumped.length) {
      ops.push(
        { type: 'lifts', patches: bumped.map((r) => ({ lift: r.lift, trainingMax: r.newTm })) },
        {
          type: 'append',
          tab: TABS.tmHistory,
          objects: bumped.map((r) => ({ date: today, lift: r.lift, old_tm: r.oldTm ?? '', new_tm: r.newTm, reason: `top set hit: ${r.detail}` })),
        },
      )
    }

    // The workout's wave moves on. At the end of it, its cycle lifts' TM bumps are offered first.
    const next = nextWeek(session.week, session.cycle, length)
    const proposals = next.cycleComplete ? proposeTmBumps(lifts, cycleLiftsOf(plan, session.workout, lifts)) : []
    const holdForBumps = next.cycleComplete && proposals.length > 0
    const position = { name: workout?.name ?? session.workout, week: next.week, cycle: next.cycle }
    const moves = !!workout && !holdForBumps && (workout.week !== next.week || workout.cycle !== next.cycle)
    if (moves) ops.push({ type: 'workouts', patches: [position] })

    const local = (s: Snapshot): Snapshot => {
      const lastWeights = { ...s.lastWeights }
      const manual = new Map<string, number[]>()
      for (const r of logRows) {
        if (r.target_weight !== '' || typeof r.actual_weight !== 'number') continue
        const k = String(r.lift).toLowerCase()
        manual.set(k, [...(manual.get(k) ?? []), r.actual_weight])
      }
      for (const [k, w] of manual) lastWeights[k] = w
      return {
        ...s,
        lastWeights,
        sessions: logged ? [...s.sessions, logged] : s.sessions,
        lifts: s.lifts.map((l) => {
          const b = bumped.find((x) => x.lift === l.lift)
          return b ? { ...l, trainingMax: b.newTm } : l
        }),
        workouts: moves ? s.workouts.map((w) => (w.name === position.name ? applyWorkoutPatch(w, position) : w)) : s.workouts,
      }
    }
    commit(ops, local)
    if (holdForBumps) {
      setSession(sessionFor({ workout: session.workout, cycle: session.cycle, week: session.week })) // logged; cleared until the bumps are settled
      setPendingCycle({ workout: position.name, cycle: session.cycle, proposals })
    } else {
      const d = defaultWorkout(local(snapshot))
      setSession(sessionFor(d?.ref ?? { workout: session.workout, cycle: next.cycle, week: next.week }))
    }
    const progressLines = repResults.map((r) =>
      r.hit && r.newTm !== r.oldTm
        ? `${r.lift}: ${r.detail}. Next time ${formatWeight(r.newTm)} (+${formatWeight(r.newTm - (r.oldTm ?? 0))}).`
        : `${r.lift}: ${r.detail}. Staying at ${formatWeight(r.oldTm ?? 0)}.`,
    )
    onFinished(
      [
        logRows.length ? `Logged ${logRows.length} set${logRows.length === 1 ? '' : 's'} of ${session.workout}.` : `${session.workout} skipped.`,
        ...(next.cycleComplete && !holdForBumps ? [`${session.workout}: cycle ${next.cycle} starts next time.`] : []),
        ...progressLines,
      ].join('\n'),
    )
  }

  const completeCycle = (changes: TmChange[]) => {
    if (!pendingCycle) return
    const cycle = pendingCycle.cycle + 1
    const applied = changes.filter((c) => c.newTm !== c.oldTm)
    const position = { name: pendingCycle.workout, cycle, week: 1 }
    const local = (s: Snapshot): Snapshot => ({
      ...s,
      lifts: s.lifts.map((l) => {
        const c = applied.find((a) => a.lift === l.lift)
        return c ? { ...l, trainingMax: c.newTm } : l
      }),
      workouts: s.workouts.map((w) => (norm(w.name) === norm(position.name) ? applyWorkoutPatch(w, position) : w)),
    })
    commit(
      [
        ...(applied.length
          ? [
              { type: 'lifts' as const, patches: applied.map((c) => ({ lift: c.lift, trainingMax: c.newTm })) },
              {
                type: 'append' as const,
                tab: TABS.tmHistory,
                objects: applied.map((c) => ({
                  date: today, lift: c.lift, old_tm: c.oldTm ?? '', new_tm: c.newTm, reason: `${pendingCycle.workout} cycle ${cycle - 1} complete`,
                })),
              },
            ]
          : []),
        { type: 'workouts', patches: [position] },
      ],
      local,
    )
    const d = defaultWorkout(local(snapshot))
    setSession(sessionFor(d?.ref ?? { workout: position.name, cycle, week: 1 }))
    setPendingCycle(null)
    onFinished(`${pendingCycle.workout}: cycle ${cycle} starts next time.`)
  }

  // ---------- swaps ----------

  const withoutSets = (s: Session, key: string) =>
    Object.fromEntries(Object.entries(s.sets).filter(([k]) => !k.startsWith(`${key}#`)))

  const applySwap = (ex: PlannedExercise, c: SwapChoice) => {
    const original = ex.swappedFrom ?? ex.lift
    const swaps = { ...(session.swaps ?? {}) }
    if (c.scope === 'today') {
      if (norm(c.to) === norm(original)) delete swaps[ex.key]
      else swaps[ex.key] = c.to
      setSession({ ...session, swaps, sets: withoutSets(session, ex.key) })
      setSaved(`${c.to} instead of ${original} for this workout.`)
    } else {
      const rename = { from: original, to: c.to, ...(c.scope === 'workout' ? { workout: session.workout } : {}) }
      const ops: QueueOp[] = [{ type: 'renameLift', rename }]
      if (c.newLift) ops.push({ type: 'lifts', patches: [{ ...c.newLift, trainingMax: c.newLift.trainingMax ?? undefined }] })
      const renamed = (r: PlanRow) =>
        norm(r.lift) === norm(original) && (rename.workout == null || norm(r.workout) === norm(rename.workout)) ? { ...r, lift: c.to } : r
      commit(ops, (snap) => ({
        ...snap,
        plan: snap.plan.map(renamed),
        lifts: c.newLift && !snap.lifts.some((l) => norm(l.lift) === norm(c.to)) ? [...snap.lifts, { ...c.newLift, notes: '' }] : snap.lifts,
      }))
      delete swaps[ex.key]
      setSession({ ...session, swaps, rows: session.rows?.map(renamed), sets: withoutSets(session, ex.key) })
      setSaved(`${original} → ${c.to} ${c.scope === 'workout' ? `in ${session.workout}` : 'in every workout'}.`)
    }
    setSwapping(null)
  }

  const undoSwap = (ex: PlannedExercise) => {
    const swaps = { ...(session.swaps ?? {}) }
    delete swaps[ex.key]
    setSession({ ...session, swaps, sets: withoutSets(session, ex.key) })
  }

  // The row behind each set, for the set editor.
  const rowOfSet = useMemo(() => {
    const m = new Map<string, PlanRow>()
    for (const g of groupRows(rows)) {
      let n = 0
      for (const r of g.rows) for (let i = 0; i < r.sets; i++) m.set(setKey(g.key, ++n), r)
    }
    return m
  }, [rows])

  const doneCount = Object.values(session.sets).filter((s) => s.done).length
  const totalSets = exercises.reduce((n, e) => n + e.sets.length, 0)
  const status = scheduledToday
    ? 'Today'
    : isDefault && def.when
      ? `Next up: ${prettyDate(def.when)}`
      : workout && !workout.active
        ? 'Turned off in Settings'
        : workout?.days.length
          ? 'Not scheduled today'
          : 'No set days'

  return (
    <div>
      {saved && (
        <Banner tone="info" action={<Button variant="ghost" onClick={() => setSaved(null)}>OK</Button>}>
          <span className="whitespace-pre-line">{saved}</span>
        </Banner>
      )}

      <div className="card mb-5 p-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <select
            aria-label="workout"
            className="field min-w-0 flex-1 px-2 py-2 font-semibold"
            value={workout?.name ?? session.workout}
            onChange={(e) => jump(e.target.value)}
          >
            {!workout && <option>{session.workout}</option>}
            {workouts.map((w) => (
              <option key={w.name} value={w.name}>
                {w.name}
                {w.active ? '' : ' (off)'}
              </option>
            ))}
          </select>
          {length > 1 && (
            <select
              aria-label="wave week"
              className="field px-2 py-2 font-semibold"
              value={session.week}
              onChange={(e) => jump(session.workout, Number(e.target.value))}
            >
              {Array.from({ length }, (_, i) => (
                <option key={i} value={i + 1}>
                  Week {i + 1} of {length}
                </option>
              ))}
            </select>
          )}
          <button
            onClick={() => setEditing(!editing)}
            aria-pressed={editing}
            className={`press rounded-full border-2 border-line px-3 py-1.5 text-sm font-semibold shadow-toon-sm ${editing ? 'bg-accent text-on-accent' : 'bg-card'}`}
          >
            {editing ? '✓ Done' : '✎ Edit'}
          </button>
        </div>
        <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted">
          <span>
            {length > 1 && <>Cycle {session.cycle} · </>}
            <span className={scheduledToday ? 'font-semibold text-accent' : ''}>{status}</span>
          </span>
          {onClose ? (
            <button className="text-right font-semibold text-accent underline" onClick={() => confirmDiscard() && onClose()}>
              ← back to today
            </button>
          ) : !isDefault && (
            <button className="text-right font-semibold text-accent underline" onClick={backToDefault}>
              back to {def.ref.workout}
              {def.when === today ? ' (today)' : ''}
            </button>
          )}
        </div>
        {!workout && <p className="mt-2 text-xs font-medium text-warn">"{session.workout}" isn't in the Workouts tab any more.</p>}
      </div>

      {changed && (
        <div className="card mb-5 border-dashed p-3 text-sm" role="region" aria-label="unsaved changes">
          {!savingScope ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 font-medium">Changed for today only.</span>
              <Button onClick={() => (length > 1 ? setSavingScope(true) : saveToWorkout(false))}>Save to {session.workout}</Button>
              <Button variant="ghost" onClick={resetEdits}>
                Reset
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="font-medium">Save to {session.workout} for…</p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => saveToWorkout(true)}>All {length} weeks</Button>
                <Button variant="secondary" onClick={() => saveToWorkout(false)}>
                  Only week {session.week}
                </Button>
                <Button variant="ghost" onClick={() => setSavingScope(false)}>
                  Cancel
                </Button>
              </div>
              <p className="text-xs text-muted">
                All weeks: an exercise you changed is only changed in weeks where it's the same as this week's, so 5/3/1
                waves stay as they are.
              </p>
            </div>
          )}
        </div>
      )}

      {exercises.length === 0 && <p className="mb-4 text-muted">No exercises yet.</p>}

      {exercises.map((ex, i) => (
        <ExerciseCard
          key={ex.key}
          ex={ex}
          editing={editing}
          first={i === 0}
          last={i === exercises.length - 1}
          session={session}
          snapshot={snapshot}
          rowOfSet={rowOfSet}
          onUpdate={updateSet}
          onSwap={() => setSwapping(ex)}
          onUndoSwap={() => undoSwap(ex)}
          onAddSet={() => onAddSet(ex)}
          onRemoveSet={(n) => onRemoveSet(ex, n)}
          onEditSet={(n, c) => onEditSet(ex, n, c)}
          onMove={(by) => onMove(ex, by)}
          onRemove={() => onRemoveExercise(ex)}
        />
      ))}

      <button
        onClick={() => setAdding(true)}
        className="press mb-5 w-full rounded-2xl border-2 border-dashed border-line bg-card/60 py-3 text-sm font-semibold text-muted"
      >
        + Add exercise
      </button>

      {adding && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-scrim p-2 sm:items-center" onClick={() => setAdding(false)}>
          <div className="card flex h-[80vh] w-full max-w-md flex-col shadow-toon-lg" onClick={(e) => e.stopPropagation()}>
            <header className="flex items-center justify-between border-b-2 border-line p-4">
              <h2 className="text-lg font-bold">Add exercise</h2>
              <button
                aria-label="close"
                className="press grid h-9 w-9 place-items-center rounded-full border-2 border-line bg-well text-base font-bold shadow-toon-sm"
                onClick={() => setAdding(false)}
              >
                ✕
              </button>
            </header>
            <ExercisePicker lifts={lifts} programRows={plan} onPick={(o) => onAddExercise(o.name)} />
          </div>
        </div>
      )}

      {swapping && (
        <SwapModal
          ex={swapping}
          original={swapping.swappedFrom ?? swapping.lift}
          workout={session.workout}
          lifts={lifts}
          plan={plan}
          unit={settings.unit}
          onApply={(c) => applySwap(swapping, c)}
          onClose={() => setSwapping(null)}
        />
      )}

      <textarea
        className="field mt-1 w-full rounded-2xl bg-card p-3 text-sm"
        rows={2}
        placeholder="Session notes (optional)"
        value={session.notes}
        onChange={(e) => setSession({ ...session, notes: e.target.value })}
      />

      <div className="card sticky bottom-24 mt-4 flex items-center gap-3 py-2 pr-2 pl-3">
        <div className="flex-1">
          <span className="text-sm font-semibold text-muted">
            {doneCount}/{totalSets} sets
          </span>
          <div className="mt-1 h-3 overflow-hidden rounded-full border-2 border-line bg-well">
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-300"
              style={{ width: `${totalSets ? (100 * Math.min(doneCount, totalSets)) / totalSets : 0}%` }}
            />
          </div>
        </div>
        <Button onClick={finish} className="px-6 py-3 text-base">
          Finish workout
        </Button>
      </div>

      {pendingCycle && (
        <CycleCompleteModal
          workout={pendingCycle.workout}
          cycle={pendingCycle.cycle}
          proposals={pendingCycle.proposals}
          unit={settings.unit}
          onApply={completeCycle}
        />
      )}
    </div>
  )
}

function ExerciseCard({
  ex,
  editing,
  first,
  last,
  session,
  snapshot,
  rowOfSet,
  onUpdate,
  onSwap,
  onUndoSwap,
  onAddSet,
  onRemoveSet,
  onEditSet,
  onMove,
  onRemove,
}: {
  ex: PlannedExercise
  editing: boolean
  first: boolean
  last: boolean
  session: Session
  snapshot: Snapshot
  rowOfSet: Map<string, PlanRow>
  onUpdate: (key: string, patch: Partial<SetLog>) => void
  onSwap: () => void
  onUndoSwap: () => void
  onAddSet: () => void
  onRemoveSet: (setNo: number) => void
  onEditSet: (setNo: number, change: SetChange) => void
  onMove: (by: -1 | 1) => void
  onRemove: () => void
}) {
  const { settings } = snapshot
  const tmLift = ex.tmLift ? snapshot.lifts.find((l) => l.lift === ex.tmLift) : undefined
  const tm = tmLift?.trainingMax
  const prev = lastTime(snapshot.sessions, ex.lift)
  return (
    <section className="card mb-5 p-3" aria-label={ex.lift}>
      <header className="mb-2 flex items-center gap-1.5">
        <h2 className="min-w-0 flex-1 truncate text-lg font-bold">{ex.lift}</h2>
        {ex.tmLift && !editing && (
          <span className="text-xs font-medium text-muted">
            {tmLift?.progression === 'reps' ? 'top set' : 'TM'} {tm != null ? formatWeight(tm) : '?'}
            {ex.tmLift !== ex.lift ? ` (${ex.tmLift})` : ''}
          </span>
        )}
        {editing ? (
          <>
            <IconButton label={`move ${ex.lift} up`} disabled={first} onClick={() => onMove(-1)}>
              ↑
            </IconButton>
            <IconButton label={`move ${ex.lift} down`} disabled={last} onClick={() => onMove(1)}>
              ↓
            </IconButton>
            <IconButton label={`remove ${ex.lift}`} onClick={onRemove}>
              🗑
            </IconButton>
          </>
        ) : (
          <button onClick={onSwap} className="press rounded-full border-2 border-line bg-well px-2.5 py-0.5 text-xs font-semibold shadow-toon-sm">
            ⇄ Swap
          </button>
        )}
      </header>
      {prev && (
        <p className="mb-2 text-xs text-muted">
          Last time ({prev.date === todayIso() ? 'today' : prettyDate(prev.date)}
          {norm(prev.workout) !== norm(session.workout) ? `, ${prev.workout}` : ''}):{' '}
          <span className="font-semibold tabular-nums">{summarizeSets(prev.sets)}</span>
        </p>
      )}
      {ex.swappedFrom && (
        <p className="mb-2 text-xs font-medium text-accent">
          Instead of {ex.swappedFrom} today ·{' '}
          <button className="underline" onClick={onUndoSwap}>
            undo
          </button>
        </p>
      )}
      {ex.notes && <p className="mb-2 text-xs text-muted">{ex.notes}</p>}
      {ex.warning && <p className="mb-2 text-xs font-medium text-warn">{ex.warning}</p>}
      <ul className="space-y-1.5">
        {ex.sets.map((s, i) =>
          editing ? (
            <SetEditor
              key={`${s.setNo}|${JSON.stringify(rowOfSet.get(setKey(ex.key, s.setNo)))}`}
              set={s}
              row={rowOfSet.get(setKey(ex.key, s.setNo))}
              unit={settings.unit}
              canRemove={ex.sets.length > 1}
              onChange={(c) => onEditSet(s.setNo, c)}
              onRemove={() => onRemoveSet(s.setNo)}
            />
          ) : (
            <SetRow
              key={s.setNo}
              set={s}
              showPlates={ex.usesPlates && (s.targetWeight == null || s.targetWeight !== ex.sets[i - 1]?.targetWeight)}
              log={session.sets[setKey(ex.key, s.setNo)]}
              unit={settings.unit}
              bar={settings.barWeight}
              plates={settings.plates}
              onChange={(p) => onUpdate(setKey(ex.key, s.setNo), p)}
            />
          ),
        )}
      </ul>
      <div className="mt-2 ml-7 flex gap-4 text-xs font-semibold text-accent">
        <button onClick={onAddSet} className="underline">
          + add set
        </button>
        {!editing && ex.sets.length > 1 && (
          <button onClick={() => onRemoveSet(ex.sets[ex.sets.length - 1].setNo)} className="underline">
            − remove set
          </button>
        )}
      </div>
    </section>
  )
}

function IconButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: string }) {
  return (
    <button
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="press grid h-8 w-8 shrink-0 place-items-center rounded-lg border-2 border-line bg-card text-sm shadow-toon-sm disabled:opacity-30"
    >
      {children}
    </button>
  )
}

type Mode = 'pct' | 'weight' | 'open'

/** Edit mode: what a set should be (reps, % of TM / fixed weight / typed in, AMRAP), or remove it. */
function SetEditor({
  set,
  row,
  unit,
  canRemove,
  onChange,
  onRemove,
}: {
  set: PlannedSet
  row: PlanRow | undefined
  unit: string
  canRemove: boolean
  onChange: (c: SetChange) => void
  onRemove: () => void
}) {
  const [reps, setReps] = useState(row?.reps ?? set.reps)
  const [mode, setMode] = useState<Mode>(row?.pct != null ? 'pct' : row?.weight != null ? 'weight' : 'open')
  const [value, setValue] = useState(row?.pct != null ? formatWeight(row.pct) : row?.weight != null ? formatWeight(row.weight) : '')

  // Weight changes are saved when you leave the field (or pick a type), not on every keystroke.
  const commitLoad = (m: Mode, v: string) => {
    let c: SetChange
    if (m === 'open') c = { pct: null, weight: null }
    else {
      const n = num(v)
      if (n == null) return
      c = m === 'pct' ? { pct: n, weight: null } : { weight: n, pct: null }
    }
    if (c.pct !== (row?.pct ?? null) || c.weight !== (row?.weight ?? null)) onChange(c)
  }

  return (
    <li className="flex items-center gap-1 rounded-xl bg-well/60 px-2 py-1.5 text-sm">
      <span className="w-5 text-right text-xs font-semibold text-faint">{set.setNo}</span>
      <input
        aria-label="target reps"
        className="field w-12 bg-card px-1.5 py-1.5 text-right tabular-nums"
        value={reps}
        onChange={(e) => setReps(e.target.value)}
        onBlur={() => reps.trim() !== (row?.reps ?? '') && onChange({ reps: reps.trim() })}
      />
      <span className="text-xs text-faint">@</span>
      <input
        aria-label={mode === 'pct' ? 'percent of TM' : 'target weight'}
        inputMode="decimal"
        disabled={mode === 'open'}
        placeholder={mode === 'open' ? 'gym' : ''}
        className="field w-14 bg-card px-1.5 py-1.5 text-right tabular-nums disabled:opacity-50"
        value={mode === 'open' ? '' : value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => commitLoad(mode, value)}
      />
      <select
        aria-label="weight type"
        className="field w-14 bg-card px-1 py-1.5"
        value={mode}
        onChange={(e) => {
          const m = e.target.value as Mode
          setMode(m)
          commitLoad(m, value)
        }}
      >
        <option value="pct">%</option>
        <option value="weight">{unit}</option>
        <option value="open">—</option>
      </select>
      <button
        aria-label="AMRAP"
        aria-pressed={set.amrap}
        title="As many reps as possible"
        onClick={() => onChange({ amrap: !set.amrap })}
        className={`h-8 shrink-0 rounded-lg border-2 border-line px-1.5 text-xs font-bold ${set.amrap ? 'bg-pop text-on-pop' : 'bg-card text-faint'}`}
      >
        +
      </button>
      {mode === 'pct' && set.targetWeight != null && <span className="text-xs text-faint tabular-nums">={formatWeight(set.targetWeight)}</span>}
      <button
        aria-label={`remove set ${set.setNo}`}
        disabled={!canRemove}
        onClick={onRemove}
        className="ml-auto h-8 w-8 shrink-0 rounded-lg text-faint hover:bg-black/5 disabled:opacity-30"
      >
        ✕
      </button>
    </li>
  )
}

function SetRow({
  set,
  log,
  showPlates,
  unit,
  bar,
  plates,
  onChange,
}: {
  set: PlannedSet
  log: SetLog | undefined
  showPlates: boolean
  unit: string
  bar: number
  plates: number[]
  onChange: (p: Partial<SetLog>) => void
}) {
  const done = log?.done ?? false
  const actualWeight = num(log?.weight ?? '') ?? set.defaultWeight
  return (
    <li className={`rounded-xl border-2 px-2 py-1.5 transition-colors ${done ? 'border-line bg-soft/60' : 'border-transparent bg-well/60'}`}>
      <div className="flex items-center gap-2">
        <span className="w-5 text-right text-xs font-semibold text-faint">{set.setNo}</span>
        <input
          type="number"
          inputMode="decimal"
          aria-label="weight"
          className="field w-20 bg-card px-2 py-2 text-right font-semibold tabular-nums placeholder:text-muted"
          placeholder={set.defaultWeight != null ? formatWeight(set.defaultWeight) : set.pct == null ? '—' : '?'}
          value={log?.weight ?? ''}
          onChange={(e) => onChange({ weight: e.target.value })}
        />
        <span className="text-xs text-faint">{unit} ×</span>
        <input
          type="number"
          inputMode="numeric"
          aria-label="reps"
          className={`field w-14 px-2 py-2 text-right font-semibold tabular-nums ${
            set.amrap ? 'bg-pop text-on-pop placeholder:text-on-pop/70' : 'bg-card placeholder:text-muted'
          }`}
          placeholder={set.amrap ? `${set.reps}+` : set.reps || '—'}
          value={log?.reps ?? ''}
          onChange={(e) => onChange({ reps: e.target.value })}
        />
        {set.pct != null && <span className="w-12 text-right text-xs font-medium text-faint">{formatWeight(set.pct)}%</span>}
        <button
          aria-label={done ? 'mark not done' : 'mark done'}
          onClick={() => onChange({ done: !done })}
          className={`press ml-auto h-10 w-10 shrink-0 rounded-full border-2 border-line text-lg font-bold shadow-toon-sm ${
            done ? 'animate-boing bg-accent text-on-accent' : 'bg-card text-faint/40'
          }`}
        >
          ✓
        </button>
      </div>
      {showPlates && actualWeight != null && (
        <div className="mt-1 pl-7">
          <PlateBar weight={actualWeight} bar={bar} plates={plates} />
        </div>
      )}
    </li>
  )
}
