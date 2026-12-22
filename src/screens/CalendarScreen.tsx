import { useMemo, useState } from 'react'
import { useApp } from '../store'
import type { Snapshot } from '../lib/types'
import {
  addDays, buildCalendar, nextOccurrenceOf, scheduledAfter, todayIso, waveLabel, weekday, type DayEntry, type Occurrence, type Planned,
} from '../lib/calendar'
import { nextOp } from '../lib/cells'
import { getWorkout } from '../lib/plan'
import { summarizeExercise } from '../lib/format'
import { Button } from '../components/Banner'
import { LoggedSummary } from '../components/LoggedSummary'

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const norm = (s: string) => s.trim().toLowerCase()

const monthTitle = (ym: string) => {
  const [y, m] = ym.split('-').map(Number)
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
}
const prettyDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}
const shiftMonth = (ym: string, n: number) => {
  const [y, m] = ym.split('-').map(Number)
  const d = new Date(y, m - 1 + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

interface Props {
  snapshot: Snapshot
  /** Start a workout (at its current place in its wave) on the Today tab. */
  onStart: (workout: string) => void
}

export function CalendarScreen({ snapshot, onStart }: Props) {
  const { commit } = useApp()
  const today = todayIso()
  const [month, setMonth] = useState(today.slice(0, 7))
  const [selected, setSelected] = useState(today)

  // Grid: Sunday-start weeks covering the month.
  const first = `${month}-01`
  const gridStart = addDays(first, -weekday(first))
  const lastOfMonth = addDays(`${shiftMonth(month, 1)}-01`, -1)
  const gridEnd = addDays(lastOfMonth, 6 - weekday(lastOfMonth))
  const days: string[] = []
  for (let d = gridStart; d <= gridEnd; d = addDays(d, 1)) days.push(d)

  const entries = useMemo(
    () => buildCalendar(snapshot, today, gridStart < selected ? gridStart : selected, gridEnd > selected ? gridEnd : selected),
    [snapshot, today, gridStart, gridEnd, selected],
  )

  const select = (d: string) => {
    setSelected(d)
    setMonth(d.slice(0, 7))
  }
  /** Date the workout's next session: its "(next)" column in the sheet. */
  const setNext = (workout: string, date: string | null) => {
    const w = snapshot.workouts.find((x) => norm(x.name) === norm(workout))
    if (!w) return
    commit([nextOp(snapshot, w.name, w.week, { date })])
    if (date) select(date)
  }
  /** Move the next occurrence to another date ('' = skip it: on to the scheduled one after). */
  const move = (occ: Occurrence, date: string) => setNext(occ.workout, date || scheduledAfter(snapshot, occ.workout, occ.from))
  const unpin = (workout: string, from: string) => setNext(workout, from)
  const isNext = (occ: Occurrence) => {
    const n = nextOccurrenceOf(snapshot, occ.workout, today)
    return !!n && n.occ.date === occ.date
  }

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <Button variant="secondary" onClick={() => setMonth(shiftMonth(month, -1))} className="px-3 text-lg leading-none" aria-label="previous month">
          ‹
        </Button>
        <button className="text-lg font-bold" onClick={() => select(today)}>
          {monthTitle(month)}
        </button>
        <Button variant="secondary" onClick={() => setMonth(shiftMonth(month, 1))} className="px-3 text-lg leading-none" aria-label="next month">
          ›
        </Button>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold text-faint">
        {DOW.map((d) => (
          <div key={d}>{d}</div>
        ))}
      </div>
      <div className="mt-1 grid grid-cols-7 gap-1" role="grid">
        {days.map((d) => {
          const es = entries.get(d) ?? []
          const inMonth = d.startsWith(month)
          const training = es.some((e) => e.kind !== 'moved')
          return (
            <button
              key={d}
              onClick={() => setSelected(d)}
              aria-label={d}
              className={`flex min-h-16 min-w-0 flex-col items-stretch gap-0.5 rounded-xl border-2 p-1 text-left ${
                d === selected ? 'border-line shadow-toon-sm' : 'border-transparent'
              } ${inMonth ? (training ? 'bg-card' : 'bg-well/60') : 'bg-transparent opacity-40'}`}
            >
              <span
                className={`self-start text-[11px] ${
                  d === today ? 'rounded-full bg-accent px-1.5 font-bold text-on-accent' : 'font-medium text-muted'
                }`}
              >
                {Number(d.slice(8))}
              </span>
              {es.map((e, i) => (
                <Chip key={i} e={e} />
              ))}
            </button>
          )
        })}
      </div>
      <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-faint">
        <Swatch className="bg-accent" /> done
        <Swatch className="border border-line bg-card dark:border-muted" /> planned
        <Swatch className="bg-soft" /> moved here
        <Swatch className="bg-well" /> missed
        <span>Workout days are set in Settings → Workouts.</span>
      </p>

      <section className="card mt-5 p-4">
        <h2 className="mb-2 text-lg font-bold">{prettyDate(selected)}</h2>
        {(entries.get(selected) ?? []).length === 0 && <p className="text-sm text-muted">{selected < today ? 'Nothing logged.' : 'Rest day.'}</p>}
        <div className="space-y-4">
          {(entries.get(selected) ?? []).map((e, i) =>
            e.kind === 'logged' ? (
              <LoggedSummary key={i} s={e.session} snapshot={snapshot} />
            ) : e.kind === 'moved' ? (
              <p key={i} className="text-sm text-muted">
                {e.workout}{' '}
                {e.to ? (
                  <>
                    was moved to{' '}
                    <button className="font-semibold text-accent underline" onClick={() => select(e.to)}>
                      {prettyDate(e.to)}
                    </button>
                  </>
                ) : (
                  'was skipped'
                )}
                .{' '}
                <button className="font-semibold text-accent underline" onClick={() => unpin(e.workout, e.from)}>
                  Put back
                </button>
              </p>
            ) : (
              <OccurrenceDetail
                key={i}
                entry={e}
                snapshot={snapshot}
                today={today}
                onStart={onStart}
                movable={e.kind === 'planned' && isNext(e.occ)}
                onMove={(date) => move(e.occ, date)}
                onUnpin={() => unpin(e.occ.workout, e.occ.from)}
              />
            ),
          )}
        </div>
      </section>
    </div>
  )
}

function Swatch({ className }: { className: string }) {
  return <span className={`inline-block h-2.5 w-2.5 rounded-sm ${className}`} />
}

function Chip({ e }: { e: DayEntry }) {
  const base = 'truncate rounded-md px-1 text-[10px]'
  if (e.kind === 'logged') return <span className={`${base} bg-accent font-semibold text-on-accent`}>{e.session.workout}</span>
  if (e.kind === 'moved') return <span className={`${base} text-faint line-through`}>{e.workout}</span>
  if (e.kind === 'missed') return <span className={`${base} bg-well text-faint line-through`}>{e.occ.workout}</span>
  return (
    <span className={`${base} font-medium ${e.occ.moved ? 'bg-soft font-semibold text-on-soft' : 'border border-line text-ink dark:border-muted'}`}>
      {e.occ.workout}
    </span>
  )
}

function OccurrenceDetail({
  entry,
  snapshot,
  today,
  onStart,
  movable,
  onMove,
  onUnpin,
}: {
  entry: Planned | Extract<DayEntry, { kind: 'missed' }>
  snapshot: Snapshot
  today: string
  onStart: (workout: string) => void
  /** Only a workout's next occurrence can be moved (it's the sheet's "(next)" column). */
  movable: boolean
  onMove: (date: string) => void
  onUnpin: () => void
}) {
  const [moveTo, setMoveTo] = useState('')
  const { occ } = entry
  const w = snapshot.workouts.find((x) => norm(x.name) === norm(occ.workout))
  const ref = entry.kind === 'planned' ? entry.ref : w ? { workout: w.name, cycle: w.cycle, week: w.week } : null
  const exercises = ref ? getWorkout(snapshot.plan, occ.workout, ref.week, snapshot.lifts, snapshot.settings, snapshot.lastWeights) : []
  const wave = ref ? waveLabel(snapshot, ref) : ''
  const futureCycle = entry.kind === 'planned' && w && entry.ref.cycle > w.cycle
  return (
    <div>
      <p className="mb-1 text-xs font-medium text-muted">
        {entry.kind === 'missed' ? 'Missed' : 'Planned'} · {occ.workout}
        {entry.kind === 'planned' && wave && ` · ${wave}`}
        {occ.moved && (
          <span className="ml-1 rounded-full bg-soft px-1.5 font-semibold text-on-soft">moved here from {prettyDate(occ.from)}</span>
        )}
      </p>
      {entry.kind === 'planned' && (
        <ul className="space-y-1 text-sm">
          {exercises.map((ex) => (
            <li key={ex.key}>
              <span className="font-medium">{ex.lift}</span> <span className="text-xs tabular-nums text-muted">{summarizeExercise(ex)}</span>
            </li>
          ))}
        </ul>
      )}
      {futureCycle && <p className="mt-1 text-xs font-medium text-warn">Weights use current maxes; they'll go up when this cycle starts.</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button onClick={() => onStart(occ.workout)}>Start {occ.workout}</Button>
        {movable && (
          <>
            <input
              type="date"
              min={today}
              value={moveTo}
              onChange={(e) => setMoveTo(e.target.value)}
              className="field px-2 py-1.5 text-sm"
              aria-label="move to date"
            />
            <Button variant="secondary" disabled={!moveTo} onClick={() => moveTo && onMove(moveTo)}>
              Move
            </Button>
            {!occ.moved && (
              <Button variant="ghost" onClick={() => onMove('')}>
                Skip
              </Button>
            )}
          </>
        )}
        {movable && occ.moved && (
          <Button variant="ghost" onClick={onUnpin}>
            Put back
          </Button>
        )}
      </div>
      {entry.kind === 'planned' && !movable && <p className="mt-2 text-xs text-faint">Only the next {occ.workout} can be moved.</p>}
    </div>
  )
}
