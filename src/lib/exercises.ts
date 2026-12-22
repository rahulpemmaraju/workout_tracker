// Exercise library from free-exercise-db (public domain, bundled at build time, loaded on demand),
// used to suggest swaps: match a lift name to a library entry, then rank others by muscles worked.

export interface Exercise {
  id: string
  name: string
  primary: string[]
  secondary: string[]
  equipment: string
  force: string
  mechanic: string
  category: string
  images: string[]
}

export const imageUrl = (path: string) => `https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/exercises/${path}`

let cache: Promise<Exercise[]> | null = null
/** Loaded lazily (its own chunk) the first time it's needed. */
export function loadExercises(): Promise<Exercise[]> {
  cache ??= import('../data/exercises.json').then((m) => (m.default ?? m) as Exercise[])
  return cache
}

// Common gym names -> library names.
const ALIASES: Record<string, string> = {
  squat: 'Barbell Squat',
  'back squat': 'Barbell Squat',
  'low bar squat': 'Barbell Squat',
  'high bar squat': 'Barbell Squat',
  bench: 'Barbell Bench Press - Medium Grip',
  'bench press': 'Barbell Bench Press - Medium Grip',
  'flat bench': 'Barbell Bench Press - Medium Grip',
  deadlift: 'Barbell Deadlift',
  'conventional deadlift': 'Barbell Deadlift',
  dl: 'Barbell Deadlift',
  press: 'Standing Military Press',
  ohp: 'Standing Military Press',
  'overhead press': 'Standing Military Press',
  'strict press': 'Standing Military Press',
  'military press': 'Standing Military Press',
  'front squat': 'Front Squat (Clean Grip)',
  rdl: 'Romanian Deadlift',
  row: 'Bent Over Barbell Row',
  'barbell row': 'Bent Over Barbell Row',
  'bent over row': 'Bent Over Barbell Row',
  'pendlay row': 'Bent Over Barbell Row',
  'db row': 'One-Arm Dumbbell Row',
  'dumbbell row': 'One-Arm Dumbbell Row',
  'chin up': 'Chin-Up',
  chinup: 'Chin-Up',
  'pull up': 'Pullups',
  pullup: 'Pullups',
  'leg curl': 'Lying Leg Curls',
  'incline bench': 'Barbell Incline Bench Press - Medium Grip',
  'incline bench press': 'Barbell Incline Bench Press - Medium Grip',
  'close grip bench': 'Close-Grip Barbell Bench Press',
  dips: 'Dips - Triceps Version',
  dip: 'Dips - Triceps Version',
  'hip thrust': 'Barbell Hip Thrust',
  'leg press': 'Leg Press',
  'lat pulldown': 'Wide-Grip Lat Pulldown',
}

const ABBREVIATIONS: Record<string, string> = { db: 'dumbbell', bb: 'barbell', kb: 'kettlebell', sl: 'single leg' }

export const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')

/** normalize() plus gym shorthand: "db row" -> "dumbbell row". */
const expand = (s: string) =>
  normalize(s)
    .split(' ')
    .map((t) => ABBREVIATIONS[t] ?? t)
    .join(' ')

const stem = (t: string) => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t)
const tokens = (s: string) => new Set(expand(s).split(' ').filter(Boolean).map(stem))

/** Best library entry for one of the user's lift names, or null if nothing is close. */
export function matchExercise(name: string, db: Exercise[]): Exercise | null {
  const n = normalize(name)
  if (!n) return null
  const alias = ALIASES[n]
  if (alias) {
    const hit = db.find((e) => e.name === alias)
    if (hit) return hit
  }
  const exact = db.find((e) => normalize(e.name) === n)
  if (exact) return exact
  const q = tokens(name)
  let best: { e: Exercise; score: number } | null = null
  for (const e of db) {
    const t = tokens(e.name)
    let common = 0
    for (const x of q) if (t.has(x)) common++
    if (common === 0) continue
    const dice = (2 * common) / (q.size + t.size)
    const score = dice + (common === q.size ? 0.5 : 0) // all of the user's words present
    if (!best || score > best.score || (score === best.score && e.name.length < best.e.name.length)) best = { e, score }
  }
  return best && best.score >= 0.75 ? best.e : null
}

const jaccard = (a: Set<string>, b: Set<string>) => {
  if (a.size === 0 && b.size === 0) return 1
  let common = 0
  for (const x of a) if (b.has(x)) common++
  return common / (a.size + b.size - common)
}

// Words that say nothing about the movement.
const STOP = new Set(['up', 'with', 'to', 'the', 'a', 'on', 'of', 'and', 'in', 'grip', 'medium'])
const ODD_CATEGORIES = new Set(['strongman', 'olympic weightlifting', 'plyometrics', 'cardio', 'stretching'])

/** Other library exercises that work the same muscles, best first. */
export function similarExercises(target: Exercise, db: Exercise[], limit = 15): Exercise[] {
  const prim = new Set(target.primary)
  const sec = new Set(target.secondary)
  const nameTokens = new Set([...tokens(target.name)].filter((t) => !STOP.has(t)))
  const scored: { e: Exercise; s: number }[] = []
  for (const e of db) {
    if (e.id === target.id) continue
    if (!e.primary.some((m) => prim.has(m))) continue
    if (ODD_CATEGORIES.has(e.category) && e.category !== target.category) continue
    // Proportional overlap, so exercises that list lots of muscles don't win by default.
    let s = jaccard(prim, new Set(e.primary)) * 4 + jaccard(sec, new Set(e.secondary)) * 2
    if (e.force && e.force === target.force) s += 1
    if (e.mechanic && e.mechanic === target.mechanic) s += 1
    if (e.equipment && e.equipment === target.equipment) s += 1
    if (e.equipment === 'other' && target.equipment !== 'other') s -= 0.5
    for (const t of tokens(e.name)) if (nameTokens.has(t)) s += 0.75 // "Seated Leg Curl" for "Lying Leg Curls"
    scored.push({ e, s })
  }
  return scored
    .sort((a, b) => b.s - a.s || a.e.name.localeCompare(b.e.name))
    .slice(0, limit)
    .map((x) => x.e)
}

/** Search names by word prefixes ("inc db" finds "Incline Dumbbell Press"). */
export function searchExercises(query: string, db: Exercise[], limit = 20): Exercise[] {
  const q = expand(query).split(' ').filter(Boolean)
  if (q.length === 0) return []
  const out: { e: Exercise; s: number }[] = []
  for (const e of db) {
    const words = normalize(e.name).split(' ')
    if (!q.every((t) => words.some((w) => w.startsWith(t)))) continue
    const s = (words[0].startsWith(q[0]) ? 2 : 0) + (normalize(e.name).startsWith(q.join(' ')) ? 2 : 0) - e.name.length / 100
    out.push({ e, s })
  }
  return out.sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.e)
}

export const describeExercise = (e: Exercise) =>
  [e.primary.join(', '), e.equipment, e.mechanic].filter(Boolean).join(' · ')
