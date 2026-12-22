// The shorthand people type into the sheet, parsed and written back.
//
// Log cells (one per exercise per session):  "225x5, 205x8, 205x8"   "155x8x3" (3 sets)   "70x12,12,11"
//   (same weight, reps per set)   "BWx8" / "x8" (no weight)   "185x5+" (AMRAP)   "W2 …" (wave week)
//   "Nordic Curl: BWx6,6,5" (done instead of the row's exercise)   "(felt heavy)" (comment, ignored)
// Prescriptions (Sets × Reps column):  "3x10-12"   "1x5, 3x8"   "5x10 @50%"   "3x8 @135"   "1x5+"
//   "2x5 @60% of Back Squat"
// Progression templates (Progressions tab cells):  "65% x5"   "85% x5+"   "50% x10x5" (5 sets)
// Progression column:  "5/3/1" (a template)   "+5" (add 5 when every top set hits its reps)   "5/3/1 +5"

import type { Cell } from './types'
import { formatWeight } from './weights'

const NUM = String.raw`\d+(?:\.\d+)?`
const X = String.raw`\s*[x×*]\s*`

const text = (c: Cell) => (c == null ? '' : String(c).trim())

// ---------- log cells ----------

export interface CellSet {
  weight: number | null
  reps: number | null
  amrap: boolean
}

export interface ParsedLog {
  week: number | null
  /** Exercise done instead of the row's one. */
  swap: string | null
  sets: CellSet[]
  comment: string
  /** Pieces that weren't understood (skipped). */
  bad: string[]
}

const WEEK_RE = /^(?:w|wk|week)\s*(\d+)\b\s*[:.\-]?\s*/i
const SWAP_RE = /^([A-Za-z][^:]*?)\s*:\s*(.*)$/s
const SET_RE = new RegExp(String.raw`^(BW(?:[+-]${NUM})?|${NUM})?(?:lbs?|kg)?${X}(\d+)(\+)?(?:${X}(\d+))?$`, 'i')
const SETS_AT_RE = new RegExp(String.raw`^(\d+)${X}(\d+)(\+)?@(BW(?:[+-]${NUM})?|${NUM})(?:lbs?|kg)?$`, 'i')

function weightOf(w: string | undefined): number | null {
  if (!w) return null
  const m = w.match(/^bw([+-].*)?$/i)
  if (m) return m[1] ? Number(m[1]) : null
  return Number(w)
}

export function parseLog(c: Cell): ParsedLog {
  const out: ParsedLog = { week: null, swap: null, sets: [], comment: '', bad: [] }
  let s = text(c)
  const comments: string[] = []
  s = s.replace(/\(([^)]*)\)/g, (_, x: string) => {
    comments.push(x.trim())
    return ' '
  }).trim()
  out.comment = comments.filter(Boolean).join('; ')
  const wk = s.match(WEEK_RE)
  if (wk) {
    out.week = Number(wk[1])
    s = s.slice(wk[0].length)
  }
  const sw = s.match(SWAP_RE)
  if (sw) {
    out.swap = sw[1].trim()
    s = sw[2]
  }
  // Glue "185 x 5" / "3x8 @ 155" / "BW + 25" into single tokens, then split on commas and spaces.
  s = s.replace(/\s*([x×*@])\s*/gi, '$1').replace(/(bw)\s*([+-])\s*(?=\d)/gi, '$1$2')
  let lastWeight: number | null = null
  for (const tok of s.split(/[,;\s]+/).filter(Boolean)) {
    let m = tok.match(SET_RE)
    if (m) {
      const weight = weightOf(m[1])
      lastWeight = weight
      const n = m[4] ? Number(m[4]) : 1
      for (let i = 0; i < n; i++) out.sets.push({ weight, reps: Number(m[2]), amrap: !!m[3] })
      continue
    }
    m = tok.match(SETS_AT_RE)
    if (m) {
      const weight = weightOf(m[4])
      lastWeight = weight
      for (let i = 0; i < Number(m[1]); i++) out.sets.push({ weight, reps: Number(m[2]), amrap: !!m[3] })
      continue
    }
    m = tok.match(/^(\d+)(\+)?$/)
    if (m) {
      // A bare number: more reps at the same weight ("70x12,12,11"), or reps alone.
      out.sets.push({ weight: lastWeight, reps: Number(m[1]), amrap: !!m[2] })
      continue
    }
    out.bad.push(tok)
  }
  return out
}

/** "140x5, 165x5, 185x9" / "155x8x3" / "70x12,12,11" / "x8,8,6". Reps can be text ("8-12") for plans. */
export function formatSets(sets: { weight: number | null; reps: number | string | null; amrap: boolean }[]): string {
  const groups: { weight: number | null; reps: string[] }[] = []
  for (const s of sets) {
    const r = `${s.reps ?? 0}${s.amrap ? '+' : ''}`
    const g = groups[groups.length - 1]
    if (g && g.weight === s.weight) g.reps.push(r)
    else groups.push({ weight: s.weight, reps: [r] })
  }
  return groups
    .map((g) => {
      const w = g.weight == null ? '' : formatWeight(g.weight)
      if (g.reps.length > 1 && g.reps.every((r) => r === g.reps[0])) return `${w}x${g.reps[0]}x${g.reps.length}`
      return `${w}x${g.reps.join(',')}`
    })
    .join(', ')
}

export function formatLog(sets: Parameters<typeof formatSets>[0], opts: { week?: number | null; swap?: string | null; comment?: string } = {}): string {
  const parts = [
    opts.week ? `W${opts.week}` : '',
    opts.swap ? `${opts.swap}:` : '',
    formatSets(sets),
    opts.comment ? `(${opts.comment.replace(/[()]/g, '')})` : '',
  ]
  return parts.filter(Boolean).join(' ')
}

// ---------- prescriptions ----------

export interface Part {
  sets: number
  /** Text: "5", "8-12", "AMRAP". */
  reps: string
  amrap: boolean
  pct: number | null
  weight: number | null
  /** Take the % of another lift's max. */
  baseLift: string
}

const PART_RE = new RegExp(
  String.raw`^(\d+)${X}(\d+(?:\s*[-–]\s*\d+)?|[a-z]+|\?)(\+)?(?:\s*@\s*(${NUM})\s*(%|lbs?|kg)?(?:\s*(?:of\s+)?(.+))?)?$`,
  'i',
)

export interface ParsedPrescription {
  parts: Part[]
  /** Pieces that weren't understood. */
  bad: string[]
  /** Some part has an explicit @ load. */
  explicit: boolean
}

/** "1x5, 3x8" -> parts. Pieces separated by commas, semicolons or " + ". */
export function parsePrescription(c: Cell): ParsedPrescription {
  const out: ParsedPrescription = { parts: [], bad: [], explicit: false }
  for (const piece of text(c).split(/[,;]|\s\+\s/).map((p) => p.trim()).filter(Boolean)) {
    const m = piece.match(PART_RE)
    if (!m) {
      out.bad.push(piece)
      continue
    }
    const [, sets, reps, plus, load, unit, base] = m
    const part: Part = { sets: Number(sets), reps: reps === '?' ? '' : reps.replace(/\s+/g, '').replace('–', '-'), amrap: !!plus, pct: null, weight: null, baseLift: '' }
    if (load != null) {
      out.explicit = true
      if (unit === '%') {
        part.pct = Number(load)
        part.baseLift = (base ?? '').trim()
      } else if (base) {
        out.bad.push(piece)
        continue
      } else part.weight = Number(load)
    }
    out.parts.push(part)
  }
  return out
}

/**
 * Parts back to text. With `implicitTop` (the row has a Max), a first part at 100% with no other loads
 * is written without "@100%", the same way it's read.
 */
export function formatPrescription(parts: Part[], implicitTop = false): string {
  const loaded = parts.filter((p) => p.pct != null || p.weight != null)
  const skipTop = implicitTop && loaded.length === 1 && parts[0]?.pct === 100 && !parts[0].baseLift
  return parts
    .map((p, i) => {
      let s = `${p.sets}x${p.reps || '?'}${p.amrap ? '+' : ''}`
      if (p.pct != null && !(skipTop && i === 0)) s += ` @${formatWeight(p.pct)}%${p.baseLift ? ` of ${p.baseLift}` : ''}`
      else if (p.weight != null) s += ` @${formatWeight(p.weight)}`
      return s
    })
    .join(', ')
}

// ---------- progression templates ----------

const TEMPLATE_RE = new RegExp(String.raw`^(${NUM})\s*%${X}(\d+(?:-\d+)?)(\+)?(?:${X}(\d+))?$`, 'i')

/** One template cell: "65% x5", "85% x5+", "50% x10x5", or prescription style "5x10 @50%". */
export function parseTemplateCell(c: Cell): Part | null {
  const s = text(c)
  if (!s) return null
  const m = s.match(TEMPLATE_RE)
  if (m) return { sets: m[4] ? Number(m[4]) : 1, reps: m[2], amrap: !!m[3], pct: Number(m[1]), weight: null, baseLift: '' }
  const p = parsePrescription(s)
  return p.parts.length === 1 && p.bad.length === 0 ? p.parts[0] : null
}

export function formatTemplateCell(p: Part): string {
  if (p.pct == null) return formatPrescription([p])
  return `${formatWeight(p.pct)}% x${p.reps}${p.amrap ? '+' : ''}${p.sets > 1 ? ` x${p.sets}` : ''}`
}

// ---------- progression column ----------

export interface ProgressionRef {
  /** Template name ('' = none). */
  template: string
  /** "+5": linear progression, or a template's increment override. */
  increment: number | null
}

const LINEAR_NAMES = new Set(['linear', 'lp', 'top set', 'topset', 'double progression', 'reps'])

export function parseProgressionRef(c: Cell): ProgressionRef {
  const s = text(c)
  const m = s.match(new RegExp(String.raw`^(.*?)\s*\+\s*(${NUM})\s*(?:lbs?|kg)?$`, 'i'))
  const name = (m ? m[1] : s).trim()
  return { template: LINEAR_NAMES.has(name.toLowerCase()) ? '' : name, increment: m ? Number(m[2]) : null }
}

export function formatProgressionRef(p: ProgressionRef): string {
  return [p.template, p.increment != null ? `+${formatWeight(p.increment)}` : ''].filter(Boolean).join(' ')
}
