import { useEffect, useMemo, useState } from 'react'
import type { Lift, PlanRow } from '../lib/types'
import type { PlannedExercise } from '../lib/plan'
import { findLift } from '../lib/plan'
import { describeExercise, loadExercises, matchExercise, type Exercise } from '../lib/exercises'
import { num } from '../lib/sheetSchema'
import { Button } from './Banner'
import { ExercisePicker, Thumb, type PickedExercise } from './ExercisePicker'

export type SwapScope = 'today' | 'workout' | 'all'

export interface SwapChoice {
  to: string
  scope: SwapScope
  /** Starting weight for the new lift (permanent swaps of %-based work when it has none yet). */
  newLift?: Pick<Lift, 'lift' | 'trainingMax' | 'increment' | 'progression'>
}

interface Props {
  ex: PlannedExercise
  /** The lift as written in the program (before any swap today). */
  original: string
  workout: string
  lifts: Lift[]
  plan: PlanRow[]
  unit: string
  onApply: (c: SwapChoice) => void
  onClose: () => void
}

export function SwapModal({ ex, original, workout, lifts, plan, unit, onApply, onClose }: Props) {
  const [db, setDb] = useState<Exercise[] | null>(null)
  const [picked, setPicked] = useState<PickedExercise | null>(null)
  const [scope, setScope] = useState<SwapScope>('today')
  const [startWeight, setStartWeight] = useState('')

  useEffect(() => {
    loadExercises().then(setDb).catch(() => setDb([]))
  }, [])

  const target = useMemo(() => (db ? matchExercise(original, db) : null), [db, original])

  const hasPct = ex.sets.some((s) => s.pct != null) || plan.some((r) => r.lift.toLowerCase() === original.toLowerCase() && r.pct != null && (scope === 'all' || r.workout === workout))
  const originalLift = findLift(lifts, original)
  const pickedLift = picked ? findLift(lifts, picked.name) : undefined
  const needsWeight = !!picked && scope !== 'today' && hasPct && pickedLift?.trainingMax == null
  const isReps = originalLift?.progression === 'reps'

  const apply = () => {
    if (!picked) return
    const w = num(startWeight)
    if (needsWeight && w == null) return
    onApply({
      to: picked.name,
      scope,
      newLift: needsWeight
        ? { lift: picked.name, trainingMax: w, increment: originalLift?.increment ?? 5, progression: originalLift?.progression ?? 'cycle' }
        : undefined,
    })
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-scrim p-2 sm:items-center" onClick={onClose}>
      <div
        className="card flex max-h-[90vh] w-full max-w-md flex-col shadow-toon-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between border-b-2 border-line p-4">
          <div>
            <h2 className="text-lg font-bold">Swap {original}</h2>
            {target && <p className="text-xs text-muted">{describeExercise(target)}</p>}
          </div>
          <button aria-label="close" className="press grid h-9 w-9 place-items-center rounded-full border-2 border-line bg-well text-base font-bold shadow-toon-sm" onClick={onClose}>
            ✕
          </button>
        </header>

        {!picked ? (
          <ExercisePicker around={original} lifts={lifts} programRows={plan} onPick={setPicked} />
        ) : (
          <div className="space-y-4 overflow-y-auto p-4 text-sm">
            <div className="flex items-center gap-3">
              <Thumb ex={picked.lib} large />
              <div>
                <p className="font-semibold">{picked.name}</p>
                {picked.lib && <p className="text-xs text-muted">{describeExercise(picked.lib)}</p>}
                <button className="mt-1 text-xs font-semibold text-accent underline" onClick={() => setPicked(null)}>
                  pick another
                </button>
              </div>
            </div>

            <fieldset className="space-y-2">
              <legend className="mb-1 text-xs text-muted">Swap for…</legend>
              {(
                [
                  ['today', 'Just this workout'],
                  ['workout', `From now on in ${workout}`],
                  ['all', 'From now on, in every workout'],
                ] as const
              ).map(([v, text]) => (
                <label
                  key={v}
                  className={`flex items-center gap-2 rounded-xl border-2 p-2 ${scope === v ? 'border-line bg-soft text-on-soft' : 'border-transparent bg-well'}`}
                >
                  <input className="accent-accent" type="radio" name="scope" checked={scope === v} onChange={() => setScope(v)} />
                  {text}
                </label>
              ))}
            </fieldset>

            <p className="text-xs text-muted">
              Sets and reps stay the same.{' '}
              {pickedLift?.trainingMax != null
                ? `Percentages use ${pickedLift.lift}'s ${pickedLift.progression === 'reps' ? 'top set' : 'TM'} (${pickedLift.trainingMax}).`
                : scope === 'today'
                  ? 'You type the weights in, pre-filled from the last time you did it.'
                  : ''}
            </p>

            {needsWeight && (
              <label className="block">
                <span className="text-xs text-muted">
                  {isReps ? 'Top set weight' : 'Training max'} for {picked.name} ({unit})
                </span>
                <input
                  className="field mt-1 w-full px-3 py-2 tabular-nums"
                  inputMode="decimal"
                  value={startWeight}
                  onChange={(e) => setStartWeight(e.target.value)}
                  placeholder={originalLift?.trainingMax != null ? `${original} is ${originalLift.trainingMax}` : ''}
                />
              </label>
            )}

            <Button onClick={apply} disabled={needsWeight && num(startWeight) == null} className="w-full py-3">
              Swap
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
