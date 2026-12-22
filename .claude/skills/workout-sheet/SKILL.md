---
name: workout-sheet
description: Read or change the user's workout tracker Google Sheet from a plain-language request, through the project's CLI. Use it to port or write workouts ("Squat day", "Upper", "Pull"), edit sets, reps, percentages or 5/3/1-style waves, add or remove exercises, swap an exercise or find alternatives, change training maxes or top-set weights, switch a lift between a wave and top-set progression, change which days a workout recurs on, move or skip a workout's next date, see what's planned, look at past sessions, log old sessions, or undo a change. Triggers: "update my squat day", "add a week to the wave", "swap leg curls for something", "what can I do instead of", "set bench to 230", "move Thursday's workout to Saturday", "what's my squat day look like", "port my workout", "do upper every other week", "change my schedule".
---

# Workout sheet

The tracker app keeps everything in a Google Sheet that's laid out like a hand-written training log, so the user can also read and edit it directly. Run `npm run -s sheet -- <command>` from the repo root. The CLI uses the app's own parser and planner, so it makes exactly the edits the app would make.

## The sheet

- **`Settings`**: `key | value` rows (`unit`, `round_to`, `bar_weight`, `plates`).
- **`Progressions`**: named waves for percentage programs (see below).
- **One tab per workout** ("Squat day", "Upper"…). Any other tab with an `Exercise` header row is a workout too.

A workout tab:

```
Days      | Mon
Every     | 1 week
          |
Exercise  | Sets × Reps | Progression | Max   | Notes   | 2026-12-07           | 2026-12-14          | 2026-12-21 (next)
Squat     |             | 5/3/1       | 275   |         | W1 180x5, 205x5, 235x8 | W2 195x3, 220x3, 250x5 | W3 205x5, 235x3, 260x1+
Leg Curl  | 3x10-12 @50 |             |       | seat 4  | 50x12,12,11          | Nordic Curl: x6,6,5 | 50x12x3
Calf Raise|             |             |       |         |                      | 90x15x3             |
Session notes |         |             |       |         |                      | felt good           |
```

- Rows above the header: `Days` (`Mon, Thu`; blank = unscheduled), `Every` (`2 weeks`), `Start` (which weeks count for every-N), `Active` (`no` hides it), `Notes`.
- **Columns A–E define the program.** A row with no Sets × Reps and no Progression is log-only (not planned), e.g. an exercise done once, or one that was swapped out.
- **Each date column is a session**: one cell per exercise. The newest is on the right. The app writes a `<date> (next)` column with the planned sets for the next session; logging turns it into a plain date.
- `Session notes` is the last row: per-session comments.

**Cell shorthand**:
- Log cells: `225x5, 205x8` · `155x8x3` (3 sets) · `70x12,12,11` · `BWx8` / `x8` · `BW+25x6` · `185x5+` (AMRAP) · `W2 …` (wave week) · `Nordic Curl: x6,6,5` (done instead of this row's exercise) · `(comment)`.
- Sets × Reps: `3x10-12` · `1x5, 3x8` · `5x10 @50%` · `3x8 @135` · `2x5 @60% of Back Squat`. With a Max and no wave, the **first part is the top set at the Max**, and later parts without `@` are typed in during the workout (pre-filled from last time).
- Progression: blank (none), `+5` (top set goes up 5 when every rep is hit, the top of a range like `6-8`; a miss keeps it), `5/3/1` (a wave from Progressions; Max is the training max, bumped by the wave's Increment after its last week), `5/3/1 +5` (wave with its own increment).
- Max: training max (wave) or current top-set weight (`+N`). The same lift in several workouts shares one Max; set-lift changes it everywhere.

**Progressions tab**: one block per wave, blank row between blocks, `#` rows are comments:

```
5/3/1     | Week 1  | Week 2  | Week 3  | Deload
          | 65% x5  | 70% x3  | 75% x5  | 40% x5
          | 75% x5  | 80% x3  | 85% x3  | 50% x5
          | 85% x5+ | 90% x3+ | 95% x1+ | 60% x5
Increment | 10
```

Cells are `% x reps` (`+` = AMRAP), optionally `x sets` (`50% x10 x5`). A blank cell = nothing that week. With a wave, the row's Sets × Reps holds extra work done every week (e.g. `5x10 @50%`).

The wave week of the next session comes from the `W` tag in the `(next)` column (else the week after the last logged one). Change it with `schedule --week N`.

## Workflow

1. **Look first.** `status` shows workouts (days, wave position, next date), lifts and warnings. Before changing a workout, run `dump "<tab>"` (exact cells with row numbers) or `workout "<name>" --week N` (computed weights). Never guess what's in the sheet.
2. **Preview every write** with `--dry-run`. It prints the summary and every cell/row/column it would change, and writes nothing.
3. **Apply.**
   - Small, clear edits (one Max, one row, one move, one schedule change): show the dry-run summary, then apply.
   - Bigger changes (creating, rewriting or deleting a workout, a new wave, anything you had to interpret): show the dry-run and ask first.
4. **Verify.** After changing a workout, wave or Max, run `workout "<name>" --week N` and show the weights.
5. **Tell the user** the app picks the change up when reopened, or with Settings → Reload from sheet.

Every write backs up the tabs it touches and prints the backup path. To undo: `backups`, then `restore <file> [--tab NAME]`.

For edits the CLI doesn't cover (e.g. fixing a typo in an old log cell), tell the user which cell to change in the sheet; it's meant to be edited by hand.

## Commands

```
status                                     JSON: settings, workouts, lifts, progressions, warnings
dump "<tab>"                               a tab's cells with row numbers (formulas as written)
workout ["<name>"] [--week N]              computed weights (default: today's or the next workout)
calendar [--from YYYY-MM-DD] [--days N]    done / planned / missed / moved by date
history "<lift>" [--last N]                recent logged sets of a lift
exercises <words> | similar "<lift>"       exercise library (no Google needed)

put-workout "<name>" [--days mon,thu] [--every N] [--start YYYY-MM-DD] [--dry-run] < rows.json
schedule "<name>" [--days mon,thu|none] [--every N] [--start D] [--active true|false] [--week N] [--rename NEW]
delete-workout "<name>"                    deletes the tab, logged history included: confirm first
set-lift "<lift>" [--max N] [--progression "5/3/1"|"+5"|none] [--workout X]
set key=value ...                          unit round_to bar_weight plates
put-progression "<name>" < wave.json       add or replace a wave
swap "<old>" "<new>" [--workout X] [--max N]
move "<workout>" <its next date> <new date> | skip "<workout>" <its next date> | unmove "<workout>"
log-session "<workout>" --date YYYY-MM-DD [--note TEXT] < cells.json
migrate [--dry-run]                        old-format sheet → workout tabs
backups | restore <file> [--tab NAME]
auth                                       sign the CLI in (opens the user's browser)
```

**put-workout** sets columns A–E of one workout: the planned rows, in order. Existing rows are matched by exercise name, so their history stays in place. A planned row you leave out stops being planned: if it has logged sets it stays as a log-only row, otherwise it's deleted. Keys: `exercise` (required), `sets`, `progression`, `max`, `notes`.

```sh
npm run -s sheet -- put-workout "Squat day" --days mon --dry-run <<'EOF'
[
  {"exercise": "Squat", "sets": "5x10 @50%", "progression": "5/3/1", "max": 275, "notes": "BBB after the main sets"},
  {"exercise": "Leg Curl", "sets": "3x10-12 @50"},
  {"exercise": "Hanging Leg Raise", "sets": "3x15"}
]
EOF
```

**put-progression** wave.json: `{"weeks": [["65% x5","75% x5","85% x5+"], ["70% x3","80% x3","90% x3+"], ...], "labels": ["5s","3s","1s","Deload"], "increment": 10}`. Each inner array is one week's sets, top to bottom.

**log-session** (porting old sessions) cells.json: `{"Back Squat": "W1 140x5, 165x5, 185x8", "Leg Curl": "70x12,12,11"}`. Each session goes in its own date column, in date order; exercises without a row get a log-only row. It doesn't change Maxes or the wave position (use `set-lift --max` / `schedule --week`). It refuses a second session of the same workout on the same date.

**move/skip** work on the next session only (the `(next)` column's date). Other dates follow the schedule.

## Recipes

**Swapping an exercise.**
1. Run `similar "<lift>"` and suggest 3–5 options that fit the user's equipment and the movement's role. Any name works; prefer the user's own naming.
2. `swap … [--workout X] --dry-run`. The new exercise gets its own row under the old one, with the same sets and progression; the old row keeps its history as log-only. If the old one used a Max, pass `--max` for the new one (ask, or check `history "<new>"`).

For a one-day swap, tell them to tap **⇄ Swap** in the app (it's logged as `New name: …` in the original row).

**A top-set lift:** `{"exercise":"Bench","sets":"1x5, 3x8","progression":"+5","max":225}` = a top set of 5 at 225 and 3 back-off sets of 8 typed in. Hitting 5 reps on the top set moves Max to 230.

**A 5/3/1 lift:** `{"exercise":"Squat","progression":"5/3/1","max":300}` (the wave must exist in Progressions; the default sheet has `5/3/1` and `5/3/1 BBB`). Add same-every-week extras in `sets`, e.g. `"5x5 @65%"` for FSL.

**Porting the user's own workouts.** Ask for anything you can't infer: each workout's name and days, which lifts are waves vs top sets, their Maxes, and any custom wave. Then put-progression (if needed) and put-workout each workout with `--days` (dry-run first), log-session past sessions oldest first if they want history, and finish with `status`.

**Schedule changes.** `schedule "Upper" --days tue,fri`, `--every 2` for every other week, `--week 3` to jump the next session to wave week 3, `--active false` to pause without deleting.

## When something fails

- **"not signed in" / "login expired"**: run `npm run sheet -- auth` in the background. It opens a browser and waits up to 3 minutes. Tell the user to finish the Google sign-in, then retry. In Testing mode Google expires the CLI's login about weekly.
- **"CLI_GOOGLE_CLIENT_ID … not set"**: one-time CLI setup isn't done; see README → "CLI and Claude skill".
- **"old one-row-per-set format"**: run `migrate --dry-run`, show it, ask, then `migrate`. Opening the app also does this. Old tabs are left in place.
- **"No 'Workout Tracker' spreadsheet is visible"**: the CLI's OAuth client must be in the same Google Cloud project as the web app; otherwise follow the error's fallback.
- **Validation errors**: fix the input. If the user wants something the shorthand can't express, put it in Notes and tell them.
