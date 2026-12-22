import { formatWeight, plateBreakdown } from '../lib/weights'

interface Props {
  weight: number
  bar: number
  plates: number[]
}

/** "45 25 5 /side" chips; red when the weight can't be loaded exactly. */
export function PlateBar({ weight, bar, plates }: Props) {
  const b = plateBreakdown(weight, bar, plates)
  if (b.belowBar) return <span className="text-xs text-faint">below bar</span>
  if (b.perSide.length === 0 && b.ok) return <span className="text-xs text-faint">empty bar</span>
  return (
    <span className="flex flex-wrap items-center gap-1 text-xs">
      {b.perSide.map((p, i) => (
        <span key={i} className="rounded-md border-2 border-line bg-soft px-1.5 font-semibold tabular-nums text-on-soft">
          {formatWeight(p)}
        </span>
      ))}
      {!b.ok && <span className="rounded-md border-2 border-line bg-danger-soft px-1.5 font-semibold tabular-nums text-danger">+{formatWeight(b.remainder)}?</span>}
      <span className="text-faint">/side</span>
    </span>
  )
}
