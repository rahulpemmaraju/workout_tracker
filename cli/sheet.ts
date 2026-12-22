// Workout Tracker CLI: read and edit the tracker Google Sheet from the terminal.
// Run `npm run -s sheet -- help` for commands.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { configureSheets, findSpreadsheet } from '../src/lib/google/sheets'
import { AuthRequiredError } from '../src/lib/google/errors'
import { BACKUP_DIR, CONFIG_DIR, SHEET_FILE, ensureDir, loadDotEnv } from './config'
import { getAccessToken, login } from './oauth'
import * as cmd from './commands'

const HELP = `Workout Tracker sheet CLI

The sheet is the program: a tab per workout, a row per exercise (Exercise | Sets × Reps | Progression |
Max | Notes), then a column per session ("225x5, 205x8"), plus a Progressions tab for % waves.
You can also just edit the sheet by hand; this CLI makes the same edits the app does.

Usage: npm run -s sheet -- <command> [args] [--dry-run]

Read
  status                              settings, workouts (schedule, wave position, next date), lifts, warnings (JSON)
  dump <tab>                          a tab's cells, one line per row (formulas as written)
  workout [<name>] [--week N]         a workout with computed weights (default: today's or the next one)
  calendar [--from YYYY-MM-DD] [--days N]
                                      done / planned / missed / moved workouts by date
  history <lift> [--last N]           recent logged sets for a lift
  exercises <words>                   search the exercise library (free-exercise-db)
  similar <lift>                      library exercises that work the same muscles

Write (backs up the tabs it touches; add --dry-run to preview every cell it would change)
  put-workout <name> --file rows.json [--days mon,thu] [--every N] [--start YYYY-MM-DD]
                                      create a workout, or set its exercise rows (in order). rows.json:
                                      [{"exercise":"Back Squat","sets":"3x8","progression":"5/3/1","max":275},
                                       {"exercise":"Leg Curl","sets":"3x10-12 @70","notes":"slow"}]
                                      Rows left out stop being planned but keep their logged history.
  schedule <name> [--days mon,thu|none] [--every N] [--start YYYY-MM-DD] [--active true|false]
                  [--week N] [--rename NEW]
                                      --week N: the next session is wave week N
  delete-workout <name>               deletes the tab, history included
  set-lift <lift> [--max N] [--progression "5/3/1" | "+5" | "5/3/1 +10" | none] [--workout X]
                                      Max = training max (wave lifts) or top-set weight (+N lifts)
  set key=value ...                   settings: unit round_to bar_weight plates
  put-progression <name> --file wave.json
                                      add/replace a wave: {"weeks":[["65% x5","75% x5","85% x5+"],...],
                                      "labels":["5s","3s","1s","Deload"],"increment":10}
  swap "<old>" "<new>" [--workout X] [--max N]
                                      from now on do <new> (its own row, under <old>, which keeps its history)
  move <workout> <next date> <new date>
  skip <workout> <next date>          only a workout's next session can be moved or skipped
  unmove <workout>                    put its next session back on its scheduled date
  log-session <workout> --date YYYY-MM-DD [--note TEXT] --file cells.json
                                      a past session: {"Back Squat":"W1 140x5, 165x5, 185x8","Leg Curl":"70x12,12,11"}
  migrate                             convert an old-format sheet (Workouts/Exercises/Log tabs) to workout tabs
  backups                             list recent backups
  restore <backup-file> [--tab NAME]  put tabs back the way a backup has them

Setup
  auth                                sign the CLI in to Google (opens the browser)
`

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return ''
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

async function resolveSpreadsheet(): Promise<string> {
  if (process.env.WT_SPREADSHEET_ID) return process.env.WT_SPREADSHEET_ID
  if (existsSync(SHEET_FILE)) {
    const id = (JSON.parse(readFileSync(SHEET_FILE, 'utf8')) as { id?: string }).id
    if (id) return id
  }
  const id = await findSpreadsheet()
  if (!id) {
    throw new Error(
      'No "Workout Tracker" spreadsheet is visible to the CLI.\n' +
        '- If you haven\'t yet, open the web app and create the sheet.\n' +
        '- The CLI must use an OAuth client from the SAME Google Cloud project as the web app.\n' +
        '- Or set WT_SPREADSHEET_ID in .env (the long id in the sheet URL), set WT_CLI_SCOPE=spreadsheets, and re-run auth.',
    )
  }
  ensureDir(CONFIG_DIR)
  writeFileSync(SHEET_FILE, JSON.stringify({ id }))
  return id
}

async function main() {
  loadDotEnv()
  const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'dry-run': { type: 'boolean' },
      file: { type: 'string' },
      workout: { type: 'string' },
      week: { type: 'string' },
      every: { type: 'string' },
      start: { type: 'string' },
      active: { type: 'string' },
      rename: { type: 'string' },
      lift: { type: 'string' },
      last: { type: 'string' },
      max: { type: 'string' },
      tab: { type: 'string' },
      progression: { type: 'string' },
      note: { type: 'string' },
      from: { type: 'string' },
      date: { type: 'string' },
      days: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const [command, ...rest] = positionals
  const out = (s: string) => console.log(s)
  if (!command || command === 'help' || o.help) return out(HELP)

  const n = (v: string | undefined, name: string) => {
    if (v === undefined) return undefined
    const x = Number(v)
    if (!Number.isFinite(x)) throw new cmd.UsageError(`${name} must be a number`)
    return x
  }

  if (command === 'auth') return login(out)
  // The exercise library is bundled; no Google access needed.
  const offline: cmd.Ctx = { spreadsheetId: '', dryRun: false, backupDir: BACKUP_DIR, out }
  if (command === 'exercises') return cmd.exercises(offline, { query: rest.join(' ') })
  if (command === 'similar') return cmd.similar(offline, { lift: rest.join(' ') })
  configureSheets({ getToken: getAccessToken })
  const ctx: cmd.Ctx = { spreadsheetId: await resolveSpreadsheet(), dryRun: !!o['dry-run'], backupDir: BACKUP_DIR, out }

  const readJson = async (what: string) => {
    const text = o.file && o.file !== '-' ? readFileSync(o.file, 'utf8') : await readStdin()
    if (!text.trim()) throw new cmd.UsageError(`${what}: pass JSON with --file x.json or on stdin`)
    try {
      return JSON.parse(text) as unknown
    } catch (e) {
      throw new cmd.UsageError(`Not valid JSON: ${(e as Error).message}`)
    }
  }

  switch (command) {
    case 'status':
      return cmd.status(ctx)
    case 'dump':
      return cmd.dump(ctx, { tab: rest.join(' ') || o.tab })
    case 'workout':
    case 'day':
      return cmd.workout(ctx, { name: rest.join(' ') || o.workout, week: n(o.week, '--week') })
    case 'calendar':
      return cmd.calendar(ctx, { from: o.from, days: n(o.days, '--days') })
    case 'history':
      return cmd.history(ctx, { lift: rest.join(' ') || o.lift, last: n(o.last, '--last') })
    case 'put-workout':
      return cmd.putWorkout(ctx, {
        name: rest.join(' ') || o.workout,
        rows: await readJson('put-workout'),
        days: o.days,
        every: n(o.every, '--every'),
        start: o.start,
      })
    case 'schedule':
      return cmd.schedule(ctx, {
        name: rest.join(' ') || o.workout,
        days: o.days,
        every: n(o.every, '--every'),
        start: o.start,
        active: o.active,
        week: n(o.week, '--week'),
        rename: o.rename,
      })
    case 'delete-workout':
      return cmd.deleteWorkout(ctx, { name: rest.join(' ') || o.workout })
    case 'set-lift':
      return cmd.setLift(ctx, { lift: rest.join(' ') || o.lift, max: n(o.max, '--max'), progression: o.progression, workout: o.workout })
    case 'set':
      return cmd.set(ctx, { pairs: rest })
    case 'put-progression':
      return cmd.putProgression(ctx, { name: rest.join(' '), wave: await readJson('put-progression') })
    case 'swap':
      return cmd.swap(ctx, { from: rest[0], to: rest[1], workout: o.workout, max: n(o.max, '--max') })
    case 'move':
      return cmd.move(ctx, { name: rest[0], from: rest[1], to: rest[2] })
    case 'skip':
      return cmd.move(ctx, { name: rest[0], from: rest[1], to: '' })
    case 'unmove':
      return cmd.unmove(ctx, { name: rest.join(' ') || o.workout })
    case 'log-session':
      return cmd.logSession(ctx, {
        name: rest.join(' ') || o.workout,
        date: o.date,
        note: o.note,
        cells: await readJson('log-session'),
      })
    case 'migrate':
      return cmd.migrate(ctx)
    case 'backups':
      return cmd.backups(ctx)
    case 'restore':
      return cmd.restore(ctx, { file: rest[0], tab: o.tab })
    default:
      throw new cmd.UsageError(`Unknown command "${command}". Run: npm run -s sheet -- help`)
  }
}

// Output piped into e.g. `head` that closes early: not an error.
process.stdout.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EPIPE') process.exit(0)
  throw e
})

main().catch((e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e)
  console.error(e instanceof AuthRequiredError && !msg.includes('auth') ? `${msg}\nRun: npm run sheet -- auth` : msg)
  process.exit(1)
})
