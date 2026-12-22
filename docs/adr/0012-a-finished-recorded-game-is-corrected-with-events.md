# A finished recorded Game is corrected with Events

Past Done, a recorded Game's only fix used to be Remove, then re-entering it as a Backlogged Game, which loses its Spots, Shifts and Plus/Minus. Its Recorder can now make a Correction from its summary, at any time: a Retraction removes any counted Event, not only the newest, missed Events are added to a chosen Period, and a changed Final Score is a new End Game Event. The log stays append-only (ADR 0001). Opponent and date are Game details and change on the row as latest edit wins. Only the Recording Phone offers Edit, for the details as well as the Events (ADR 0009).

## Considered Options

- **Corrections on the Game row, as Totals are (ADR 0005):** any of the Recorder's Phones could correct, but every read would lay an overlay of removed and added Events over the log, two read paths for one Game.
- **Reopening the Game past Done:** Undo steps back newest first, so fixing a first-Period mis-tap would undo the rest of the Game.
- **Correcting from any Phone:** two Phones appending Events give the same sequence number twice, and the outbox stops at the refused row for good, the failure ADR 0009 fixed.
- **Letting Members correct:** Remove is the Recorder's alone (ADR 0008) for the same reason, a Member would rewrite another parent's Game without asking.

## Consequences

- A Game is ended while it has a live End Game Event, not only while End Game is its last Event. Its Final Score is the latest live End Game's, and its elapsed time still ends at the first, so a Correction made days later doesn't stretch Playing Share or the last Shift. A Correction that writes any Event ends with a new End Game, even when the Final Score is unchanged, so a Phone on an older build, which reads only the last Event, still sees the Game finished.
- The server already takes Events and Retractions after End Game, so this needs no migration.
- Sub In, Sub Out, mid-Game Score Snapshots, Periods and Pitches can't be corrected: Shifts, Plus/Minus, the Count and strikeouts looking or swinging hang on when they happened, which nobody can rebuild afterwards.
- Removing an Event leaves the Events after it alone. A softball single removed in a Correction leaves its Baserunning, and its run, until the Recorder removes that too.
- A Game whose Recording Phone is gone, or that was recorded in Safari and is opened in the home-screen app, still has only Remove and re-entry.
- ADR 0006's second-Phone risk reaches recorded Games: a Recording Phone that corrects the details offline, after another Phone removed the Game, uploads its row later and brings the Game back on every Phone. Nothing is lost, and the Game can be removed again. This replaces ADR 0008's note that a recorded Game's row has no edit.
- A share card or text already pasted keeps the old stats.
