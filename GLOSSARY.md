# StatElite

A phone app a parent uses on the sideline to record one child's games, then share and learn from them.

## People

**Athlete**:
The child whose games are recorded. Every Game belongs to exactly one Athlete.
_Avoid_: player, kid, profile, child

**Account**:
One person's record on the server, reached with a verified email. It can own Athletes and be a Member of others; signing in after deleting it makes a new Account.
_Avoid_: user, profile, login

**Phone**:
One copy of the app's data on a device. Safari and the home-screen app on one iPhone are two Phones.
_Avoid_: device, browser, client

**Session**:
A Phone's sign-in as an Account, held with the server, until Sign out or until the server ends it.
_Avoid_: login, auth state

**Remembered Account**:
The Account a Phone last signed in with, kept on the Phone so it keeps recording when its Session cannot be read.
_Avoid_: current user, cached account

**Owner**:
The Account an Athlete belongs to, with sole say over its Members.
_Avoid_: admin, creator

**Member**:
An Account invited to share an Athlete. A Member sees every Game of that Athlete, can record new ones, edits the Athlete's name, and starts and edits its Seasons.
_Avoid_: co-parent (outside UI copy), collaborator, guest, viewer

**Invite**:
A link that makes whoever accepts it a Member of one Athlete.
_Avoid_: share link, invitation code

**Recorder**:
The person whose Phone records a Game. Each Game has exactly one Recorder.
_Avoid_: user, parent, scorekeeper, tracker

**Recording Phone**:
The one Phone that writes a Game's Events: the Phone that started the Game.
_Avoid_: active phone, live phone, second device

## Games

**Game**:
One contest the Athlete plays in, from first Event to Final Score.
_Avoid_: match, session, contest

**Team**:
The side the Athlete plays for. UI copy labels it with the Athlete's name; its score is still the whole side's.
_Avoid_: us, home

**Opponent**:
The side the Athlete's Team plays against.
_Avoid_: them, away, other team

**Score Snapshot**:
The Team and Opponent scores as read off the scoreboard at one moment.
_Avoid_: score update, scoreboard entry

**Final Score**:
The Score Snapshot taken when the Game ends, or entered with a Backlogged Game.
_Avoid_: result

**Backlogged Game**:
A Game entered after it was played, from its Totals and Final Score, with no Events.
_Avoid_: past game (outside UI copy), historical game, imported game, manual game

**Totals**:
The counts of what the Athlete did in a Backlogged Game, entered all at once.
_Avoid_: box score, stat line, aggregates

**Removed Game**:
A finished Game its Recorder removed: every Phone hides it, and its row stays on the server (ADR 0006, ADR 0008).
_Avoid_: deleted game, erased game, trashed game

**Season**:
One stretch of an Athlete's Games in one sport, with the number the Athlete wore in it. A started Season runs from its start date until the next Season in that sport starts; the Games dated before the first started Season form the first Season, which uses the Athlete's own number. A Game belongs to the Season its date falls in. A Season's stats count its finished Games; a Removed Game is left out.
_Avoid_: career, all-time, year

**Period**:
One segment of a Game: a quarter, a half, one of eight periods, an overtime, or an inning.
_Avoid_: game period, segment

**Event**:
One thing the Athlete did in a Game, as entered by the Recorder.
_Avoid_: action, stat, play, telemetry

**Event log**:
A Game's Events in the order they were entered. Events are only ever added.
_Avoid_: history, timeline

**Undo**:
Retracting the most recent Events, newest first. A retracted Event no longer counts toward any stat.
_Avoid_: delete, cancel

**Retraction**:
An Event recording that an earlier Event was undone, or removed in a Correction.
_Avoid_: deletion, tombstone

**Correction**:
A change to a finished recorded Game after Done, made by its Recorder on its Recording Phone: its Opponent, date or Final Score, Events removed by Retraction, and missed Events added to a Period.
_Avoid_: amend, fix, edit stats

## Basketball

**Spot**:
Where on the half court a Shot was taken, read across the court's width and along its length from the baseline.
_Avoid_: location, coordinates, position

**Shot**:
A field-goal attempt: a Spot, a result (make or miss), and a value of 2 or 3.
_Avoid_: FG, attempt

**Free Throw**:
A one-point attempt from the line, recorded with a result and no Spot.
_Avoid_: foul shot, foul points

**Three-Pointers**:
Whether a basketball Game has Shots worth 3. On unless the Recorder turns them off in Game setup, and the Recorder can turn them on during the Game. With them off, every Shot is worth 2.
_Avoid_: 3PT mode, threes

**Shift**:
One continuous stretch with the Athlete on the court, from Sub In to Sub Out.
_Avoid_: stint, rotation

**Sub In / Sub Out**:
The Events marking the Athlete entering and leaving the court. Each carries a Score Snapshot.
_Avoid_: substitution, check in

**Plus/Minus**:
Points the Team scored minus points the Opponent scored, counted only during the Athlete's Shifts.
_Avoid_: net rating, impact score

**Playing Share**:
The fraction of a Game's elapsed time the Athlete spent in Shifts.
_Avoid_: minutes played, playing time

## Softball and Baseball

**Plate Appearance**:
One turn the Athlete takes at bat, ending in an Outcome.
_Avoid_: PA, at-bat (that's a narrower term)

**At-Bat**:
A Plate Appearance that counts toward batting average: any except a Walk, Hit by Pitch, Sac Fly, or Sac Bunt.
_Avoid_: AB, turn at bat

**Outcome**:
How a Plate Appearance ended: a hit, a reach (Walk, Hit by Pitch, Error, Fielder's Choice), an out, or a sacrifice.
_Avoid_: result, play

**Pitch**:
One ball, strike, or foul thrown to the Athlete during a Plate Appearance. A foul is a strike only while the Count has fewer than two strikes; with two, it leaves the Count as it was. Recording Pitches is optional.
_Avoid_: count entry

**Count**:
The balls and strikes of the Plate Appearance in progress. It shows once a Pitch is logged in that Plate Appearance, and resets at each Outcome and each new Period.
_Avoid_: pitch count, B-S

**Strikeout looking**:
A strikeout whose last called or swinging strike was a called strike. It follows from the Pitches and is never recorded on its own; the Outcome stays Strikeout.
_Avoid_: called strikeout, K looking

**Strikeout swinging**:
A strikeout whose last called or swinging strike was a swinging strike. It follows from the Pitches and is never recorded on its own; the Outcome stays Strikeout.
_Avoid_: swinging K

**RBI**:
A run that scored because of the Athlete's Plate Appearance, as counted by the Recorder.
_Avoid_: runs batted in

**Baserunning**:
One move of the Athlete once on base: to 2nd, 3rd, Scored or Out, marked Stole or not. Scored counts a run; a move marked Stole counts a stolen base. A new Period takes the Athlete off base.
_Avoid_: runner, base event

## Insights

**Practice Focus**:
Drill recommendations drawn from the Athlete's recent Games.
_Avoid_: insights, practice insights, recommendations

**Zone**:
One of the places a Shot counts for Practice Focus: `rim` under 8 ft from the basket, or `mid` or `three` by the Shot's value, each on the `left` (the left 40% of the court's width), `center` (the middle 20%, edges included) or `right` (the right 40%) side.
_Avoid_: area, section, region

## App

**Button Size**:
How large the live-game buttons are: Compact, Standard, or Bleacher.
_Avoid_: Bleacher Mode, Oversized, target resizing

**Field mode**:
The light, high-contrast theme for bright sun, switched from Settings or the live screen. The app is dark otherwise, whatever the device's setting.
_Avoid_: sun mode, outdoor mode, light mode

**Sync**:
A Phone exchanging rows with the server: the Outbox's rows upload, and the rows the Account can see download. It happens only while the app is open.
_Avoid_: refresh, replication, backup

**Outbox**:
The rows on a Phone waiting to upload, in the order they were written.
_Avoid_: sync queue, upload list

**Refused Row**:
A row in the Outbox the server answered and will not take. No signal is not a refusal.
_Avoid_: failed upload, stuck row, dead letter
