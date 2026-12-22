# Workout Tracker

A small personal PWA for percentage-based, multi-week programs (5/3/1, 5/5/5, custom squat cycles…).
Everything is stored in a Google Sheet that you own and can edit directly. There's no server and no database.

- **The sheet is the program.** Each workout is its own tab, laid out like a paper log: a row per exercise
  (sets × reps, progression, max, notes), then a column per session (`225x5, 205x8`). Write programs and log
  workouts right in the sheet if you like; the app reads the same shorthand.
- **Named workouts that recur.** "Squat day" on Mondays, "Upper" on Wednesdays, "Pull" every other Friday.
- **Today's weights are computed** from your maxes, rounded to your plates, with a per-side plate breakdown.
- **Progression is set per lift.** A % wave from the `Progressions` tab (5/3/1 and friends) for some lifts, a
  top set that goes up when you hit your reps for others.
- **Edit in the app.** Add or remove sets and exercises and reorder them for today, then keep it for that session
  only or save it to the workout.
- **Calendar.** Past sessions come from the date columns, upcoming ones from each workout's days. Move or skip
  the next one, and see what you missed.
- **Edit with Claude.** A CLI plus a Claude Code skill turn plain-language requests ("add a deload week",
  "bench top set is 230 now") into checked, backed-up sheet edits.
- **Gym Wi-Fi friendly.** It opens from a local cache, keeps a workout in progress if you reload, and queues
  writes until you're back online.

## The sheet

On first sign-in the app creates a spreadsheet called **Workout Tracker**:

| Tab | What it holds |
|---|---|
| `Settings` | `unit` (lb/kg), `round_to`, `bar_weight`, `plates` (e.g. `45,35,25,10,5,2.5`) |
| `Progressions` | named % waves, e.g. `5/3/1` |
| one tab per workout | its schedule, exercises and every session you've logged |

### A workout tab

```
Days          | Mon
Every         | 1 week
              |
Exercise      | Sets × Reps  | Progression | Max | Notes  | 2026-12-07             | 2026-12-14             | 2026-12-21 (next)
Squat         |              | 5/3/1       | 275 |        | W1 180x5, 205x5, 235x8 | W2 195x3, 220x3, 250x5 | W3 205x5, 235x3, 260x1+
Leg Curl      | 3x10-12 @50  |             |     | seat 4 | 50x12,12,11            | Nordic Curl: x6,6,5    | 50x12x3
Calf Raise    |              |             |     |        |                        | 90x15x3                |
Session notes |              |             |     |        |                        | felt good              |
```

- **Above the header**: `Days` (`Mon, Thu`, blank = start it by hand), `Every` (`2 weeks`), `Start` (which
  weeks count for every-N), `Active` (`no` pauses it), `Notes`.
- **Columns A–E are the program.** Headers are matched by name, so you can move them (and `Lift`, `TM`,
  `Weight`… work too). A row with no Sets × Reps and no Progression is just logged, not planned.
- **Each date column is a session**, newest on the right (columns A–E stay frozen). The app writes a
  `<date> (next)` column with the next session's plan; logging the workout turns it into a plain date.
  Typing a session in by hand works the same: add a date column and fill in the cells.

**Shorthand.** In session cells: `225x5, 205x8` · `155x8x3` (3 sets) · `70x12,12,11` (reps per set) · `BWx8` or
`x8` · `BW+25x6` · `185x5+` (AMRAP) · `W2 …` (wave week) · `Nordic Curl: x6,6,5` (done instead, i.e. a one-day
swap) · `(any comment)`.

In Sets × Reps: `3x10-12` · `1x5, 3x8` · `5x10 @50%` (of the Max) · `3x8 @135` · `2x5 @60% of Back Squat`.
Sets without a weight are typed in during the workout, pre-filled from last time.

### Progression

The Progression column picks one per lift:

- **blank**: nothing changes on its own.
- **`+5`** (top set + back-offs): Max is your **current top-set weight**, and the first part of Sets × Reps is
  the top set (`1x5, 3x8` = top set of 5, then 3 back-offs of 8). When every top-set rep is hit, Max goes up 5.
  Miss one and it stays. A rep range needs its top: `1x6-8` goes up at 8 reps.
- **`5/3/1`** (or any wave in `Progressions`): Max is a training max. Each session does that wave week's
  sets, plus whatever is in Sets × Reps (e.g. BBB `5x10 @50%`). After the last week, the app proposes Max +
  the wave's increment (editable, or repeat with the same max). `5/3/1 +5` overrides the increment.

A lift used in several workouts shares one Max.

The `Progressions` tab has one block per wave, with blank rows between blocks:

```
5/3/1     | Week 1  | Week 2  | Week 3  | Deload
          | 65% x5  | 70% x3  | 75% x5  | 40% x5
          | 75% x5  | 80% x3  | 85% x3  | 50% x5
          | 85% x5+ | 90% x3+ | 95% x1+ | 60% x5
Increment | 10
```

Cells are `% x reps` (`+` = AMRAP), optionally `x sets` (`50% x10 x5`). Leave a cell blank to skip that set
that week. Each workout keeps its own place in its wave: the next session's week is the `W` tag in its
`(next)` column, so a missed session doesn't skip a week.

### Editing a workout in the app

On **Today**, **+ add set** under an exercise adds a set. Tap **✎ Edit** to change things in place:

- ✕ removes a set, and each set's reps, % or weight, and AMRAP can be changed
- ↑ ↓ reorder exercises, 🗑 removes one
- **+ Add exercise** (after the last exercise) adds one from your lifts or the library

Changes apply to today only, and a bar says so. **Save to <workout>** writes them to the workout's rows. An
exercise you remove keeps its row if it has history; it just stops being planned.

New workouts, their days, how often they repeat (every 1–4 weeks), where they are in their wave and each
lift's Max are set in **Settings**.

### Swapping exercises

Tap **⇄ Swap** on any exercise. You get alternatives that work the same muscles, plus search over your own
exercises and an 897-exercise library ([free-exercise-db](https://github.com/yuhonas/free-exercise-db), public
domain, bundled so it works offline). You can also type any name. Then choose:

- **Just this workout**: it's logged in the original row as `New name: 135x8, …`.
- **From now on**: the new exercise gets its own row right under the old one, with the same sets and
  progression. The old row keeps its history. If the work is based on a Max, you're asked for the new one's.

`npm run exercises:update` refreshes the bundled library.

### Calendar

Each workout lands on its days, every N weeks. Future dates show which wave week they'll be. Tap a day to see
what you did or what's planned (with weights). From there you can **Start** it now, or **Move** or **Skip** the
workout's next session (that's the date of its `(next)` column). **Put back** undoes either. A logged session
counts for the nearest scheduled date within 3 days. Past dates with nothing logged show as missed.

### Coming from the old format

Sheets made by earlier versions stored one row per set (`Workouts`, `Exercises`, `Lifts`, `Log`… tabs). On first
open the app converts them to workout tabs: your programs, maxes, waves (as `Progressions`), every logged
session as a date column, and the next session at your current wave week. The old tabs are left alone, so you
can check the result and delete them when you're happy. `npm run sheet -- migrate --dry-run` previews the same
conversion from the terminal.

**After editing the sheet by hand**, tap *Reload from sheet* in *Settings* (or just reopen the app). The seed
workouts and maxes are placeholders, so replace them with your own.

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
workout's weights, write a workout or a wave, change a schedule or a Max, swap, move or skip the next session,
log old sessions, undo). They make the same edits as the app. Every write backs up the tabs it touches and
supports `--dry-run`, which lists every cell it would change. The Claude Code skill in `.claude/skills/workout-sheet/` teaches Claude to use it, so in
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
- Rename `Settings` and `Progressions` and the app won't find them. Workout tabs can be renamed (that renames
  the workout), and columns can move.

## Code map

- `cli/`: the sheet CLI (`sheet.ts` entry, `commands.ts`, `oauth.ts` desktop sign-in, `fakeSheets.ts` for tests)
- `src/lib/notation.ts`: the cell shorthand (`225x5, 205x8`, `3x8 @135`, `65% x5+`, `5/3/1 +5`)
- `src/lib/layout.ts`: finds things in tabs (header row, columns by name, exercise rows, date columns)
- `src/lib/book.ts`: reads the whole sheet into what the app uses (workouts, lifts, plan, sessions)
- `src/lib/edits.ts`: every change as steps (insert/move rows and columns, cell writes) planned against the sheet as
  it is now; the same steps go to Google, to the CLI's `--dry-run`, and to the app's local copy
- `src/lib/cells.ts`: a finished workout → log cells and the next `(next)` column; Today's edits → rows to save
- `src/lib/plan.ts`: resolves a workout's week into sets and weights
- `src/lib/progression.ts`: wave TM bumps and top-set (`+N`) progression
- `src/lib/calendar.ts`: recurring dates per workout, moves via the `(next)` column, done/missed matching
- `src/lib/workoutEdit.ts`: today-only edits (sets, exercises, order)
- `src/lib/migrate.ts`: converts the old one-row-per-set format into workout tabs
- `src/lib/weights.ts`: rounding and plate math; `src/lib/seed.ts`: the starter sheet
- `src/lib/offlineQueue.ts`: queued changes, each planned against a fresh read of the sheet when sent
- `src/lib/google/`: Google Identity Services token flow and the Sheets/Drive REST calls
- `src/store.tsx`: app state (sign-in, sync, cache); `src/screens/`: UI
