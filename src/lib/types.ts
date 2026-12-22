export type Unit = 'lb' | 'kg'

/** A raw cell as returned by the Sheets API with valueRenderOption=UNFORMATTED_VALUE. */
export type Cell = string | number | boolean | null | undefined

export interface Settings {
  unit: Unit
  roundTo: number
  barWeight: number
  plates: number[]
}

/**
 * cycle: % of training max; TM goes up by `increment` when a workout finishes its last wave week (5/3/1 style).
 * reps:  training_max is the current top-set weight; it goes up by `increment` after a session where
 *        every set at >=100% of it hit its target reps (linear progression).
 */
export type Progression = 'cycle' | 'reps'

export interface Lift {
  lift: string
  progression: Progression
  trainingMax: number | null
  increment: number
  notes: string
}

/**
 * A named workout ("Squat day", "Pull") that repeats on weekdays every N weeks. It has its own place
 * in its wave (week 1..N of its rows), which moves on each time it's done.
 */
export interface Workout {
  name: string
  /** Weekdays, 0 = Sunday … 6 = Saturday. Empty = not scheduled (do it whenever). */
  days: number[]
  /** Every N weeks (1 = weekly). */
  every: number
  /** YYYY-MM-DD: first date it can be scheduled, and the anchor for every > 1. '' = no limit. */
  start: string
  active: boolean
  cycle: number
  /** The wave week to do next. */
  week: number
  notes: string
}

/** One line of a workout in the Exercises tab. */
export interface PlanRow {
  workout: string
  /** Wave week this row is for; null = every week. */
  week: number | null
  order: number
  lift: string
  sets: number
  reps: string
  /** Percent of training max, 0–100+ (e.g. 65 = 65%). */
  pct: number | null
  amrap: boolean
  weight: number | null
  baseLift: string
  notes: string
  /** Only in a workout edited for today: which exercise the row belongs to (stable while editing). */
  ex?: string
}

/** Most recent logged weights per lift (lowercased name), for sets with no programmed weight. */
export type LastWeights = Record<string, number[]>

/** A workout at a point in its wave. */
export interface WorkoutRef {
  workout: string
  cycle: number
  week: number
}

/** One scheduled occurrence moved to another date (Calendar tab). date '' = skipped. */
export interface Pin {
  workout: string
  /** The date it was scheduled for. */
  from: string
  date: string
  note: string
}

export interface LoggedSet {
  lift: string
  setNo: number
  targetWeight: number | null
  targetReps: string
  weight: number | null
  reps: number | null
  amrap: boolean
}

export interface LoggedSession extends WorkoutRef {
  id: string
  date: string // YYYY-MM-DD
  notes: string
  sets: LoggedSet[]
}

export interface Snapshot {
  settings: Settings
  lifts: Lift[]
  workouts: Workout[]
  plan: PlanRow[]
  lastWeights: LastWeights
  sessions: LoggedSession[]
  pins: Pin[]
  warnings: string[]
  /** Set when an old-format sheet (Programs tab) was converted; shown once. */
  migrated?: string
}
