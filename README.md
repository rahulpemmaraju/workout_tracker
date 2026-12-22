# Workout Tracker

A small personal PWA for percentage-based, multi-week programs (5/3/1, 5/5/5, custom squat cycles…).
Everything is stored in a Google Sheet that you own and can edit directly. There's no server and no database.

- **Named workouts that recur.** "Squat day" on Mondays, "Upper" on Wednesdays, "Pull" every other Friday. Each is a block of rows in the sheet.
- **Today's weights are computed** from your training maxes, rounded to your plates, with a per-side plate breakdown.
- **Edit in the app.** Add or remove sets and exercises and reorder them for today. Keep the change for that session only, or save it to the workout.
- **Logging** is one row per set in the `Log` tab.
- **Progression is set per lift.** Use 5/3/1-style training maxes for some lifts and a top set that goes up when you hit your reps for others.
- **Waves move forward when you train.** Each workout keeps its own place in its wave (week 1 → 4), so a missed session doesn't skip a week. After the last week, the app proposes TM bumps that you can edit or skip.
- **Calendar.** Past sessions come from your Log, and upcoming ones from each workout's days. Move or skip one date, and see what you missed.
- **Edit with Claude.** A CLI plus a Claude Code skill turn plain-language requests ("add a deload week to squat day", "bench top set is 230 now") into checked, backed-up sheet edits.
- **Gym Wi-Fi friendly.** It opens from a local cache, keeps a workout in progress if you reload, and queues writes until you're back online.

## The sheet

On first sign-in the app creates a spreadsheet called **Workout Tracker** with these tabs:

| Tab | What it holds |
|---|---|
| `Settings` | `unit` (lb/kg), `round_to`, `bar_weight`, `plates` (e.g. `45,35,25,10,5,2.5`) |
| `Lifts` | `lift`, `progression` (`cycle` or `reps`), `training_max`, `increment`, `notes` |
| `Workouts` | one row per named workout: `workout`, `days` (e.g. `mon,thu`), `every` (N weeks), `start`, `active`, `cycle`, `week` (its place in the wave), `notes` |
| `Exercises` | one row per prescription line of a workout, see below |
| `Log` | one row per completed set (append-only) |
| `TMHistory` | every TM / top-set change, with the reason |
| `Calendar` | one-off moves: `workout`, `from` (its scheduled date), `date` (blank = skipped), `note` |

Columns are matched **by header name**, so you can reorder them or add your own columns.

### Writing workouts

| column | meaning |
|---|---|
| `workout` | which workout the row belongs to (must match `Workouts`) |
| `week` | wave week. **Blank = every week.** The wave length is the workout's highest week. A workout with no weeks has no wave. |
| `order` | sort order within the workout |
| `lift` | exercise name. Consecutive rows for the same lift are grouped into one exercise. |
| `sets` | how many sets this row expands to (default 1) |
| `reps` | target reps. `5+` means AMRAP. |
| `pct` | % of training max (`85`, `85%`, or a %-formatted cell). Leave blank for fixed-weight work. |
| `amrap` | `TRUE`/`x`/`yes` marks an AMRAP set |
| `weight` | fixed weight when `pct` is blank. Blank both = bodyweight. |
| `base_lift` | take `pct` from another lift's TM (e.g. Front Squat at 60% of `Squat`) |
| `notes` | shown under the exercise |

Example: Squat day, 5/3/1 week 1, plus BBB and an accessory that's the same every week:

```
workout    week order lift      sets reps pct amrap weight
Squat day  1    1     Squat     1    5    65
Squat day  1    2     Squat     1    5    75
Squat day  1    3     Squat     1    5    85  TRUE
Squat day  1    4     Squat     5    10   50
Squat day  2    1     Squat     1    3    70
...
Squat day       10    Leg Curl  3    12             50
```

If a row has neither `pct` nor `weight`, you type the weight in the app (back-off sets, accessories by feel).
The input is pre-filled with what you logged for that lift last time.

Plate breakdowns are shown for lifts that have a row in `Lifts` (barbell lifts with a TM).

### Progression per lift

Each lift in `Lifts` picks one:

- **`cycle`** (5/3/1-style): `training_max` is a TM, and exercise rows use `pct` of it. When a workout finishes the
  last week of its wave, the app proposes TM + `increment` for its lifts (editable, or repeat with the same TMs).
- **`reps`** (top set + back-offs): `training_max` is your **current top-set weight**. Write the top set as
  `pct` = 100. After a workout where every set at ≥100% hit its target reps, it goes up by `increment`.
  Miss a rep and it stays. Lighter days (<100%) never trigger a bump.

```
workout  order lift   sets reps pct  notes
Upper    1     Bench  1    5    100  top set
Upper    2     Bench  3    8         back-off (typed in)
Upper    3     DB Row 4    10        weight 60
```

### Editing a workout in the app

On **Today**, **+ add set** under an exercise adds a set. Tap **✎ Edit** to change things in place:

- ✕ removes a set, and each set's reps, % or weight, and AMRAP can be changed
- ↑ ↓ reorder exercises, 🗑 removes one
- **+ Add exercise** (after the last exercise) adds one from your lifts or the library

Changes apply to today only, and a bar says so. Tap **Save to <workout>** to keep them. For a workout with a wave you choose:

- **All weeks**: an exercise you changed is only changed in weeks where it was the same as this week's, so
  5/3/1 waves stay intact. Added and removed exercises apply to every week.
- **Only week N**: just this week.

New workouts, their days, how often they repeat (every 1–4 weeks) and where they are in their wave are set in
**Settings → Workouts**.

### Swapping exercises

Tap **⇄ Swap** on any exercise. You get alternatives that work the same muscles, plus search over your own
exercises and an 897-exercise library ([free-exercise-db](https://github.com/yuhonas/free-exercise-db), public
domain, bundled so it works offline). You can also type any name. Then choose:

- **Just this workout**: sets and reps stay the same. Weights use the new lift's own TM / top set if it has
  one; otherwise you type them, pre-filled from the last time you did it. It's logged under the new name.
- **From now on in <workout>** / **in every workout**: renames it in the `Exercises` tab. If the work is
  %-based and the new lift has no weight yet, you're asked for one.

`npm run exercises:update` refreshes the bundled library.

### Calendar

Each workout lands on its days, every N weeks. Future dates show which wave week they'll be. Tap a day to see
what you did or what's planned (with weights). From there you can **Start** it now, **Move** that one date, or
**Skip** it. **Put back** undoes either. A logged session counts for the nearest scheduled date within 3 days.
Past dates with nothing logged show as missed. Missing a session doesn't skip a wave week.

### Coming from the old format

Sheets made by earlier versions had one `Programs` tab with program/week/day rows. On first open the app turns
each old day into a workout named after its first lift ("Squat day", "Bench day"), on the weekdays from your old
schedule and at your current position. The `Programs` tab is left alone as a backup, so you can delete it when
you're happy. `npm run sheet -- migrate` does the same from the terminal.

**After editing the sheet**, tap *Reload from sheet* in *Settings*. The sheet is the source of truth.
The seed TMs are placeholders, so set your own.

## One-time Google Cloud setup (~10 min, free)

1. Go to <https://console.cloud.google.com/>, create a project (e.g. "workout-tracker").
2. **APIs & Services → Library**: enable **Google Sheets API** and **Google Drive API**.
3. **OAuth consent screen** (Google Auth Platform):
   - User type **External**, app name, your email as support/developer contact.
   - **Data access / Scopes**: add `.../auth/drive.file` (non-sensitive, so no verification needed).
   - **Audience**: leave the app in **Testing** and under **Test users** add your own Google account
     (and anyone else who'll use it, up to 100). You don't need to publish. When you sign in, Google shows
     a "Google hasn't verified this app" screen: click **Continue**. In Testing mode Google may ask you to
     approve access again about once a week. That's one extra click, and nothing is lost.
   - Optional: you *can* click **Publish app** to skip the weekly prompt. Google often blocks this, e.g.
     when a logo is uploaded, the homepage/privacy-policy links are missing, or the account is a managed
     Workspace account. Testing mode works fine for personal use.
4. **Clients → Create client → Web application**:
   - Authorized JavaScript origins: `http://localhost:5173` and your Pages origin, e.g. `https://<you>.github.io`.
   - No redirect URIs needed.
5. Copy the **Client ID**.

The app asks only for `drive.file`, so it can see the spreadsheet it created and nothing else in your Drive.

## CLI and Claude skill (optional, ~5 min)

`npm run -s sheet -- help` lists commands for reading and editing the sheet from the terminal (status, show a
workout's weights, create or replace a workout, change its schedule, set a lift, move or skip a date, undo). Every write backs up the tab first and
supports `--dry-run`. The Claude Code skill in `.claude/skills/workout-sheet/` teaches Claude to use it, so in
Claude Code you can just say things like *"port my workouts: …"*, *"swap squat day week 3 to 5/5/5"*, *"do Pull every
other week"*, or *"move Friday's workout to Sunday"*.

One-time setup:

1. In the **same** Google Cloud project: **Clients → Create client → Desktop app**. It needs the same project
   so it can see the sheet the web app created.
2. Put its ID and secret in `.env`:
   ```
   CLI_GOOGLE_CLIENT_ID=...apps.googleusercontent.com
   CLI_GOOGLE_CLIENT_SECRET=...
   ```
3. `npm run sheet -- auth` opens Google sign-in in your browser. The login is saved in
   `~/.config/workout-tracker/` (outside the repo, along with backups). In Testing mode Google expires it about
   weekly; just run `auth` again.

## Run locally

```sh
cp .env.example .env.local     # paste your client ID
npm install
npm run dev                    # http://localhost:5173
npm test                       # unit tests for the plan/weight/calendar logic
```

## Deploy (GitHub Pages)

1. Push this repo to GitHub (branch `main`).
2. Repo **Settings → Pages → Source: GitHub Actions**.
3. Repo **Settings → Secrets and variables → Actions → Variables**: add `VITE_GOOGLE_CLIENT_ID`.
   (It's a public identifier, not a secret.)
4. Push. The workflow in `.github/workflows/deploy.yml` tests, builds and deploys to `https://<you>.github.io/<repo>/`.
5. On your phone, open that URL and use **Add to Home Screen**.

## Notes / limits

- Google access tokens last ~1 hour and browser-only apps don't get refresh tokens. When one expires, a
  **Reconnect** banner appears (one tap, no consent screen). Logged sets wait in the queue meanwhile.
- On a new device, signing in finds your existing sheet by name (`Workout Tracker`).
- Switching lb↔kg doesn't convert numbers. It changes labels and suggests default bar/plates.
- Don't rename the tabs. Columns can move.

## Code map

- `cli/`: the sheet CLI (`sheet.ts` entry, `commands.ts`, `planEdit.ts`, `oauth.ts` desktop sign-in)
- `src/lib/calendar.ts`: recurring dates per workout, pins (move/skip), done/missed matching
- `src/lib/progression.ts`: cycle TM bumps and top-set (reps) progression
- `src/lib/plan.ts`: resolves a workout's week into sets and weights, wave length and advancing
- `src/lib/workoutEdit.ts`: today-only edits (sets, exercises, order) and saving them back to a workout
- `src/lib/migrate.ts`: converts the old Programs tab into workouts
- `src/lib/weights.ts`: rounding and plate math
- `src/lib/sheetSchema.ts`: tab/column definitions, parsing, patching; `src/lib/seed.ts` holds the starter workouts
- `src/lib/offlineQueue.ts`: queued writes to Sheets (read-modify-write for Settings/Lifts)
- `src/lib/google/`: Google Identity Services token flow and the Sheets/Drive REST calls
- `src/store.tsx`: app state (sign-in, sync, cache); `src/screens/`: UI
