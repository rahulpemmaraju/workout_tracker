// Cell helpers and the Settings tab.
import type { Cell, Settings, Unit } from './types'
import { isoDate, str } from './layout'

export { isoDate, str }

export const UNIT_DEFAULTS: Record<Unit, Pick<Settings, 'roundTo' | 'barWeight' | 'plates'>> = {
  lb: { roundTo: 5, barWeight: 45, plates: [45, 35, 25, 10, 5, 2.5] },
  kg: { roundTo: 2.5, barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25] },
}

export const DEFAULT_SETTINGS: Settings = { unit: 'lb', ...UNIT_DEFAULTS.lb }

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** "mon,thu" / "Mon Thu" / "monday" -> [1, 4]. Null if nothing recognizable. */
export function parseDays(c: Cell): number[] | null {
  const parts = str(c).toLowerCase().split(/[,;\s/&]+|\band\b/).filter(Boolean)
  if (parts.length === 0) return null
  const days = parts.map((p) => WEEKDAYS.indexOf(p.slice(0, 3))).filter((d) => d >= 0)
  if (days.length === 0) return null
  return [...new Set(days)].sort()
}

/** For the CLI and messages: "mon,thu". */
export const formatDays = (days: number[]) => days.map((d) => WEEKDAYS[d]).join(',')
/** For the sheet: "Mon, Thu". */
export const prettyDays = (days: number[]) => days.map((d) => WEEKDAY_NAMES[d]).join(', ')

/** "1 week", "2 weeks", "every other week", 3 -> weeks. Null if not understood. */
export function parseEvery(c: Cell): number | null {
  if (typeof c === 'number') return c >= 1 ? Math.floor(c) : null
  const s = str(c).toLowerCase()
  if (!s) return null
  if (/other/.test(s)) return 2
  if (/^(weekly|every week|week)$/.test(s)) return 1
  const m = s.match(/(\d+)/)
  return m && Number(m[1]) >= 1 ? Number(m[1]) : null
}

export const prettyEvery = (n: number) => (n === 1 ? '1 week' : `${n} weeks`)

export function num(c: Cell): number | null {
  if (c == null || c === '') return null
  if (typeof c === 'number') return Number.isFinite(c) ? c : null
  if (typeof c === 'boolean') return null
  const n = Number(String(c).replace(/[,\s]/g, '').replace(/(lbs?|kg)$/i, ''))
  return Number.isFinite(n) ? n : null
}

export function bool(c: Cell): boolean {
  if (typeof c === 'boolean') return c
  if (typeof c === 'number') return c !== 0
  return ['true', 'yes', 'y', 'x', '1', 'on', 'active'].includes(str(c).toLowerCase())
}

/** "off", "no", "paused", FALSE… = off. Blank = on. */
export function isOn(c: Cell): boolean {
  if (str(c) === '') return true
  if (typeof c === 'boolean' || typeof c === 'number') return bool(c)
  return !['false', 'no', 'n', 'off', '0', 'paused', 'pause', 'inactive', 'stopped'].includes(str(c).toLowerCase())
}

export function parseSettings(values: Cell[][], warnings: string[]): Settings {
  const kv = new Map<string, Cell>()
  for (const row of values) {
    const k = str(row[0]).toLowerCase().replace(/\s+/g, '_')
    if (k && k !== 'key') kv.set(k, row[1])
  }
  const unitRaw = str(kv.get('unit')).toLowerCase()
  const unit: Unit = unitRaw === 'kg' ? 'kg' : 'lb'
  if (unitRaw && unitRaw !== 'kg' && unitRaw !== 'lb') warnings.push(`Settings: unknown unit "${unitRaw}", using lb.`)
  const d = UNIT_DEFAULTS[unit]
  const plates = str(kv.get('plates'))
    .split(/[,;\s]+/)
    .map((p) => num(p))
    .filter((p): p is number => p != null && p > 0)
  return {
    unit,
    roundTo: num(kv.get('round_to')) ?? d.roundTo,
    barWeight: num(kv.get('bar_weight')) ?? d.barWeight,
    plates: plates.length ? plates : d.plates,
  }
}

export function settingsToKv(s: Settings): Record<string, string | number> {
  return { unit: s.unit, round_to: s.roundTo, bar_weight: s.barWeight, plates: s.plates.join(',') }
}
