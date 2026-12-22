// Work in thousandths to dodge float noise (e.g. 2.5 + 0.1).
const SCALE = 1000
const toInt = (n: number) => Math.round(n * SCALE)
const fromInt = (n: number) => n / SCALE

/** Round to the nearest multiple of `roundTo` (e.g. 5 lb or 2.5 kg). */
export function roundWeight(weight: number, roundTo: number): number {
  if (!(roundTo > 0)) return fromInt(toInt(weight))
  const step = toInt(roundTo)
  return fromInt(Math.round(toInt(weight) / step) * step)
}

export interface PlateBreakdown {
  /** Plates for ONE side of the bar, heaviest first. */
  perSide: number[]
  /** Weight per side that couldn't be made with the available plates. */
  remainder: number
  /** True when the exact total can be loaded. */
  ok: boolean
  /** True when the total is lighter than the empty bar. */
  belowBar: boolean
}

/**
 * Greedy per-side plate loading. Assumes an unlimited number of each plate size.
 * Greedy is optimal for the usual plate sets (45/35/25/10/5/2.5, 25/20/15/10/5/2.5/1.25).
 */
export function plateBreakdown(total: number, bar: number, plates: number[]): PlateBreakdown {
  const totalI = toInt(total)
  const barI = toInt(bar)
  if (totalI < barI) {
    return { perSide: [], remainder: 0, ok: false, belowBar: true }
  }
  let sideI = (totalI - barI) / 2
  const sizes = [...new Set(plates.map(toInt))].filter((p) => p > 0).sort((a, b) => b - a)
  const perSide: number[] = []
  for (const p of sizes) {
    while (sideI >= p) {
      perSide.push(fromInt(p))
      sideI -= p
    }
  }
  const remainder = fromInt(Math.round(sideI))
  return { perSide, remainder, ok: remainder === 0, belowBar: false }
}

export function formatWeight(n: number): string {
  return Number.isInteger(n) ? String(n) : String(+n.toFixed(2))
}
