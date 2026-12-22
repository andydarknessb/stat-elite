import { expect, it } from 'vitest';
import { fold } from './eventLog';
import type { EventRow } from './store';

const NOW = '2026-10-30T19:00:00.000Z';

// an Event as the Game's log holds it: each field the Event does not set is null
const event = (seq: number, fields: Pick<EventRow, 'type'> & Partial<EventRow>): EventRow => ({
  id: `e${seq}`,
  game_id: 'game',
  seq,
  client_ts: `2026-10-30T18:${String(seq).padStart(2, '0')}:00.000Z`,
  period: 1,
  retracts_id: null,
  court_x: null,
  court_y: null,
  shot_value: null,
  made: null,
  team_score: null,
  opponent_score: null,
  outcome: null,
  rbi: null,
  pitch: null,
  base: null,
  stolen: null,
  ...fields,
});
const shot = (seq: number) => event(seq, { type: 'shot', shot_value: 3, made: true, court_x: 50, court_y: 90 });
const scoreSnapshot = (seq: number, team: number, opponent: number) => event(seq, { type: 'score', team_score: team, opponent_score: opponent });
const subIn = (seq: number) => event(seq, { type: 'sub_in', team_score: 0, opponent_score: 0 });
const periodStart = (seq: number, period: number) => event(seq, { type: 'period_start', period });
const retraction = (seq: number, target: number) => event(seq, { type: 'retraction', retracts_id: `e${target}` });

// each case: a retracted Event and the Retraction that undoes it, folded to the value that Event would have changed
it.each([
  ['a retracted Shot', [shot(1), retraction(2, 1)], (log: ReturnType<typeof fold>) => log.counts.points, 0],
  [
    'a retracted Score Snapshot',
    [scoreSnapshot(1, 4, 2), scoreSnapshot(2, 6, 2), retraction(3, 2)],
    (log: ReturnType<typeof fold>) => log.score,
    { team: 4, opponent: 2 },
  ],
  ['a retracted Sub In', [subIn(1), retraction(2, 1)], (log: ReturnType<typeof fold>) => log.onCourt, false],
  ['a retracted Period start', [periodStart(1, 2), retraction(2, 1)], (log: ReturnType<typeof fold>) => log.period, 1],
])('%s does not count', (_, events, read, expected) => {
  expect(read(fold(events, NOW))).toEqual(expected);
});

// a Period start takes the Athlete off base; retracting it puts them back on the base they held (GLOSSARY: Period, Baserunning)
it('a single then a Period start folds to no base', () => {
  expect(fold([event(1, { type: 'plate_appearance', outcome: 'single' }), periodStart(2, 2)], NOW).onBase).toBeUndefined();
});

it('retracting that Period start folds the Athlete back to first', () => {
  expect(fold([event(1, { type: 'plate_appearance', outcome: 'single' }), periodStart(2, 2), retraction(3, 2)], NOW).onBase).toBe('first');
});

// Undo End Game retracts the game_end that closed the Game: it is open again, on the score from before the End Game (ADR 0001)
it('a game_end then its Retraction folds to not ended, with no Final Score and the score from before the game_end', () => {
  const end = event(2, { type: 'game_end', team_score: 6, opponent_score: 2 });
  expect(fold([scoreSnapshot(1, 4, 2), end], NOW).ended).toBe(true);

  const reopened = fold([scoreSnapshot(1, 4, 2), end, retraction(3, 2)], NOW);
  expect(reopened.ended).toBe(false);
  expect(reopened.final).toBeUndefined();
  expect(reopened.score).toEqual({ team: 4, opponent: 2 });
});

// a Correction (ADR 0012) can remove a counted Event after End Game, so the Game stays ended by a live game_end, not the last Event
it('a Shot retracted after End Game still leaves the Game ended, on its Final Score and the End Game time', () => {
  const log = [event(1, { type: 'shot', shot_value: 2, made: true, court_x: 50, court_y: 90 }), event(2, { type: 'game_end', team_score: 10, opponent_score: 8 }), retraction(3, 1)];
  const folded = fold(log, NOW);
  expect(folded.ended).toBe(true);
  expect(folded.final).toEqual({ team: 10, opponent: 8 });
  expect(folded.endAt).toBe(log[1].client_ts);
  expect(folded.counts.points).toBe(0);
});

it('a later game_end takes the Final Score, and the first one still ends the elapsed time', () => {
  const log = [event(1, { type: 'game_end', team_score: 10, opponent_score: 8 }), shot(2), event(3, { type: 'game_end', team_score: 12, opponent_score: 8 })];
  const folded = fold(log, NOW);
  expect(folded.ended).toBe(true);
  expect(folded.final).toEqual({ team: 12, opponent: 8 });
  expect(folded.endAt).toBe(log[0].client_ts);
});

it('a Shift still on court at End Game ends at the first game_end and takes the latest one\'s scores', () => {
  const log = [subIn(1), event(2, { type: 'game_end', team_score: 10, opponent_score: 8 }), event(3, { type: 'game_end', team_score: 12, opponent_score: 8 })];
  const folded = fold(log, NOW);
  expect(folded.shifts).toEqual([{ ms: Date.parse(log[1].client_ts) - Date.parse(log[0].client_ts), plusMinus: 4 }]);
});

it('retracting the only game_end folds to not ended, with endAt at now', () => {
  const folded = fold([shot(1), event(2, { type: 'game_end', team_score: 10, opponent_score: 8 }), retraction(3, 2)], NOW);
  expect(folded.ended).toBe(false);
  expect(folded.final).toBeUndefined();
  expect(folded.endAt).toBe(NOW);
});

// Pitches reset at End Game, so a Strikeout added after it carries no looking or swinging mark (ADR 0012)
it('a Strikeout after End Game carries no strikeout mark from the Pitches before it', () => {
  const strikeout = event(3, { type: 'plate_appearance', outcome: 'strikeout', rbi: 0 });
  const withPitch = [event(1, { type: 'pitch', pitch: 'called_strike' }), strikeout];
  expect(fold(withPitch, NOW).undoable?.strikeout).toBe('looking');
  expect(fold([withPitch[0], event(2, { type: 'game_end', team_score: 1, opponent_score: 0 }), strikeout], NOW).undoable?.strikeout).toBeUndefined();
});
