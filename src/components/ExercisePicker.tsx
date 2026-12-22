import { useEffect, useMemo, useState } from 'react'
import type { Lift, PlanRow } from '../lib/types'
import {
  describeExercise, imageUrl, loadExercises, matchExercise, normalize, searchExercises, similarExercises, type Exercise,
} from '../lib/exercises'

export interface PickedExercise {
  name: string
  lib?: Exercise
  mine?: boolean
}

interface Props {
  /** Suggest exercises similar to this one (swaps). Without it: your exercises, then search. */
  around?: string
  lifts: Lift[]
  programRows: PlanRow[]
  onPick: (o: PickedExercise) => void
}

/** Search box + list: your own exercises first, then the bundled library, then "use what I typed". */
export function ExercisePicker({ around, lifts, programRows, onPick }: Props) {
  const [db, setDb] = useState<Exercise[] | null>(null)
  const [query, setQuery] = useState('')

  useEffect(() => {
    loadExercises().then(setDb).catch(() => setDb([]))
  }, [])

  // The user's own exercise names (Lifts + every program), so their naming comes first.
  const mine = useMemo(() => {
    const names = new Map<string, string>()
    for (const n of [...lifts.map((l) => l.lift), ...programRows.map((r) => r.lift)]) names.set(normalize(n), n)
    if (around) names.delete(normalize(around))
    return [...names.values()].sort((a, b) => a.localeCompare(b))
  }, [lifts, programRows, around])

  const target = useMemo(() => (db && around ? matchExercise(around, db) : null), [db, around])

  const groups: { title: string; items: PickedExercise[] }[] = useMemo(() => {
    if (!db) return []
    const q = query.trim()
    if (q) {
      const nq = normalize(q)
      const myHits = mine.filter((n) => normalize(n).includes(nq)).map((n) => ({ name: n, mine: true, lib: matchExercise(n, db) ?? undefined }))
      const libHits = searchExercises(q, db).filter((e) => !myHits.some((m) => normalize(m.name) === normalize(e.name)))
      const exact = [...myHits.map((m) => m.name), ...libHits.map((e) => e.name)].some((n) => normalize(n) === nq)
      return [
        ...(myHits.length ? [{ title: 'Your exercises', items: myHits }] : []),
        { title: 'Library', items: libHits.map((e) => ({ name: e.name, lib: e })) },
        ...(!exact ? [{ title: 'Custom', items: [{ name: q }] }] : []),
      ]
    }
    if (!target) {
      return [{ title: 'Your exercises', items: mine.map((n) => ({ name: n, mine: true, lib: matchExercise(n, db) ?? undefined })) }]
    }
    const muscles = new Set(target.primary)
    const myRelated = mine
      .map((n) => ({ name: n, mine: true, lib: matchExercise(n, db) ?? undefined }))
      .filter((o) => o.lib?.primary.some((m) => muscles.has(m)))
    const sims = similarExercises(target, db).filter((e) => !myRelated.some((m) => m.lib?.id === e.id))
    return [
      ...(myRelated.length ? [{ title: 'Your exercises (same muscles)', items: myRelated }] : []),
      { title: `Similar (${target.primary.join(', ')})`, items: sims.map((e) => ({ name: e.name, lib: e })) },
    ]
  }, [db, query, mine, target])

  return (
    <>
      <div className="p-3">
        <input
          autoFocus
          className="field w-full px-3 py-2 text-sm"
          placeholder="Search exercises (e.g. incline db, leg curl)"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {!db && <p className="p-3 text-sm text-muted">Loading exercises…</p>}
        {groups.map((g) => (
          <div key={g.title} className="mb-3">
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-faint">{g.title}</h3>
            {g.items.length === 0 && <p className="text-xs text-faint">No matches.</p>}
            <ul className="space-y-1.5">
              {g.items.map((o) => (
                <li key={o.name}>
                  <button
                    onClick={() => onPick(o)}
                    className="flex w-full items-center gap-3 rounded-xl border-2 border-transparent bg-well p-2 text-left hover:border-line"
                  >
                    <Thumb ex={o.lib} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{g.title === 'Custom' ? `Use “${o.name}”` : o.name}</span>
                      {o.lib && <span className="block truncate text-xs text-muted">{describeExercise(o.lib)}</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </>
  )
}

export function Thumb({ ex, large }: { ex?: Exercise; large?: boolean }) {
  const [failed, setFailed] = useState(false)
  const size = large ? 'h-16 w-16' : 'h-10 w-10'
  if (!ex?.images[0] || failed) return <span className={`${size} shrink-0 rounded-lg border-2 border-line bg-soft`} />
  return (
    <img
      src={imageUrl(ex.images[0])}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className={`${size} shrink-0 rounded-lg border-2 border-line bg-white object-cover`}
    />
  )
}
