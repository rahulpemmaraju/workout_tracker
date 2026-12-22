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

Usage: npm run -s sheet -- <command> [args] [--dry-run]

Read
  status                              settings, workouts (schedule, wave position, next date), lifts, warnings (JSON)
  dump <tab> [--workout X] [--lift X] [--last N]
                                      rows of Settings | Lifts | Workouts | Exercises | Log | TMHistory | Calendar (JSON)
  workout [<name>] [--week N]         a workout with computed weights (default: today's or the next one)
  calendar [--from YYYY-MM-DD] [--days N]
                                      done / planned / missed / moved workouts by date
  history <lift> [--last N]           recent logged sets for a lift
  exercises <words>                   search the exercise library (free-exercise-db)
  similar <lift>                      library exercises that work the same muscles

Write (backs up the tab first; add --dry-run to preview)
  put-workout <name> --file rows.json [--days mon,thu] [--every N] [--start YYYY-MM-DD]
                                      create or replace a workout's exercises (rows: JSON array; "-" or stdin also works)
  schedule <name> [--days mon,thu|none] [--every N] [--start YYYY-MM-DD] [--active true|false]
                  [--week N] [--cycle N] [--rename NEW]
  delete-workout <name>
  set-lift <lift> [--tm N] [--inc N] [--progression cycle|reps] [--reason TEXT]
  set key=value ...                   settings: unit round_to bar_weight plates
  swap "<old>" "<new>" [--workout X] [--tm N]
                                      permanently swap an exercise (in one workout, or all)
  move <workout> <scheduled date> <new date>
  skip <workout> <scheduled date>
  unmove <workout> <scheduled date>   undo a move or skip
  log-session <workout> --date YYYY-MM-DD [--week N] [--cycle N] [--note TEXT] --file sets.json
                                      append a past session to the Log (sets: [{lift, weight, reps, target_weight?, amrap?}])
  migrate                             convert an old-format sheet (Programs tab) into workouts
  backups                             list recent backups
  restore <backup-file>               put a tab back the way it was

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
      tm: { type: 'string' },
      inc: { type: 'string' },
      progression: { type: 'string' },
      reason: { type: 'string' },
      cycle: { type: 'string' },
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

  const readRows = async (what: string) => {
    const text = o.file && o.file !== '-' ? readFileSync(o.file, 'utf8') : await readStdin()
    if (!text.trim()) throw new cmd.UsageError(`${what}: pass rows with --file rows.json or on stdin`)
    try {
      return JSON.parse(text) as unknown
    } catch (e) {
      throw new cmd.UsageError(`Rows are not valid JSON: ${(e as Error).message}`)
    }
  }

  switch (command) {
    case 'status':
      return cmd.status(ctx)
    case 'dump':
      return cmd.dump(ctx, { tab: rest[0], workout: o.workout, lift: o.lift, last: n(o.last, '--last') })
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
        rows: await readRows('put-workout'),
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
        cycle: n(o.cycle, '--cycle'),
        rename: o.rename,
      })
    case 'delete-workout':
      return cmd.deleteWorkout(ctx, { name: rest.join(' ') || o.workout })
    case 'set-lift':
      return cmd.setLift(ctx, { lift: rest.join(' '), tm: n(o.tm, '--tm'), inc: n(o.inc, '--inc'), progression: o.progression, reason: o.reason })
    case 'set':
      return cmd.set(ctx, { pairs: rest })
    case 'swap':
      return cmd.swap(ctx, { from: rest[0], to: rest[1], workout: o.workout, tm: n(o.tm, '--tm') })
    case 'move':
      return cmd.move(ctx, { name: rest[0], from: rest[1], to: rest[2], note: o.note })
    case 'skip':
      return cmd.move(ctx, { name: rest[0], from: rest[1], to: '', note: o.note })
    case 'unmove':
      return cmd.unmove(ctx, { name: rest[0], from: rest[1] })
    case 'log-session':
      return cmd.logSession(ctx, {
        name: rest.join(' ') || o.workout,
        date: o.date,
        week: n(o.week, '--week'),
        cycle: n(o.cycle, '--cycle'),
        note: o.note,
        sets: await readRows('log-session'),
      })
    case 'migrate':
      return cmd.migrate(ctx)
    case 'backups':
      return cmd.backups(ctx)
    case 'restore':
      return cmd.restore(ctx, { file: rest[0] })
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
