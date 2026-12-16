# A Game's Season comes from its date

A parent starts a new Season when the Athlete's season turns over, often with a new number, and the season card starts again from zero. A started Season is a row holding an Athlete, a sport, a start date and a number. A Game stores no Season: it belongs to the Season of its sport with the latest start date on or before the Game's date. The Games dated before a sport's first started Season form the first Season, which has no row and uses `athletes.jersey_number`.

## Considered Options

- **Stamp each Game with its Season when it is recorded:** a Backlogged Game entered after the new Season starts would land in the wrong Season, and a parent who starts the Season two Games late would have to move those Games, so both cases need a move-a-Game command. The app on `main` shares the database and would keep writing Games with no Season.
- **A row for every Season, the first included, and no number on the Athlete:** every Athlete and sport would need a backfill, an Athlete has no sport until its first Game so Add Athlete would have nowhere to put the number, and the app on `main` still reads and writes `athletes.jersey_number`.

## Consequences

- Editing a Season's start date, or removing a Season, moves Games between Seasons without touching a Game row. Editing a Backlogged Game's date can move it too.
- An Athlete who plays two sports has one number across both first Seasons. A sport gets a number of its own only when a Season is started in it.
- Two Phones that are offline can each start a Season in the same sport. Both rows stand until someone removes one.
- A Phone running a build from before Seasons shows each sport as one stretch, with the Athlete's number on every Game.
- `docs/plan.md` cut "Season date boundaries" from v1. This decision lifts that cut.
