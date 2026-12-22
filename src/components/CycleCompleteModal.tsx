import { useState } from 'react'
import type { TmChange } from '../lib/progression'
import { num } from '../lib/sheetSchema'
import { formatWeight } from '../lib/weights'
import { Button } from './Banner'

interface Props {
  workout: string
  cycle: number
  proposals: TmChange[]
  unit: string
  /** Called with the TM changes to apply (empty = keep TMs as they are). */
  onApply: (changes: TmChange[]) => void
}

export function CycleCompleteModal({ workout, cycle, proposals, unit, onApply }: Props) {
  const [values, setValues] = useState(() => proposals.map((p) => formatWeight(p.newTm)))

  const changes = proposals.flatMap((p, i) => {
    const v = num(values[i])
    return v == null ? [] : [{ ...p, newTm: v }]
  })

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-scrim p-4 sm:items-center">
      <div className="card w-full max-w-md p-5 shadow-toon-lg">
        <h2 className="text-xl font-bold">
          {workout}: cycle {cycle} complete 🎉
        </h2>
        <p className="mt-1 text-sm text-muted">New training maxes for cycle {cycle + 1}. Edit any of them before applying.</p>
        {proposals.length === 0 ? (
          <p className="mt-4 text-sm text-muted">No cycle-progression lifts in this workout have an increment set, so TMs stay the same.</p>
        ) : (
          <table className="mt-4 w-full text-sm">
            <tbody>
              {proposals.map((p, i) => (
                <tr key={p.lift} className="border-t-2 border-dashed border-soft">
                  <td className="py-2">{p.lift}</td>
                  <td className="py-2 text-right text-muted">{p.oldTm != null ? formatWeight(p.oldTm) : '—'} →</td>
                  <td className="py-2 pl-2 text-right">
                    <input
                      type="number"
                      inputMode="decimal"
                      className="field w-24 px-2 py-1.5 text-right tabular-nums"
                      value={values[i]}
                      onChange={(e) => setValues(values.map((v, j) => (j === i ? e.target.value : v)))}
                    />
                    <span className="ml-1 text-xs text-faint">{unit}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="mt-5 flex flex-col gap-2">
          <Button onClick={() => onApply(changes)} className="py-3">
            {proposals.length ? 'Apply & start next cycle' : 'Start next cycle'}
          </Button>
          {proposals.length > 0 && (
            <Button variant="secondary" onClick={() => onApply([])}>
              Repeat with the same TMs
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
