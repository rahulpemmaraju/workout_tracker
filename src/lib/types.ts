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
 * Comes from an exercise row's Progression and Max columns:
 * cycle: a wave template ("5/3/1"); Max is a training max, going up by `increment` when the workout
 *        finishes the wave.
 * reps:  "+5"; Max is the top-set weight, going up by `increment` after a session where every set at
 *        >=100% of it hit its target reps.
 * none:  Max is used for percentages but never changes by itself.
 */
export type Progression = 'cycle' | 'reps' | 'none'

/** A lift with a Max somewhere in the sheet. */
export interface Lift {
  lift: string
  progression: Progression
  trainingMax: number | null
  increment: number
  /** The wave template's name, for cycle lifts. */
  template: string
}

export interface TemplateSet {
  sets: number
  reps: string
  amrap: boolean
  pct: number | null
  weight: number | null
}

/** A named wave in the Progressions tab: sets per week. */
export interface Template {
  name: string
  labels: string[]
  weeks: TemplateSet[][]
  increment: number | null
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
  /**
   * Date of the planned "(next)" column: undefined = there is none, null = it has no date. When it
   * differs from the schedule, the next occurrence counts as moved there.
   */
  nextDate?: string | null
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
  /** The sheet row it comes from (its key in the workout tab). Unset for an exercise added today. */
  src?: string
  /** Comes from the row's wave template (vs. its Sets × Reps). */
  wave?: boolean
}

/**
 * Set weights from the recent sessions a lift was logged in, most recent first (lowercased name), to
 * pre-fill hand-entered sets.
 */
export type LastWeights = Record<string, (number | null)[][]>

/** A workout at a point in its wave. */
export interface WorkoutRef {
  workout: string
  cycle: number
  week: number
}

/** One scheduled occurrence moved to another date (from the "(next)" column). date '' = skipped. */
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

/** An exercise row of a workout tab, as written. */
export interface SheetRow {
  workout: string
  /** Stable id within the workout (normalized name + occurrence). */
  key: string
  name: string
  sets: string
  progression: string
  max: number | null
  notes: string
  /** Prescribes something (vs. a row that only holds history). */
  planned: boolean
  /** Uses a wave template. */
  template: string
}

export interface Snapshot {
  settings: Settings
  lifts: Lift[]
  workouts: Workout[]
  plan: PlanRow[]
  rows: SheetRow[]
  templates: Template[]
  lastWeights: LastWeights
  sessions: LoggedSession[]
  warnings: string[]
}
