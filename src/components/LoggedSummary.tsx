import type { LoggedSession, Snapshot } from '../lib/types'
import { waveLabel } from '../lib/calendar'
import { summarizeSets } from '../lib/format'

/** A logged session: "Done · Leg Day · week 3/4 · cycle 1", then each lift's sets. */
export function LoggedSummary({ s, snapshot }: { s: LoggedSession; snapshot: Snapshot }) {
  const byLift: { lift: string; sets: LoggedSession['sets'] }[] = []
  for (const set of s.sets) {
    const last = byLift[byLift.length - 1]
    if (last?.lift === set.lift) last.sets.push(set)
    else byLift.push({ lift: set.lift, sets: [set] })
  }
  const wave = waveLabel(snapshot, s)
  return (
    <div>
      <p className="mb-1 text-xs font-semibold text-accent">
        Done · {s.workout}
        {wave && ` · ${wave}`}
      </p>
      <ul className="space-y-1 text-sm">
        {byLift.map((b, i) => (
          <li key={i}>
            <span className="font-medium">{b.lift}</span> <span className="text-xs tabular-nums text-muted">{summarizeSets(b.sets)}</span>
          </li>
        ))}
      </ul>
      {s.notes && <p className="mt-1 text-xs text-faint">{s.notes}</p>}
    </div>
  )
}
