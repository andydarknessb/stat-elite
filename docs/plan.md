# StatElite v1 plan

Revises `statelite_engineering_specification.md` after the 2026-10-30 design review. Terms are defined in `GLOSSARY.md`, decisions in `docs/adr/`, tables in `supabase/migrations/`.

## Product

- A public product for families. v1 goes to a handful of families, with no payments.
- Each Athlete has one Owner and can be shared with Members through an Invite (M3, ADR 0004). No live viewing in v1: Members see a Game once it uploads, everyone else through its share card.
- Everyone signs in once per phone, before adding an Athlete, with a 6-digit code emailed to them (ADR 0007). New and returning people use the same screen, and there are no passwords. After that the app works offline.
- Photos stay on the phone. Only stats sync.
- Only a Game's Recording Phone, the Phone that started it, writes its Events (ADR 0009). A Game in progress is invisible on other Phones; if its Phone never returns, the Recorder enters it as a Backlogged Game. Two Recorders at one contest make two Games, and Remove clears the duplicate.
- Settings has "Delete my account and all data" (`delete_my_account()`), which also clears the phone. From M3, shared Athletes pass to a Member instead of being deleted. With an ended Session it only clears this phone and says so; the Account and its data stay on the server until a sign-in and a delete.
- Settings shows "Signed in as <address>" and Sign out when an Account is remembered. Sign out needs signal and nothing waiting to upload, warns with the photo count, then clears this phone, including photos, and leaves the Account and its rows on the server.

## Screens

| Screen | Design | Pattern from |
|---|---|---|
| Sign in | StatElite's name and one line on what it does, install prompt, email with a note on how it is used, then the emailed code. "Getting your Athletes…" with Retry until the first download finishes | — |
| First run | After sign-in, when the Account has no Athletes: "Add Athlete" form (name, number, optional photo), with "Signed in as" and Sign out | — |
| Home | Athlete photo, Start Game, Add past Game, season line, recent Games. The season line is the current Season's in the chosen sport, zeros and "0 Games" for a started Season with no finished Game, and the number beside the Athlete is that sport's (spec #307). Recent Games are the newest three across every sport and Season. A Phone opens on the Athlete with the newest Game that isn't removed, or the first Athlete added when none has one, and keeps that until someone switches. Tapping the photo switches Athlete when the account has more than one | MyKidDid dashboard |
| Game setup | Sport, Opponent, date, period format and, for basketball, Three-pointers (on by default), all prefilled from the last Game so starting is one tap | — |
| Live game, basketball | Shift timer and Sub In/Out toggle on top, Team–Opponent strip, half court for Shots, Free Throw row, 2-column stat tiles with live counts | Stattie (shift bar), Buckets (tiles, Free Throw row) |
| Live game, softball/baseball | Team–Opponent strip, optional Pitch buttons, Outcome grid, RBI chips, diamond for the Athlete only | spec's Plate Appearance flow |
| Games | Feed grouped Today / Yesterday / This Week; each row shows Opponent, Final Score, the Athlete's line, Plus/Minus on basketball rows, "—" on a Backlogged Game. Tapping a row opens its summary, where its Recorder can remove it (ADR 0008) and, on its Recording Phone, correct it (ADR 0012). With a sport chosen, a Season picker shows when that sport has more than one Season, current Season first, and filters the tiles and the rows; "All" lists every Game of every Season | Stattie Activity |
| Game Complete | Share card and ready-to-paste text. Undo End Game reopens the Game until Done | MyKidDid |
| Add past Game | Sport, Opponent, date, Final Score and Totals. Save opens the Backlogged Game's summary, where its Recorder can edit or remove it (ADR 0005, ADR 0006) | — |
| Insights | Practice Focus cards; layout designed at the start of M4 alongside the rules | — |
| Athlete sharing | Invite co-parent (link through the share sheet, labelled with the Athlete's name), Members list, Remove Member (Owner only), Leave (Members). Remove and Leave ask first, a removed Member's phone says so once, and an Owner's phone is told once when a Member is gone. The invitee sees the Athlete's name once joined; an old link says it has been used, and a connection failure offers Retry. Members also edit the Athlete's name and number and its Seasons, from Home's Edit | — |
| Edit Athlete | Name, number and photo, then the Athlete's Seasons, each labelled from its dates ("Nov 2026 to now", "Mar to Nov 2026", "Before Mar 2026") with its number. "Start a new Season" asks sport, start date (today by default) and number (prefilled with that sport's last number), and refuses a second Season in the same sport on the same start date. A started Season's date and number can be edited and the Season removed; its Games fall back into the Season before it. A Game belongs to the Season its date falls in (ADR 0011), and its share card carries that Season's number. Under the number field, when the Athlete has a number, a hint points a parent with a new number to "Start a new Season" | — |

Navigation: bottom tabs Home · Games · Insights. Settings sits behind the gear on Home.

Interaction rules:

- **Shot entry:** tap the spot, then MAKE or MISS (no default). A spot beyond the arc counts as a 3, with a toggle to correct it before MAKE/MISS. With Three-pointers off every Shot counts 2, the arc stays, and `Turn on 3PT` takes the toggle's place for the rest of the Game. Free Throws use `MAKE | Free Throws made/att | MISS` with no spot. The tally reads `2PT · 3PT · FT · pts`, and its points count all three.
- **Basketball tiles:** OREB, DREB, AST, STL, BLK, TO, FOUL.
- **Undo:** a 3-second toast ("Missed 3PT · Undo") plus a persistent "Undo (last Event)" button that keeps stepping back. Each Undo adds a Retraction. On Game Complete, until Done, Undo End Game retracts it and reopens the Game. Past Done, its Recorder makes a Correction instead (ADR 0012).
- **Correction:** Edit on a recorded Game's summary, shown only to its Recorder on its Recording Phone, at any time after Done. It lists the Game's counted Events in order under their Period, each with Remove, and adds a missed Shot, Free Throw, stat tile, Plate Appearance or Baserunning to a chosen Period (the last by default) with the live controls. Opponent, date and Final Score sit above the list. Nothing is written until Save; Cancel discards. Sub In, Sub Out, mid-Game Score Snapshots, Periods and Pitches can't be changed, and removing an Event leaves the Events after it as they are. The Game shows no mark that it was corrected.
- **Score strip:** the Recorder updates it from the scoreboard. The Athlete's own points add to it automatically. Sub In, Sub Out and End Game record a Score Snapshot, and End Game requires one in every sport. Scores are whole numbers from 0 to 999.
- **Pitches (optional):** Ball · Called strike · Swinging strike · Foul. The count shows only when they're used.
- **Softball/baseball Outcomes:** 1B, 2B, 3B, HR · Walk, Hit by pitch, Error, Fielder's choice · Strikeout, Ground out, Fly out, Line out · Sac fly, Sac bunt. Then the RBI chips 0–4. Once the Athlete is on base, tap 2nd, 3rd, Scored, Out, or Stole. A new Period takes the Athlete off base. While the RBI chips or the base moves are up, the batting line is hidden.
- **Button Size:** Compact, Standard, Bleacher. Bleacher splits the basketball live screen into two swipe pages (Shots | Other stats). A sideways swipe that starts elsewhere on the live screen turns the page too, except on the open Shifts list and the End Game form.
- **Field mode:** forces the light theme, for bright sun. A sun button in the live screen's period row and a Field mode button in Settings under Button Size switch it. It stays on until turned off and is never uploaded.
- **Theme:** dark on every phone until Field mode is on. Color only carries meaning: green for make, red for miss, neutral for counting tiles. StatElite uses its own palette.

## Stats

- **Plus/Minus** per Shift = change in Team score − change in Opponent score between the Sub In and Sub Out snapshots (ADR 0002).
- **Playing Share** = total Shift time ÷ Game elapsed time, shown with the Shift count. All times are wall-clock; there is no game clock.
- **AVG** = H / AB; **OBP** = (H + BB + HBP) / (AB + BB + HBP + SF); **SLG** = total bases / AB, where AB = Plate Appearances − BB − HBP − SF − SAC.

## Milestones

**M1: shell, local store, sync**
- vite-plugin-pwa manifest (`display: standalone`), Workbox precache, Add to Home Screen prompt, `navigator.storage.persist()`.
- Dexie Event log: phone-generated UUIDs, `seq` per Game, client timestamps.
- Undo through Retraction Events.
- Button Size setting and theme tokens.
- Supabase schema and row-level security (`supabase/migrations/`).
- Outbox uploads after each tap when online, on launch, on reconnect and on returning to the app, plus a sync badge that reads "All synced" at zero and "N not synced · saved on this phone" once rows have waited a second, and "All synced" again at once (ADR 0001). A Refused Row holds the rows behind it, and Home says so until it uploads.
- Download at sign-in brings back the account's Athletes, Games and Events on a new phone.
- Athlete and Game edits sync as latest edit wins; Events stay insert-only (ADR 0001).
- Sign in with an emailed code (ADR 0007), Sign out, and Delete account.
- First run (Add Athlete) and the Athlete switcher on Home.

**M2: basketball**
- Game setup, prefilled from the last Game.
- Live screen, Shot entry, Free Throws, stat tiles.
- Periods: halves, quarters or eight periods, plus overtime; softball and baseball count innings, labelled "Inn N". Basketball advances by "Next period"; softball and baseball advance by "Next inning".
- Sub In/Out, score strip, Plus/Minus, Playing Share. An open Shift survives an app restart: a Sub In with no Sub Out means the Athlete is on court.
- Bleacher two-page layout, Home, Games feed.

**M3: sharing an Athlete (ADR 0004)**
- Invite, Members, Remove Member and Leave, as ADR 0004 describes. Accepting an Invite signs the invitee in and makes them a Member.
- Download also runs on launch, on reconnect and on returning to the app, bringing in Games recorded on other phones.
- Delete account: each shared Athlete passes to the Member who joined first, and the delete screen says so. A Member's own deletion leaves the Games they recorded with the Athlete.

**M4: share card and Practice Focus**
- Game Complete sheet: a 1200×1200 card drawn with OffscreenCanvas in a worker, shared with Web Share files, plus copy text.
- Insights tab with Practice Focus cards. Rules run on the phone over the last 5 Games, staying silent on any zone with fewer than about 10 attempts. Exact zones and rules get designed at the start of M4 from M2 data. First candidates: Free Throw drop-off late in games, weak-side conversion.

**M5: softball and baseball**
- Plate Appearance flow, optional Pitches, Outcome grid, RBI chips, Athlete-only diamond, score strip with a required Final Score.
- AVG, OBP and SLG.
- Baseball is a label on the same engine.

## Before the first family

- On production: a real sign-in from an address outside the Supabase team (#149), and a by-hand iPhone pass (#242).
- Fixes from #241: the End Game form, sideways scroll on narrow screens, the floating tab bar, the toast over the Period row, and the safe areas.

## Promotion

A PR from `integration` into `main`, which a human merges once `supabase migration list --remote` shows nothing missing. It takes a merge commit, because a squash makes the next promotion conflict with itself. The repo's rulesets require the `test` check on both branches. Spec #197's remaining tickets ship in later promotions.

## Cut from v1

Streak evaluator · video highlights and training log · live viewing · background sync (iOS doesn't support it) · photo sync · cross-device conflict resolution · AI-generated insights · passwords and social sign-in · changing an Account's email · parent profile fields · deleting one Athlete · moving a Game in progress to another Phone · naming a Season · a total across every Season · moving one Game to another Season by hand · editing a Season's sport · a Season's end date · a captcha on sign-up.

## Stack

React + TypeScript + Vite, vite-plugin-pwa 2 (Workbox 7), Dexie 4, supabase-js. The outbox is our own code; PowerSync was rejected in ADR 0001.

Hosting: Netlify serves production at https://stat-elite.netlify.app, rebuilt from `main` on every push, and `integration` at https://integration--stat-elite.netlify.app. Netlify's project settings name those branches, and `netlify.toml` holds the build. Both deploys use one Supabase project, so every migration must keep the app on `main` working. The Supabase env vars live in Netlify, not the repo.

Minimum platform: iOS 16.4, the first version with OffscreenCanvas, and current Chrome on Android.
