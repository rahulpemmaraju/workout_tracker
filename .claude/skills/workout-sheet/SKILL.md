---
name: workout-sheet
description: Read or change the user's workout tracker Google Sheet from a plain-language request, through the project's CLI. Use it to port or write workouts ("Squat day", "Upper", "Pull"), edit wave weeks, sets, reps or percentages, add or remove exercises, swap an exercise or find alternatives, change training maxes or top-set weights, switch a lift between 5/3/1-style and top-set progression, change which days a workout recurs on, move or skip one workout date, see what's planned, look at past sessions, or undo a change. Triggers: "update my squat day", "add a week to the wave", "swap leg curls for something", "what can I do instead of", "set bench to 230", "move Thursday's workout to Saturday", "what's my squat day look like", "port my workout", "do upper every other week", "change my schedule".
---

# Workout sheet

The tracker app keeps everything in a Google Sheet. Run `npm run -s sheet -- <command>` from the repo root to read and edit it. The CLI uses the app's own parsing and weight math, so a change the CLI accepts is read the same way by the app.

## Workflow

1. **Look first.** `status` shows settings, workouts (days, interval, wave position, next date) and lifts. Before changing a workout, run `dump Exercises --workout "<name>"` or `workout "<name>" --week N`. Never guess at what's in the sheet.
2. **Preview every write** with `--dry-run`. It prints a week-by-week diff and any validation errors, and writes nothing.
3. **Apply.**
   - Small, clear edits (one TM, one percentage, one move, one schedule change): show the user the dry-run summary, then apply.
   - Bigger changes (creating, replacing or deleting a whole workout, or anything you had to interpret): show the dry-run output and ask before applying.
4. **Verify.** After changing a workout or a TM, run `workout "<name>" --week N` and show the computed weights.
5. **Tell the user** the app picks the change up when it's reopened or switched back to, or with Settings → Reload from sheet.

Every write backs up the tab first and prints the backup path. To undo, run `backups`, then `restore <file>`.

Small one-off changes can also be made in the app. On Today, ✎ Edit adds or removes sets and exercises and reorders them for that session, and "Save to <workout>" makes the change permanent. Mention this when the user is about to train.

## Commands

```
status                                     JSON: settings, workouts, lifts, warnings
dump <tab> [--workout X] [--lift X] [--last N]   tabs: Settings Lifts Workouts Exercises Log TMHistory Calendar
workout [<name>] [--week N]                computed weights (default: today's or the next workout, at its current week)
calendar [--from YYYY-MM-DD] [--days N]    done / planned / missed / moved workouts by date
history <lift> [--last N]                  recent logged sets for a lift
exercises <words>                          search the exercise library (no Google needed)
similar <lift>                             library exercises for the same muscles (no Google needed)

put-workout "<name>" [--days mon,thu] [--every N] [--start YYYY-MM-DD] [--dry-run] < rows.json
                                           create a workout or REPLACE all of its exercises (stdin or --file)
schedule "<name>" [--days mon,thu|none] [--every N] [--start YYYY-MM-DD] [--active true|false]
                  [--week N] [--cycle N] [--rename NEW] [--dry-run]
delete-workout "<name>" [--dry-run]
set-lift "<lift>" [--tm N] [--inc N] [--progression cycle|reps] [--reason TEXT] [--dry-run]
set key=value ... [--dry-run]              unit round_to bar_weight plates
swap "<old>" "<new>" [--workout X] [--tm N] [--dry-run]    permanent swap, in one workout or in all of them
move "<workout>" <scheduled date> <new date> [--dry-run]
skip "<workout>" <scheduled date> [--dry-run]
unmove "<workout>" <scheduled date> [--dry-run]           undo a move or skip
log-session "<workout>" --date YYYY-MM-DD [--week N] [--cycle N] [--note TEXT] [--dry-run] < sets.json
                                           append a past session to the Log (e.g. porting old workouts)
migrate [--dry-run]                        convert an old-format sheet (Programs tab) into workouts
backups | restore <file>
auth                                       sign the CLI in (opens the user's browser)
```

To edit part of a workout, run `dump Exercises --workout "<name>"`, change the rows, then `put-workout` the full list. put-workout replaces every exercise row of that one workout and never touches other workouts. Pass the rows on stdin with a heredoc:

```sh
npm run -s sheet -- put-workout "Squat day" --days mon --dry-run <<'EOF'
[ {"week":1,"order":1,"lift":"Squat","sets":1,"reps":5,"pct":65}, ... ]
EOF
```

## The data model

**Workouts** has one row per named workout:

| column | meaning |
|---|---|
| `workout` | the name, e.g. `Squat day`, `Upper`, `Pull` |
| `days` | weekdays it recurs on, `mon,thu` (blank = unscheduled, can still be started by hand) |
| `every` | every N weeks (default 1). For N > 1, `start` sets which weeks count. |
| `active` | `FALSE` hides it from the calendar |
| `cycle`, `week` | the wave position: the week this workout does **next** time. It moves forward only when the workout is finished, so a missed session doesn't skip a week. |

**Exercises** has one row per prescription line:

| key | meaning |
|---|---|
| `week` | wave week, 1..N. **Blank = every week.** The wave length N is the workout's highest week, and a workout with no weeks has no wave. Rows for one week are that week's blank rows plus its own rows, sorted by `order`. |
| `order` | order within the workout. Consecutive rows with the same lift form one exercise. |
| `lift` | exercise name. Spell lifts exactly as in Lifts. |
| `sets`, `reps` | `sets` copies of this line. `reps` is text: `5`, `5+` (AMRAP), `8-12`. |
| `pct` | % of the lift's weight in Lifts (see progression). Blank = not computed. |
| `amrap` | `TRUE` marks AMRAP (same as `5+`) |
| `weight` | fixed weight when `pct` is blank |
| `base_lift` | take `pct` from another lift (front squat @60% of `Squat`) |
| `notes` | shown under the exercise |

If a row has neither `pct` nor `weight`, the user types the weight in the app, pre-filled from last time. Use this for back-off sets and accessories done by feel.

**Lifts** columns: `lift`, `progression`, `training_max`, `increment`, `notes`. The progression decides what `training_max` means:

- **`cycle`** (5/3/1-style): `training_max` is a TM. Exercise rows use percentages of it. When a workout finishes the last week of its wave, the app offers each of that workout's cycle lifts TM + `increment`.
- **`reps`** (top set, linear): `training_max` is the **current top-set weight**. The top-set row uses `pct: 100`. Lighter variations use less than 100, which never triggers a bump. After a workout where every ≥100% set hit its reps, the weight goes up by `increment` automatically. A miss keeps it.

**Calendar** holds pins only. `move` pins one date of one workout to another date (an empty date means skipped). Nothing else shifts. Dates without a pin follow `days`/`every`. A logged session counts for the nearest scheduled date within 3 days. Past dates with nothing logged show as missed.

**Log** and **TMHistory** are history. Read them freely. Never rewrite them with restore unless the user explicitly asks.

To add past sessions (porting old workouts), use `log-session`, oldest first: the app pre-fills hand-entered weights from the most recent session. Sets are `[{"lift":"Back Squat","weight":185,"reps":8,"target_weight":185,"target_reps":"5+"}, {"lift":"Dips","weight":15,"reps":8}, ...]`. Give `target_weight` only for programmed (%-based) sets, so accessories and back-offs pre-fill next time. It doesn't move the wave position: set that with `schedule --week/--cycle`. It refuses a second session of the same workout on the same date.

An old sheet with a **Programs** tab (program/week/day rows) is converted automatically when the app opens, or with `migrate`. Each old day becomes a workout named "<first lift> day". The Programs tab is left in place as a backup.

## Recipes

**Swapping an exercise.**
1. Run `similar "<lift>"` and suggest 3–5 options that fit the user's equipment and the movement's role (main lift or accessory). Any name works. Prefer a library match, or the user's existing naming.
2. Run `swap … [--workout X] --dry-run`. If the old lift is %-based, the new one needs its own weight: ask the user, or check `history "<new>"`.

For a swap that's only for today, tell them to tap **⇄ Swap** in the app.

**A 5/3/1 workout with accessories.** Tag the waved rows with a week. Leave rows that are the same every week blank:

```json
[
  {"week":1,"order":1,"lift":"Squat","sets":1,"reps":5,"pct":65},
  {"week":1,"order":2,"lift":"Squat","sets":1,"reps":5,"pct":75},
  {"week":1,"order":3,"lift":"Squat","sets":1,"reps":"5+","pct":85},
  {"week":2,"order":1,"lift":"Squat","sets":1,"reps":3,"pct":70},
  "... weeks 2-4 ...",
  {"order":10,"lift":"Leg Curl","sets":3,"reps":12,"weight":50}
]
```

**A top-set workout (no wave):** no week column at all.

```json
[
  {"order":1,"lift":"Bench","sets":1,"reps":5,"pct":100,"notes":"top set"},
  {"order":2,"lift":"Bench","sets":3,"reps":8,"notes":"back-off"},
  {"order":3,"lift":"DB Row","sets":4,"reps":10,"weight":60}
]
```

Set the lifts to match, e.g. `set-lift Squat --progression cycle --tm 300 --inc 10` and `set-lift Bench --progression reps --tm 225 --inc 5`.

**5/3/1 waves** (% of TM): W1 65/75/85 ×5,5,5+ · W2 70/80/90 ×3,3,3+ · W3 75/85/95 ×5,3,1+ · W4 deload 40/50/60 ×5. The "5/5/5" variant uses ×5 for every set in each week's percentages. FSL = first-set % for 5×5. BBB = 5×10 @50–60%.

**Porting the user's own workouts.** Ask for anything you can't infer:
- each workout's name and days
- which lifts use 5/3/1 and which use top sets
- TMs or top-set weights
- wave length

Then `put-workout` each one with `--days` (dry-run first), set the lifts, and finish with `status` to show the schedule.

**Schedule changes.** Use `schedule "Upper" --days tue,fri`, or `--every 2` for every other week. To jump a workout to a wave week, use `schedule "Squat day" --week 3`. To stop a workout without deleting it, use `--active false`.

## When something fails

- **"not signed in" / "login expired"**: run `npm run sheet -- auth` in the background. It opens a browser and waits up to 3 minutes. Tell the user to finish the Google sign-in in their browser, then retry. In Testing mode Google expires the CLI's login about weekly, so this is normal.
- **"CLI_GOOGLE_CLIENT_ID … not set"**: the one-time CLI setup isn't done. Walk the user through README → "CLI and Claude skill".
- **"old Programs format"**: run `migrate --dry-run`, show it, then `migrate`. Opening the app also does this.
- **"No 'Workout Tracker' spreadsheet is visible"**: the CLI's OAuth client must be in the same Google Cloud project as the web app. Otherwise follow the error's fallback.
- **Validation errors**: fix the rows. Never write around the validator by editing the sheet some other way.
