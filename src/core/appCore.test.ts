import 'fake-indexeddb/auto';
import Dexie, { liveQuery } from 'dexie';
import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js';
import { expect, test, vi } from 'vitest';
import type { CommandCore, LiveReads } from '../screenSeam';
import { arcPreset, createAppCore, periodLabel, SEASON_EDIT_REFUSED, SEASON_NEEDS_DATE, SEASON_REFUSED, type Base, type BacklogEntry, type CorrectionChange, type GameFeed, type GameFormat } from './appCore';
import { HALF_COURT } from './court';
import { backlogProblem, NO_FIELDS } from './totals';
import { gameLineText } from './words';
import { CodeTooSoon, createStandInServer, createSupabaseServer, InviteRefused, RowRefused, serverFor, type Server } from './server';
import { openStore, OUTCOMES, type Outcome, type Pitch, type Store } from './store';

let stores = 0;

const GAME_SETUP = { opponentName: 'Hawks', gameDate: '2026-10-30' };

function setup(now = new Date('2026-10-30T18:00:00Z')) {
  const name = `test-${++stores}`;
  // one stand-in backend per test, shared by every reopen; `link.up` is the connection
  const link = { up: true };
  const server = createStandInServer(() => link.up);
  const open = () => createAppCore({ clock: () => now, store: openStore(name), server });
  return { core: open(), reopen: open, now, inspect: openStore(name), server, link };
}

// a second phone with its own empty store, signing in to the same server
function phoneOn(server: Server) {
  const name = `test-${++stores}`;
  const core = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: openStore(name), server });
  return { core, inspect: openStore(name) };
}

async function basketballGame(core: ReturnType<typeof createAppCore>) {
  const athleteId = await core.addAthlete({ name: 'Casey' });
  return core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
}

// the six digits the stand-in accepts in place of the emailed code
const CODE = '123456';

// a phone signs in as the sign-in screen does: the code is sent, then the code is entered
async function signInWithCode(core: ReturnType<typeof createAppCore>, email: string) {
  await core.signIn(email);
  await core.verifyCode(email, CODE);
}

test('with no earlier Game, Game setup offers basketball in quarters against "Opponent", dated today', async () => {
  // local noon, so the local date is the 30th wherever the tests run
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });

  expect(await core.gameSetup(athleteId)).toEqual({
    sport: 'basketball',
    basketballPeriods: 'quarters',
    threePointers: true,
    opponentName: 'Opponent',
    gameDate: '2026-10-30',
  });
});

test("Game setup is prefilled from the Athlete's newest Game, not another Athlete's", async () => {
  const { core, inspect, server } = setup(new Date(2026, 9, 30, 12));
  const casey = await core.addAthlete({ name: 'Casey' });
  const sam = await core.addAthlete({ name: 'Sam' });
  // inserted newest first, so only the created_at order picks the right Game
  const newer = createAppCore({ clock: () => new Date('2026-10-28T18:00:00Z'), store: inspect, server });
  const older = createAppCore({ clock: () => new Date('2026-10-20T18:00:00Z'), store: inspect, server });
  const later = createAppCore({ clock: () => new Date('2026-10-31T18:00:00Z'), store: inspect, server });
  await newer.startGame({
    athleteId: casey,
    opponentName: 'Hawks',
    gameDate: '2026-10-28',
    sport: 'basketball',
    periodFormat: 'halves',
  });
  await older.startGame({
    athleteId: casey,
    opponentName: 'Rams',
    gameDate: '2026-10-20',
    sport: 'softball',
    periodFormat: 'innings',
  });
  await later.startGame({ athleteId: sam, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });

  expect(await core.gameSetup(casey)).toEqual({
    sport: 'basketball',
    basketballPeriods: 'halves',
    threePointers: true,
    opponentName: 'Hawks',
    gameDate: '2026-10-30',
  });
});

test('Game setup keeps 8 Periods from the newest Game', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'eighths' });

  expect(await core.gameSetup(athleteId)).toMatchObject({ sport: 'basketball', basketballPeriods: 'eighths' });
});

test('a basketball Game started with Three-Pointers off reads them off on the live Game, and one started without the option reads them on', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const off = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters', threePointers: false });
  const on = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });

  expect((await core.liveGame(off))?.threePointers).toBe(false);
  expect((await core.liveGame(on))?.threePointers).toBe(true);
});

test("Game setup's Three-Pointers follow the Athlete's last recorded basketball Game: a softball or Backlogged Game after it leaves them off, and a later basketball Game started on turns them on", async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  expect((await t.core.gameSetup(athleteId)).threePointers).toBe(true);

  await coreAt(t, '2026-10-28T18:00:00Z').startGame({ athleteId, ...GAME_SETUP, gameDate: '2026-10-28', sport: 'basketball', periodFormat: 'quarters', threePointers: false });
  expect((await t.core.gameSetup(athleteId)).threePointers).toBe(false);

  await coreAt(t, '2026-10-29T18:00:00Z').startGame({ athleteId, opponentName: 'Rams', gameDate: '2026-10-29', sport: 'softball', periodFormat: 'innings' });
  expect((await t.core.gameSetup(athleteId)).threePointers).toBe(false);

  await coreAt(t, '2026-10-30T10:00:00Z').backlogGame(backlogEntry(athleteId));
  expect((await t.core.gameSetup(athleteId)).threePointers).toBe(false);

  await coreAt(t, '2026-10-30T11:00:00Z').startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  expect((await t.core.gameSetup(athleteId)).threePointers).toBe(true);
});

test('Game setup skips a removed basketball Game, so the Game before it sets Three-Pointers', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await signInWithCode(t.core, 'casey@example.com');
  await coreAt(t, '2026-10-28T18:00:00Z').startGame({ athleteId, ...GAME_SETUP, gameDate: '2026-10-28', sport: 'basketball', periodFormat: 'quarters', threePointers: false });
  const removed = await coreAt(t, '2026-10-29T18:00:00Z').startGame({ athleteId, ...GAME_SETUP, gameDate: '2026-10-29', sport: 'basketball', periodFormat: 'quarters' });
  await t.core.endGame(removed, { teamScore: 0, opponentScore: 0 });
  await t.core.removeGame(removed);

  expect((await t.core.gameSetup(athleteId)).threePointers).toBe(false);
});

test('a softball Game started with Three-Pointers off stores no three_pointers field', async () => {
  const { core, inspect } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings', threePointers: false });

  expect(await inspect.games.get(gameId)).not.toHaveProperty('three_pointers');
});

test('turnOnThreePointers switches Three-Pointers on for the rest of a Game started off, and a Shot already recorded keeps its value', async () => {
  const { core, inspect, server, link } = setup();
  await signInWithCode(core, 'casey@example.com');
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters', threePointers: false });
  await core.recordShot(gameId, { x: 40.5, y: 30, value: 2, made: true });
  await core.flush();

  // with the link down the change stays queued, so its Outbox row shows
  link.up = false;
  await core.turnOnThreePointers(gameId);
  expect(await inspect.outbox.toArray()).toEqual([expect.objectContaining({ table: 'games', id: gameId })]);

  link.up = true;
  await core.flush();
  expect(server.rows.games.get(gameId)).toMatchObject({ three_pointers: true });
  expect((await core.liveGame(gameId))?.threePointers).toBe(true);
  expect((await core.liveGame(gameId))?.shots[2]).toEqual({ made: 1, attempted: 1 });
  expect((await core.gameSetup(athleteId)).threePointers).toBe(true);
});

test('turnOnThreePointers is refused on a Game this Phone received, and writes nothing', async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters', threePointers: false });
  await core.flush();

  const second = phoneOn(server);
  await signInWithCode(second.core, 'casey@example.com');
  await second.core.refresh();
  const before = await second.inspect.outbox.count();

  await expect(second.core.turnOnThreePointers(gameId)).rejects.toThrow('This Game is recorded on another Phone');
  expect(await second.inspect.outbox.count()).toBe(before);
  expect((await second.core.liveGame(gameId))?.threePointers).toBe(false);
});

test('turnOnThreePointers is refused on an ended Game, a Backlogged Game or an unknown id, and writes no Outbox row', async () => {
  const { core, inspect, link } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const ended = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters', threePointers: false });
  await core.endGame(ended, { teamScore: 0, opponentScore: 0 });
  const backlogged = await core.backlogGame(backlogEntry(athleteId));
  await core.flush();

  // with the link down a refused command's row would stay in the Outbox, where the count shows it
  link.up = false;
  const refused = async (gameId: string, message: string) => {
    const before = await inspect.outbox.count();
    await expect(core.turnOnThreePointers(gameId)).rejects.toThrow(message);
    expect(await inspect.outbox.count()).toBe(before);
  };
  await refused(ended, 'This Game has ended');
  await refused(backlogged, 'Only a Game in progress can turn on Three-Pointers');
  await refused('no-such-game', 'Only a Game in progress can turn on Three-Pointers');
});

test('a stat tile tap counts on the live Game', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);

  await core.recordTile(gameId, 'steal');

  const live = await core.liveGame(gameId);
  expect(live?.tiles.steal).toBe(1);
  expect(live?.tiles.assist).toBe(0);
});

test('a Free Throw is an Event with a result and no spot, and the live Game counts made of attempted', async () => {
  const { core, inspect } = setup();
  const gameId = await basketballGame(core);

  const make = await core.recordFreeThrow(gameId, true);
  const miss = await core.recordFreeThrow(gameId, false);

  expect(await inspect.events.get(make.id)).toMatchObject({ type: 'free_throw', made: true, game_id: gameId });
  expect(await inspect.events.get(miss.id)).toMatchObject({ type: 'free_throw', made: false });
  expect((await core.liveGame(gameId))?.freeThrows).toEqual({ made: 1, attempted: 2 });
  expect((await core.liveGame(gameId))?.undoable).toEqual({ id: miss.id, type: 'free_throw', made: false });
});

test('Undo takes a Free Throw out of the count, as it does a tile', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);
  await core.recordFreeThrow(gameId, true);
  await core.recordFreeThrow(gameId, false);

  await core.undo(gameId);

  expect((await core.liveGame(gameId))?.freeThrows).toEqual({ made: 1, attempted: 1 });
});

test('a Shot is one Event holding its spot, value and result', async () => {
  const { core, inspect } = setup();
  const gameId = await basketballGame(core);

  const shot = await core.recordShot(gameId, { x: 40.5, y: 30, value: 2, made: true });

  expect(await inspect.events.get(shot.id)).toMatchObject({
    type: 'shot',
    game_id: gameId,
    court_x: 40.5,
    court_y: 30,
    shot_value: 2,
    made: true,
  });
  expect((await core.liveGame(gameId))?.undoable).toEqual({ id: shot.id, type: 'shot', made: true, value: 2 });
});

test('a Shot is refused without a spot on the court or a value of 2 or 3, and writes nothing', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);

  await expect(core.recordShot(gameId, { x: 101, y: 30, value: 2, made: true })).rejects.toThrow();
  await expect(core.recordShot(gameId, { x: 50, y: NaN, value: 2, made: true })).rejects.toThrow();
  await expect(core.recordShot(gameId, { x: 50, y: 30, value: 4 as never, made: true })).rejects.toThrow();
  expect((await core.liveGame(gameId))?.undoable).toBeUndefined();
});

// a spot in feet from the sideline and the baseline, as the 0–100 the court takes, through HALF_COURT
const ft = (xFt: number, yFt: number) => [(xFt / HALF_COURT.widthFt) * 100, (yFt / HALF_COURT.lengthFt) * 100] as const;

test('the arc presets a spot beyond it to 3 and a spot inside it to 2, corners included', () => {
  const { basketFt } = HALF_COURT;
  expect(arcPreset(...ft(25, basketFt + 13))).toBe(2); // the key
  expect(arcPreset(...ft(25, basketFt + 19.5))).toBe(2); // just inside the arc
  expect(arcPreset(...ft(25, basketFt + 20))).toBe(3); // just past the arc
  expect(arcPreset(...ft(4, 2))).toBe(3); // corner: inside the arc's radius, but outside the line
  expect(arcPreset(...ft(6, 2))).toBe(2); // just past the corner line, on the arc side
  expect(arcPreset(...ft(46, 2))).toBe(3); // the other corner
});

test('a spot 21 ft straight out from the basket presets 3 on the NFHS line', () => {
  expect(arcPreset(50, ((HALF_COURT.basketFt + 21) / HALF_COURT.lengthFt) * 100)).toBe(3);
});

test('the Recorder can flip the preset before the result, and the Shot keeps the value chosen', async () => {
  const { core, inspect } = setup();
  const gameId = await basketballGame(core);

  // beyond the arc, so the preset is 3; the Recorder flips it to 2
  const shot = await core.recordShot(gameId, { x: 50, y: 65, value: 2, made: true });

  expect(await inspect.events.get(shot.id)).toMatchObject({ shot_value: 2 });
  expect((await core.liveGame(gameId))?.score).toEqual({ team: 2, opponent: 0 });
});

test('made Shots and Free Throws add their points to the strip, and a miss adds none', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);

  await core.recordShot(gameId, { x: 50, y: 65, value: 3, made: true });
  await core.recordShot(gameId, { x: 50, y: 40, value: 2, made: false });
  await core.recordShot(gameId, { x: 50, y: 40, value: 2, made: true });
  await core.recordFreeThrow(gameId, true);
  await core.recordFreeThrow(gameId, false);

  expect((await core.liveGame(gameId))?.score).toEqual({ team: 6, opponent: 0 });
});

test('Shots after a Score Snapshot add to it, and Undo takes their points back out', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);
  await core.recordShot(gameId, { x: 50, y: 65, value: 3, made: true });
  await core.adjustScore(gameId, 'team', 1);
  await core.recordShot(gameId, { x: 50, y: 40, value: 2, made: true });
  expect((await core.liveGame(gameId))?.score).toEqual({ team: 6, opponent: 0 });

  await core.undo(gameId);
  expect((await core.liveGame(gameId))?.score).toEqual({ team: 4, opponent: 0 });
  await core.undo(gameId);
  expect((await core.liveGame(gameId))?.score).toEqual({ team: 3, opponent: 0 });
});

test("the live Game counts made of attempted Shots by value, and the Athlete's points", async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);

  await core.recordShot(gameId, { x: 50, y: 65, value: 3, made: true });
  await core.recordShot(gameId, { x: 50, y: 65, value: 3, made: false });
  await core.recordShot(gameId, { x: 50, y: 40, value: 2, made: true });
  await core.recordFreeThrow(gameId, true);

  const live = await core.liveGame(gameId);
  expect(live?.shots).toEqual({ 2: { made: 1, attempted: 1 }, 3: { made: 1, attempted: 2 } });
  expect(live?.points).toBe(6);
});

test("a Shot's spot, value and result reach the server and a second phone", async () => {
  const { core, server } = setup();
  const gameId = await basketballGame(core);
  const shot = await core.recordShot(gameId, { x: 12.5, y: 80, value: 3, made: false });
  await signInWithCode(core, 'casey@example.com');

  const second = phoneOn(server);
  await signInWithCode(second.core, 'casey@example.com');

  expect(await second.inspect.events.get(shot.id)).toEqual(shot);
});

test("a Plate Appearance's Outcome and RBI reach a second phone at sign-in", async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });
  const hit = await core.recordPlateAppearance(gameId, { outcome: 'triple', rbi: 3 });
  await signInWithCode(core, 'casey@example.com');

  const second = phoneOn(server);
  await signInWithCode(second.core, 'casey@example.com');

  expect(await second.inspect.events.get(hit.id)).toEqual(hit);
});

test('a Plate Appearance refuses an unknown Outcome or an RBI count outside 0 to 4', async () => {
  const { core } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });

  await expect(core.recordPlateAppearance(gameId, { outcome: 'bunt' as Outcome, rbi: 0 })).rejects.toThrow();
  await expect(core.recordPlateAppearance(gameId, { outcome: 'single', rbi: 5 })).rejects.toThrow();
  await expect(core.recordPlateAppearance(gameId, { outcome: 'single', rbi: 1.5 })).rejects.toThrow();
  expect((await core.liveGame(gameId))?.batting.atBats).toBe(0);
});

test('a Free Throw keeps its result when a second phone downloads it at sign-in', async () => {
  const { core, server } = setup();
  const gameId = await basketballGame(core);
  const make = await core.recordFreeThrow(gameId, true);
  await signInWithCode(core, 'casey@example.com');

  const second = phoneOn(server);
  await signInWithCode(second.core, 'casey@example.com');

  expect(await second.inspect.events.get(make.id)).toEqual(make);
});

test('Button Size is Standard until a Recorder picks one, and the pick survives a reload', async () => {
  const { core, reopen } = setup();
  expect(await core.buttonSize()).toBe('standard');

  await core.setButtonSize('bleacher');

  expect(await reopen().buttonSize()).toBe('bleacher');
});

test('Field mode is off until a Recorder turns it on, and the pick survives a reload', async () => {
  const { core, reopen } = setup();
  expect(await core.fieldMode()).toBe(false);

  await core.setFieldMode(true);

  expect(await reopen().fieldMode()).toBe(true);
});

test('Field mode turns off again, and turning it on still works with the server down: it stays on this phone', async () => {
  const { core, reopen } = setup();
  await core.setFieldMode(true);
  await core.setFieldMode(false);
  expect(await reopen().fieldMode()).toBe(false);

  const down = new Proxy({} as Server, { get: () => () => Promise.reject(new Error('server down')) });
  const phone = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: openStore(`test-${++stores}`), server: down });
  await expect(phone.setFieldMode(true)).resolves.toBeUndefined();
  expect(await phone.fieldMode()).toBe(true);
});

test('each tap is an Event with its own ID, the next sequence number in its Game and the clock time', async () => {
  const { core, now } = setup();
  const gameA = await basketballGame(core);
  const gameB = await basketballGame(core);

  const [first, second] = await Promise.all([core.recordTile(gameA, 'steal'), core.recordTile(gameA, 'block')]);
  const other = await core.recordTile(gameB, 'steal');

  expect([first.seq, second.seq, other.seq]).toEqual([1, 2, 1]);
  expect(new Set([first.id, second.id, other.id]).size).toBe(3);
  expect(first.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(first.client_ts).toBe(now.toISOString());
});

test('Home goes from no Athlete, to the Athlete, to their Game in progress', async () => {
  const { core } = setup();
  expect(await core.home()).toEqual({});

  const athleteId = await core.addAthlete({ name: 'Casey' });
  expect(await core.home()).toEqual({ athlete: { id: athleteId, name: 'Casey', jerseyNumber: null, numbers: { basketball: null, softball: null, baseball: null } } });

  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'halves' });
  expect((await core.home()).liveGameId).toBe(gameId);
});

test('a Game takes the Opponent and date it was set up with, the Opponent trimmed, and refuses a blank one', async () => {
  const { core, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });

  const gameId = await core.startGame({
    athleteId,
    opponentName: '  Hawks ',
    gameDate: '2026-10-29',
    sport: 'basketball',
    periodFormat: 'halves',
  });

  expect(await inspect.games.get(gameId)).toMatchObject({ opponent_name: 'Hawks', game_date: '2026-10-29' });
  await expect(
    core.startGame({
      athleteId,
      opponentName: ' ',
      gameDate: '2026-10-29',
      sport: 'basketball',
      periodFormat: 'halves',
    }),
  ).rejects.toThrow();
  await expect(
    core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '', sport: 'basketball', periodFormat: 'halves' }),
  ).rejects.toThrow();
});

test('startGame refuses a date that is not a real day, with no row written, and takes a leap day and February 28', async () => {
  const { core, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const start = (gameDate: string) => core.startGame({ athleteId, opponentName: 'Hawks', gameDate, sport: 'basketball', periodFormat: 'halves' });

  for (const gameDate of ['2026-02-31', '2026-02-29']) {
    const games = await inspect.games.count();
    const outbox = await inspect.outbox.count();
    await expect(start(gameDate)).rejects.toThrow('A Game needs an Opponent and a date');
    expect(await inspect.games.count()).toBe(games);
    expect(await inspect.outbox.count()).toBe(outbox);
  }

  const leapDay = await start('2024-02-29');
  const february28 = await start('2026-02-28');
  expect(await inspect.outbox.toArray()).toEqual(
    expect.arrayContaining([expect.objectContaining({ table: 'games', id: leapDay }), expect.objectContaining({ table: 'games', id: february28 })]),
  );
});

test('startGame refuses an Opponent holding U+0000, with no row written, and takes the same Opponent without it', async () => {
  const { core, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const start = (opponentName: string) => core.startGame({ athleteId, opponentName, gameDate: '2026-10-29', sport: 'basketball', periodFormat: 'halves' });

  for (const opponentName of ['Ha\x00wks', '\x00']) {
    const games = await inspect.games.count();
    const outbox = await inspect.outbox.count();
    await expect(start(opponentName)).rejects.toThrow('A Game needs an Opponent and a date');
    expect(await inspect.games.count()).toBe(games);
    expect(await inspect.outbox.count()).toBe(outbox);
  }

  await expect(start('Hawks')).resolves.toEqual(expect.any(String));
});

test('after a reload the Game in progress shows the same count and keeps counting', async () => {
  const { core, reopen } = setup();
  const gameId = await basketballGame(core);
  await core.recordTile(gameId, 'steal');

  const reloaded = reopen();

  expect((await reloaded.home()).liveGameId).toBe(gameId);
  expect((await reloaded.liveGame(gameId))?.tiles.steal).toBe(1);
  expect((await reloaded.recordTile(gameId, 'steal')).seq).toBe(2);
});

test('Undo appends a Retraction for the newest Event and leaves every Event as it was', async () => {
  const { core, inspect } = setup();
  const gameId = await basketballGame(core);
  const first = await core.recordTile(gameId, 'steal');
  const second = await core.recordTile(gameId, 'block');

  const retraction = await core.undo(gameId);

  expect(retraction).toMatchObject({ type: 'retraction', retracts_id: second.id, seq: 3, game_id: gameId });
  expect(await inspect.events.get(first.id)).toEqual(first);
  expect(await inspect.events.get(second.id)).toEqual(second);
  expect((await core.liveGame(gameId))?.tiles).toMatchObject({ steal: 1, block: 0 });
});

test('Undo steps back through un-retracted Events, newest first, then has nothing left', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);
  await core.recordTile(gameId, 'steal');
  await core.recordTile(gameId, 'block');
  await core.recordTile(gameId, 'assist');

  expect((await core.liveGame(gameId))?.undoable?.type).toBe('assist');
  await core.undo(gameId);
  expect((await core.liveGame(gameId))?.undoable?.type).toBe('block');
  await core.undo(gameId);
  await core.undo(gameId);

  expect(await core.undo(gameId)).toBeUndefined();
  expect(await core.liveGame(gameId)).toMatchObject({
    tiles: { steal: 0, block: 0, assist: 0 },
    undoable: undefined,
  });
});

test('after a reload Undo still steps back from the same Event', async () => {
  const { core, reopen } = setup();
  const gameId = await basketballGame(core);
  await core.recordTile(gameId, 'steal');
  await core.recordTile(gameId, 'block');
  await core.undo(gameId);

  const reloaded = reopen();

  expect((await reloaded.liveGame(gameId))?.tiles).toMatchObject({ steal: 1, block: 0 });
  expect((await reloaded.liveGame(gameId))?.undoable?.type).toBe('steal');
  expect(await reloaded.undo(gameId)).toMatchObject({ type: 'retraction', seq: 4 });
  expect((await reloaded.recordTile(gameId, 'steal')).seq).toBe(5);
});

test('an Athlete row holds only its synced columns; the photo is stored apart from it and never uploaded', async () => {
  const { core, inspect } = setup();
  const photo = new Blob(['jpeg bytes'], { type: 'image/jpeg' });

  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12', photo });

  const row = await inspect.athletes.get(athleteId);
  expect(Object.keys(row ?? {}).sort()).toEqual(['created_at', 'id', 'jersey_number', 'name', 'updated_at']);
  expect(row).toMatchObject({ name: 'Casey', jersey_number: '12' });
  expect((await inspect.athletePhotos.get(athleteId))?.bytes?.byteLength).toBe(photo.size);
});

test('editing an Athlete changes its name and number and stamps updated_at with the edit time', async () => {
  const { core, inspect, now, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const later = new Date('2026-10-30T19:00:00Z');

  await createAppCore({ clock: () => later, store: inspect, server }).editAthlete({
    id: athleteId,
    name: 'Casey Jones',
    jerseyNumber: '7',
  });

  expect(await inspect.athletes.get(athleteId)).toEqual({
    id: athleteId,
    name: 'Casey Jones',
    jersey_number: '7',
    created_at: now.toISOString(),
    updated_at: later.toISOString(),
  });
});

test('addAthlete refuses a name or jersey number holding U+0000, with no row written or queued, and takes the same Athlete without it', async () => {
  const { core, inspect } = setup();
  const refused = [['Ca\x00sey', '12'], ['\x00', '12'], ['Casey', '1\x002'], ['Casey', '\x00']];

  for (const [name, jerseyNumber] of refused) {
    await expect(core.addAthlete({ name, jerseyNumber })).rejects.toThrow("That name or number holds a character that can't be saved");
  }
  expect(await inspect.athletes.count()).toBe(0);
  expect(await inspect.outbox.count()).toBe(0);

  await expect(core.addAthlete({ name: 'Casey', jerseyNumber: '12' })).resolves.toEqual(expect.any(String));
  expect(await inspect.outbox.count()).toBe(1);
});

test('editAthlete refuses a name or jersey number holding U+0000, with the Athlete row as it was and nothing queued', async () => {
  const { core, inspect, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const before = await inspect.athletes.get(athleteId);
  const outbox = await inspect.outbox.count();
  const later = createAppCore({ clock: () => new Date('2026-10-30T19:00:00Z'), store: inspect, server });

  await expect(later.editAthlete({ id: athleteId, name: 'Ca\x00sey', jerseyNumber: '12' })).rejects.toThrow("That name or number holds a character that can't be saved");
  await expect(later.editAthlete({ id: athleteId, name: 'Casey', jerseyNumber: '7\x00' })).rejects.toThrow("That name or number holds a character that can't be saved");
  expect(await inspect.athletes.get(athleteId)).toEqual(before);
  expect(await inspect.outbox.count()).toBe(outbox);

  await later.editAthlete({ id: athleteId, name: 'Casey Jones', jerseyNumber: '7' });
  expect(await inspect.athletes.get(athleteId)).toMatchObject({ name: 'Casey Jones', jersey_number: '7' });
});

test('editing an Athlete with a photo sets it on this phone; an edit with no photo keeps the stored one', async () => {
  const { core, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const first = new Blob(['jpeg bytes'], { type: 'image/jpeg' });
  const second = new Blob(['a larger jpeg'], { type: 'image/jpeg' });

  await core.editAthlete({ id: athleteId, name: 'Casey', jerseyNumber: '12', photo: first });
  expect((await inspect.athletePhotos.get(athleteId))?.bytes?.byteLength).toBe(first.size);

  await core.editAthlete({ id: athleteId, name: 'Casey', jerseyNumber: '12', photo: second });
  expect((await inspect.athletePhotos.get(athleteId))?.bytes?.byteLength).toBe(second.size);

  await core.editAthlete({ id: athleteId, name: 'Casey Jones', jerseyNumber: '7' });
  expect((await inspect.athletePhotos.get(athleteId))?.bytes?.byteLength).toBe(second.size);
});

test('a photo is stored as its bytes, not a Blob (WebKit refuses a Blob in an ephemeral IndexedDB, #217), and reads back as a Blob of the same size and type', async () => {
  const { core, inspect } = setup(new Date(2026, 9, 30, 12));
  const expectPhoto = (read: Blob | undefined) => {
    expect(read).toBeInstanceOf(Blob);
    expect(read?.size).toBe('jpeg bytes'.length);
    expect(read?.type).toBe('image/jpeg');
  };
  const noBlobIn = async (athleteId: string) => {
    const stored = await inspect.athletePhotos.get(athleteId);
    expect(Object.values(stored ?? {}).some((value) => value instanceof Blob)).toBe(false);
  };

  const athleteId = await core.addAthlete({ name: 'Casey', photo: new Blob(['jpeg bytes'], { type: 'image/jpeg' }) });
  await noBlobIn(athleteId);
  expectPhoto((await core.home()).athlete?.photo);

  const gameId = await core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-28', sport: 'basketball', periodFormat: 'quarters' });
  await core.endGame(gameId, { teamScore: 2, opponentScore: 0 });
  expectPhoto((await core.gameCard(gameId))?.photo);

  await core.editAthlete({ id: athleteId, name: 'Casey', jerseyNumber: '12', photo: new Blob(['jpeg bytes'], { type: 'image/jpeg' }) });
  await noBlobIn(athleteId);
  expectPhoto((await core.home()).athlete?.photo);
});

test('a photo a Phone stored as a Blob before bytes still reads back as a Blob of its size and type, through Home and the share card', async () => {
  const { core, inspect } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-28', sport: 'basketball', periodFormat: 'quarters' });
  await core.endGame(gameId, { teamScore: 2, opponentScore: 0 });
  await inspect.athletePhotos.put({ athlete_id: athleteId, photo: new Blob(['jpeg bytes'], { type: 'image/jpeg' }) });

  for (const read of [(await core.home()).athlete?.photo, (await core.gameCard(gameId))?.photo]) {
    expect(read).toBeInstanceOf(Blob);
    expect(read?.size).toBe('jpeg bytes'.length);
    expect(read?.type).toBe('image/jpeg');
  }
});

test('switching Athletes changes whose Games Home shows and whom Start Game records; the choice survives a reload', async () => {
  const { core, inspect, reopen } = setup();
  const firstId = await core.addAthlete({ name: 'Casey' });
  const secondId = await core.addAthlete({ name: 'Sam' });
  const shownAtStart = (await core.home()).athlete?.id;
  const other = shownAtStart === firstId ? secondId : firstId;

  await core.switchAthlete(other);
  const home = await core.home();
  expect(home.athlete?.id).toBe(other);
  expect(home.next?.id).toBe(shownAtStart);
  const gameId = await core.startGame({
    athleteId: home.athlete!.id,
    ...GAME_SETUP,
    sport: 'basketball',
    periodFormat: 'quarters',
  });

  expect((await inspect.games.get(gameId))?.athlete_id).toBe(other);
  expect(await reopen().home()).toMatchObject({ athlete: { id: other }, liveGameId: gameId });

  await core.switchAthlete(shownAtStart!);
  expect((await core.home()).liveGameId).toBeUndefined();
});

test('an Athlete added last is the one Home shows, with the one before it as Next, also after a reload', async () => {
  const { core, inspect, reopen, server } = setup();
  const caseyId = await core.addAthlete({ name: 'Casey' });
  // a later clock, so Sam is the newest Athlete
  const later = createAppCore({ clock: () => new Date('2026-10-30T18:05:00Z'), store: inspect, server });
  const samId = await later.addAthlete({ name: 'Sam' });

  expect(await core.home()).toMatchObject({ athlete: { id: samId }, next: { id: caseyId } });
  expect(await reopen().home()).toMatchObject({ athlete: { id: samId }, next: { id: caseyId } });
});

// local times on the 30th, so a Game's date and its clock's date agree wherever the tests run
const at = (hour: number, minute = 0) => new Date(2026, 9, 30, hour, minute);

// Casey is added first and her only Game is removed, newer than Sam's. Sam is added second and his only Game is in progress on
// another phone of the account, older than Casey's. Returns the Owner's core and the phone that signs in last.
async function caseyAndSam() {
  const { core, inspect, server } = setup(at(9));
  const casey = await core.addAthlete({ name: 'Casey' });
  const sam = await createAppCore({ clock: () => at(10), store: inspect, server }).addAthlete({ name: 'Sam' });
  await signInWithCode(core, 'casey@example.com');
  const recorder = createAppCore({ clock: () => at(12), store: inspect, server });
  const caseyGame = await recorder.startGame({ athleteId: casey, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await recorder.endGame(caseyGame, { teamScore: 2, opponentScore: 0 });
  await recorder.removeGame(caseyGame);
  await recorder.flush();
  const other = phoneOn(server);
  await signInWithCode(other.core, 'casey@example.com');
  await other.core.refresh();
  const samPhone = createAppCore({ clock: () => at(11), store: other.inspect, server });
  await samPhone.startGame({ athleteId: sam, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await samPhone.flush();
  const newPhone = phoneOn(server);
  await signInWithCode(newPhone.core, 'casey@example.com');
  await newPhone.core.refresh();
  return { core, inspect, server, casey, sam, newPhone };
}

test('a new Phone opens on the Athlete whose newest Game is not removed, not on the first Athlete added', async () => {
  const { casey, sam, newPhone } = await caseyAndSam();

  expect(await newPhone.core.home()).toMatchObject({ athlete: { id: sam }, next: { id: casey } });
  expect((await newPhone.core.home()).liveGameId).toBeUndefined();
});

test('a later download with a newer Game for the first Athlete leaves the new Phone on the Athlete it opened on', async () => {
  const { server, inspect, casey, sam, newPhone } = await caseyAndSam();
  const newer = createAppCore({ clock: () => at(13), store: inspect, server });
  await newer.startGame({ athleteId: casey, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await newer.flush();

  await newPhone.core.refresh();

  expect((await newPhone.core.home()).athlete?.id).toBe(sam);
});

test('after the new Phone switches to the first Athlete, a later download with a newer Game for the other leaves it there', async () => {
  const { server, inspect, casey, sam, newPhone } = await caseyAndSam();
  await newPhone.core.switchAthlete(casey);
  const newer = createAppCore({ clock: () => at(13), store: inspect, server });
  await newer.startGame({ athleteId: sam, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await newer.flush();

  await newPhone.core.refresh();

  expect((await newPhone.core.home()).athlete?.id).toBe(casey);
});

test('a new Phone whose Athletes have no Games opens on the first added, and a later Game for the other leaves it there', async () => {
  const { core, inspect, server } = setup(at(9));
  const casey = await core.addAthlete({ name: 'Casey' });
  const sam = await createAppCore({ clock: () => at(10), store: inspect, server }).addAthlete({ name: 'Sam' });
  await signInWithCode(core, 'casey@example.com');
  const newPhone = phoneOn(server);
  await signInWithCode(newPhone.core, 'casey@example.com');
  await newPhone.core.refresh();
  expect(await newPhone.core.home()).toMatchObject({ athlete: { id: casey }, next: { id: sam } });

  const later = createAppCore({ clock: () => at(11), store: inspect, server });
  await later.startGame({ athleteId: sam, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await later.flush();
  await newPhone.core.refresh();

  expect((await newPhone.core.home()).athlete?.id).toBe(casey);
});

// two Athletes a Member adds on its own phone, Ann first, each with a Game: Ben's is the newer one
async function annAndBen(member: ReturnType<typeof otherAccount>) {
  const memberAt = (hour: number, minute = 0) => createAppCore({ clock: () => at(hour, minute), store: member.inspect, server: member.server });
  const ann = await memberAt(10).addAthlete({ name: 'Ann' });
  const ben = await memberAt(10, 1).addAthlete({ name: 'Ben' });
  const annGame = memberAt(11);
  await annGame.startGame({ athleteId: ann, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await annGame.flush();
  const benGame = memberAt(12);
  await benGame.startGame({ athleteId: ben, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await benGame.flush();
  return { ann, ben };
}

test('a Member whose chosen Athlete stops being shared opens on the one of its other Athletes with the newer Game', async () => {
  const { core, server } = setup(at(9));
  const casey = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(casey);
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  const { ann, ben } = await annAndBen(member);
  // the Member is on Casey, the one the Owner stops sharing
  await member.core.switchAthlete(casey);

  await core.removeMember(casey, (await member.server.session())!);
  await member.core.refresh();

  expect(await member.core.home()).toMatchObject({ athlete: { id: ben }, next: { id: ann } });
});

test('a Member who leaves a shared Athlete opens on the one of its other Athletes with the newer Game, and a later download leaves it there', async () => {
  const { core, server } = setup(at(9));
  const casey = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(casey);
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  const { ann, ben } = await annAndBen(member);
  await member.core.switchAthlete(casey);
  // nothing queued, so the leave goes straight to the server
  await member.core.flush();

  await member.core.leave(casey);

  expect(await member.core.home()).toMatchObject({ athlete: { id: ben }, next: { id: ann } });
  await member.core.refresh();
  expect((await member.core.home()).athlete?.id).toBe(ben);
});

test('adjusting the strip records a score Event holding absolute Team and Opponent scores', async () => {
  const { core, inspect } = setup();
  const gameId = await basketballGame(core);

  await core.adjustScore(gameId, 'team', 1);
  const opponent = await core.adjustScore(gameId, 'opponent', 1);
  const team = await core.adjustScore(gameId, 'team', 1);

  expect(opponent).toMatchObject({ type: 'score', seq: 2, team_score: 1, opponent_score: 1 });
  expect(await inspect.events.get(team?.id ?? '')).toMatchObject({ type: 'score', team_score: 2, opponent_score: 1 });
});

test('the strip never goes below zero, and a refused adjustment writes no Event', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);

  expect(await core.adjustScore(gameId, 'team', -1)).toBeUndefined();
  expect((await core.liveGame(gameId))?.score).toEqual({ team: 0, opponent: 0 });
  expect(await core.undo(gameId)).toBeUndefined();
});

test('after a reload the strip shows the latest Score Snapshot', async () => {
  const { core, reopen } = setup();
  const gameId = await basketballGame(core);
  await core.adjustScore(gameId, 'team', 1);
  await core.adjustScore(gameId, 'team', 1);
  await core.adjustScore(gameId, 'opponent', 1);

  expect((await reopen().liveGame(gameId))?.score).toEqual({ team: 2, opponent: 1 });
});

test('Undo of a score Event takes the strip back to the Snapshot before it', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);
  await core.adjustScore(gameId, 'team', 1);
  await core.adjustScore(gameId, 'team', 1);

  await core.undo(gameId);

  expect((await core.liveGame(gameId))?.score).toEqual({ team: 1, opponent: 0 });
});

test('End Game records a game_end Event with the Final Score, and is refused without one', async () => {
  const { core, inspect } = setup();
  const gameId = await basketballGame(core);
  await core.adjustScore(gameId, 'team', 1);

  await expect(core.endGame(gameId, { teamScore: 1 } as never)).rejects.toThrow();
  await expect(core.endGame(gameId, { teamScore: -1, opponentScore: 0 })).rejects.toThrow();
  expect((await core.liveGame(gameId))?.final).toBeUndefined();

  const end = await core.endGame(gameId, { teamScore: 9, opponentScore: 7 });
  expect(await inspect.events.get(end.id)).toMatchObject({ type: 'game_end', team_score: 9, opponent_score: 7 });
  expect((await core.liveGame(gameId))?.final).toEqual({ team: 9, opponent: 7 });
});

test('a score stops at 999: End Game refuses 1000 with no Event and no Outbox row, and takes 999', async () => {
  const { core, inspect } = setup();
  const gameId = await basketballGame(core);
  const events = await inspect.events.count();
  const outbox = await inspect.outbox.count();

  await expect(core.endGame(gameId, { teamScore: 1000, opponentScore: 0 })).rejects.toThrow();
  expect(await inspect.events.count()).toBe(events);
  expect(await inspect.outbox.count()).toBe(outbox);

  await expect(core.endGame(gameId, { teamScore: 999, opponentScore: 0 })).resolves.toMatchObject({ type: 'game_end', team_score: 999 });
});

test('the strip stops at 999: a +1 there resolves to undefined and writes nothing', async () => {
  const { core, inspect } = setup();
  const gameId = await basketballGame(core);
  // the strip at 999 by setting a score Event's value: 999 presses of +1 would be slow
  const first = await core.adjustScore(gameId, 'team', 1);
  await inspect.events.update(first?.id ?? '', { team_score: 999 });
  const events = await inspect.events.count();
  const outbox = await inspect.outbox.count();

  expect(await core.adjustScore(gameId, 'team', 1)).toBeUndefined();
  expect((await core.liveGame(gameId))?.score).toEqual({ team: 999, opponent: 0 });
  expect(await inspect.events.count()).toBe(events);
  expect(await inspect.outbox.count()).toBe(outbox);
});

test('a finished Game refuses every command but Undo, and Home stops showing it as the Game in progress', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);
  await core.recordTile(gameId, 'steal');
  await core.endGame(gameId, { teamScore: 5, opponentScore: 3 });

  await expect(core.recordTile(gameId, 'block')).rejects.toThrow();
  await expect(core.adjustScore(gameId, 'team', 1)).rejects.toThrow();
  await expect(core.endGame(gameId, { teamScore: 6, opponentScore: 3 })).rejects.toThrow();
  expect(await core.liveGame(gameId)).toMatchObject({ final: { team: 5, opponent: 3 }, tiles: { steal: 1 } });
  expect((await core.home()).liveGameId).toBeUndefined();

  const athleteId = (await core.home()).athlete!.id;
  const nextGame = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  expect((await core.home()).liveGameId).toBe(nextGame);
});

test('Undo End Game reopens the Game: one Retraction is queued, the live screen is back, and a second End Game gives the new Final Score', async () => {
  const { core, inspect, link } = setup();
  const gameId = await basketballGame(core);
  await core.recordTile(gameId, 'steal');
  const end = await core.endGame(gameId, { teamScore: 52, opponentScore: 48 });
  const athleteId = (await core.home()).athlete!.id;
  // offline, so the queued rows stay in the Outbox for the count
  link.up = false;
  const queued = await inspect.outbox.count();

  const retraction = await core.undo(gameId);

  expect(retraction).toMatchObject({ type: 'retraction', retracts_id: end.id });
  expect(await inspect.outbox.count()).toBe(queued + 1);
  expect((await core.liveGame(gameId))?.final).toBeUndefined();
  expect((await core.home()).liveGameId).toBe(gameId);
  expect((await core.gameFeed(athleteId)).games).toEqual([]);
  await core.recordTile(gameId, 'block');
  expect((await core.liveGame(gameId))?.tiles.block).toBe(1);

  await core.endGame(gameId, { teamScore: 52, opponentScore: 46 });
  expect((await core.liveGame(gameId))?.final).toEqual({ team: 52, opponent: 46 });
  expect((await core.gameFeed(athleteId)).games.map((g) => [g.id, g.final])).toEqual([[gameId, { team: 52, opponent: 46 }]]);
});

test('a live Home drops the Game once End Game closes it', async () => {
  const { core } = setup();
  const seen: (string | undefined)[] = [];
  const subscription = liveQuery(() => core.home()).subscribe((home) => seen.push(home.liveGameId));
  const gameId = await basketballGame(core);
  await vi.waitFor(() => expect(seen).toContain(gameId));

  await core.endGame(gameId, { teamScore: 5, opponentScore: 3 });
  await vi.waitFor(() => expect(seen.at(-1)).toBeUndefined());
  subscription.unsubscribe();
});

test('a softball Game takes the same strip and End Game as basketball', async () => {
  const { core } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });

  await core.adjustScore(gameId, 'opponent', 1);
  expect((await core.liveGame(gameId))?.score).toEqual({ team: 0, opponent: 1 });

  await core.endGame(gameId, { teamScore: 4, opponentScore: 1 });
  expect((await core.liveGame(gameId))?.final).toEqual({ team: 4, opponent: 1 });
});

// a phone whose clock the test moves on with `tick`, so Shift times are exact
function clocked() {
  const name = `test-${++stores}`;
  const at = { now: new Date('2026-10-30T18:00:00Z') };
  const server = createStandInServer(() => true);
  const open = () => createAppCore({ clock: () => at.now, store: openStore(name), server });
  const tick = (seconds: number) => {
    at.now = new Date(at.now.getTime() + seconds * 1000);
  };
  return { core: open(), reopen: open, tick };
}

test('Sub In and Sub Out Events carry the scores on the strip at that moment', async () => {
  const { core, inspect } = setup();
  const gameId = await basketballGame(core);

  await core.adjustScore(gameId, 'team', 1);
  const subIn = await core.toggleSub(gameId);
  await core.adjustScore(gameId, 'opponent', 1);
  const subOut = await core.toggleSub(gameId);

  expect(await inspect.events.get(subIn.id)).toMatchObject({ type: 'sub_in', team_score: 1, opponent_score: 0 });
  expect(await inspect.events.get(subOut.id)).toMatchObject({ type: 'sub_out', team_score: 1, opponent_score: 1 });
});

test('Plus/Minus for a Shift is the change in each side between its Sub In and Sub Out, and the Game sums them', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);

  await core.toggleSub(gameId);
  await core.recordShot(gameId, { x: 50, y: 65, value: 3, made: true });
  await core.adjustScore(gameId, 'opponent', 1);
  await core.toggleSub(gameId); // Sub Out at 3–1: +2
  await core.toggleSub(gameId); // Sub In at 3–1
  await core.adjustScore(gameId, 'opponent', 1);
  await core.adjustScore(gameId, 'opponent', 1);
  await core.adjustScore(gameId, 'team', 1);
  await core.toggleSub(gameId); // Sub Out at 4–3: 1 − 2 = −1

  const game = await core.liveGame(gameId);
  expect(game?.shifts.map((s) => s.plusMinus)).toEqual([2, -1]);
  expect(game?.plusMinus).toBe(1);
});

test("Playing Share is total Shift time over the Game's elapsed time, shown with the Shift count", async () => {
  const { core, tick } = clocked();
  const gameId = await basketballGame(core);

  await core.toggleSub(gameId); // on court at 0s
  tick(60);
  await core.toggleSub(gameId); // off at 60s: Shift 1 is 60s
  tick(60);
  await core.recordTile(gameId, 'steal'); // bench, 120s
  tick(60);
  await core.toggleSub(gameId); // on at 180s
  tick(120);
  await core.endGame(gameId, { teamScore: 0, opponentScore: 0 }); // Game ends at 300s, closing Shift 2 at 120s

  const game = await core.liveGame(gameId);
  expect(game?.shifts.map((s) => s.ms)).toEqual([60_000, 120_000]);
  expect(game?.playingShare).toBeCloseTo(180 / 300);
  await expect(core.toggleSub(gameId)).rejects.toThrow();
});

test('a Sub In with no Sub Out survives a restart: the Athlete is still on court and the timer is right', async () => {
  const { core, reopen, tick } = clocked();
  const gameId = await basketballGame(core);

  tick(30); // on the bench first, so the share is not 100%
  await core.toggleSub(gameId);
  tick(90);

  expect(await reopen().liveGame(gameId)).toMatchObject({ onCourt: true, shifts: [{ ms: 90_000 }], playingShare: 0.75 });
});

test('Playing Share counts from the Game start, so a bench Athlete whose first Sub In is late does not read 100%', async () => {
  const { core, tick } = clocked();
  const gameId = await basketballGame(core);

  tick(120); // on the bench from the Game's start
  await core.toggleSub(gameId); // Sub In at 120s
  tick(60);

  expect((await core.liveGame(gameId))?.playingShare).toBeCloseTo(60 / 180);
});

test('Playing Share stays at most 100% when the device clock steps back', async () => {
  const { core, tick } = clocked();
  const gameId = await basketballGame(core);

  tick(60);
  await core.toggleSub(gameId); // Sub In at 60s
  tick(140);
  await core.toggleSub(gameId); // Sub Out at 200s: Shift is 140s
  tick(-100); // the clock reads 100s now, under the 140s Shift

  expect((await core.liveGame(gameId))?.playingShare).toBe(1);
});

test('Next period records a period_start Event, and every Event after it carries the new Period', async () => {
  const { core, inspect } = setup();
  const gameId = await basketballGame(core);
  const before = await core.recordTile(gameId, 'steal');

  const start = await core.nextPeriod(gameId);
  const after = await core.recordTile(gameId, 'assist');

  expect(await inspect.events.get(before.id)).toMatchObject({ period: 1 });
  expect(await inspect.events.get(start.id)).toMatchObject({ type: 'period_start', period: 2, game_id: gameId });
  expect(await inspect.events.get(after.id)).toMatchObject({ type: 'assist', period: 2 });
});

test('Period labels follow the Game format: H1 and H2 for halves, Q1 to Q4 for quarters, P1 to P8 for 8 Periods, then OT1, OT2 past regulation', async () => {
  expect([1, 2, 3, 4, 5, 6].map((p) => periodLabel('quarters', p))).toEqual(['Q1', 'Q2', 'Q3', 'Q4', 'OT1', 'OT2']);
  expect([1, 2, 3, 4].map((p) => periodLabel('halves', p))).toEqual(['H1', 'H2', 'OT1', 'OT2']);
  expect([1, 2, 8, 9, 10].map((p) => periodLabel('eighths', p))).toEqual(['P1', 'P2', 'P8', 'OT1', 'OT2']);

  // the live Game names its Period in its own format, and a reload keeps it
  const { core, reopen } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'halves' });
  await core.nextPeriod(gameId);
  await core.nextPeriod(gameId);

  expect(await reopen().liveGame(gameId)).toMatchObject({ periodLabel: 'OT1' });
});

test('a Shift runs across a Period break: Next period does not end it', async () => {
  const { core, tick } = clocked();
  const gameId = await basketballGame(core);
  await core.toggleSub(gameId); // Sub In at 0s
  tick(60);
  await core.nextPeriod(gameId);
  tick(60);
  await core.toggleSub(gameId); // Sub Out at 120s

  expect(await core.liveGame(gameId)).toMatchObject({ onCourt: false, shifts: [{ ms: 120_000 }] });
});

test('a softball Game names its inning on the live Game, and Next period advances it', async () => {
  const { core } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });
  expect((await core.liveGame(gameId))?.periodLabel).toBe('Inn 1');

  await core.nextPeriod(gameId);

  expect((await core.liveGame(gameId))?.periodLabel).toBe('Inn 2');
});

test('the live Game sums its stats over every Period', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);
  await core.recordTile(gameId, 'steal'); // Period 1
  await core.nextPeriod(gameId);
  await core.recordShot(gameId, { x: 50, y: 65, value: 3, made: true }); // Period 2
  await core.recordFreeThrow(gameId, false); // Period 2

  const game = await core.liveGame(gameId);
  expect(game).toMatchObject({ tiles: { steal: 1 }, points: 3, freeThrows: { made: 0, attempted: 1 } });
});

test('Undo of Next period takes the Period back, and the next Event falls in the earlier one', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);
  const start = await core.nextPeriod(gameId);
  expect((await core.liveGame(gameId))?.undoable).toEqual({ id: start.id, type: 'period_start' });

  await core.undo(gameId);

  expect((await core.liveGame(gameId))?.periodLabel).toBe('Q1');
  expect((await core.recordTile(gameId, 'steal')).period).toBe(1);
});

test("the open Shift's Plus/Minus runs to the strip now, Shots included, and Undo moves it", async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);

  await core.toggleSub(gameId); // Sub In at 0–0
  await core.recordShot(gameId, { x: 50, y: 65, value: 3, made: true }); // 3–0
  await core.adjustScore(gameId, 'opponent', 1); // 3–1
  expect(await core.liveGame(gameId)).toMatchObject({ plusMinus: 2, shifts: [{ plusMinus: 2 }] });

  await core.undo(gameId); // retracts the opponent point: 3–0
  expect(await core.liveGame(gameId)).toMatchObject({ plusMinus: 3, shifts: [{ plusMinus: 3 }] });
});

test('a strip correction mid-Shift lands in that Shift once, with the Shot already on the strip', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);

  await core.toggleSub(gameId); // Sub In at 0–0
  await core.recordShot(gameId, { x: 50, y: 65, value: 2, made: true }); // the strip adds 2: 2–0
  await core.adjustScore(gameId, 'team', -1); // the scoreboard says 1
  await core.toggleSub(gameId); // Sub Out at 1–0

  expect((await core.liveGame(gameId))?.shifts.map((s) => s.plusMinus)).toEqual([1]);
});

test('Undo of a Sub Out puts the Athlete back on court, and Undo of a Sub In takes the Shift away', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);

  await core.toggleSub(gameId);
  await core.toggleSub(gameId);
  await core.undo(gameId); // retracts the Sub Out
  expect(await core.liveGame(gameId)).toMatchObject({ onCourt: true, shifts: [{}] });

  await core.undo(gameId); // retracts the Sub In
  expect(await core.liveGame(gameId)).toMatchObject({ onCourt: false, shifts: [] });
});

test('with no account, writes stay on the phone, and the badge counts each row not yet uploaded', async () => {
  const { core, server } = setup();
  const gameId = await basketballGame(core);
  await core.recordTile(gameId, 'steal');

  expect(await core.phoneAccount()).toEqual({ state: 'signed-out' });
  expect(await core.sync()).toEqual({ notSynced: 3, refused: false });
  expect(server.uploads).toEqual([]);
});

test("sending the code signs nothing in; the emailed code makes the account the Owner of the phone's Athletes and uploads everything recorded so far, in order", async () => {
  const { core, server, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  const steal = await core.recordTile(gameId, 'steal');
  const end = await core.endGame(gameId, { teamScore: 5, opponentScore: 3 });

  await core.signIn('casey@example.com');
  expect((await core.phoneAccount()).state).toBe('signed-out');
  expect(await core.sync()).toEqual({ notSynced: 4, refused: false });
  expect(server.uploads).toEqual([]);
  await expect(core.verifyCode('casey@example.com', '12345')).rejects.toThrow();
  expect((await core.phoneAccount()).state).toBe('signed-out');

  await core.verifyCode('casey@example.com', CODE);

  const owner = await server.session();
  expect(owner).toEqual(expect.any(String));
  expect(await inspect.athletes.get(athleteId)).toMatchObject({ owner_id: owner });
  expect(server.uploads).toEqual([`athletes:${athleteId}`, `games:${gameId}`, `events:${steal.id}`, `events:${end.id}`]);
  expect(server.rows.athletes.get(athleteId)).toMatchObject({ owner_id: owner });
  expect(server.rows.games.get(gameId)).toMatchObject({ owner_id: owner, athlete_id: athleteId, recorded_by: owner });
  expect(server.rows.events.get(steal.id)).toMatchObject({ owner_id: owner, game_id: gameId });
  expect((await core.phoneAccount()).state).toBe('signed-in');
  expect(await core.sync()).toEqual({ notSynced: 0, refused: false });
});

test('signing in while the server is unreachable fails and leaves the Recorder signed out', async () => {
  const { core, link } = setup();
  link.up = false;

  await expect(core.signIn('casey@example.com')).rejects.toThrow();
  expect((await core.phoneAccount()).state).toBe('signed-out');
});

test('a write made while the server is unreachable waits on the phone, then uploads on the next flush', async () => {
  const { core, server, link } = setup();
  await signInWithCode(core, 'casey@example.com');
  link.up = false;

  const athleteId = await core.addAthlete({ name: 'Casey' });
  await core.flush();
  expect((await core.phoneAccount()).state).toBe('signed-in');
  expect(await core.sync()).toEqual({ notSynced: 1, refused: false });
  expect(server.rows.athletes.has(athleteId)).toBe(false);

  link.up = true;
  await core.flush();
  expect((await core.phoneAccount()).state).toBe('signed-in');
  expect(await core.sync()).toEqual({ notSynced: 0, refused: false });
  expect(server.rows.athletes.has(athleteId)).toBe(true);
});

test('a row the server refuses stays queued and sync() reports it refused; the refused row landing clears it', async () => {
  const { server } = setup();
  const refuse = { on: true };
  const phone = otherAccount(server, (p) => ({
    ...p,
    upload: async (table, row) => {
      if (refuse.on) throw new RowRefused('23514', 'violates check constraint');
      return p.upload(table, row);
    },
  }));
  await signInWithCode(phone.core, 'casey@example.com');
  await phone.core.addAthlete({ name: 'Casey' });
  await phone.core.flush();
  expect(await phone.core.sync()).toEqual({ notSynced: 1, refused: true });

  refuse.on = false;
  await phone.core.flush();
  expect(await phone.core.sync()).toEqual({ notSynced: 0, refused: false });
});

test('a failed fetch is not a refusal: the row waits on the phone and sync() reports no refused row', async () => {
  const { server } = setup();
  const phone = otherAccount(server, (p) => ({
    ...p,
    upload: async () => {
      throw new Error('The server cannot be reached');
    },
  }));
  await signInWithCode(phone.core, 'casey@example.com');
  await phone.core.addAthlete({ name: 'Casey' });
  await phone.core.flush();
  expect(await phone.core.sync()).toEqual({ notSynced: 1, refused: false });
});

test('a refused row whose Athlete the Member is removed from leaves the Outbox, and sync() stops reporting the refusal', async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server, (phone) => ({
    ...phone,
    upload: async (table, row) => {
      if (table === 'games') throw new RowRefused('23514', 'violates check constraint');
      return phone.upload(table, row);
    },
  }));
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  await member.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await member.core.flush();
  expect((await member.core.sync()).refused).toBe(true);

  await core.removeMember(athleteId, (await member.server.session())!);
  await member.core.refresh();
  await member.core.flush();

  expect(await member.core.sync()).toEqual({ notSynced: 0, refused: false });
});

test('a leave whose Member Game is refused and whose later Event lands rejects, and sync() keeps reporting the refusal while the Game waits', async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server, (phone) => ({
    ...phone,
    upload: async (table, row) => {
      if (table === 'games') throw new RowRefused('23514', 'violates check constraint');
      return phone.upload(table, row);
    },
  }));
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  const gameId = await member.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  const steal = await member.core.recordTile(gameId, 'steal');

  await expect(member.core.leave(athleteId)).rejects.toThrow();

  expect(server.rows.events.get(steal.id)).toBeDefined();
  expect(await member.core.sync()).toEqual({ notSynced: 1, refused: true });
});

// the Server a phone reopened with its session stuck sees: session() never settles, as getSession does while its retries run
const unsettled = (server: Server): Server => ({ ...server, session: () => new Promise<string | undefined>(() => {}) });
// the Server a phone reopened signed out sees: session() resolves undefined, as getSession does once its retries give up, which is a network failure, not an ended session
const signedOut = (server: Server): Server => ({ ...server, session: async () => undefined, sessionEnded: async () => false });

test('a signed-in Recorder with a live Game, reopened while session() never settles, still has that Game live and reads as signed in', async () => {
  const { core, server, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });

  const reopened = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: inspect, server: unsettled(server) });

  expect(await reopened.home()).toMatchObject({ liveGameId: gameId });
  expect((await reopened.phoneAccount()).state).toBe('signed-in');
});

test('reopened while session() resolves undefined, a Game started now is the live one, recorded by the Account', async () => {
  const { core, server, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const account = await server.session();

  const reopened = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: inspect, server: signedOut(server) });
  const gameId = await reopened.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });

  expect(await reopened.home()).toMatchObject({ liveGameId: gameId });
  expect(await inspect.games.get(gameId)).toMatchObject({ recorded_by: account });
});

test("reopened while session() resolves undefined, the Account owns its own Athlete, and phoneAccount() gives the address it signed in with", async () => {
  const { core, server, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const account = await server.session();

  const reopened = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: inspect, server: signedOut(server) });

  expect(await reopened.isOwner(athleteId)).toBe(true);
  expect(await reopened.canInvite(athleteId)).toBe(true);
  expect(await reopened.phoneAccount()).toEqual({ state: 'signed-in', id: account, email: 'casey@example.com' });
});

test('a Member reopened while session() resolves undefined starts a Game on the shared Athlete, which is its live one, recorded by the Member', async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const memberPhone = server.phone();
  const memberStore = openStore(`test-${++stores}`);
  const member = createAppCore({ clock: () => new Date('2026-10-30T19:00:00Z'), store: memberStore, server: memberPhone });
  await signInWithCode(member, 'sam@example.com');
  await member.acceptInvite(token);
  const memberId = await memberPhone.session();

  const reopened = createAppCore({ clock: () => new Date('2026-10-30T19:00:00Z'), store: memberStore, server: signedOut(memberPhone) });
  const gameId = await reopened.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });

  expect(await reopened.home()).toMatchObject({ liveGameId: gameId });
  expect(await memberStore.games.get(gameId)).toMatchObject({ recorded_by: memberId });
});

test('reopened while session() resolves undefined, deleting the account is refused and the phone keeps its Athletes', async () => {
  const { core, server, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');

  const reopened = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: inspect, server: signedOut(server) });

  await expect(reopened.deletionSummary()).rejects.toThrow();
  await expect(reopened.deleteAccount()).rejects.toThrow();
  expect(await inspect.athletes.get(athleteId)).toBeDefined();
  expect(server.rows.athletes.has(athleteId)).toBe(true);
});

test("a session made on the server without App Core's verifyCode is remembered by refresh(), so a reopen signed out still has the Account", async () => {
  const { core, server, inspect } = setup();
  await server.verifyCode('casey@example.com', CODE);

  await core.refresh();
  const reopened = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: inspect, server: signedOut(server) });

  expect(await reopened.phoneAccount()).toEqual({ state: 'signed-in', id: expect.any(String), email: 'casey@example.com' });
});

test('a phone that never signed in has no Account, reads as signed out, and its live Game is still live', async () => {
  const { core } = setup();
  const gameId = await basketballGame(core);

  expect(await core.phoneAccount()).toEqual({ state: 'signed-out' });
  expect(await core.home()).toMatchObject({ liveGameId: gameId });
});

// a phone whose download is refused while it signs in, so no Athlete it holds is confirmed on this phone
const refusing = (server: Server): Server => ({ ...server, download: async () => { throw new Error('The server cannot be reached'); } });

// each row of the Phone Account table (#172), reached on a phone through the public API
test.each([
  ['no Remembered Account', async () => setup().core, { state: 'signed-out' }],
  [
    'Remembered, Athletes not confirmed',
    async () => {
      const { server, inspect } = setup();
      const phone = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: inspect, server: refusing(server) });
      await signInWithCode(phone, 'casey@example.com');
      return phone;
    },
    { state: 'first-download', id: expect.any(String), email: 'casey@example.com' },
  ],
  [
    'Remembered, Session ended, Athletes not confirmed',
    async () => {
      const { server, inspect, reopen } = setup();
      const phone = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: inspect, server: refusing(server) });
      await signInWithCode(phone, 'casey@example.com');
      await server.signOut();
      const reopened = reopen();
      await reopened.refresh();
      return reopened;
    },
    { state: 'session-ended', id: expect.any(String), email: 'casey@example.com', firstDownload: true },
  ],
  [
    'Remembered, Session ended, otherwise',
    async () => {
      const { core, server, reopen } = setup();
      await core.addAthlete({ name: 'Casey' });
      await signInWithCode(core, 'casey@example.com');
      await server.signOut();
      const reopened = reopen();
      await reopened.refresh();
      return reopened;
    },
    { state: 'session-ended', id: expect.any(String), email: 'casey@example.com', firstDownload: false },
  ],
  [
    'Remembered, otherwise',
    async () => {
      const { core } = setup();
      await core.addAthlete({ name: 'Casey' });
      await signInWithCode(core, 'casey@example.com');
      return core;
    },
    { state: 'signed-in', id: expect.any(String), email: 'casey@example.com' },
  ],
])('phoneAccount() is the Phone Account table row "%s"', async (_row, arrange, expected) => {
  expect(await (await arrange()).phoneAccount()).toEqual(expected);
});

test('an installed phone holds the account, sessionEnded, downloadedFor and downloadedOnce settings, and phoneAccount() reads them', async () => {
  const { core, inspect } = setup();
  // the four settings keys as an installed phone holds them, after the server ended a session it had confirmed
  await inspect.settings.bulkPut([
    { key: 'account', value: JSON.stringify({ id: 'owner-1', email: 'casey@example.com' }) },
    { key: 'sessionEnded', value: 'on' },
    { key: 'downloadedFor', value: 'owner-1' },
    { key: 'downloadedOnce', value: 'owner-1' },
  ]);

  expect(await core.phoneAccount()).toEqual({ state: 'session-ended', id: 'owner-1', email: 'casey@example.com', firstDownload: false });
});

test("signing in where download rejects leaves phoneAccount() at first-download; firstDownload() rejects, then resolves once the download works, with the Account's Athletes in home()", async () => {
  const { core, server } = setup();
  await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');

  // a second phone with nothing on it, whose download is refused while it signs in
  const phone = server.phone();
  const refusing = { ...phone, download: async () => { throw new Error('The server cannot be reached'); } };
  const name = `test-${++stores}`;
  const newPhone = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: openStore(name), server: refusing });
  await signInWithCode(newPhone, 'casey@example.com');
  expect((await newPhone.phoneAccount()).state).toBe('first-download');
  await expect(newPhone.firstDownload()).rejects.toThrow();

  const working = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: openStore(name), server: phone });
  await working.firstDownload();
  expect((await working.phoneAccount()).state).toBe('signed-in');
  expect(await working.home()).toMatchObject({ athlete: { name: 'Casey' } });
});

test('firstDownload() rejects while the session cannot be confirmed, so the phone stays at first-download', async () => {
  const { server } = setup();
  const phone = server.phone();
  const refusing = { ...phone, download: async () => { throw new Error('The server cannot be reached'); } };
  const name = `test-${++stores}`;
  const signing = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: openStore(name), server: refusing });
  await signInWithCode(signing, 'casey@example.com');

  const lapsed = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: openStore(name), server: signedOut(phone) });
  await expect(lapsed.firstDownload()).rejects.toThrow();
  expect((await lapsed.phoneAccount()).state).toBe('first-download');
});

test('after a download that finds no Athletes, a refresh with the link down leaves phoneAccount() signed-in', async () => {
  const { core, link } = setup();
  // the sign-in's download succeeds and finds no Athletes
  await signInWithCode(core, 'casey@example.com');

  link.up = false;
  await core.refresh();
  expect((await core.phoneAccount()).state).toBe('signed-in');
});

test('an Athlete added before sign-in reaches the server after it, owned by the Account', async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');

  expect(server.rows.athletes.get(athleteId)).toMatchObject({ owner_id: await server.session() });
});

test("a signed-in phone reopened after the server ended its session: refresh() reports it, Home keeps the live Game, and an Event recorded then stays queued", async () => {
  const { core, server, reopen } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await core.flush();
  // the stand-in's signOut stands for the server ending this phone's session
  await server.signOut();

  const reopened = reopen();
  await reopened.refresh();
  expect(await reopened.phoneAccount()).toMatchObject({ state: 'session-ended', firstDownload: false });
  expect(await reopened.sync()).toEqual({ notSynced: 0, refused: false });
  expect(await reopened.home()).toMatchObject({ liveGameId: gameId });

  const steal = await reopened.recordTile(gameId, 'steal');
  expect(await reopened.sync()).toEqual({ notSynced: 1, refused: false });
  expect(server.uploads).not.toContain(`events:${steal.id}`);
});

test('a phone with the link down and no session does not report it ended: being offline is not the server ending it', async () => {
  const { core, server, reopen, link } = setup();
  await signInWithCode(core, 'casey@example.com');
  await server.signOut();
  link.up = false;

  const reopened = reopen();
  await reopened.refresh();
  expect((await reopened.phoneAccount()).state).toBe('signed-in');
});

test('with the session ended, signIn rejects another address and sends nothing; the remembered address signs in, clears the report, and the queued Event reaches the server', async () => {
  const { core, server, reopen } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await core.flush();
  await server.signOut();

  const reopened = reopen();
  await reopened.refresh();
  const steal = await reopened.recordTile(gameId, 'steal');
  const sent = vi.spyOn(server, 'signIn');

  await expect(reopened.signIn('other@example.com')).rejects.toThrow();
  expect(sent).not.toHaveBeenCalled();

  await reopened.signIn('casey@example.com');
  await reopened.verifyCode('casey@example.com', CODE);
  expect((await reopened.phoneAccount()).state).toBe('signed-in');
  expect(await reopened.sync()).toEqual({ notSynced: 0, refused: false });
  expect(server.rows.events.has(steal.id)).toBe(true);
});

test('with the session ended, deleteAccount makes no server call and clears every table, and deletionSummary resolves', async () => {
  const { core, server, reopen, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  await server.signOut();

  const reopened = reopen();
  await reopened.refresh();
  const deleted = vi.spyOn(server, 'deleteAccount');

  await expect(reopened.deletionSummary()).resolves.toMatchObject({ athletes: [{ name: 'Casey', fate: 'removed' }] });
  await reopened.deleteAccount();
  expect(deleted).not.toHaveBeenCalled();
  for (const table of inspect.tables) expect(await table.count()).toBe(0);
  expect(server.rows.athletes.has(athleteId)).toBe(true);
});

test("with the session ended and no download confirmed on this phone, phoneAccount() is session-ended with its first download still due, and sync() counts nothing unsynced", async () => {
  const { server, inspect, reopen } = setup();
  // the Account is remembered, but this phone's download is refused, so none is confirmed
  const refusing = { ...server, download: async () => { throw new Error('The server cannot be reached'); } };
  await signInWithCode(createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: inspect, server: refusing }), 'casey@example.com');
  await server.signOut();

  const reopened = reopen();
  await reopened.refresh();
  expect(await reopened.phoneAccount()).toEqual({ state: 'session-ended', id: expect.any(String), email: 'casey@example.com', firstDownload: true });
  expect(await reopened.sync()).toEqual({ notSynced: 0, refused: false });
});

test('sessionEnded on Supabase: ended when no session is held and the error is not a retryable network failure', async () => {
  const sessionEndedWith = (result: unknown) =>
    createSupabaseServer({ auth: { getSession: async () => result } } as never).sessionEnded();

  expect(await sessionEndedWith({ data: { session: null }, error: null })).toBe(true);
  expect(
    await sessionEndedWith({ data: { session: null }, error: new AuthApiError('Invalid Refresh Token', 400, 'refresh_token_not_found') }),
  ).toBe(true);
  expect(await sessionEndedWith({ data: { session: null }, error: new AuthRetryableFetchError('Failed to fetch', 0) })).toBe(false);
  expect(await sessionEndedWith({ data: { session: { user: { id: 'owner-1' } } }, error: null })).toBe(false);
});

test('the Supabase download reads every page of rows the account can see, with timestamps as the phone writes them', async () => {
  const rows = Array.from({ length: 1001 }, (_, i) => ({
    id: `a${String(i).padStart(4, '0')}`,
    name: 'Casey',
    jersey_number: null,
    created_at: '2026-10-30T18:00:00.123456+00:00',
    updated_at: '2026-10-30T18:00:00+00:00',
  }));
  const pages: [number, number][] = [];
  const client = {
    from: () => ({
      select: () => ({
        order: () => ({
          range: async (from: number, to: number) => {
            pages.push([from, to]);
            return { data: rows.slice(from, to + 1), error: null };
          },
        }),
      }),
    }),
  };
  const server = createSupabaseServer(client as never);

  const downloaded = await server.download('athletes');

  expect(downloaded).toHaveLength(1001);
  expect(pages).toEqual([
    [0, 999],
    [1000, 1999],
    [2000, 2999],
  ]);
  expect(downloaded[0]).toMatchObject({
    created_at: '2026-10-30T18:00:00.123Z',
    updated_at: '2026-10-30T18:00:00.000Z',
  });
});

test('a deployed build with no Supabase config refuses to sign in, rather than pretend to upload', async () => {
  const server = serverFor({ host: 'stat-elite.netlify.app' });

  await expect(server.signIn('casey@example.com')).rejects.toThrow('not set up');
  expect(await server.session()).toBeUndefined();
});

test('the server keeps the newer copy of an Athlete when an older one arrives after it', async () => {
  const { server } = setup();
  const newer = { id: 'a1', name: 'Casey Jones', updated_at: '2026-10-30T19:00:00.000Z' };
  const older = { id: 'a1', name: 'Casey', updated_at: '2026-10-30T18:00:00.000Z' };

  await server.upload('athletes', newer);
  await server.upload('athletes', older);

  expect(server.rows.athletes.get('a1')).toEqual(newer);
});

test('rows recorded before the outbox existed are queued when it is first opened: Athletes, then Games, then Events in order', async () => {
  const name = `test-${++stores}`;
  // the phone's database as the build before the outbox left it
  const before = new Dexie(name);
  before.version(1).stores({ athletes: 'id, created_at', games: 'id, athlete_id', events: 'id, &[game_id+seq]' });
  before.version(2).stores({ athletePhotos: 'athlete_id', settings: 'key' });
  await before.open();
  await before.table('athletes').add({
    id: 'a1',
    name: 'Casey',
    jersey_number: null,
    created_at: '2026-10-30T18:00:00.000Z',
    updated_at: '2026-10-30T18:00:00.000Z',
  });
  await before.table('games').add({
    id: 'g1',
    athlete_id: 'a1',
    sport: 'basketball',
    period_format: 'quarters',
    opponent_name: 'Hawks',
    game_date: '2026-10-30',
    created_at: '2026-10-30T18:00:00.000Z',
    updated_at: '2026-10-30T18:00:00.000Z',
  });
  // e2 holds sequence 1, so a read in primary-key order would queue e1 first
  await before.table('events').bulkAdd([
    { id: 'e2', game_id: 'g1', seq: 1, client_ts: '2026-10-30T18:01:00.000Z', period: 1, type: 'steal', retracts_id: null, team_score: null, opponent_score: null },
    { id: 'e1', game_id: 'g1', seq: 2, client_ts: '2026-10-30T18:02:00.000Z', period: 1, type: 'steal', retracts_id: null, team_score: null, opponent_score: null },
  ]);
  before.close();

  expect(await openStore(name).outbox.toArray()).toEqual([
    { seq: 1, table: 'athletes', id: 'a1' },
    { seq: 2, table: 'games', id: 'g1' },
    { seq: 3, table: 'events', id: 'e2' },
    { seq: 4, table: 'events', id: 'e1' },
  ]);
});

test("signing in on an empty phone brings down the account's Athletes, Games and Events", async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  const steal = await core.recordTile(gameId, 'steal');
  const end = await core.endGame(gameId, { teamScore: 5, opponentScore: 3 });
  await signInWithCode(core, 'casey@example.com');

  const second = phoneOn(server);
  await signInWithCode(second.core, 'casey@example.com');

  expect(await second.inspect.athletes.get(athleteId)).toMatchObject({
    name: 'Casey',
    jersey_number: '12',
    owner_id: await server.session(),
  });
  expect(await second.inspect.games.get(gameId)).toMatchObject({ athlete_id: athleteId, opponent_name: 'Hawks' });
  expect(await second.inspect.events.get(steal.id)).toEqual(steal);
  expect(await second.inspect.events.get(end.id)).toEqual(end);
  expect((await second.core.phoneAccount()).state).toBe('signed-in');
  expect(await second.core.sync()).toEqual({ notSynced: 0, refused: false });
});

test('a Game edited elsewhere replaces the phone copy at its next sign-in, when the edit is later', async () => {
  const { core, server, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await signInWithCode(core, 'casey@example.com');
  const game = await inspect.games.get(gameId);
  // another phone's later edit, already on the server
  const edited = { ...game!, owner_id: await server.session(), opponent_name: 'Rams', updated_at: '2026-10-30T20:00:00.000Z' };
  await server.upload('games', edited);

  await signInWithCode(core, 'casey@example.com');

  expect(await inspect.games.get(gameId)).toMatchObject({ opponent_name: 'Rams', updated_at: '2026-10-30T20:00:00.000Z' });
});

test('a sign-in brings no photo down, and adds only the Events the phone lacks, never overwriting one it holds', async () => {
  const { core, server } = setup();
  const photo = new Blob(['jpeg bytes'], { type: 'image/jpeg' });
  const athleteId = await core.addAthlete({ name: 'Casey', photo });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  const steal = await core.recordTile(gameId, 'steal');
  await signInWithCode(core, 'casey@example.com');
  const second = phoneOn(server);

  await signInWithCode(second.core, 'casey@example.com');
  expect(await second.inspect.athletePhotos.get(athleteId)).toBeUndefined();
  expect((await second.core.home()).athlete).toEqual({ id: athleteId, name: 'Casey', jerseyNumber: null, numbers: { basketball: null, softball: null, baseball: null } });

  // the first phone adds an Event the second lacks; the server then holds a differing copy of one the second has
  const block = await core.recordTile(gameId, 'block');
  await core.flush();
  const differing = { ...steal, owner_id: await server.session(), client_ts: '2026-10-30T19:59:00.000Z' };
  server.rows.events.set(steal.id, differing);

  await signInWithCode(second.core, 'casey@example.com');
  expect(await second.inspect.events.where('game_id').equals(gameId).sortBy('seq')).toEqual([steal, block]);
  expect(await second.inspect.settings.get('downloadedFor')).toEqual({
    key: 'downloadedFor',
    value: await server.session(),
  });
});

test('a download that fails for another reason does not stop uploads, and the next flush tries it again', async () => {
  const { core, server, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const download = server.download;
  server.download = async () => {
    throw new Error('select refused');
  };

  await signInWithCode(core, 'casey@example.com');

  expect(server.uploads).toEqual([`athletes:${athleteId}`]);
  expect((await core.phoneAccount()).state).toBe('signed-in');
  expect(await core.sync()).toEqual({ notSynced: 0, refused: false });
  expect(await inspect.settings.get('downloadedFor')).toBeUndefined();

  server.download = download;
  await core.flush();
  expect(await inspect.settings.get('downloadedFor')).toEqual({
    key: 'downloadedFor',
    value: await server.session(),
  });
});

test('an Athlete edited on one phone reaches the other at its next sign-in, and the later edit wins on both', async () => {
  const { core, server, inspect, link } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const second = phoneOn(server);
  await signInWithCode(second.core, 'casey@example.com');
  // an edit made at `at` on the phone holding `store`, uploaded before the call returns
  const editAt = async (store: Store, at: string, name: string) => {
    const phone = createAppCore({ clock: () => new Date(at), store, server });
    await phone.editAthlete({ id: athleteId, name, jerseyNumber: '12' });
    await phone.flush();
  };

  await editAt(second.inspect, '2026-10-30T19:00:00Z', 'Casey Jones');
  await editAt(inspect, '2026-10-30T20:00:00Z', 'Casey Smith');
  await signInWithCode(second.core, 'casey@example.com');

  expect((await second.inspect.athletes.get(athleteId))?.name).toBe('Casey Smith');
  expect((await inspect.athletes.get(athleteId))?.name).toBe('Casey Smith');

  // an edit still waiting on the second phone is newer than the server's copy, so it stays and uploads
  link.up = false;
  await editAt(second.inspect, '2026-10-30T21:00:00Z', 'Casey Lee');
  link.up = true;
  await signInWithCode(second.core, 'casey@example.com');

  expect((await second.inspect.athletes.get(athleteId))?.name).toBe('Casey Lee');
  expect(server.rows.athletes.get(athleteId)).toMatchObject({ name: 'Casey Lee' });
});

// a phone with its own session on the same backend: a different account from the Owner's
type Phone = ReturnType<ReturnType<typeof createStandInServer>['phone']>;

test("a Member's edit of the Athlete's name reaches the Owner's phone on its next refresh, the later edit winning", async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  // the Member's clock is an hour later, so its edit is the later one
  const member = createAppCore({ clock: () => new Date('2026-10-30T19:00:00Z'), store: openStore(`test-${++stores}`), server: server.phone() });
  await signInWithCode(member, 'sam@example.com');
  await member.acceptInvite(token);

  await member.editAthlete({ id: athleteId, name: 'Sam', jerseyNumber: '12' });
  await member.flush();
  await core.refresh();

  expect((await core.home()).athlete?.name).toBe('Sam');
});

// `wrap` rewrites this phone's server, for a test that refuses some uploads or fails some downloads
function otherAccount(server: ReturnType<typeof createStandInServer>, wrap: (phone: Phone) => Phone = (phone) => phone) {
  const name = `test-${++stores}`;
  const phoneServer = wrap(server.phone());
  const core = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: openStore(name), server: phoneServer });
  return { core, inspect: openStore(name), server: phoneServer };
}

test('only the Owner can make an Invite, and it names one Athlete', async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');

  const token = await core.createInvite(athleteId);

  expect(server.invites.get(token)).toMatchObject({ athlete_id: athleteId });
  const stranger = otherAccount(server);
  await signInWithCode(stranger.core, 'sam@example.com');
  await expect(stranger.core.createInvite(athleteId)).rejects.toThrow();
});

test('an Invite expires 7 days after it is made', async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const before = Date.now();

  const token = await core.createInvite(athleteId);

  const expires = server.invites.get(token)!.expires;
  expect(expires).toBeGreaterThanOrEqual(before + 7 * 24 * 60 * 60_000);
  expect(expires).toBeLessThanOrEqual(Date.now() + 7 * 24 * 60 * 60_000);
});

test('accepting an Invite makes the account a Member, and brings its Athlete and Games down to the phone', async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  const steal = await core.recordTile(gameId, 'steal');
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');

  await member.core.acceptInvite(token);

  expect(await member.inspect.athletes.get(athleteId)).toMatchObject({ name: 'Casey', owner_id: await server.session() });
  expect(await member.inspect.games.get(gameId)).toMatchObject({ athlete_id: athleteId, opponent_name: 'Hawks' });
  expect(await member.inspect.events.get(steal.id)).toEqual(steal);
  expect((await member.core.home()).athlete?.id).toBe(athleteId);
});

test('an Invite works once: another account is refused, and the account that accepted it may accept again', async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);

  // a retry after a failed download is the same account, not a second use
  await member.core.acceptInvite(token);
  const other = otherAccount(server);
  await signInWithCode(other.core, 'lee@example.com');
  await expect(other.core.acceptInvite(token)).rejects.toMatchObject({ reason: 'used' });
});

test('an expired Invite is refused and makes no Member', async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  server.invites.get(token)!.expires = Date.now() - 1;
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');

  await expect(member.core.acceptInvite(token)).rejects.toMatchObject({ reason: 'expired' });
  expect(await member.inspect.athletes.count()).toBe(0);
});

test("a stranger signing in downloads none of an Athlete's rows", async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await core.recordTile(gameId, 'steal');
  await signInWithCode(core, 'casey@example.com');

  const stranger = otherAccount(server);
  await signInWithCode(stranger.core, 'lee@example.com');

  expect(await stranger.inspect.athletes.count()).toBe(0);
  expect(await stranger.inspect.games.count()).toBe(0);
  expect(await stranger.inspect.events.count()).toBe(0);
});

test('Invite co-parent is offered only by the Owner of a signed-in Athlete', async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  expect(await core.canInvite(athleteId)).toBe(false);
  await signInWithCode(core, 'casey@example.com');
  expect(await core.canInvite(athleteId)).toBe(true);
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);

  expect(await member.core.canInvite(athleteId)).toBe(false);
});

test('only the Owner removes a Member, and sees the Members to remove', async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  const memberId = (await member.server.session())!;
  const stranger = otherAccount(server);
  await signInWithCode(stranger.core, 'lee@example.com');

  await expect(member.core.removeMember(athleteId, memberId)).rejects.toThrow('Only the Owner can remove a Member');
  await expect(stranger.core.removeMember(athleteId, memberId)).rejects.toThrow('Only the Owner can remove a Member');
  expect(await core.members(athleteId)).toEqual([expect.objectContaining({ member_id: memberId })]);

  await core.removeMember(athleteId, memberId);

  expect(await core.members(athleteId)).toEqual([]);
});

test("the Owner's Members list names each Member by the sign-in email it accepted with, or by when it joined", async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  const memberId = (await member.server.session())!;

  expect(await core.members(athleteId)).toEqual([
    { member_id: memberId, joined_at: expect.any(String), email: 'sam@example.com', label: 'sam@example.com' },
  ]);

  // a membership with no email on record is named by when it joined
  const joinedAt = '2026-10-30T10:00:00.000Z';
  const unnamed = createAppCore({
    clock: () => new Date('2026-10-30T18:00:00Z'),
    store: openStore(`test-${++stores}`),
    server: { ...server, members: async () => [{ member_id: memberId, joined_at: joinedAt, email: null }] },
  });
  expect(await unnamed.members(athleteId)).toEqual([
    { member_id: memberId, joined_at: joinedAt, email: null, label: `Joined ${new Date(joinedAt).toLocaleDateString()}` },
  ]);
});

// Casey, a Game the Owner recorded, and a Member joined to it who records a Game of its own with a steal
async function sharedWithAMember() {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  const memberGame = await member.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'halves' });
  const steal = await member.core.recordTile(memberGame, 'steal');
  await member.core.flush();
  return { core, server, athleteId, member, memberId: (await member.server.session())!, memberGame, steal };
}

test("a removed Member's phone drops the Athlete, its Games and Events at its next download, and the Owner keeps the Games it recorded", async () => {
  const { core, server, athleteId, member, memberId, memberGame, steal } = await sharedWithAMember();

  await core.removeMember(athleteId, memberId);
  await member.core.refresh();

  expect(await member.inspect.athletes.get(athleteId)).toBeUndefined();
  expect(await member.inspect.games.count()).toBe(0);
  expect(await member.inspect.events.count()).toBe(0);
  expect((await member.core.home()).athlete).toBeUndefined();
  expect(server.rows.games.get(memberGame)).toMatchObject({ athlete_id: athleteId, recorded_by: memberId });
  expect(server.rows.events.get(steal.id)).toBeDefined();
});

test('an Owner is told once when a Member leaves, and OK clears the line for good', async () => {
  const { core, athleteId, memberId, member } = await sharedWithAMember();
  await core.refresh();
  const [{ label }] = await core.members(athleteId);

  await member.core.leave(athleteId);
  await core.refresh();

  expect(await core.goneMembers()).toEqual([{ athleteId, memberId, label, athleteName: 'Casey' }]);
  await core.clearGoneMember(athleteId, memberId);
  expect(await core.goneMembers()).toEqual([]);
  await core.refresh();
  expect(await core.goneMembers()).toEqual([]);
});

test('a Member listed again before OK takes its line away, and a Member who leaves again gets it back', async () => {
  const { core, athleteId, memberId, member } = await sharedWithAMember();
  await core.refresh();
  await member.core.leave(athleteId);
  await core.refresh();
  expect(await core.goneMembers()).toHaveLength(1);

  // a rejoin takes a new Invite: the used one is refused once its account has left (#210)
  const token = await core.createInvite(athleteId);
  await member.core.acceptInvite(token);
  await core.refresh();
  expect(await core.goneMembers()).toEqual([]);

  const [{ label }] = await core.members(athleteId);
  await member.core.leave(athleteId);
  await core.refresh();
  await core.refresh();
  expect(await core.goneMembers()).toEqual([{ athleteId, memberId, label, athleteName: 'Casey' }]);
});

test("a removed Member's phone drops the Athlete's Members and gone lines, and another Athlete's gone line stays", async () => {
  const { core, athleteId, memberId, member } = await sharedWithAMember();
  // rows only an Owner's phone writes, seeded here: no command reaches them on the Member's phone today
  await member.inspect.settings.bulkPut([
    { key: `members:${athleteId}`, value: '[]' },
    { key: `gone:${athleteId} some-member`, value: '{}' },
    { key: 'gone:other-athlete some-member', value: '{}' },
  ]);

  await core.removeMember(athleteId, memberId);
  await member.core.refresh();

  expect(await member.inspect.athletes.get(athleteId)).toBeUndefined();
  expect(await member.inspect.settings.get(`members:${athleteId}`)).toBeUndefined();
  expect(await member.inspect.settings.get(`gone:${athleteId} some-member`)).toBeUndefined();
  expect(await member.inspect.settings.get('gone:other-athlete some-member')).toEqual({ key: 'gone:other-athlete some-member', value: '{}' });
});

test("the Owner's own Remove of a Member adds no line", async () => {
  const { core, athleteId, memberId } = await sharedWithAMember();
  await core.refresh();

  await core.removeMember(athleteId, memberId);
  await core.refresh();

  expect(await core.goneMembers()).toEqual([]);
});

test('a Session that ends during the Members read adds no line, and signing in again adds none', async () => {
  const { core, server } = await sharedWithAMember();
  await core.refresh();
  vi.spyOn(server, 'members').mockImplementationOnce(async () => {
    await server.signOut();
    return [];
  });

  await core.refresh();
  expect(await core.goneMembers()).toEqual([]);

  await signInWithCode(core, 'casey@example.com');
  await core.refresh();
  expect(await core.goneMembers()).toEqual([]);
});

test('an Owner whose session ended is refused its Members list and the server is not asked: anon would answer none', async () => {
  const { core, server, athleteId } = await sharedWithAMember();
  await server.signOut();
  const read = vi.spyOn(server, 'members');

  await expect(core.members(athleteId)).rejects.toThrow('Sign in again to see the Members');
  expect(read).not.toHaveBeenCalled();
});

test('a Members read that a Session ends during is refused, not read as none', async () => {
  const { core, server, athleteId } = await sharedWithAMember();
  vi.spyOn(server, 'members').mockImplementationOnce(async () => {
    await server.signOut();
    return [];
  });

  await expect(core.members(athleteId)).rejects.toThrow('Sign in again to see the Members');
});

test('the stand-in gives one address one Account across stand-ins', async () => {
  const first = createStandInServer(() => true);
  const second = createStandInServer(() => true);
  const third = createStandInServer(() => true);
  await first.verifyCode('casey@example.com', '123456');
  await second.verifyCode('casey@example.com', '123456');
  await third.verifyCode('sam@example.com', '123456');

  expect(await second.session()).toBeDefined();
  expect(await second.session()).toEqual(await first.session());
  expect(await third.session()).not.toEqual(await first.session());
});

test('a Members read that fails adds no line and does not stop the download', async () => {
  const { core, server, athleteId, member } = await sharedWithAMember();
  await core.refresh();
  const gameId = await member.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'halves' });
  await member.core.flush();
  vi.spyOn(server, 'members').mockRejectedValueOnce(new Error('offline'));

  await core.refresh();

  expect(await core.liveGame(gameId)).toBeDefined();
  expect(await core.goneMembers()).toEqual([]);
});

test('a Member who leaves drops the Athlete from its phone at once, and its Games stay with the Athlete', async () => {
  const { core, server, athleteId, member, memberId, memberGame, steal } = await sharedWithAMember();

  await member.core.leave(athleteId);

  expect(await member.inspect.athletes.get(athleteId)).toBeUndefined();
  expect(await member.inspect.events.get(steal.id)).toBeUndefined();
  expect(await core.members(athleteId)).toEqual([]);
  expect(server.rows.games.get(memberGame)).toMatchObject({ recorded_by: memberId });
  expect((await core.home()).athlete?.id).toBe(athleteId);
});

test("a Member cannot leave while a row on the Athlete waits to upload, and the Game reaches the server before the leave", async () => {
  const { core, server, link } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  link.up = false;
  const gameId = await member.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'halves' });
  const steal = await member.core.recordTile(gameId, 'steal');

  await expect(member.core.leave(athleteId)).rejects.toThrow('Not everything on this Athlete has synced yet');
  expect(await member.inspect.athletes.get(athleteId)).toBeDefined();

  link.up = true;
  await member.core.leave(athleteId);

  expect(server.rows.events.get(steal.id)).toBeDefined();
  expect(server.rows.games.get(gameId)).toMatchObject({ recorded_by: await member.server.session() });
  expect(await member.inspect.athletes.get(athleteId)).toBeUndefined();
});

test("a Member's leave uploads its own Athlete's rows past another Athlete's refused row, and the Athlete leaves the phone", async () => {
  const { core, server, link } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  // the server refuses the Athlete row of Jordan, the Member's own Athlete, which waits first in the queue
  const member = otherAccount(server, (phone) => ({
    ...phone,
    upload: async (table, row) => {
      if (table === 'athletes' && (row as Record<string, unknown>).name === 'Jordan') throw new Error('refused');
      return phone.upload(table, row);
    },
  }));
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  await member.core.addAthlete({ name: 'Jordan' });
  link.up = false;
  const gameId = await member.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'halves' });
  const steal = await member.core.recordTile(gameId, 'steal');
  link.up = true;

  await member.core.leave(athleteId);

  expect(server.rows.events.get(steal.id)).toBeDefined();
  expect(await member.inspect.athletes.get(athleteId)).toBeUndefined();
});

test("the Owner removes a Member whose phone holds a queued Event on the Athlete, and the Member's leave drops the Athlete", async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  // the server refuses every row of the Athlete, so the Member's Game and Event wait on the phone
  const member = otherAccount(server, (phone) => ({
    ...phone,
    upload: async (table, row) => {
      const field = (name: string) => (row as Record<string, unknown>)[name];
      if (row.id === athleteId || field('athlete_id') === athleteId || table === 'events') throw new Error('refused');
      return phone.upload(table, row);
    },
  }));
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  // a Member records a Game it starts; the Owner's Game is another phone's to write (ADR 0009)
  const memberGame = await member.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  const steal = await member.core.recordTile(memberGame, 'steal');
  // the refused Event is in the queue before the Owner removes the Member, not still uploading past it
  await member.core.flush();
  await core.removeMember(athleteId, (await member.server.session())!);

  await member.core.leave(athleteId);

  expect(await member.inspect.athletes.get(athleteId)).toBeUndefined();
  expect(await member.inspect.games.count()).toBe(0);
  expect(await member.inspect.events.get(steal.id)).toBeUndefined();
});

test("a download that answers nothing, and reads as signed out after it, keeps a shared Athlete and its Game on the phone", async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  // once `emptied`, every download answers [], and the session reads as signed out after those downloads
  let emptied = false;
  let downloaded = false;
  const member = otherAccount(server, (phone) => ({
    ...phone,
    download: async (table) => {
      if (!emptied) return phone.download(table);
      downloaded = true;
      return [];
    },
    session: async () => (downloaded ? undefined : phone.session()),
  }));
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  emptied = true;

  await member.core.refresh();

  expect(await member.inspect.athletes.get(athleteId)).toMatchObject({ name: 'Casey' });
  expect(await member.inspect.games.get(gameId)).toBeDefined();
});

test("a phone whose session ended refuses another account's sign-in, and keeps the Athlete shared with it, with its Game and Events, until the remembered address signs in", async () => {
  const { core, server, link } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  // one store whose server is Member A's session, then a fresh account B's on the same server
  let current = server.phone();
  const shared = new Proxy({} as Phone, {
    get: (_, key) => {
      const value = Reflect.get(current, key);
      return typeof value === 'function' ? value.bind(current) : value;
    },
  });
  const name = `test-${++stores}`;
  const member = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: openStore(name), server: shared });
  const memberStore = openStore(name);
  await signInWithCode(member, 'sam@example.com');
  await member.acceptInvite(token);
  link.up = false;
  const gameId = await member.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'halves' });
  const steal = await member.recordTile(gameId, 'steal');
  link.up = true;
  await member.flush();

  // the server ended sam's session: a fresh phone session has none, and the remembered address is sam's
  current = server.phone();
  await member.refresh();
  await expect(member.signIn('lee@example.com')).rejects.toThrow();
  await member.refresh();
  expect(await memberStore.athletes.get(athleteId)).toMatchObject({ name: 'Casey' });
  expect(await memberStore.games.get(gameId)).toBeDefined();
  expect(await memberStore.events.get(steal.id)).toBeDefined();

  await signInWithCode(member, 'sam@example.com');
  expect(await memberStore.athletes.get(athleteId)).toMatchObject({ name: 'Casey' });
  expect((await member.phoneAccount()).state).toBe('signed-in');
  expect(await member.sync()).toEqual({ notSynced: 0, refused: false });
});

test("a Member's leave resolves and drops the Athlete when the download after it fails, and the Owner no longer lists the Member", async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  // once leave is called, the server's downloads fail
  let left = false;
  const member = otherAccount(server, (phone) => ({
    ...phone,
    leave: async (id) => {
      left = true;
      return phone.leave(id);
    },
    download: async (table) => {
      if (left) throw new Error('download failed');
      return phone.download(table);
    },
  }));
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  const memberId = (await member.server.session())!;
  expect(await core.members(athleteId)).toEqual([expect.objectContaining({ member_id: memberId })]);

  await member.core.leave(athleteId);

  expect(await member.inspect.athletes.get(athleteId)).toBeUndefined();
  expect(await core.members(athleteId)).toEqual([]);
});

test("an Athlete this phone made under an account is not dropped by a download, because no Owner shared it in", async () => {
  const { core, inspect } = setup();
  await signInWithCode(core, 'casey@example.com');
  // a row written under another account, as a sign-in as someone else would leave it: it was never shared with this phone
  await inspect.athletes.put({
    id: 'made-here',
    owner_id: 'another-account',
    name: 'Jordan',
    jersey_number: null,
    created_at: '2026-10-30T10:00:00.000Z',
    updated_at: '2026-10-30T10:00:00.000Z',
  });

  await core.refresh();

  expect(await inspect.athletes.get('made-here')).toMatchObject({ name: 'Jordan' });
});

test('the Supabase server removes a Member as the Owner, and names a removal the database refused', async () => {
  const removed: unknown[][] = [];
  let rows: unknown[] = [];
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'owner-1' } } } }) },
    from: (table: string) => ({
      delete: () => ({
        eq: (athleteColumn: string, athleteId: unknown) => ({
          eq: (memberColumn: string, memberId: unknown) => ({
            select: async () => {
              removed.push([table, athleteColumn, athleteId, memberColumn, memberId]);
              return { data: rows, error: null };
            },
          }),
        }),
      }),
    }),
  };
  const server = createSupabaseServer(client as never);

  await expect(server.removeMember('a1', 'm1')).rejects.toThrow('Only the Owner can remove a Member');
  rows = [{ member_id: 'm1' }];
  await server.removeMember('a1', 'm1');

  expect(removed).toEqual([
    ['members', 'athlete_id', 'a1', 'member_id', 'm1'],
    ['members', 'athlete_id', 'a1', 'member_id', 'm1'],
  ]);
});

test('the Supabase server reads each Member with the sign-in email it accepted with', async () => {
  const selected: string[] = [];
  const client = {
    from: () => ({
      select: (columns: string) => ({
        eq: async () => {
          selected.push(columns);
          return { data: [{ member_id: 'm1', joined_at: '2026-10-30T10:00:00.000Z', email: 'sam@example.com' }], error: null };
        },
      }),
    }),
  };

  const members = await createSupabaseServer(client as never).members('a1');

  expect(selected[0].split(',').map((column) => column.trim())).toContain('email');
  expect(members).toEqual([expect.objectContaining({ email: 'sam@example.com' })]);
});

test("the Supabase server leaves an Athlete as the signed-in Member, removing only that account's membership", async () => {
  const removed: unknown[][] = [];
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'member-1' } } } }) },
    from: (table: string) => ({
      delete: () => ({
        eq: (athleteColumn: string, athleteId: unknown) => ({
          eq: async (memberColumn: string, memberId: unknown) => {
            removed.push([table, athleteColumn, athleteId, memberColumn, memberId]);
            return { error: null };
          },
        }),
      }),
    }),
  };

  await createSupabaseServer(client as never).leave('a1');

  expect(removed).toEqual([['members', 'athlete_id', 'a1', 'member_id', 'member-1']]);
});

test('the Supabase server makes an Invite as its Owner and names why an Invite was refused', async () => {
  const calls: unknown[][] = [];
  const client = {
    auth: {
      getSession: async () => ({ data: { session: { user: { id: 'owner-1' } } } }),
    },
    from: (table: string) => ({
      insert: (row: unknown) => ({
        select: () => ({
          single: async () => {
            calls.push(['insert', table, row]);
            return { data: { token: 't1' }, error: null };
          },
        }),
      }),
    }),
    rpc: async (name: string, args: unknown) => {
      calls.push(['rpc', name, args]);
      return { error: { message: 'invite_used' } };
    },
  };
  const server = createSupabaseServer(client as never);

  expect(await server.createInvite('a1')).toBe('t1');
  await expect(server.acceptInvite('t1')).rejects.toBeInstanceOf(InviteRefused);

  expect(calls).toEqual([
    ['insert', 'invites', { athlete_id: 'a1', owner_id: 'owner-1' }],
    ['rpc', 'accept_invite', { invite_token: 't1' }],
  ]);
});

test('the Supabase server sends the code to the address with no link, and names a send Supabase rate-limits as CodeTooSoon', async () => {
  const calls: unknown[] = [];
  let reply: { error: unknown } = { error: null };
  const client = {
    auth: {
      signInWithOtp: async (args: unknown) => {
        calls.push(args);
        return reply;
      },
    },
  };
  const server = createSupabaseServer(client as never);

  await server.signIn('casey@example.com');
  expect(calls).toEqual([{ email: 'casey@example.com' }]);

  reply = { error: { code: 'over_email_send_rate_limit', message: 'Email rate limit exceeded' } };
  await expect(server.signIn('casey@example.com')).rejects.toBeInstanceOf(CodeTooSoon);

  reply = { error: { code: 'unexpected_failure', message: 'boom' } };
  await expect(server.signIn('casey@example.com')).rejects.not.toBeInstanceOf(CodeTooSoon);
});

test('the stand-in refuses too-soon@example.com as CodeTooSoon and sends to every other address', async () => {
  const server = createStandInServer(() => true);

  await expect(server.signIn('too-soon@example.com')).rejects.toBeInstanceOf(CodeTooSoon);
  await expect(server.signIn('casey@example.com')).resolves.toBeUndefined();
});

test('the Supabase server checks the emailed code as an email OTP', async () => {
  const calls: unknown[] = [];
  const client = {
    auth: {
      verifyOtp: async (args: unknown) => {
        calls.push(args);
        return { error: null };
      },
    },
  };

  await createSupabaseServer(client as never).verifyCode('casey@example.com', CODE);

  expect(calls).toEqual([{ email: 'casey@example.com', token: CODE, type: 'email' }]);
});

test("the Owner opening its own Invite is refused, and the link still works for a co-parent", async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);

  await expect(core.acceptInvite(token)).rejects.toMatchObject({ reason: 'own' });
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);

  expect((await member.core.home()).athlete?.id).toBe(athleteId);
});

test("a Member's phone is not the Owner, and offers no Game in progress to record on", async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);

  expect(await member.core.isOwner(athleteId)).toBe(false);
  expect(await core.isOwner(athleteId)).toBe(true);
  expect((await member.core.home()).liveGameId).toBeUndefined();
  expect((await core.home()).liveGameId).toBe(gameId);
});

test('a Member whose download fails on accepting has the Athlete and its Games at the next flush', async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server);
  // this sign-in downloads too, and marks the download done for the account
  await signInWithCode(member.core, 'sam@example.com');
  const download = member.server.download;
  member.server.download = async () => {
    throw new Error('select refused');
  };

  await expect(member.core.acceptInvite(token)).rejects.toThrow('select refused');
  member.server.download = download;
  await member.core.flush();

  expect(await member.inspect.athletes.get(athleteId)).toMatchObject({ name: 'Casey' });
  expect(await member.inspect.games.get(gameId)).toMatchObject({ athlete_id: athleteId });
});

test("a Game a Member records reaches the Owner's phone at its next launch, under the Owner, with the Member as its Recorder", async () => {
  const { core, server, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const ownerGame = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await core.endGame(ownerGame, { teamScore: 5, opponentScore: 3 });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);

  const gameId = await member.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'halves' });
  const steal = await member.core.recordTile(gameId, 'steal');
  await member.core.flush();

  const owner = await server.session();
  const memberAccount = await member.server.session();
  expect(server.rows.games.get(gameId)).toMatchObject({ owner_id: owner, athlete_id: athleteId, recorded_by: memberAccount });
  expect(server.rows.events.get(steal.id)).toMatchObject({ owner_id: owner, game_id: gameId });

  await core.refresh();

  expect(await inspect.games.get(gameId)).toMatchObject({ athlete_id: athleteId, recorded_by: memberAccount });
  expect(await inspect.events.get(steal.id)).toEqual(steal);
  expect((await core.home()).liveGameId).toBeUndefined();
});

test("a Game the Owner records while offline reaches a Member's phone once both are back online, and the Member does not record on it", async () => {
  const { core, server, link } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);

  link.up = false;
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  const steal = await core.recordTile(gameId, 'steal');
  link.up = true;
  await core.flush();
  await member.core.refresh();

  expect(await member.inspect.games.get(gameId)).toMatchObject({ athlete_id: athleteId, recorded_by: await server.session() });
  expect(await member.inspect.events.get(steal.id)).toEqual(steal);
  expect((await member.core.home()).liveGameId).toBeUndefined();
});

test("a launch on a phone already signed in downloads the Games another phone of the account recorded", async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const second = phoneOn(server);
  await signInWithCode(second.core, 'casey@example.com');
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await core.flush();

  expect(await second.inspect.games.get(gameId)).toBeUndefined();
  await second.core.refresh();

  expect(await second.inspect.games.get(gameId)).toMatchObject({ athlete_id: athleteId });
});

test("a Game held from before Recorders were stored is still its Owner's: the Owner's phone records on it, a Member's does not", async () => {
  const { core, server, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  // the phones' copies of the Game as the build before this one stored them: no Recorder
  await inspect.games.put({ ...(await inspect.games.get(gameId))!, recorded_by: undefined });
  await member.inspect.games.put({ ...(await member.inspect.games.get(gameId))!, recorded_by: undefined });

  await member.core.refresh();

  expect((await core.home()).liveGameId).toBe(gameId);
  expect((await member.core.home()).liveGameId).toBeUndefined();
  expect((await member.inspect.games.get(gameId))?.recorded_by).toBeUndefined();
});

test('the season line totals finished basketball Games, and the Games feed lists finished Games newest first', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const start = (gameDate: string, format: GameFormat = { sport: 'basketball', periodFormat: 'quarters' }) =>
    core.startGame({ athleteId, opponentName: 'Hawks', gameDate, ...format });

  // on court for a made 2, a missed 3, a made and a missed Free Throw, a rebound each way and an assist; the Sub Out at 3–0 makes the Shift +3
  const first = await start('2026-10-28');
  await core.toggleSub(first);
  await core.recordShot(first, { x: 50, y: 20, value: 2, made: true });
  await core.recordShot(first, { x: 50, y: 65, value: 3, made: false });
  await core.recordFreeThrow(first, true);
  await core.recordFreeThrow(first, false);
  await core.recordTile(first, 'reb_off');
  await core.recordTile(first, 'reb_def');
  await core.recordTile(first, 'assist');
  await core.toggleSub(first);
  await core.endGame(first, { teamScore: 3, opponentScore: 0 });

  const second = await start('2026-10-29');
  await core.recordFreeThrow(second, true);
  await core.endGame(second, { teamScore: 1, opponentScore: 4 });

  // a Game still in progress counts toward no season; a softball Game makes the softball season, not the basketball one
  const unfinished = await start('2026-10-30');
  await core.recordShot(unfinished, { x: 50, y: 20, value: 2, made: true });
  const softball = await start('2026-10-27', { sport: 'softball', periodFormat: 'innings' });
  await core.recordTile(softball, 'assist');
  await core.endGame(softball, { teamScore: 1, opponentScore: 0 });

  const feed = await core.gameFeed(athleteId);
  expect(feed.seasons).toEqual([
    {
      sport: 'basketball',
      line: { points: 4, fg: { made: 1, attempted: 2 }, ft: { made: 2, attempted: 3 }, rebounds: 2, assists: 1, plusMinus: 3 },
    },
    { sport: 'softball', batting: expect.objectContaining({ atBats: 0, hits: 0 }), baserunning: { runs: 0, stolenBases: 0 } },
  ]);
  expect(feed.games.map((g) => g.id)).toEqual([second, first, softball]);
});

test('a retracted Event never counts toward the season line', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({
    athleteId,
    opponentName: 'Hawks',
    gameDate: '2026-10-28',
    sport: 'basketball',
    periodFormat: 'quarters',
  });
  await core.recordShot(gameId, { x: 50, y: 20, value: 2, made: true });
  await core.recordTile(gameId, 'assist');
  await core.undo(gameId); // retracts the assist
  await core.undo(gameId); // retracts the Shot
  await core.recordTile(gameId, 'reb_def');
  await core.endGame(gameId, { teamScore: 0, opponentScore: 0 });

  expect((await core.gameFeed(athleteId)).seasons).toEqual([
    {
      sport: 'basketball',
      line: { points: 0, fg: { made: 0, attempted: 0 }, ft: { made: 0, attempted: 0 }, rebounds: 1, assists: 0, plusMinus: 0 },
    },
  ]);
});

test("the Games feed groups Games by the phone's local date: Today, Yesterday, This Week (2 to 6 days back), then Earlier", async () => {
  // 00:30 on the 30th local time: a UTC date would read the 29th in zones east of UTC
  const { core } = setup(new Date(2026, 9, 30, 0, 30));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  for (const gameDate of ['2026-10-23', '2026-10-24', '2026-10-25', '2026-10-29', '2026-10-30']) {
    const gameId = await core.startGame({ athleteId, opponentName: 'Hawks', gameDate, sport: 'basketball', periodFormat: 'quarters' });
    await core.endGame(gameId, { teamScore: 0, opponentScore: 0 });
  }

  expect((await core.gameFeed(athleteId)).games.map((g) => [g.gameDate, g.group])).toEqual([
    ['2026-10-30', 'today'],
    ['2026-10-29', 'yesterday'],
    ['2026-10-25', 'this-week'],
    ['2026-10-24', 'this-week'],
    ['2026-10-23', 'earlier'],
  ]);
});

test("a Game's summary shows its opponent, Final Score and stats; a Game still in progress has none", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({
    athleteId,
    opponentName: 'Hawks',
    gameDate: '2026-10-28',
    sport: 'basketball',
    periodFormat: 'quarters',
  });
  await core.recordShot(gameId, { x: 50, y: 20, value: 2, made: true });
  await core.recordTile(gameId, 'steal');
  await core.endGame(gameId, { teamScore: 2, opponentScore: 1 });
  const unfinished = await core.startGame({
    athleteId,
    opponentName: 'Bulls',
    gameDate: '2026-10-30',
    sport: 'basketball',
    periodFormat: 'quarters',
  });

  expect(await core.gameSummary(gameId)).toMatchObject({
    opponent: 'Hawks',
    gameDate: '2026-10-28',
    final: { team: 2, opponent: 1 },
    line: { points: 2 },
    tiles: { steal: 1 },
  });
  expect(await core.gameSummary(unfinished)).toBeUndefined();
});

test("a finished Game's summary lists each Shot with its Spot and whether it was made", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-28', sport: 'basketball', periodFormat: 'quarters' });
  await core.recordShot(gameId, { x: 40.5, y: 30, value: 2, made: true });
  await core.recordShot(gameId, { x: 12.5, y: 80, value: 3, made: false });
  await core.endGame(gameId, { teamScore: 2, opponentScore: 0 });

  expect(await core.gameSummary(gameId)).toMatchObject({
    spots: [
      { x: 40.5, y: 30, made: true },
      { x: 12.5, y: 80, made: false },
    ],
  });
});

test('a Shot undone before End Game leaves no Spot, and a Backlogged Game has none', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-28', sport: 'basketball', periodFormat: 'quarters' });
  await core.recordShot(gameId, { x: 40.5, y: 30, value: 2, made: true });
  await core.recordShot(gameId, { x: 12.5, y: 80, value: 3, made: false });
  await core.undo(gameId); // retracts the missed Shot
  await core.endGame(gameId, { teamScore: 2, opponentScore: 0 });
  const backlogged = await core.backlogGame(backlogEntry(athleteId));

  expect(await core.gameSummary(gameId)).toMatchObject({ spots: [{ x: 40.5, y: 30, made: true }] });
  // the Backlogged Game's Totals count Shots, but none has a Spot
  expect(await core.gameSummary(backlogged)).toMatchObject({ spots: [] });
});

test("a finished basketball Game's copy text names the Athlete and Opponent, the Final Score, the line, Plus/Minus and the sport hashtag", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-28', sport: 'basketball', periodFormat: 'quarters' });
  // on court for a made 2, a missed 3, a made Free Throw, an offensive rebound and an assist; the Sub Out at 3–0 makes the Shift +3
  await core.toggleSub(gameId);
  await core.recordShot(gameId, { x: 50, y: 20, value: 2, made: true });
  await core.recordShot(gameId, { x: 50, y: 65, value: 3, made: false });
  await core.recordFreeThrow(gameId, true);
  await core.recordTile(gameId, 'reb_off');
  await core.recordTile(gameId, 'assist');
  await core.toggleSub(gameId);
  await core.endGame(gameId, { teamScore: 3, opponentScore: 0 });

  expect(await core.gameCopyText(gameId)).toBe(
    ['Casey vs Hawks: 3–0 final', 'Casey: 3 PTS · FG 1/2 · FT 1/1 · 1 REB · 1 AST · Plus/Minus +3', '#basketball'].join('\n'),
  );
});

test('copy text counts only un-retracted Events, and a Game still in progress has none', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-28', sport: 'basketball', periodFormat: 'quarters' });
  await core.recordShot(gameId, { x: 50, y: 20, value: 2, made: true });
  await core.recordTile(gameId, 'assist');
  await core.recordFreeThrow(gameId, true);
  await core.undo(gameId); // retracts the Free Throw
  await core.undo(gameId); // retracts the assist
  await core.endGame(gameId, { teamScore: 2, opponentScore: 0 });
  const unfinished = await core.startGame({ athleteId, opponentName: 'Bulls', gameDate: '2026-10-30', sport: 'basketball', periodFormat: 'quarters' });

  expect(await core.gameCopyText(gameId)).toBe(
    ['Casey vs Hawks: 2–0 final', 'Casey: 2 PTS · FG 1/1 · FT 0/0 · 0 REB · 0 AST · Plus/Minus 0', '#basketball'].join('\n'),
  );
  expect(await core.gameCopyText(unfinished)).toBeUndefined();
});

test("a finished Game's share card names the Athlete, carries its photo, the Opponent, the Final Score and the line; undefined while the Game runs", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const photo = new Blob(['jpeg bytes'], { type: 'image/jpeg' });
  const athleteId = await core.addAthlete({ name: 'Casey', photo });
  const gameId = await core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-28', sport: 'basketball', periodFormat: 'quarters' });
  await core.toggleSub(gameId);
  await core.recordShot(gameId, { x: 50, y: 20, value: 2, made: true });
  await core.toggleSub(gameId);
  expect(await core.gameCard(gameId)).toBeUndefined();

  await core.endGame(gameId, { teamScore: 2, opponentScore: 0 });

  expect(await core.gameCard(gameId)).toMatchObject({
    athlete: 'Casey',
    opponent: 'Hawks',
    final: { team: 2, opponent: 0 },
    line: '2 PTS · FG 1/1 · FT 0/0 · 0 REB · 0 AST',
  });
  expect((await core.gameCard(gameId))?.photo?.size).toBe(photo.size);
});

test("a finished Game's share card marks the Athlete with the jersey number, or the initials when there is none", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const numbered = await core.addAthlete({ name: 'Casey Jones', jerseyNumber: '23' });
  const plain = await core.addAthlete({ name: 'Casey Jones' });
  for (const athleteId of [numbered, plain]) {
    const gameId = await core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-28', sport: 'basketball', periodFormat: 'quarters' });
    await core.endGame(gameId, { teamScore: 2, opponentScore: 0 });
    expect((await core.gameCard(gameId))?.mark).toBe(athleteId === numbered ? '23' : 'CJ');
  }
});

test("a finished Game's share card carries its Shots, with a retracted one left out", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-28', sport: 'basketball', periodFormat: 'quarters' });
  await core.toggleSub(gameId);
  await core.recordShot(gameId, { x: 50, y: 11, value: 2, made: true });
  await core.recordShot(gameId, { x: 30, y: 40, value: 2, made: false });
  await core.recordShot(gameId, { x: 70, y: 60, value: 2, made: true });
  await core.undo(gameId); // retracts the last Shot
  await core.toggleSub(gameId);
  await core.endGame(gameId, { teamScore: 2, opponentScore: 0 });

  expect((await core.gameCard(gameId))?.shots).toEqual([
    { x: 50, y: 11, made: true },
    { x: 30, y: 40, made: false },
  ]);
});

test("a finished Game's share card leaves the line off when every number in it is zero", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-28', sport: 'basketball', periodFormat: 'quarters' });
  await core.endGame(gameId, { teamScore: 0, opponentScore: 0 });

  expect((await core.gameCard(gameId))?.line).toBeUndefined();
});

test('a plate appearance records its Outcome and RBI as one Event, and Undo names it', async () => {
  const { core } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });

  const event = await core.recordPlateAppearance(gameId, { outcome: 'double', rbi: 2 });

  expect(event).toMatchObject({ type: 'plate_appearance', outcome: 'double', rbi: 2, game_id: gameId });
  expect((await core.liveGame(gameId))?.undoable).toEqual({ id: event.id, type: 'plate_appearance', outcome: 'double' });
});

test('each Outcome counts once toward At-Bats, AVG, OBP and SLG, by the plan formulas', async () => {
  // [Outcome, At-Bats, AVG, OBP, SLG] for one Plate Appearance, worked by hand from docs/plan.md:
  // AB = PA − BB − HBP − SF − SAC; AVG = H / AB; OBP = (H + BB + HBP) / (AB + BB + HBP + SF); SLG = total bases / AB.
  // undefined where the denominator is zero.
  const cases: [Outcome, number, number | undefined, number | undefined, number | undefined][] = [
    ['single', 1, 1, 1, 1],
    ['double', 1, 1, 1, 2],
    ['triple', 1, 1, 1, 3],
    ['home_run', 1, 1, 1, 4],
    ['walk', 0, undefined, 1, undefined],
    ['hit_by_pitch', 0, undefined, 1, undefined],
    ['reached_on_error', 1, 0, 0, 0],
    ['fielders_choice', 1, 0, 0, 0],
    ['strikeout', 1, 0, 0, 0],
    ['ground_out', 1, 0, 0, 0],
    ['fly_out', 1, 0, 0, 0],
    ['line_out', 1, 0, 0, 0],
    ['sac_fly', 0, undefined, 0, undefined],
    ['sac_bunt', 0, undefined, undefined, undefined],
  ];
  const { core } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });

  for (const [outcome, atBats, avg, obp, slg] of cases) {
    const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });
    await core.recordPlateAppearance(gameId, { outcome, rbi: 0 });

    expect((await core.liveGame(gameId))?.batting, outcome).toMatchObject({ atBats, avg, obp, slg });
  }
});

test('a Game sums its Plate Appearances into one batting line, and Undo takes the newest one back out', async () => {
  const { core } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });
  const outcomes: Outcome[] = [
    'single',
    'walk',
    'strikeout',
    'sac_fly',
    'double',
    'hit_by_pitch',
    'sac_bunt',
    'ground_out',
    'home_run',
    'reached_on_error',
  ];
  for (const outcome of outcomes) await core.recordPlateAppearance(gameId, { outcome, rbi: 0 });

  // 10 Plate Appearances: AB 6, H 3, total bases 7; OBP (3 + 1 + 1) / (6 + 1 + 1 + 1)
  const ten = (await core.liveGame(gameId))?.batting;
  expect(ten?.atBats).toBe(6);
  expect(ten?.avg).toBeCloseTo(3 / 6, 10);
  expect(ten?.obp).toBeCloseTo(5 / 9, 10);
  expect(ten?.slg).toBeCloseTo(7 / 6, 10);

  await core.undo(gameId); // retracts reached_on_error: 9 Plate Appearances, AB 5, H 3, total bases 7

  expect(await core.liveGame(gameId)).toMatchObject({ batting: { atBats: 5, avg: 0.6, obp: 0.625, slg: 1.4 } });
});

test("a softball Game's feed row carries its batting line: hits, At-Bats and RBI", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });
  await core.recordPlateAppearance(gameId, { outcome: 'single', rbi: 1 });
  await core.recordPlateAppearance(gameId, { outcome: 'strikeout', rbi: 0 });
  await core.recordPlateAppearance(gameId, { outcome: 'double', rbi: 2 });
  await core.recordPlateAppearance(gameId, { outcome: 'walk', rbi: 0 });
  await core.endGame(gameId, { teamScore: 4, opponentScore: 2 });

  // the walk is not an At-Bat; the three At-Bats hold two hits
  expect((await core.gameFeed(athleteId)).games[0].batting).toMatchObject({ hits: 2, atBats: 3, rbi: 3 });
});

test("a softball Game's copy text and share card carry its batting line and Final Score, not the basketball line", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });
  await core.recordPlateAppearance(gameId, { outcome: 'single', rbi: 1 });
  await core.recordPlateAppearance(gameId, { outcome: 'strikeout', rbi: 0 });
  await core.recordPlateAppearance(gameId, { outcome: 'double', rbi: 2 });
  await core.endGame(gameId, { teamScore: 4, opponentScore: 2 });

  expect(await core.gameCopyText(gameId)).toBe(
    ['Casey vs Hawks: 4–2 final', 'Casey: H/AB 2/3 · 3 RBI · 0 R · 0 SB', '#softball'].join('\n'),
  );
  expect(await core.gameCard(gameId)).toMatchObject({ final: { team: 4, opponent: 2 }, line: 'H/AB 2/3 · 3 RBI · 0 R · 0 SB' });
});

test("a softball season sums its Games' batting counts, and its rates come from the totals, not an average of Games", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const first = await core.startGame({ athleteId, ...GAME_SETUP, gameDate: '2026-10-27', sport: 'softball', periodFormat: 'innings' });
  await core.recordPlateAppearance(first, { outcome: 'single', rbi: 1 });
  await core.recordPlateAppearance(first, { outcome: 'walk', rbi: 0 });
  await core.endGame(first, { teamScore: 1, opponentScore: 0 });
  const second = await core.startGame({ athleteId, ...GAME_SETUP, gameDate: '2026-10-28', sport: 'softball', periodFormat: 'innings' });
  await core.recordPlateAppearance(second, { outcome: 'ground_out', rbi: 0 });
  await core.recordPlateAppearance(second, { outcome: 'home_run', rbi: 2 });
  await core.recordPlateAppearance(second, { outcome: 'hit_by_pitch', rbi: 0 });
  await core.recordPlateAppearance(second, { outcome: 'sac_fly', rbi: 0 });
  await core.endGame(second, { teamScore: 3, opponentScore: 0 });

  // AB 3 (the walk, the hit by pitch and the sac fly are not), H 2, RBI 3, total bases 5, BB 1, HBP 1, SF 1; AVG 2/3, SLG 5/3
  // OBP is summed: (2 + 1 + 1) / (3 + 1 + 1 + 1) = 4/6. A mean of the Games' OBPs (1 and 2/4) would be 0.75.
  expect((await core.gameFeed(athleteId)).seasons).toEqual([
    // the home run is a run: 1 R, and no stolen base
    { sport: 'softball', batting: { atBats: 3, hits: 2, rbi: 3, bases: 5, walks: 1, hitByPitch: 1, sacFlies: 1, avg: 2 / 3, obp: 4 / 6, slg: 5 / 3 }, baserunning: { runs: 1, stolenBases: 0 } },
  ]);
});

test('a softball Game with a double, a stolen third and a Scored move reads its runs and stolen bases in the copy text and share card', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });
  await core.recordPlateAppearance(gameId, { outcome: 'double', rbi: 0 });
  await core.recordBaserunning(gameId, { base: 'third', stolen: true });
  await core.recordBaserunning(gameId, { base: 'home', stolen: false });
  await core.endGame(gameId, { teamScore: 1, opponentScore: 0 });

  expect(await core.gameCopyText(gameId)).toContain('Casey: H/AB 1/1 · 0 RBI · 1 R · 1 SB');
  expect(await core.gameCard(gameId)).toMatchObject({ line: 'H/AB 1/1 · 0 RBI · 1 R · 1 SB' });
});

test('an Undo of the Scored move before End Game leaves the finished Game with no run', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });
  await core.recordPlateAppearance(gameId, { outcome: 'double', rbi: 0 });
  await core.recordBaserunning(gameId, { base: 'third', stolen: true });
  await core.recordBaserunning(gameId, { base: 'home', stolen: false });
  await core.undo(gameId); // retracts the Scored move
  await core.endGame(gameId, { teamScore: 0, opponentScore: 0 });

  expect(await core.gameCard(gameId)).toMatchObject({ line: 'H/AB 1/1 · 0 RBI · 0 R · 1 SB' });
});

test('a Backlogged softball Game reads its Totals runs and stolen bases in its summary line', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.backlogGame(backlogEntry(athleteId, { sport: 'softball', totals: { ...SOFTBALL_TOTALS, runs: 3, steals: 2 } }));

  // AB 5, H 3, RBI 4; the home run is one of the 3 runs, and the other 2 are moves home
  expect(gameLineText((await core.gameSummary(gameId))!)).toBe('H/AB 3/5 · 4 RBI · 3 R · 2 SB');
});

test("a softball season sums its Games' runs and stolen bases, and a baseball Game's stay out of it", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const first = await core.startGame({ athleteId, ...GAME_SETUP, gameDate: '2026-10-27', sport: 'softball', periodFormat: 'innings' });
  await core.recordPlateAppearance(first, { outcome: 'double', rbi: 0 });
  await core.recordBaserunning(first, { base: 'third', stolen: true }); // 1 SB
  await core.recordBaserunning(first, { base: 'home', stolen: false }); // 1 R
  await core.endGame(first, { teamScore: 1, opponentScore: 0 });
  const second = await core.startGame({ athleteId, ...GAME_SETUP, gameDate: '2026-10-28', sport: 'softball', periodFormat: 'innings' });
  await core.recordPlateAppearance(second, { outcome: 'single', rbi: 0 });
  await core.recordBaserunning(second, { base: 'second', stolen: true }); // 1 SB
  await core.recordBaserunning(second, { base: 'third', stolen: true }); // 1 SB
  await core.recordBaserunning(second, { base: 'home', stolen: false }); // 1 R
  await core.endGame(second, { teamScore: 1, opponentScore: 0 });
  const baseball = await core.startGame({ athleteId, ...GAME_SETUP, gameDate: '2026-10-29', sport: 'baseball', periodFormat: 'innings' });
  await core.recordPlateAppearance(baseball, { outcome: 'double', rbi: 0 });
  await core.recordBaserunning(baseball, { base: 'third', stolen: true });
  await core.recordBaserunning(baseball, { base: 'home', stolen: false });
  await core.endGame(baseball, { teamScore: 1, opponentScore: 0 });

  expect((await core.gameFeed(athleteId)).seasons).toEqual([
    expect.objectContaining({ sport: 'softball', baserunning: { runs: 2, stolenBases: 3 } }),
    expect.objectContaining({ sport: 'baseball', baserunning: { runs: 1, stolenBases: 1 } }),
  ]);
});

async function softballGame(core: ReturnType<typeof createAppCore>) {
  const athleteId = await core.addAthlete({ name: 'Casey' });
  return core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });
}

test('the count shows only once a Pitch is logged in the Plate Appearance, and each Pitch is one Pitch Event', async () => {
  const { core } = setup();
  const gameId = await softballGame(core);
  expect((await core.liveGame(gameId))?.count).toBeUndefined();

  const ball = await core.recordPitch(gameId, 'ball');

  expect(ball).toMatchObject({ type: 'pitch', pitch: 'ball', game_id: gameId });
  expect((await core.liveGame(gameId))?.count).toEqual({ balls: 1, strikes: 0 });
  await core.recordPitch(gameId, 'called_strike');
  expect((await core.liveGame(gameId))?.count).toEqual({ balls: 1, strikes: 1, strikeout: 'looking' });
});

test('a foul is a strike only while the count has fewer than two strikes', async () => {
  const { core } = setup();
  const gameId = await softballGame(core);

  for (const pitch of ['foul', 'foul', 'foul'] as const) await core.recordPitch(gameId, pitch);
  expect((await core.liveGame(gameId))?.count).toEqual({ balls: 0, strikes: 2 });

  await core.recordPitch(gameId, 'ball');
  await core.recordPitch(gameId, 'swinging_strike');
  expect((await core.liveGame(gameId))?.count).toEqual({ balls: 1, strikes: 3, strikeout: 'swinging' });
});

test('the count resets after each Outcome, and Undo brings back the Plate Appearance and its count', async () => {
  const { core } = setup();
  const gameId = await softballGame(core);
  await core.recordPitch(gameId, 'ball');
  await core.recordPitch(gameId, 'called_strike');
  await core.recordPlateAppearance(gameId, { outcome: 'ground_out', rbi: 0 });
  expect((await core.liveGame(gameId))?.count).toBeUndefined();

  await core.undo(gameId); // retracts the Plate Appearance
  expect((await core.liveGame(gameId))?.count).toEqual({ balls: 1, strikes: 1, strikeout: 'looking' });

  await core.undo(gameId); // retracts the called strike
  expect((await core.liveGame(gameId))?.count).toEqual({ balls: 1, strikes: 0 });
});

test('a strikeout is looking or swinging by the last strike Pitch, and plain when no strike Pitch came before it', async () => {
  // [Pitches before the strikeout, how it is marked]: fouls are not strike Pitches, so they never mark it
  const cases: [Pitch[], 'looking' | 'swinging' | undefined][] = [
    [['called_strike'], 'looking'],
    [['called_strike', 'swinging_strike'], 'swinging'],
    [['swinging_strike', 'called_strike'], 'looking'],
    [['swinging_strike', 'foul'], 'swinging'],
    [['ball', 'foul'], undefined],
    [[], undefined],
  ];
  const { core } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });

  for (const [pitches, marked] of cases) {
    const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });
    for (const pitch of pitches) await core.recordPitch(gameId, pitch);
    const strikeout = await core.recordPlateAppearance(gameId, { outcome: 'strikeout', rbi: 0 });

    expect((await core.liveGame(gameId))?.undoable, pitches.join(',')).toEqual({
      id: strikeout.id,
      type: 'plate_appearance',
      outcome: 'strikeout',
      strikeout: marked,
    });
  }
});

test('the count says how a strikeout would be marked, and only a strikeout is marked', async () => {
  const { core } = setup();
  const gameId = await softballGame(core);
  await core.recordPitch(gameId, 'called_strike');
  expect((await core.liveGame(gameId))?.count?.strikeout).toBe('looking');

  await core.recordPlateAppearance(gameId, { outcome: 'double', rbi: 0 });
  await core.recordPitch(gameId, 'swinging_strike');
  await core.recordPlateAppearance(gameId, { outcome: 'double', rbi: 0 });
  expect((await core.liveGame(gameId))?.undoable?.strikeout).toBeUndefined();
});

test('a Pitch refuses anything but a ball, a called or swinging strike, or a foul', async () => {
  const { core } = setup();
  const gameId = await softballGame(core);

  await expect(core.recordPitch(gameId, 'strike' as Pitch)).rejects.toThrow();
  expect((await core.liveGame(gameId))?.count).toBeUndefined();
});

test("a Pitch keeps its result when a second phone downloads it at sign-in", async () => {
  const { core, server } = setup();
  const gameId = await softballGame(core);
  const swing = await core.recordPitch(gameId, 'swinging_strike');
  await signInWithCode(core, 'casey@example.com');

  const second = phoneOn(server);
  await signInWithCode(second.core, 'casey@example.com');

  expect(await second.inspect.events.get(swing.id)).toEqual(swing);
});

test('Next period starts the count at zero, so a Pitch from the last period never marks a strikeout', async () => {
  const { core } = setup();
  const gameId = await softballGame(core);
  await core.recordPitch(gameId, 'swinging_strike');
  await core.recordPitch(gameId, 'ball');

  await core.nextPeriod(gameId);
  expect((await core.liveGame(gameId))?.count).toBeUndefined();

  const strikeout = await core.recordPlateAppearance(gameId, { outcome: 'strikeout', rbi: 0 });
  expect((await core.liveGame(gameId))?.undoable).toEqual({ id: strikeout.id, type: 'plate_appearance', outcome: 'strikeout' });
});

test("a Pitch's Undo names the Pitch it takes back", async () => {
  const { core } = setup();
  const gameId = await softballGame(core);
  const foul = await core.recordPitch(gameId, 'foul');

  expect((await core.liveGame(gameId))?.undoable).toEqual({ id: foul.id, type: 'pitch', pitch: 'foul' });
});

test('the Outcome puts the Athlete on the base it reached: single to 1st, double to 2nd, triple to 3rd, and the other reaches to 1st', async () => {
  const { core } = setup();
  const gameId = await softballGame(core);
  const cases: [Outcome, Base | undefined][] = [
    ['single', 'first'],
    ['double', 'second'],
    ['triple', 'third'],
    ['walk', 'first'],
    ['hit_by_pitch', 'first'],
    ['reached_on_error', 'first'],
    ['fielders_choice', 'first'],
    ['ground_out', undefined],
  ];
  for (const [outcome, base] of cases) {
    await core.recordPlateAppearance(gameId, { outcome, rbi: 0 });
    expect((await core.liveGame(gameId))?.onBase, outcome).toBe(base);
  }
});

test('a home run scores the Athlete: it counts a run and holds no base', async () => {
  const { core } = setup();
  const gameId = await softballGame(core);
  await core.recordPlateAppearance(gameId, { outcome: 'home_run', rbi: 1 });

  expect((await core.liveGame(gameId))?.onBase).toBeUndefined();
  expect((await core.liveGame(gameId))?.baserunning).toEqual({ runs: 1, stolenBases: 0 });
});

test('a baserunning move is one Event naming its base and steal, and Undo puts the Athlete back on the base they held', async () => {
  const { core } = setup();
  const gameId = await softballGame(core);
  await core.recordPlateAppearance(gameId, { outcome: 'single', rbi: 0 });

  const steal = await core.recordBaserunning(gameId, { base: 'second', stolen: true });

  expect(steal).toMatchObject({ type: 'baserunning', base: 'second', stolen: true, game_id: gameId });
  expect((await core.liveGame(gameId))?.onBase).toBe('second');
  expect((await core.liveGame(gameId))?.undoable).toEqual({ id: steal.id, type: 'baserunning', base: 'second', stolen: true });

  await core.undo(gameId);
  expect((await core.liveGame(gameId))?.onBase).toBe('first');
});

test('Scored counts a run and Stole counts a stolen base, and Undo takes each back out', async () => {
  const { core } = setup();
  const gameId = await softballGame(core);
  await core.recordPlateAppearance(gameId, { outcome: 'single', rbi: 0 });

  await core.recordBaserunning(gameId, { base: 'second', stolen: true });
  expect((await core.liveGame(gameId))?.baserunning).toEqual({ runs: 0, stolenBases: 1 });

  await core.recordBaserunning(gameId, { base: 'home', stolen: false });
  expect((await core.liveGame(gameId))?.onBase).toBeUndefined();
  expect((await core.liveGame(gameId))?.baserunning).toEqual({ runs: 1, stolenBases: 1 });

  await core.undo(gameId);
  expect((await core.liveGame(gameId))?.onBase).toBe('second');
  expect((await core.liveGame(gameId))?.baserunning).toEqual({ runs: 0, stolenBases: 1 });
});

test('Out takes the Athlete off the diamond, and a Stole marked on an Out is a caught stealing, not a stolen base', async () => {
  const { core } = setup();
  const gameId = await softballGame(core);
  await core.recordPlateAppearance(gameId, { outcome: 'single', rbi: 0 });

  const caught = await core.recordBaserunning(gameId, { base: 'out', stolen: true });

  expect(caught).toMatchObject({ base: 'out', stolen: true });
  expect((await core.liveGame(gameId))?.onBase).toBeUndefined();
  expect((await core.liveGame(gameId))?.baserunning).toEqual({ runs: 0, stolenBases: 0 });
});

test('Next period takes the Athlete off base, so a baserunning move after it is refused', async () => {
  const { core } = setup();
  const gameId = await softballGame(core);
  await core.recordPlateAppearance(gameId, { outcome: 'single', rbi: 0 });
  await core.nextPeriod(gameId);

  await expect(core.recordBaserunning(gameId, { base: 'second', stolen: false })).rejects.toThrow('Only an Athlete on base can move');
});

test('a baserunning move needs the Athlete on base, and never moves them back or to a base they hold', async () => {
  const { core } = setup();
  const gameId = await softballGame(core);
  await expect(core.recordBaserunning(gameId, { base: 'second', stolen: false })).rejects.toThrow();

  await core.recordPlateAppearance(gameId, { outcome: 'triple', rbi: 0 });
  await expect(core.recordBaserunning(gameId, { base: 'second', stolen: false })).rejects.toThrow();
  await expect(core.recordBaserunning(gameId, { base: 'third', stolen: false })).rejects.toThrow();
  await expect(core.recordBaserunning(gameId, { base: 'bogus' as never, stolen: false })).rejects.toThrow();

  expect((await core.liveGame(gameId))?.onBase).toBe('third');
});

test("a baserunning move's base and steal reach a second phone at sign-in", async () => {
  const { core, server } = setup();
  const gameId = await softballGame(core);
  await core.recordPlateAppearance(gameId, { outcome: 'single', rbi: 0 });
  const steal = await core.recordBaserunning(gameId, { base: 'second', stolen: true });
  await signInWithCode(core, 'casey@example.com');

  const second = phoneOn(server);
  await signInWithCode(second.core, 'casey@example.com');

  expect(await second.inspect.events.get(steal.id)).toEqual(steal);
});

test('deleting the account removes its rows from the server and clears the phone back to first run', async () => {
  const { core, inspect, server } = setup();
  await signInWithCode(core, 'casey@example.com');
  const athleteId = await core.addAthlete({ name: 'Casey', photo: new Blob(['jpeg bytes'], { type: 'image/jpeg' }) });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await core.recordTile(gameId, 'steal');
  await core.setButtonSize('bleacher');
  await core.flush();
  expect(server.rows.events.size).toBe(1);

  await core.deleteAccount();

  expect(server.rows.athletes.size).toBe(0);
  expect(server.rows.games.size).toBe(0);
  expect(server.rows.events.size).toBe(0);
  expect(await server.session()).toBeUndefined();
  expect(await core.home()).toEqual({});
  expect(await core.phoneAccount()).toEqual({ state: 'signed-out' });
  expect(await core.sync()).toEqual({ notSynced: 0, refused: false });
  expect(await inspect.athletes.count()).toBe(0);
  expect(await inspect.athletePhotos.count()).toBe(0);
  expect(await inspect.games.count()).toBe(0);
  expect(await inspect.events.count()).toBe(0);
  expect(await inspect.settings.count()).toBe(0);
  expect(await inspect.outbox.count()).toBe(0);
  expect(await core.buttonSize()).toBe('standard');
});

test('a server that refuses the deletion leaves the account signed in and the phone as it was', async () => {
  const { core, server, link } = setup();
  await signInWithCode(core, 'casey@example.com');
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await core.flush();
  link.up = false;

  await expect(core.deleteAccount()).rejects.toThrow();

  expect(server.rows.athletes.has(athleteId)).toBe(true);
  expect(await core.home()).toMatchObject({ athlete: { id: athleteId } });
  expect((await core.phoneAccount()).state).toBe('signed-in');
  expect(await core.sync()).toEqual({ notSynced: 0, refused: false });
});

test('a phone that is not signed in clears itself without calling the server', async () => {
  const { core, server } = setup();
  await core.addAthlete({ name: 'Casey' });
  const deleteOnServer = vi.spyOn(server, 'deleteAccount');

  await core.deleteAccount();

  expect(deleteOnServer).not.toHaveBeenCalled();
  expect(await core.home()).toEqual({});
});

test('signing out empties the phone, and signing in again with the same address brings the Account back with its rows and no photo', async () => {
  const { core, inspect, server } = setup();
  await signInWithCode(core, 'casey@example.com');
  const athleteId = await core.addAthlete({ name: 'Casey', photo: new Blob(['jpeg bytes'], { type: 'image/jpeg' }) });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await core.recordTile(gameId, 'steal');
  await core.flush();
  const owner = await server.session();

  await core.signOut();

  expect(await inspect.athletes.count()).toBe(0);
  expect(await inspect.athletePhotos.count()).toBe(0);
  expect(await inspect.games.count()).toBe(0);
  expect(await inspect.events.count()).toBe(0);
  expect(await inspect.settings.count()).toBe(0);
  expect(await inspect.outbox.count()).toBe(0);
  expect(await core.phoneAccount()).toEqual({ state: 'signed-out' });
  expect(await server.session()).toBeUndefined();

  await signInWithCode(core, 'casey@example.com');

  expect(await server.session()).toBe(owner);
  expect(server.rows.athletes.get(athleteId)).toMatchObject({ owner_id: owner });
  expect(server.rows.games.get(gameId)).toMatchObject({ owner_id: owner });
  expect(await inspect.athletes.get(athleteId)).toMatchObject({ owner_id: owner });
  expect(await inspect.games.get(gameId)).toBeDefined();
  expect(await inspect.athletePhotos.count()).toBe(0);
  expect(await core.phoneAccount()).toEqual({ state: 'signed-in', id: owner, email: 'casey@example.com' });
});

test('signing out with a row still queued and the link down is refused: the row stays queued and the Account stays remembered', async () => {
  const { core, inspect, link } = setup();
  await signInWithCode(core, 'casey@example.com');
  link.up = false;
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await core.flush();

  await expect(core.signOut()).rejects.toThrow('Could not sign out. Wait for everything to sync and check the connection, then try again.');

  expect((await core.phoneAccount()).state).toBe('signed-in');
  expect(await core.sync()).toEqual({ notSynced: 1, refused: false });
  expect(await inspect.athletes.get(athleteId)).toBeDefined();
  expect(await core.phoneAccount()).toEqual({ state: 'signed-in', id: expect.any(String), email: 'casey@example.com' });
});

test('signing out while the server refuses every upload is refused: the phone keeps its rows', async () => {
  const { core, inspect, server } = setup();
  await signInWithCode(core, 'casey@example.com');
  vi.spyOn(server, 'upload').mockRejectedValue(new Error('refused'));
  const athleteId = await core.addAthlete({ name: 'Casey' });

  await expect(core.signOut()).rejects.toThrow('Could not sign out. Wait for everything to sync and check the connection, then try again.');

  expect(await inspect.athletes.get(athleteId)).toBeDefined();
  expect((await core.phoneAccount()).state).toBe('signed-in');
  expect(await core.sync()).toEqual({ notSynced: 1, refused: false });
});

test('signing out with the link down and nothing queued is refused: the phone keeps its rows', async () => {
  const { core, inspect, server, link } = setup();
  await signInWithCode(core, 'casey@example.com');
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await core.flush();
  link.up = false;

  await expect(core.signOut()).rejects.toThrow('Could not sign out. Wait for everything to sync and check the connection, then try again.');

  expect(server.rows.athletes.has(athleteId)).toBe(true);
  expect(await inspect.athletes.get(athleteId)).toBeDefined();
  expect((await core.phoneAccount()).state).toBe('signed-in');
  expect(await core.sync()).toEqual({ notSynced: 0, refused: false });
});

test('the phone counts the photos it holds, which Sign out says it clears', async () => {
  const { core } = setup();
  await core.addAthlete({ name: 'Casey', photo: new Blob(['jpeg bytes'], { type: 'image/jpeg' }) });
  await core.addAthlete({ name: 'Sam' });

  expect(await core.photoCount()).toBe(1);
});

test('the deletion summary names what happens to each Athlete, and counts the photos the deletion clears', async () => {
  const { core, inspect, server } = setup();
  await signInWithCode(core, 'casey@example.com');
  const casey = await core.addAthlete({ name: 'Casey', photo: new Blob(['jpeg bytes'], { type: 'image/jpeg' }) });
  const gameId = await core.startGame({ athleteId: casey, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await core.recordTile(gameId, 'steal');
  await core.recordTile(gameId, 'block');
  // a later Athlete, so the list reads in the order the phone shows them (created_at)
  const later = createAppCore({ clock: () => new Date('2026-10-30T19:00:00Z'), store: inspect, server });
  await later.addAthlete({ name: 'Riley' });
  await later.flush();
  // an Athlete another account owns and shared with this phone: this phone's account is a Member, and leaves it
  await inspect.athletes.put({
    id: 'shared-here',
    owner_id: 'another-account',
    name: 'Jordan',
    jersey_number: null,
    created_at: '2026-10-30T10:00:00.000Z',
    updated_at: '2026-10-30T10:00:00.000Z',
  });

  expect(await core.deletionSummary()).toEqual({
    athletes: [
      { name: 'Jordan', fate: 'left' },
      { name: 'Casey', fate: 'deleted', games: 1 },
      { name: 'Riley', fate: 'deleted', games: 0 },
    ],
    photos: 1,
    unsynced: 0,
  });
});

test("an Owner's deletion passes a shared Athlete, with its Games and Events, to the Member who joined first; the others stay", async () => {
  const { core, server } = setup();
  await signInWithCode(core, 'casey@example.com');
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await core.recordTile(gameId, 'steal');
  await core.flush();
  const firstInvite = await core.createInvite(athleteId);
  const secondInvite = await core.createInvite(athleteId);
  const sam = otherAccount(server);
  await signInWithCode(sam.core, 'sam@example.com');
  await sam.core.acceptInvite(firstInvite);
  const jo = otherAccount(server);
  await signInWithCode(jo.core, 'jo@example.com');
  await jo.core.acceptInvite(secondInvite);
  const samId = (await sam.server.session())!;
  // the summary names the Member it passes to by the email that Member accepted with
  expect(await core.deletionSummary()).toEqual({
    athletes: [{ name: 'Casey', fate: 'passes', to: 'sam@example.com' }],
    photos: 0,
    unsynced: 0,
  });

  await core.deleteAccount();

  expect(server.rows.athletes.get(athleteId)?.owner_id).toBe(samId);
  expect(server.rows.games.get(gameId)?.owner_id).toBe(samId);
  expect([...server.rows.events.values()]).toEqual([expect.objectContaining({ owner_id: samId })]);
  // sam's phone takes the Athlete over at its next download, so it records and invites as the Owner
  await sam.core.refresh();
  expect(await sam.core.canInvite(athleteId)).toBe(true);
  // sam is the Owner now, so it is no Member of Casey; jo, who joined later, still is
  expect(await sam.server.members(athleteId)).toEqual([expect.objectContaining({ email: 'jo@example.com' })]);
});

test("a Member's deletion clears only the Recorder link on the Games it recorded, which stay with the Athlete", async () => {
  const { core, server } = setup();
  await signInWithCode(core, 'casey@example.com');
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const ownerId = (await server.session())!;
  await core.flush();
  const invite = await core.createInvite(athleteId);
  const sam = otherAccount(server);
  await signInWithCode(sam.core, 'sam@example.com');
  await sam.core.acceptInvite(invite);
  const gameId = await sam.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await sam.core.recordTile(gameId, 'steal');
  await sam.core.flush();
  expect(server.rows.games.get(gameId)).toMatchObject({ owner_id: ownerId, recorded_by: (await sam.server.session())! });

  expect(await sam.core.deletionSummary()).toEqual({ athletes: [{ name: 'Casey', fate: 'left' }], photos: 0, unsynced: 0 });
  await sam.core.deleteAccount();

  expect(server.rows.games.get(gameId)).toMatchObject({ owner_id: ownerId, athlete_id: athleteId, recorded_by: null });
  expect(server.rows.athletes.get(athleteId)?.owner_id).toBe(ownerId);
  expect(server.rows.events.size).toBe(1);
  expect(await core.members(athleteId)).toEqual([]);
});

test("a Member's phone takes the Athlete's new Owner at its next refresh, so an edit it has not sent reaches the server under that Owner", async () => {
  const { core, server, link } = setup();
  await signInWithCode(core, 'casey@example.com');
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await core.flush();
  const invite = await core.createInvite(athleteId);
  // sam's clock runs a day ahead of the server's, so its edit below is newer than the copy the deletion stamps
  const samServer = server.phone();
  const sam = createAppCore({ clock: () => new Date(Date.now() + 86_400_000), store: openStore(`test-${++stores}`), server: samServer });
  await signInWithCode(sam, 'sam@example.com');
  await sam.acceptInvite(invite);
  // sam's edit waits on its phone while the link is down; the deletion runs once it is back
  link.up = false;
  await sam.editAthlete({ id: athleteId, name: 'Casey S', jerseyNumber: '' });
  await sam.flush();
  link.up = true;
  await core.deleteAccount();

  await sam.refresh();

  expect(await sam.canInvite(athleteId)).toBe(true);
  expect(server.rows.athletes.get(athleteId)).toMatchObject({ owner_id: await samServer.session(), name: 'Casey S' });
  expect((await sam.phoneAccount()).state).toBe('signed-in');
  expect(await sam.sync()).toEqual({ notSynced: 0, refused: false });
});

test("a Member's deletion summary names the Athlete that passed to it, even before its phone has downloaded the move", async () => {
  const { core, server } = setup();
  await signInWithCode(core, 'casey@example.com');
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await core.flush();
  const invite = await core.createInvite(athleteId);
  const sam = otherAccount(server);
  await signInWithCode(sam.core, 'sam@example.com');
  await sam.core.acceptInvite(invite);

  await core.deleteAccount();

  // sam is the only Member, so Casey is its own now, with no Members: deleting the account deletes Casey with its Game
  expect(await sam.core.deletionSummary()).toEqual({ athletes: [{ name: 'Casey', fate: 'deleted', games: 1 }], photos: 0, unsynced: 0 });
});

test('a phone whose session cannot be confirmed because the server is unreachable refuses to name its deletion, since its remembered Account may still exist on the server', async () => {
  const { core, inspect, server, link } = setup();
  await signInWithCode(core, 'casey@example.com');
  await core.addAthlete({ name: 'Casey' });
  await core.flush();
  // the same store, seen by a phone with no session and no connection: the Account it signed in with is still remembered
  link.up = false;
  const lapsed = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: inspect, server: server.phone() });

  await expect(lapsed.deletionSummary()).rejects.toThrow();
});

test('the deletion summary counts the rows not yet uploaded, which the deletion discards', async () => {
  const { core, link } = setup();
  await signInWithCode(core, 'casey@example.com');
  link.up = false;
  await core.addAthlete({ name: 'Casey' });
  await core.flush();

  // the summary asks the server who the Athlete's Members are, so the connection is back for it; the row stays unuploaded
  link.up = true;
  expect(await core.deletionSummary()).toMatchObject({ athletes: [{ name: 'Casey', fate: 'deleted', games: 0 }], unsynced: 1 });
});

test("a deletion that follows a Member's leave waits for the download the leave is still running, so the download cannot refill the phone", async () => {
  const { core, server } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  let reached!: () => void;
  const inDownload = new Promise<void>((resolve) => (reached = resolve));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let holding = false;
  // the server refuses the Member's Events, so the one it records waits on the phone when the Member leaves
  const member = otherAccount(server, (phone) => ({
    ...phone,
    upload: async (table, row) => {
      if (table === 'events') throw new Error('refused');
      return phone.upload(table, row);
    },
    download: async (table) => {
      const rows = await phone.download(table);
      if (holding) {
        reached();
        await gate;
      }
      return rows;
    },
  }));
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  const gameId = await member.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'halves' });
  await member.core.recordTile(gameId, 'steal');
  // sets the download marker, so the leave's own flush does not download before the held one
  await member.core.flush();

  holding = true;
  const leaving = member.core.leave(athleteId).then(
    () => 'left',
    (error: Error) => error.message,
  );
  await inDownload;
  const deleting = member.core.deleteAccount();
  // long enough for an unqueued deletion to clear the phone, before the held download writes its rows back
  await new Promise((resolve) => setTimeout(resolve, 50));
  release();

  expect(await leaving).toBe('Not everything on this Athlete has synced yet');
  await deleting;
  expect(await member.inspect.athletes.count()).toBe(0);
  expect(await member.core.home()).toEqual({});
});

test('a download still in flight when the account is deleted cannot refill the phone', async () => {
  const { core, inspect, server } = setup();
  await signInWithCode(core, 'casey@example.com');
  await core.addAthlete({ name: 'Casey' });
  await core.flush();
  // the download reads the server's rows, then waits: the deletion must queue behind it
  let reached!: () => void;
  const inDownload = new Promise<void>((resolve) => (reached = resolve));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const slow: Server = {
    ...server,
    download: async (table) => {
      const rows = await server.download(table);
      reached();
      await gate;
      return rows;
    },
  };
  const slowCore = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: inspect, server: slow });

  const refreshing = slowCore.refresh();
  await inDownload;
  const deleting = slowCore.deleteAccount();
  // long enough for an unqueued deletion to clear the phone, before the download writes its rows back
  await new Promise((resolve) => setTimeout(resolve, 50));
  release();
  await Promise.all([refreshing, deleting]);

  expect(await inspect.athletes.count()).toBe(0);
  expect(await core.home()).toEqual({});
});

test('the Supabase server deletes the account through its function, then signs the phone out locally', async () => {
  const calls: unknown[][] = [];
  const client = {
    rpc: async (name: string) => {
      calls.push(['rpc', name]);
      return { error: null };
    },
    auth: {
      signOut: async (options: unknown) => {
        calls.push(['signOut', options]);
        return { error: null };
      },
    },
  };

  await createSupabaseServer(client as never).deleteAccount();

  expect(calls).toEqual([
    ['rpc', 'delete_my_account'],
    ['signOut', { scope: 'local' }],
  ]);
});

test('the Supabase server keeps the phone signed in when the database refuses the deletion', async () => {
  const calls: unknown[][] = [];
  const client = {
    rpc: async (name: string) => {
      calls.push(['rpc', name]);
      return { error: { message: 'permission denied for function delete_my_account' } };
    },
    auth: {
      signOut: async () => {
        calls.push(['signOut']);
        return { error: null };
      },
    },
  };

  await expect(createSupabaseServer(client as never).deleteAccount()).rejects.toMatchObject({
    message: 'permission denied for function delete_my_account',
  });
  expect(calls).toEqual([['rpc', 'delete_my_account']]);
});

test('the Supabase server signs out of this phone only, and rejects when the client refuses', async () => {
  const calls: unknown[][] = [];
  let error: { message: string } | null = null;
  const client = {
    auth: {
      signOut: async (options: unknown) => {
        calls.push(['signOut', options]);
        return { error };
      },
    },
  };
  const server = createSupabaseServer(client as never);

  await server.signOut();
  error = { message: 'network down' };
  await expect(server.signOut()).rejects.toMatchObject({ message: 'network down' });

  expect(calls).toEqual([
    ['signOut', { scope: 'local' }],
    ['signOut', { scope: 'local' }],
  ]);
});

// Practice Focus (GLOSSARY: Practice Focus, Zone): the rules over the last 5 finished basketball Games

type Core = ReturnType<typeof createAppCore>;
type Spot = { x: number; y: number };

const QUARTERS: GameFormat = { sport: 'basketball', periodFormat: 'quarters' };
const HALVES: GameFormat = { sport: 'basketball', periodFormat: 'halves' };
const EIGHTHS: GameFormat = { sport: 'basketball', periodFormat: 'eighths' };
// spots as 0–100 on each axis: the mid spots about 18 ft from the basket, the 3 spots about 35 ft, the rim spot 7 ft (left side)
const MID_LEFT: Spot = { x: 20, y: 35 };
const MID_RIGHT: Spot = { x: 80, y: 35 };
const THREE_LEFT: Spot = { x: 10, y: 80 };
const THREE_RIGHT: Spot = { x: 90, y: 80 };
const RIM_LEFT: Spot = { x: 36, y: 12.5 };

const FREE_THROWS = { title: 'Free Throws when tired', drill: 'End practice with 10 Free Throws right after a hard sprint. Count the makes.' };
const WEAK_MID = { title: 'Weak side', drill: '25 shots from the left mid-range spot, then 10 drives to that side finishing with that hand.' };
const WEAK_THREE = { title: 'Weak side', drill: '25 shots from the left 3-point spot, then 10 drives to that side finishing with that hand.' };

// a Game started at `at` on the test's store, so its moment orders it among the Athlete's Games
async function startedAt(t: ReturnType<typeof setup>, athleteId: string, at: string, format: GameFormat = QUARTERS, gameDate = at.slice(0, 10)) {
  const core = createAppCore({ clock: () => new Date(at), store: t.inspect, server: t.server });
  const gameId = await core.startGame({ athleteId, opponentName: 'Hawks', gameDate, ...format });
  return { core, gameId };
}

// one finished Game for the Athlete, played by `play`
async function finished(t: ReturnType<typeof setup>, athleteId: string, at: string, play: (core: Core, gameId: string) => Promise<void>, format?: GameFormat) {
  const { core, gameId } = await startedAt(t, athleteId, at, format);
  await play(core, gameId);
  await core.endGame(gameId, { teamScore: 0, opponentScore: 0 });
}

// the cards a single finished Game makes for its Athlete
async function cardsOf(play: (core: Core, gameId: string) => Promise<void>, format?: GameFormat) {
  const t = setup();
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await finished(t, athleteId, '2026-10-21T18:00:00Z', play, format);
  return t.core.practiceFocus(athleteId);
}

async function freeThrows(core: Core, gameId: string, made: number, missed: number) {
  for (let i = 0; i < made + missed; i++) await core.recordFreeThrow(gameId, i < made);
}

async function shoot(core: Core, gameId: string, spot: Spot, value: 2 | 3, made: number, missed: number) {
  for (let i = 0; i < made + missed; i++) await core.recordShot(gameId, { ...spot, value, made: i < made });
}

// Free Throws made of attempted in Period 1 (7 of 10 by default), then in Period `late`, reached by Next period (5 of 10 by default)
async function splitAt(core: Core, gameId: string, late: number, [earlyMade, earlyMissed] = [7, 3], [lateMade, lateMissed] = [5, 5]) {
  await freeThrows(core, gameId, earlyMade, earlyMissed);
  for (let period = 1; period < late; period++) await core.nextPeriod(gameId);
  await freeThrows(core, gameId, lateMade, lateMissed);
}

// 7 of 10 from the right spot and 5 of 10 from its left mirror, Shots of one value
async function weakLeft(core: Core, gameId: string, left: Spot, right: Spot, value: 2 | 3) {
  await shoot(core, gameId, right, value, 7, 3);
  await shoot(core, gameId, left, value, 5, 5);
}

test('Free Throws when tired: 7 of 10 early against 5 of 10 late gives the card', async () => {
  expect(await cardsOf((core, gameId) => splitAt(core, gameId, 3))).toEqual([FREE_THROWS]);
});

test('Free Throws when tired: 6 of 10 early against 5 of 10 late gives none, and 9 attempts on either side give none', async () => {
  // [early made, early missed], [late made, late missed]
  const cases: [[number, number], [number, number]][] = [
    [[6, 4], [5, 5]],
    [[7, 2], [5, 5]],
    [[7, 3], [4, 5]],
  ];
  for (const [early, late] of cases) {
    expect(await cardsOf((core, gameId) => splitAt(core, gameId, 3, early, late))).toEqual([]);
  }
});

test('Period 2 is late in halves and early in quarters, and overtime is late', async () => {
  expect(await cardsOf((core, gameId) => splitAt(core, gameId, 2), HALVES)).toEqual([FREE_THROWS]);
  expect(await cardsOf((core, gameId) => splitAt(core, gameId, 2), QUARTERS)).toEqual([]);
  expect(await cardsOf((core, gameId) => splitAt(core, gameId, 5), QUARTERS)).toEqual([FREE_THROWS]);
});

test('Period 4 is early and Period 5 is late in 8 Periods', async () => {
  // Period 4 counts early, so all 20 Free Throws are early and there is no card (were it late, 7 of 10 against 5 of 10 would make one)
  expect(await cardsOf((core, gameId) => splitAt(core, gameId, 4), EIGHTHS)).toEqual([]);
  expect(await cardsOf((core, gameId) => splitAt(core, gameId, 5), EIGHTHS)).toEqual([FREE_THROWS]);
});

test('Weak side: 7 of 10 on the right against 5 of 10 on the left names the left spot', async () => {
  expect(await cardsOf((core, gameId) => weakLeft(core, gameId, MID_LEFT, MID_RIGHT, 2))).toEqual([WEAK_MID]);
  expect(await cardsOf((core, gameId) => weakLeft(core, gameId, THREE_LEFT, THREE_RIGHT, 3))).toEqual([WEAK_THREE]);
});

test('Weak side: a zone with 9 attempts, on either side of the pair, gives no card', async () => {
  expect(await cardsOf(async (core, gameId) => {
    await shoot(core, gameId, MID_RIGHT, 2, 7, 3);
    await shoot(core, gameId, MID_LEFT, 2, 4, 5);
  })).toEqual([]);
  expect(await cardsOf(async (core, gameId) => {
    await shoot(core, gameId, MID_RIGHT, 2, 7, 2);
    await shoot(core, gameId, MID_LEFT, 2, 5, 5);
  })).toEqual([]);
});

test('Weak side: Shots at court_x 40 and 60 count for neither side, and a spot under 8 ft counts for neither', async () => {
  expect(await cardsOf(async (core, gameId) => {
    await weakLeft(core, gameId, MID_LEFT, MID_RIGHT, 2);
    await shoot(core, gameId, { x: 40, y: 35 }, 2, 10, 0);
    await shoot(core, gameId, { x: 60, y: 35 }, 2, 0, 10);
  })).toEqual([WEAK_MID]);
  expect(await cardsOf(async (core, gameId) => {
    await weakLeft(core, gameId, MID_LEFT, MID_RIGHT, 2);
    await shoot(core, gameId, RIM_LEFT, 2, 10, 0);
  })).toEqual([WEAK_MID]);
});

test('Practice Focus leaves out a retracted Event, an unfinished Game, a softball Game and the sixth-newest finished Game', async () => {
  const t = setup();
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  // the sixth-newest finished Game: 10 early Free Throws missed, which would sink the card if counted
  await finished(t, athleteId, '2026-10-20T18:00:00Z', (core, gameId) => freeThrows(core, gameId, 0, 10));
  // the newest five finished Games: the card's Free Throws, plus 5 late made Free Throws Undo retracts
  await finished(t, athleteId, '2026-10-21T18:00:00Z', async (core, gameId) => {
    await splitAt(core, gameId, 3);
    for (let i = 0; i < 5; i++) await core.recordFreeThrow(gameId, true);
    for (let i = 0; i < 5; i++) await core.undo(gameId);
  });
  for (const day of ['22', '23', '24', '25']) await finished(t, athleteId, `2026-10-${day}T18:00:00Z`, async () => {});
  // a softball Game with 10 early Free Throws missed, and a basketball Game still in progress with 10 more
  await finished(t, athleteId, '2026-10-26T18:00:00Z', (core, gameId) => freeThrows(core, gameId, 0, 10), { sport: 'softball', periodFormat: 'innings' });
  const { core, gameId } = await startedAt(t, athleteId, '2026-10-27T18:00:00Z');
  await freeThrows(core, gameId, 0, 10);

  expect(await t.core.practiceFocus(athleteId)).toEqual([FREE_THROWS]);
});

test('Practice Focus takes the last 5 Games by their dates, so a Game entered late with an earlier date is not the newest', async () => {
  const t = setup();
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  // the card's Game: 7 of 10 early, 5 of 10 late, on 10-21
  await finished(t, athleteId, '2026-10-21T18:00:00Z', (core, gameId) => splitAt(core, gameId, 3));
  for (const day of ['22', '23', '24', '25']) await finished(t, athleteId, `2026-10-${day}T18:00:00Z`, async () => {});
  // entered on 10-30 but dated 10-01: 10 early Free Throws missed, which would sink the card if it counted
  const { core, gameId } = await startedAt(t, athleteId, '2026-10-30T18:00:00Z', QUARTERS, '2026-10-01');
  await freeThrows(core, gameId, 0, 10);
  await core.endGame(gameId, { teamScore: 0, opponentScore: 0 });

  expect(await t.core.practiceFocus(athleteId)).toEqual([FREE_THROWS]);
});

test('Practice Focus orders Games on one date by when they started, newest first', async () => {
  const t = setup();
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  // six Games on 10-21, started in order: the first, the sixth-newest, has 10 early Free Throws missed
  await finished(t, athleteId, '2026-10-21T10:00:00Z', (core, gameId) => freeThrows(core, gameId, 0, 10));
  await finished(t, athleteId, '2026-10-21T11:00:00Z', (core, gameId) => splitAt(core, gameId, 3));
  for (const hour of ['12', '13', '14', '15']) await finished(t, athleteId, `2026-10-21T${hour}:00:00Z`, async () => {});

  expect(await t.core.practiceFocus(athleteId)).toEqual([FREE_THROWS]);
});

test('the cards come in order when every rule fires: Free Throws, then the mid pair, then the three pair', async () => {
  expect(
    await cardsOf(async (core, gameId) => {
      await splitAt(core, gameId, 3);
      await weakLeft(core, gameId, MID_LEFT, MID_RIGHT, 2);
      await weakLeft(core, gameId, THREE_LEFT, THREE_RIGHT, 3);
    }),
  ).toEqual([FREE_THROWS, WEAK_MID, WEAK_THREE]);
});

// Backlogged Games (ADR 0005): a Game entered after it was played, from its Totals, with no Events

// the Totals the form gives for a basketball Game, and for a softball Game
const BASKETBALL_TOTALS = {
  team: 48,
  opponent: 40,
  shots: { 2: { made: 4, attempted: 9 }, 3: { made: 2, attempted: 6 } },
  freeThrows: { made: 5, attempted: 7 },
  tiles: { reb_off: 3, reb_def: 6, assist: 4, steal: 2, block: 1, turnover: 3, foul: 4 },
};
const SOFTBALL_TOTALS = {
  team: 3,
  opponent: 1,
  outcomes: { single: 1, double: 1, triple: 0, home_run: 1, walk: 1, hit_by_pitch: 1, reached_on_error: 0, fielders_choice: 0, strikeout: 1, ground_out: 0, fly_out: 1, line_out: 0, sac_fly: 1, sac_bunt: 0 },
  rbi: 4,
  runs: 2,
  steals: 1,
};
const NO_OUTCOMES = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, 0])) as Record<Outcome, number>;
const WHOLE_NUMBERS = 'Counts and scores are whole numbers from 0 to 999.';

// a Backlogged Game for the Athlete: basketball, played on the 29th against the Hawks, unless the test changes it
const backlogEntry = (athleteId: string, change: Partial<BacklogEntry> = {}): BacklogEntry => ({
  athleteId,
  sport: 'basketball',
  opponentName: 'Hawks',
  gameDate: '2026-10-29',
  totals: BASKETBALL_TOTALS,
  ...change,
});

// a core on the test's store whose clock reads `at`, so the Games it makes order by that moment
const coreAt = (t: ReturnType<typeof setup>, at: string) => createAppCore({ clock: () => new Date(at), store: t.inspect, server: t.server });

test('a basketball Backlogged Game is one Game row with no Events, and its summary reads the Final Score, points and tiles', async () => {
  const { core, inspect } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });

  const gameId = await core.backlogGame(backlogEntry(athleteId));

  expect(await inspect.games.count()).toBe(1);
  expect(await inspect.events.count()).toBe(0);
  expect(await core.gameSummary(gameId)).toMatchObject({
    opponent: 'Hawks',
    gameDate: '2026-10-29',
    final: { team: 48, opponent: 40 },
    // 4 made 2s, 2 made 3s and 5 made Free Throws: 8 + 6 + 5 points
    line: { points: 19, fg: { made: 6, attempted: 15 }, ft: { made: 5, attempted: 7 }, rebounds: 9, assists: 4, plusMinus: 0 },
    tiles: { reb_off: 3, reb_def: 6, assist: 4, steal: 2, block: 1, turnover: 3, foul: 4 },
    backlogged: true,
  });
  // no Shifts and no time on court: Playing Share reads 0 with no division by zero
  expect(await core.liveGame(gameId)).toMatchObject({ final: { team: 48, opponent: 40 }, plusMinus: 0, playingShare: 0, shifts: [] });
});

test('a softball Backlogged Game reads the batting line, runs and steals of the same Outcomes recorded live', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const entered = await core.backlogGame(backlogEntry(athleteId, { sport: 'softball', totals: SOFTBALL_TOTALS }));

  // the same Outcomes, recorded live in an order a runner can make: a steal, a home run, a double, then a run home, and the rest
  const recorded = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });
  await core.recordPlateAppearance(recorded, { outcome: 'single', rbi: 1 });
  await core.recordBaserunning(recorded, { base: 'second', stolen: true });
  await core.recordPlateAppearance(recorded, { outcome: 'home_run', rbi: 2 });
  await core.recordPlateAppearance(recorded, { outcome: 'double', rbi: 0 });
  await core.recordBaserunning(recorded, { base: 'home', stolen: false });
  await core.recordPlateAppearance(recorded, { outcome: 'walk', rbi: 0 });
  await core.recordPlateAppearance(recorded, { outcome: 'hit_by_pitch', rbi: 0 });
  await core.recordPlateAppearance(recorded, { outcome: 'strikeout', rbi: 0 });
  await core.recordPlateAppearance(recorded, { outcome: 'sac_fly', rbi: 1 });
  await core.recordPlateAppearance(recorded, { outcome: 'fly_out', rbi: 0 });

  // AB 5 (the walk, the hit by pitch and the sac fly are not), H 3, RBI 4, total bases 7; OBP (3 + 1 + 1) / (5 + 1 + 1 + 1)
  const live = await core.liveGame(recorded);
  expect(live?.batting).toMatchObject({ atBats: 5, hits: 3, rbi: 4, avg: 3 / 5, obp: 5 / 8, slg: 7 / 5 });
  expect(live?.baserunning).toEqual({ runs: 2, stolenBases: 1 });
  expect((await core.liveGame(entered))?.batting).toEqual(live?.batting);
  expect((await core.liveGame(entered))?.baserunning).toEqual(live?.baserunning);
});

test('a Backlogged Game leaves home().liveGameId as it was: none with no open Game, and the open Game with one', async () => {
  const t = setup();
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await coreAt(t, '2026-10-30T10:00:00Z').backlogGame(backlogEntry(athleteId, { gameDate: '2026-10-28' }));
  expect((await t.core.home()).liveGameId).toBeUndefined();

  // an open Game started before a second Backlogged Game: the newer Backlogged Game must not read as the one in progress
  const open = await coreAt(t, '2026-10-30T11:00:00Z').startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await coreAt(t, '2026-10-30T12:00:00Z').backlogGame(backlogEntry(athleteId, { gameDate: '2026-10-27' }));
  expect((await t.core.home()).liveGameId).toBe(open);
});

test('a Backlogged Game does not use one of the last 5 Games Practice Focus reads, even as the newest', async () => {
  const t = setup();
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  // the card's Game is the oldest of the five: 7 of 10 on the right against 5 of 10 on the left
  await finished(t, athleteId, '2026-10-21T18:00:00Z', (core, gameId) => weakLeft(core, gameId, MID_LEFT, MID_RIGHT, 2));
  for (const day of ['22', '23', '24', '25']) await finished(t, athleteId, `2026-10-${day}T18:00:00Z`, async () => {});
  // newer than all five: were it one of the five, the card's Game would fall out
  await t.core.backlogGame(backlogEntry(athleteId, { gameDate: '2026-10-26' }));

  expect(await t.core.practiceFocus(athleteId)).toEqual([WEAK_MID]);
});

test('the Games feed files a Backlogged Game under its played date and marks it, and its Totals count in the season line', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  const live = await t.core.startGame({ athleteId, ...GAME_SETUP, gameDate: '2026-10-30', sport: 'basketball', periodFormat: 'quarters' });
  await t.core.recordShot(live, { x: 50, y: 20, value: 2, made: true });
  await t.core.endGame(live, { teamScore: 2, opponentScore: 0 });
  // entered after the live Game but played before it, so the feed orders it by date
  const backlog = await t.core.backlogGame(backlogEntry(athleteId, { gameDate: '2026-10-27' }));

  const feed = await t.core.gameFeed(athleteId);
  expect(feed.games.map((g) => [g.id, g.gameDate, g.group, g.backlogged])).toEqual([
    [live, '2026-10-30', 'today', false],
    [backlog, '2026-10-27', 'this-week', true],
  ]);
  // the live Game's 1 made 2, and the Backlogged Game's 19 points on 6 of 15 from the field
  expect(feed.seasons).toEqual([
    { sport: 'basketball', line: { points: 21, fg: { made: 7, attempted: 16 }, ft: { made: 5, attempted: 7 }, rebounds: 9, assists: 4, plusMinus: 0 } },
  ]);
});

test("a Game dated after today is refused by Game setup, with no row written, and a Game dated today is not", async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  const start = (gameDate: string) =>
    t.core.startGame({ athleteId, opponentName: 'Hawks', gameDate, sport: 'basketball', periodFormat: 'quarters' });
  await expect(start('2026-10-31')).rejects.toThrow("A Game can't be dated after today.");
  expect(await t.inspect.games.count()).toBe(0);
  await expect(start('2026-10-30')).resolves.toEqual(expect.any(String));
  expect(await t.inspect.games.count()).toBe(1);
});

test('a Backlogged Game is refused, with no row written, for each entry the form must not save', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  expect(backlogProblem(backlogEntry(athleteId), '2026-10-30')).toBeUndefined();

  const { shots, tiles } = BASKETBALL_TOTALS;
  const refusals: [BacklogEntry, string][] = [
    [backlogEntry(athleteId, { gameDate: '2026-10-31' }), "A Game can't be dated after today."],
    [backlogEntry(athleteId, { gameDate: '10/29/2026' }), 'A Game needs a date, as YYYY-MM-DD.'],
    [backlogEntry(athleteId, { opponentName: '  ' }), 'A Game needs an Opponent.'],
    [backlogEntry(athleteId, { opponentName: 'Ha\x00wks' }), 'A Game needs an Opponent.'],
    [backlogEntry(athleteId, { opponentName: '\x00' }), 'A Game needs an Opponent.'],
    [backlogEntry(athleteId, { totals: { ...BASKETBALL_TOTALS, team: undefined as never } }), WHOLE_NUMBERS],
    [backlogEntry(athleteId, { totals: { ...BASKETBALL_TOTALS, tiles: { ...tiles, steal: -1 } } }), WHOLE_NUMBERS],
    [backlogEntry(athleteId, { totals: { ...BASKETBALL_TOTALS, freeThrows: { made: 2.5, attempted: 7 } } }), WHOLE_NUMBERS],
    [backlogEntry(athleteId, { totals: { ...BASKETBALL_TOTALS, tiles: { ...tiles, foul: 1000 } } }), WHOLE_NUMBERS],
    [backlogEntry(athleteId, { totals: { ...BASKETBALL_TOTALS, shots: { 2: { made: 10, attempted: 9 }, 3: shots[3] } } }), "Made can't be more than attempted."],
    [backlogEntry(athleteId, { sport: 'softball', totals: { ...SOFTBALL_TOTALS, runs: 0 } }), "Runs can't be fewer than home runs."],
    [backlogEntry(athleteId, { sport: 'softball', totals: { ...SOFTBALL_TOTALS, outcomes: NO_OUTCOMES, rbi: 1, runs: 0 } }), 'RBI needs at least one Plate Appearance.'],
    [backlogEntry(athleteId, { sport: 'softball', totals: BASKETBALL_TOTALS }), "Totals don't match this sport."],
  ];
  for (const [entry, message] of refusals) {
    expect(backlogProblem(entry, '2026-10-30')).toBe(message);
    await expect(t.core.backlogGame(entry)).rejects.toThrow(message);
  }

  expect(await t.inspect.games.count()).toBe(0);
  expect(await t.inspect.events.count()).toBe(0);
  // no row written: only the Athlete waits to upload
  expect(await t.inspect.outbox.count()).toBe(1);
});

test("editBacklog changes the Opponent, date and Totals of the Recorder's Backlogged Game, moves updated_at and uploads it", async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await signInWithCode(t.core, 'casey@example.com');
  const gameId = await t.core.backlogGame(backlogEntry(athleteId));

  const later = new Date(2026, 9, 31, 9);
  const editor = createAppCore({ clock: () => later, store: t.inspect, server: t.server });
  await editor.editBacklog(gameId, { opponentName: 'Rams', gameDate: '2026-10-28', totals: { ...BASKETBALL_TOTALS, team: 50 } });
  await t.core.flush();

  expect(await t.inspect.games.get(gameId)).toMatchObject({
    sport: 'basketball',
    opponent_name: 'Rams',
    game_date: '2026-10-28',
    totals: { team: 50, opponent: 40 },
    created_at: new Date(2026, 9, 30, 12).toISOString(),
    updated_at: later.toISOString(),
  });
  // the upload carries the edit, so the server holds the Game as the Recorder left it
  expect(t.server.rows.games.get(gameId)).toMatchObject({ opponent_name: 'Rams', updated_at: later.toISOString(), totals: { team: 50 } });
});

test('editBacklog refuses an Opponent holding U+0000, with the Game row as it was, and takes the same Opponent without it', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await signInWithCode(t.core, 'casey@example.com');
  const gameId = await t.core.backlogGame(backlogEntry(athleteId));
  await t.core.flush();
  const game = await t.inspect.games.get(gameId);
  const games = await t.inspect.games.count();
  const outbox = await t.inspect.outbox.count();
  const editor = createAppCore({ clock: () => new Date(2026, 9, 31, 9), store: t.inspect, server: t.server });
  const edit = (opponentName: string) => ({ opponentName, gameDate: '2026-10-28', totals: BASKETBALL_TOTALS });

  await expect(editor.editBacklog(gameId, edit('Ha\x00wks'))).rejects.toThrow('A Game needs an Opponent.');
  await expect(editor.editBacklog(gameId, edit('\x00'))).rejects.toThrow('A Game needs an Opponent.');
  expect(await t.inspect.games.get(gameId)).toEqual(game);
  expect(await t.inspect.games.count()).toBe(games);
  expect(await t.inspect.outbox.count()).toBe(outbox);

  await editor.editBacklog(gameId, edit('Hawks'));
  expect(await t.inspect.games.get(gameId)).toMatchObject({ opponent_name: 'Hawks', game_date: '2026-10-28' });
});

test('editBacklog refuses a live Game and an account that is not the Recorder, and backlogEntry prefills for the Recorder only', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await signInWithCode(t.core, 'casey@example.com');
  const gameId = await t.core.backlogGame(backlogEntry(athleteId));
  const live = await t.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  const edit = { opponentName: 'Rams', gameDate: '2026-10-28', totals: BASKETBALL_TOTALS };
  await t.core.flush();

  await expect(t.core.editBacklog(live, edit)).rejects.toThrow();
  expect(await t.core.backlogEntry(live)).toBeUndefined();
  expect(await t.core.backlogEntry(gameId)).toEqual(backlogEntry(athleteId));

  // a Member of the Athlete sees the Backlogged Game, but did not record it
  const token = await t.core.createInvite(athleteId);
  // another account's phone on the same server: the stand-in's phone() makes a session of its own
  const member = phoneOn(t.server.phone());
  await signInWithCode(member.core, 'member@example.com');
  await member.core.acceptInvite(token);
  expect(await member.core.backlogEntry(gameId)).toBeUndefined();
  await expect(member.core.editBacklog(gameId, edit)).rejects.toThrow();
  expect(t.server.rows.games.get(gameId)).toMatchObject({ opponent_name: 'Hawks' });
});

test('removeGame hides a removed Game on every phone and keeps its row, so the feed, the season line, the summary and setup skip it', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await signInWithCode(t.core, 'casey@example.com');
  const kept = await t.core.backlogGame(backlogEntry(athleteId, { opponentName: 'Rams', gameDate: '2026-10-28' }));
  // created an hour later, so setup prefills from it until it is removed
  const removed = await coreAt(t, new Date(2026, 9, 30, 13).toISOString()).backlogGame(backlogEntry(athleteId, { gameDate: '2026-10-29' }));
  await t.core.flush();
  const second = phoneOn(t.server);
  await signInWithCode(second.core, 'casey@example.com');
  // before the removal, phone B lists both Games and sums their Totals
  expect(await second.core.gameFeed(athleteId)).toMatchObject({ seasons: [{ sport: 'basketball', line: { points: 38 } }], games: [{ gameDate: '2026-10-29' }, { gameDate: '2026-10-28' }] });
  expect((await second.core.gameSetup(athleteId)).opponentName).toBe('Hawks');

  await coreAt(t, new Date(2026, 9, 31, 9).toISOString()).removeGame(removed);
  await t.core.flush();
  await second.core.refresh();

  expect(await second.core.gameFeed(athleteId)).toMatchObject({ seasons: [{ sport: 'basketball', line: { points: 19 } }], games: [{ gameDate: '2026-10-28' }] });
  expect(await second.core.gameSummary(removed)).toBeUndefined();
  expect(await second.core.gameSummary(kept)).toMatchObject({ opponent: 'Rams' });
  expect((await second.core.gameSetup(athleteId)).opponentName).toBe('Rams');
  // the row stays on the server, marked removed
  expect(t.server.rows.games.get(removed)).toMatchObject({ removed: true });
});

test('removeGame throws, with no row changed and nothing queued, for a Game in progress and for an account that is not the Recorder', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await signInWithCode(t.core, 'casey@example.com');
  const gameId = await t.core.backlogGame(backlogEntry(athleteId));
  const live = await t.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await t.core.flush();
  const before = await t.inspect.games.toArray();

  await expect(t.core.removeGame(live)).rejects.toThrow('Only a finished Game can be removed');
  expect(await t.inspect.outbox.count()).toBe(0);

  // a Member of the Athlete sees the Backlogged Game, but did not record it
  const token = await t.core.createInvite(athleteId);
  const member = phoneOn(t.server.phone());
  await signInWithCode(member.core, 'member@example.com');
  await member.core.acceptInvite(token);
  await expect(member.core.removeGame(gameId)).rejects.toThrow('Only the Recorder can remove this Game');
  expect(await member.inspect.outbox.count()).toBe(0);

  expect(await t.inspect.games.toArray()).toEqual(before);
});

// a signed-in Casey's finished basketball Game: a made 2 and a missed 3 in Period 1, on court for both, a score Event between, Period 2 begins, End Game at 10–8
async function correctableGame() {
  const t = setup(new Date(2026, 9, 30, 12));
  await signInWithCode(t.core, 'casey@example.com');
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  const gameId = await t.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  const subIn = await t.core.toggleSub(gameId);
  const made = await t.core.recordShot(gameId, { x: 50, y: 20, value: 2, made: true });
  await t.core.adjustScore(gameId, 'opponent', 1);
  const miss = await t.core.recordShot(gameId, { x: 50, y: 90, value: 3, made: false });
  await t.core.nextPeriod(gameId);
  await t.core.toggleSub(gameId);
  await t.core.endGame(gameId, { teamScore: 10, opponentScore: 8 });
  await t.core.flush();
  return { ...t, athleteId, gameId, subIn, made, miss };
}

// a Correction run a day on, so an Opponent or date change moves updated_at
const LATER = new Date(2026, 9, 31, 9);
const KEPT: CorrectionChange = { opponentName: 'Hawks', gameDate: '2026-10-30', final: { team: 10, opponent: 8 }, removed: [], added: [] };

test('correction lists only the counted Events of a finished recorded Game, with its details', async () => {
  const t = await correctableGame();
  const softball = await t.core.startGame({ athleteId: t.athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });
  await t.core.recordPitch(softball, 'called_strike');
  const strikeout = await t.core.recordPlateAppearance(softball, { outcome: 'strikeout', rbi: 0 });
  await t.core.endGame(softball, { teamScore: 1, opponentScore: 0 });

  expect(await t.core.correction(t.gameId)).toEqual({
    sport: 'basketball',
    opponentName: 'Hawks',
    gameDate: '2026-10-30',
    final: { team: 10, opponent: 8 },
    threePointers: true,
    periodFormat: 'quarters',
    today: '2026-10-30',
    lastPeriod: 2,
    events: [
      { id: t.made.id, period: 1, type: 'shot', x: 50, y: 20, value: 2, made: true },
      { id: t.miss.id, period: 1, type: 'shot', x: 50, y: 90, value: 3, made: false },
    ],
  });
  expect(await t.core.correction(softball)).toEqual({
    sport: 'softball',
    opponentName: 'Hawks',
    gameDate: '2026-10-30',
    final: { team: 1, opponent: 0 },
    threePointers: true,
    periodFormat: 'innings',
    today: '2026-10-30',
    lastPeriod: 1,
    events: [{ id: strikeout.id, period: 1, type: 'plate_appearance', outcome: 'strikeout', rbi: 0 }],
  });
});

test("correction is undefined for a Game in progress, a Backlogged Game, a removed Game, and the same Game on a Member's Phone or the Recorder's second Phone", async () => {
  const t = await correctableGame();
  const live = await t.core.startGame({ athleteId: t.athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  const backlogged = await t.core.backlogGame(backlogEntry(t.athleteId));
  expect(await t.core.correction(live)).toBeUndefined();
  expect(await t.core.correction(backlogged)).toBeUndefined();

  const member = otherAccount(t.server);
  const token = await t.core.createInvite(t.athleteId);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  expect(await member.core.correction(t.gameId)).toBeUndefined();

  const second = phoneOn(t.server);
  await signInWithCode(second.core, 'casey@example.com');
  await second.core.refresh();
  expect(await second.core.correction(t.gameId)).toBeUndefined();
  expect(await t.core.correction(t.gameId)).toBeDefined();

  await coreAt(t, LATER.toISOString()).removeGame(t.gameId);
  expect(await t.core.correction(t.gameId)).toBeUndefined();
});

test('correctGame swaps a missed 3 for a made 3 in Period 2: points go up by 3, and the Retraction, the Shot and a new End Game are queued in that order', async () => {
  const t = await correctableGame();
  t.link.up = false;
  expect((await t.core.liveGame(t.gameId))?.points).toBe(2);

  await coreAt(t, LATER.toISOString()).correctGame(t.gameId, {
    ...KEPT,
    removed: [t.miss.id],
    added: [{ period: 2, type: 'shot', x: 50, y: 90, value: 3, made: true }],
  });

  expect((await t.core.liveGame(t.gameId))?.points).toBe(5);
  const written = (await t.inspect.events.where('game_id').equals(t.gameId).sortBy('seq')).slice(-3);
  expect(written).toEqual([
    expect.objectContaining({ type: 'retraction', retracts_id: t.miss.id, period: 1 }),
    expect.objectContaining({ type: 'shot', period: 2, court_x: 50, court_y: 90, shot_value: 3, made: true }),
    expect.objectContaining({ type: 'game_end', team_score: 10, opponent_score: 8, period: 2 }),
  ]);
  expect(await t.inspect.outbox.toArray()).toEqual(written.map(({ id }) => expect.objectContaining({ table: 'events', id })));
});

test('a Final Score change alone writes one game_end, and no row update', async () => {
  const t = await correctableGame();
  t.link.up = false;
  const game = await t.inspect.games.get(t.gameId);
  const events = await t.inspect.events.count();
  const outbox = await t.inspect.outbox.count();

  await coreAt(t, LATER.toISOString()).correctGame(t.gameId, { ...KEPT, final: { team: 12, opponent: 8 } });

  expect(await t.inspect.events.count()).toBe(events + 1);
  expect(await t.inspect.outbox.count()).toBe(outbox + 1);
  expect((await t.inspect.events.where('game_id').equals(t.gameId).sortBy('seq')).at(-1)).toMatchObject({ type: 'game_end', team_score: 12, opponent_score: 8, period: 2 });
  expect(await t.inspect.games.get(t.gameId)).toEqual(game);
  expect((await t.core.gameSummary(t.gameId))?.final).toEqual({ team: 12, opponent: 8 });
});

test('an Opponent change alone updates the Game row with a new updated_at, and writes no Event', async () => {
  const t = await correctableGame();
  t.link.up = false;
  const events = await t.inspect.events.count();

  await coreAt(t, LATER.toISOString()).correctGame(t.gameId, { ...KEPT, opponentName: ' Rams ' });

  expect(await t.inspect.games.get(t.gameId)).toMatchObject({ opponent_name: 'Rams', updated_at: LATER.toISOString() });
  expect(await t.inspect.events.count()).toBe(events);
  expect(await t.inspect.outbox.toArray()).toEqual([expect.objectContaining({ table: 'games', id: t.gameId })]);
});

test('a Correction that changes nothing writes no Event and no Outbox row', async () => {
  const t = await correctableGame();
  t.link.up = false;
  const game = await t.inspect.games.get(t.gameId);
  const events = await t.inspect.events.count();
  const outbox = await t.inspect.outbox.count();

  await coreAt(t, LATER.toISOString()).correctGame(t.gameId, KEPT);

  expect(await t.inspect.events.count()).toBe(events);
  expect(await t.inspect.outbox.count()).toBe(outbox);
  expect(await t.inspect.games.get(t.gameId)).toEqual(game);
});

test('correctGame refuses each change it should, and writes no Event and no Outbox row', async () => {
  const t = await correctableGame();
  const live = await t.core.startGame({ athleteId: t.athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  const backlogged = await t.core.backlogGame(backlogEntry(t.athleteId));
  const threesOff = await t.core.startGame({ athleteId: t.athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters', threePointers: false });
  await t.core.endGame(threesOff, { teamScore: 2, opponentScore: 0 });
  const member = otherAccount(t.server);
  const token = await t.core.createInvite(t.athleteId);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  const second = phoneOn(t.server);
  await signInWithCode(second.core, 'casey@example.com');
  await second.core.refresh();
  await t.core.flush();
  t.link.up = false;

  const refused = async (core: ReturnType<typeof createAppCore>, inspect: Store, gameId: string, change: CorrectionChange, message: string) => {
    const events = await inspect.events.count();
    const outbox = await inspect.outbox.count();
    await expect(core.correctGame(gameId, change)).rejects.toThrow(message);
    expect(await inspect.events.count()).toBe(events);
    expect(await inspect.outbox.count()).toBe(outbox);
  };
  const onMiss = (added: CorrectionChange['added']): CorrectionChange => ({ ...KEPT, added });
  const outsideCourt = 'A Shot needs a spot on the court and a value of 2 or 3';
  const period = 'A Period must be from 1 to the last Period';
  const counted = 'A Correction can only remove a live counted Event of this Game';

  await refused(t.core, t.inspect, t.gameId, { ...KEPT, removed: ['no-such-event'] }, counted);
  await refused(t.core, t.inspect, t.gameId, { ...KEPT, removed: [t.miss.id, t.miss.id] }, 'A Correction removes each Event once');
  await refused(t.core, t.inspect, t.gameId, { ...KEPT, removed: [t.subIn.id] }, counted);
  await refused(t.core, t.inspect, t.gameId, onMiss([{ period: 0, type: 'free_throw', made: true }]), period);
  await refused(t.core, t.inspect, t.gameId, onMiss([{ period: 3, type: 'free_throw', made: true }]), period);
  await refused(t.core, t.inspect, t.gameId, onMiss([{ period: 1, type: 'shot', x: 101, y: 90, value: 2, made: true }]), outsideCourt);
  await refused(t.core, t.inspect, t.gameId, onMiss([{ period: 1, type: 'sub_in' } as never]), 'A Correction can only add a counted Event');
  await refused(t.core, t.inspect, threesOff, onMiss([{ period: 1, type: 'shot', x: 50, y: 90, value: 3, made: true }]), 'This Game has Three-Pointers off');
  await refused(t.core, t.inspect, t.gameId, { ...KEPT, final: { team: 1000, opponent: 8 } }, 'A Final Score is whole numbers from 0 to 999');
  await refused(t.core, t.inspect, t.gameId, { ...KEPT, final: { team: 2.5, opponent: 8 } }, 'A Final Score is whole numbers from 0 to 999');
  await refused(t.core, t.inspect, t.gameId, { ...KEPT, gameDate: '2026-10-31' }, "A Game can't be dated after today.");
  await refused(t.core, t.inspect, t.gameId, { ...KEPT, opponentName: '  ' }, 'A Game needs an Opponent and a date');
  await refused(t.core, t.inspect, t.gameId, { ...KEPT, gameDate: '2026-02-30' }, 'A Game needs an Opponent and a date');
  await refused(t.core, t.inspect, t.gameId, { ...KEPT, gameDate: 'not-a-date' }, 'A Game needs an Opponent and a date');
  await refused(t.core, t.inspect, t.gameId, { ...KEPT, opponentName: 'Ha\x00wks' }, 'A Game needs an Opponent and a date');
  await refused(t.core, t.inspect, t.gameId, { ...KEPT, opponentName: '\x00' }, 'A Game needs an Opponent and a date');
  expect((await t.inspect.games.get(t.gameId))?.opponent_name).toBe('Hawks');
  await refused(t.core, t.inspect, live, KEPT, 'Only a finished recorded Game can be corrected');
  await refused(t.core, t.inspect, backlogged, KEPT, 'Only a finished recorded Game can be corrected');
  await refused(member.core, member.inspect, t.gameId, KEPT, 'Only the Recorder can correct this Game');
  await refused(second.core, second.inspect, t.gameId, KEPT, 'This Game is recorded on another Phone');

  // the same change with the Opponent without U+0000 is accepted
  await coreAt(t, LATER.toISOString()).correctGame(t.gameId, { ...KEPT, final: { team: 12, opponent: 8 } });
});

test('a Correction reaches the server once the phone syncs: its Events are on the server stand-in', async () => {
  const t = await correctableGame();
  await coreAt(t, LATER.toISOString()).correctGame(t.gameId, {
    ...KEPT,
    removed: [t.miss.id],
    added: [{ period: 2, type: 'shot', x: 50, y: 90, value: 3, made: true }],
  });
  await t.core.flush();

  const written = (await t.inspect.events.where('game_id').equals(t.gameId).sortBy('seq')).slice(-3);
  expect(written).toHaveLength(3);
  for (const event of written) expect(t.server.rows.events.get(event.id)).toMatchObject(event);
  expect(await t.inspect.outbox.count()).toBe(0);
});

test('home keeps a Game closed while a Retraction is its last Event, since a live End Game holds (ADR 0012)', async () => {
  const t = await correctableGame();
  // a Member's Phone can hold a Retraction after End Game before the Correction's own End Game lands
  await t.inspect.events.add({ ...NO_FIELDS, id: 'late-retraction', game_id: t.gameId, seq: 99, client_ts: LATER.toISOString(), period: 2, type: 'retraction', retracts_id: t.miss.id });

  expect((await t.core.home()).liveGameId).toBeUndefined();
});

test("Undo cannot reopen a corrected Game: with a Correction's End Game beside the original, Undo is refused and writes nothing", async () => {
  const t = await correctableGame();
  await coreAt(t, LATER.toISOString()).correctGame(t.gameId, { ...KEPT, removed: [t.miss.id] });
  await t.core.flush();
  t.link.up = false;
  const events = await t.inspect.events.count();
  const outbox = await t.inspect.outbox.count();

  await expect(t.core.undo(t.gameId)).rejects.toThrow('This Game has ended');
  expect(await t.inspect.events.count()).toBe(events);
  expect(await t.inspect.outbox.count()).toBe(outbox);
});

test("correctGame refuses an added Event the Game's sport does not count, and writes nothing", async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  const softball = await t.core.startGame({ athleteId, ...GAME_SETUP, sport: 'softball', periodFormat: 'innings' });
  await t.core.endGame(softball, { teamScore: 1, opponentScore: 0 });
  const basketball = await t.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await t.core.endGame(basketball, { teamScore: 1, opponentScore: 0 });
  await t.core.flush();
  t.link.up = false;
  const events = await t.inspect.events.count();
  const outbox = await t.inspect.outbox.count();
  const change = (added: CorrectionChange['added']): CorrectionChange => ({ opponentName: 'Hawks', gameDate: '2026-10-30', final: { team: 1, opponent: 0 }, removed: [], added });

  await expect(t.core.correctGame(softball, change([{ period: 1, type: 'shot', x: 50, y: 90, value: 2, made: true }]))).rejects.toThrow('This Event is not one of this sport');
  await expect(t.core.correctGame(basketball, change([{ period: 1, type: 'plate_appearance', outcome: 'single', rbi: 0 }]))).rejects.toThrow('This Event is not one of this sport');
  expect(await t.inspect.events.count()).toBe(events);
  expect(await t.inspect.outbox.count()).toBe(outbox);

  // a softball Game takes a Plate Appearance, which is its own kind of Event
  await expect(t.core.correctGame(softball, change([{ period: 1, type: 'plate_appearance', outcome: 'single', rbi: 0 }]))).resolves.toBeUndefined();
});

test("practiceFocus counts a finished basketball Game whose log ends with a Retraction after its End Game, as a Member's Phone holds it mid-download", async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  const gameId = await t.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await splitAt(t.core, gameId, 3);
  const steal = await t.core.recordTile(gameId, 'steal');
  await t.core.endGame(gameId, { teamScore: 0, opponentScore: 0 });
  await t.core.flush();
  // a Correction removes the steal and ends the Game again; that End Game is cut off here, leaving the Retraction last
  t.link.up = false;
  await t.core.correctGame(gameId, { opponentName: 'Hawks', gameDate: '2026-10-30', final: { team: 0, opponent: 0 }, removed: [steal.id], added: [] });
  const closing = (await t.inspect.events.where('game_id').equals(gameId).sortBy('seq')).at(-1)!;
  expect(closing.type).toBe('game_end');
  await t.inspect.events.delete(closing.id);
  expect((await t.inspect.events.where('game_id').equals(gameId).sortBy('seq')).at(-1)).toMatchObject({ type: 'retraction', retracts_id: steal.id });

  expect((await t.core.practiceFocus(athleteId)).map((card) => card.title)).toEqual(['Free Throws when tired']);
});

test("deletionSummary's games count leaves out a removed Game", async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await signInWithCode(t.core, 'casey@example.com');
  await t.core.backlogGame(backlogEntry(athleteId, { gameDate: '2026-10-28' }));
  const removed = await t.core.backlogGame(backlogEntry(athleteId));
  await t.core.flush();
  expect(await t.core.deletionSummary()).toEqual({ athletes: [{ name: 'Casey', fate: 'deleted', games: 2 }], photos: 0, unsynced: 0 });

  await coreAt(t, new Date(2026, 9, 31, 9).toISOString()).removeGame(removed);
  await t.core.flush();
  expect(await t.core.deletionSummary()).toEqual({ athletes: [{ name: 'Casey', fate: 'deleted', games: 1 }], photos: 0, unsynced: 0 });
});

// a made Shot of the given value: the points a Game's season line and Game row read
const madeShot = (value: 2 | 3) => ({ x: 40.5, y: 30, value, made: true });

test('a removed Game with Events leaves the other phone at its next download, and its row and Events stay on the server', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await signInWithCode(t.core, 'casey@example.com');
  const rams = coreAt(t, new Date(2026, 9, 28, 12).toISOString());
  const older = await rams.startGame({ athleteId, opponentName: 'Rams', gameDate: '2026-10-28', sport: 'basketball', periodFormat: 'quarters' });
  await rams.recordShot(older, madeShot(2));
  await rams.endGame(older, { teamScore: 2, opponentScore: 0 });
  const hawks = coreAt(t, new Date(2026, 9, 29, 12).toISOString());
  const newer = await hawks.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-29', sport: 'basketball', periodFormat: 'quarters' });
  await hawks.recordShot(newer, madeShot(3));
  await hawks.endGame(newer, { teamScore: 3, opponentScore: 0 });
  await t.core.flush();
  const second = phoneOn(t.server);
  await signInWithCode(second.core, 'casey@example.com');
  expect(await second.core.gameFeed(athleteId)).toMatchObject({ seasons: [{ sport: 'basketball', line: { points: 5 } }], games: [{ opponent: 'Hawks' }, { opponent: 'Rams' }] });

  await coreAt(t, new Date(2026, 9, 31, 9).toISOString()).removeGame(newer);
  await t.core.flush();
  await second.core.refresh();

  expect(await second.core.gameFeed(athleteId)).toMatchObject({ seasons: [{ sport: 'basketball', line: { points: 2 } }], games: [{ opponent: 'Rams' }] });
  expect(await second.core.gameSummary(newer)).toBeUndefined();
  expect((await second.core.gameSetup(athleteId)).opponentName).toBe('Rams');
  // practiceFocus reads the phone's Games as if the removed one were never downloaded
  const focus = await second.core.practiceFocus(athleteId);
  await second.inspect.events.where('game_id').equals(newer).delete();
  await second.inspect.games.delete(newer);
  expect(await second.core.practiceFocus(athleteId)).toEqual(focus);
  expect(t.server.rows.games.get(newer)).toMatchObject({ removed: true });
  expect([...t.server.rows.events.values()].filter((e) => e.game_id === newer)).toHaveLength(2);
});

test('a Game finished and removed while the server is unreachable uploads with removed set and every Event, once the link is back', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await signInWithCode(t.core, 'casey@example.com');
  t.link.up = false;
  const gameId = await t.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await t.core.recordShot(gameId, madeShot(2));
  await t.core.endGame(gameId, { teamScore: 2, opponentScore: 0 });
  await t.core.removeGame(gameId);
  await t.core.flush();
  expect(t.server.rows.games.has(gameId)).toBe(false);

  t.link.up = true;
  await t.core.flush();
  expect((await t.core.phoneAccount()).state).toBe('signed-in');
  expect(await t.core.sync()).toEqual({ notSynced: 0, refused: false });
  expect(t.server.rows.games.get(gameId)).toMatchObject({ removed: true });
  expect([...t.server.rows.events.values()].filter((e) => e.game_id === gameId)).toHaveLength(2);
});

test("a second phone that downloads a removed Game's row before its Events does not open it as the Game in progress", async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await signInWithCode(t.core, 'casey@example.com');
  const gameId = await t.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await t.core.recordShot(gameId, madeShot(2));
  await t.core.endGame(gameId, { teamScore: 2, opponentScore: 0 });
  await t.core.removeGame(gameId);
  await t.core.flush();
  // the server holds the row but none of its Events, as a download between the two uploads would see it
  for (const [id, event] of [...t.server.rows.events]) if (event.game_id === gameId) t.server.rows.events.delete(id);

  const second = phoneOn(t.server);
  await signInWithCode(second.core, 'casey@example.com');
  expect(await second.inspect.games.get(gameId)).toMatchObject({ removed: true });
  expect((await second.core.home()).liveGameId).toBeUndefined();
});

test('removeGame refuses a finished Game whose Recorder account was deleted, with no row changed', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await signInWithCode(t.core, 'casey@example.com');
  const gameId = await t.core.backlogGame(backlogEntry(athleteId));
  await t.core.flush();
  // the server nulls recorded_by when the Recorder deletes its account, and this phone's copy takes the null at its next download
  await t.inspect.games.update(gameId, { recorded_by: null });

  await expect(t.core.removeGame(gameId)).rejects.toThrow('Only the Recorder can remove this Game');
  expect(await t.inspect.games.get(gameId)).toMatchObject({ recorded_by: null });
  expect((await t.inspect.games.get(gameId))?.removed).toBeFalsy();
  expect(await t.inspect.outbox.count()).toBe(0);
});

test("canRemoveGame is true for the Recorder's finished Games, and false for a Game in progress, a Member, a Game with no Recorder and a removed Game", async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await signInWithCode(t.core, 'casey@example.com');
  const backlogged = await t.core.backlogGame(backlogEntry(athleteId));
  const finished = await t.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await t.core.recordShot(finished, madeShot(2));
  await t.core.endGame(finished, { teamScore: 2, opponentScore: 0 });
  const live = await t.core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await t.core.flush();
  expect(await t.core.canRemoveGame(backlogged)).toBe(true);
  expect(await t.core.canRemoveGame(finished)).toBe(true);
  expect(await t.core.canRemoveGame(live)).toBe(false);

  const token = await t.core.createInvite(athleteId);
  const member = phoneOn(t.server.phone());
  await signInWithCode(member.core, 'member@example.com');
  await member.core.acceptInvite(token);
  expect(await member.core.canRemoveGame(backlogged)).toBe(false);
  expect(await member.core.canRemoveGame(finished)).toBe(false);

  await t.inspect.games.update(backlogged, { recorded_by: null });
  expect(await t.core.canRemoveGame(backlogged)).toBe(false);

  await t.core.removeGame(finished);
  expect(await t.core.canRemoveGame(finished)).toBe(false);
});

test('a Backlogged Game and its Totals survive an upload, then a download onto an empty phone, where the Game is finished', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  const gameId = await t.core.backlogGame(backlogEntry(athleteId));
  await signInWithCode(t.core, 'casey@example.com');

  const second = phoneOn(t.server);
  await signInWithCode(second.core, 'casey@example.com');

  expect(await second.inspect.games.get(gameId)).toMatchObject({ totals: BASKETBALL_TOTALS });
  expect(await second.inspect.events.count()).toBe(0);
  expect(await second.core.gameSummary(gameId)).toMatchObject({ final: { team: 48, opponent: 40 }, line: { points: 19 }, backlogged: true });
  expect((await second.core.home()).liveGameId).toBeUndefined();
});

test('a Game with no Totals uploads with no totals key, as it did before Backlogged Games', async () => {
  const { core, server } = setup();
  const gameId = await basketballGame(core);
  await signInWithCode(core, 'casey@example.com');
  await core.flush();

  expect('totals' in server.rows.games.get(gameId)!).toBe(false);
});

// every number a read model holds, at any depth: a NaN anywhere is not finite
const numbersOf = (value: unknown): number[] =>
  typeof value === 'number' ? [value] : typeof value === 'object' && value !== null ? Object.values(value).flatMap(numbersOf) : [];

// Totals a row from another phone may carry, each with the sport of the Game it sits on and the final it reads as
const MALFORMED: [sport: 'basketball' | 'softball', totals: unknown, final: { team: number; opponent: number }][] = [
  ['basketball', { team: 1, opponent: 1 }, { team: 1, opponent: 1 }],
  ['basketball', { team: 1, opponent: 1, shots: null }, { team: 1, opponent: 1 }],
  ['basketball', { team: 1, opponent: 1, shots: {} }, { team: 1, opponent: 1 }],
  ['softball', { team: 'a', opponent: null, outcomes: null }, { team: 0, opponent: 0 }],
];

test('a Backlogged Game with malformed Totals still reads, downloaded or stored directly: the feed resolves, lists the healthy Game, and holds no NaN', async () => {
  for (const [sport, totals, final] of MALFORMED) {
    for (const arrival of ['downloaded', 'stored'] as const) {
      const t = setup(new Date(2026, 9, 30, 12));
      const athleteId = await t.core.addAthlete({ name: 'Casey' });
      const healthy = await t.core.backlogGame(backlogEntry(athleteId, { gameDate: '2026-10-28' }));
      const bad = await t.core.backlogGame(backlogEntry(athleteId, { sport, totals: sport === 'basketball' ? BASKETBALL_TOTALS : SOFTBALL_TOTALS, gameDate: '2026-10-27' }));

      let reader = t.core;
      if (arrival === 'stored') {
        await t.inspect.games.update(bad, { totals: totals as never });
      } else {
        // another phone uploads the Game with malformed Totals; this phone signs in and downloads it
        await signInWithCode(t.core, 'casey@example.com');
        Object.assign(t.server.rows.games.get(bad)!, { totals });
        reader = phoneOn(t.server).core;
        await signInWithCode(reader, 'casey@example.com');
      }

      const feed = await reader.gameFeed(athleteId);
      expect(feed.games.map((g) => g.id)).toEqual([healthy, bad]);
      expect(feed.games.find((g) => g.id === healthy)).toMatchObject({ final: { team: 48, opponent: 40 }, line: { points: 19 } });
      expect(feed.games.find((g) => g.id === bad)).toMatchObject({ final });
      expect(numbersOf([feed, await reader.liveGame(bad), await reader.gameSummary(bad)]).every(Number.isFinite)).toBe(true);
    }
  }
});

test('a Backlogged Game takes no Events: a tile, End Game and Undo each refuse it, and write no Event or outbox row', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  const gameId = await t.core.backlogGame(backlogEntry(athleteId));
  const queued = await t.inspect.outbox.count();

  await expect(t.core.recordTile(gameId, 'steal')).rejects.toThrow('A Backlogged Game has no Events');
  await expect(t.core.endGame(gameId, { teamScore: 1, opponentScore: 0 })).rejects.toThrow('A Backlogged Game has no Events');
  await expect(t.core.undo(gameId)).rejects.toThrow('A Backlogged Game has no Events');

  expect(await t.inspect.events.count()).toBe(0);
  expect(await t.inspect.outbox.count()).toBe(queued);
});

test('a closed Game refuses before a command decides: a baserunning move on a Backlogged or ended Game and a score below zero on an ended Game reject and write nothing', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  const backlogged = await t.core.backlogGame(backlogEntry(athleteId));
  const gameId = await basketballGame(t.core);
  await t.core.endGame(gameId, { teamScore: 0, opponentScore: 0 });
  const before = [await t.inspect.events.count(), await t.inspect.outbox.count()];

  await expect(t.core.recordBaserunning(backlogged, { base: 'out', stolen: false })).rejects.toThrow('A Backlogged Game has no Events');
  await expect(t.core.recordBaserunning(gameId, { base: 'out', stolen: false })).rejects.toThrow('This Game has ended');
  await expect(t.core.adjustScore(gameId, 'team', -1)).rejects.toThrow('This Game has ended');

  expect([await t.inspect.events.count(), await t.inspect.outbox.count()]).toEqual(before);
});

test('a Backlogged Game is dated on a real day from 1900 on: 2026-02-31, 0000-00-00 and 1899-12-31 are refused, and 2024-02-29 is accepted', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });

  // Postgres refuses these dates, and a refused row stalls the outbox
  for (const gameDate of ['2026-02-31', '0000-00-00', '1899-12-31']) {
    expect(backlogProblem(backlogEntry(athleteId, { gameDate }), '2026-10-30')).toBe('A Game needs a date, as YYYY-MM-DD.');
    await expect(t.core.backlogGame(backlogEntry(athleteId, { gameDate }))).rejects.toThrow('A Game needs a date, as YYYY-MM-DD.');
  }
  expect(await t.inspect.games.count()).toBe(0);

  const leapDay = await t.core.backlogGame(backlogEntry(athleteId, { gameDate: '2024-02-29' }));
  expect(await t.inspect.games.get(leapDay)).toMatchObject({ game_date: '2024-02-29' });
});

async function finishedGameFor(core: ReturnType<typeof createAppCore>, name: string) {
  const athleteId = await core.addAthlete({ name });
  const gameId = await core.startGame({ athleteId, ...GAME_SETUP, sport: 'basketball', periodFormat: 'quarters' });
  await core.endGame(gameId, { teamScore: 3, opponentScore: 1 });
  return { athleteId, gameId };
}

test("a Game's read models carry its own Athlete's name, whichever Athlete is selected", async () => {
  const { core } = setup();
  const casey = await finishedGameFor(core, 'Casey Smith');
  const sam = await finishedGameFor(core, 'Sam Lee');

  // adding Sam selected Sam, so Casey's Game is not the selected Athlete's
  expect(await core.liveGame(casey.gameId)).toMatchObject({ athleteName: 'Casey Smith' });
  expect(await core.gameSummary(casey.gameId)).toMatchObject({ athleteName: 'Casey Smith' });
  expect(await core.liveGame(sam.gameId)).toMatchObject({ athleteName: 'Sam Lee' });
  expect(await core.gameSummary(sam.gameId)).toMatchObject({ athleteName: 'Sam Lee' });
});

test("a rename changes the name a finished Game's read models carry, and with the Athlete's row gone they read 'Athlete'", async () => {
  const { core, inspect } = setup();
  const { athleteId, gameId } = await finishedGameFor(core, 'Casey Smith');

  await core.editAthlete({ id: athleteId, name: 'Casey Jones', jerseyNumber: '' });
  expect(await core.liveGame(gameId)).toMatchObject({ athleteName: 'Casey Jones' });
  expect(await core.gameSummary(gameId)).toMatchObject({ athleteName: 'Casey Jones' });

  await inspect.athletes.delete(athleteId);
  expect(await core.liveGame(gameId)).toMatchObject({ athleteName: 'Athlete' });
  expect(await core.gameSummary(gameId)).toMatchObject({ athleteName: 'Athlete' });
});

// Live read models: a screen subscribes through useLive, and a liveQuery stops observing at an await that is not Dexie's, so a read model reads only through Dexie

const FINAL = { teamScore: 5, opponentScore: 3 };

test("a liveQuery past an await that is not Dexie's stops observing, with no error", async () => {
  const { core, server } = setup();
  const seen: number[] = [];
  const errors: unknown[] = [];
  const subscription = liveQuery(async () => {
    await server.session();
    return core.photoCount();
  }).subscribe({ next: (count) => seen.push(count), error: (error) => errors.push(error) });
  await vi.waitFor(() => expect(seen).toEqual([0]));

  await core.addAthlete({ name: 'Casey', photo: new Blob(['jpeg bytes'], { type: 'image/jpeg' }) });
  await new Promise((resolve) => setTimeout(resolve, 200));

  expect(await core.photoCount()).toBe(1);
  expect(seen).toEqual([0]);
  expect(errors).toEqual([]);
  subscription.unsubscribe();
});

// subscribes as useLive does, makes the write, and waits for the subscription to deliver the value that shows it landed
async function followsWrite<T>(read: () => Promise<T>, write: () => Promise<unknown>, landed: (value: T) => boolean) {
  const seen: T[] = [];
  const subscription = liveQuery(read).subscribe((value) => seen.push(value));
  await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
  expect(landed(seen.at(-1) as T)).toBe(false);

  await write();
  await vi.waitFor(() => expect(landed(seen.at(-1) as T)).toBe(true));
  subscription.unsubscribe();
}

// each read model a screen subscribes to, keyed by its name on App Core
const LIVE_READ_MODELS: Record<keyof LiveReads, () => Promise<void>> = {
  removedAthletes: async () => {
    const { core, athleteId, member, memberId } = await sharedWithAMember();
    await followsWrite(
      () => member.core.removedAthletes(),
      async () => {
        await core.removeMember(athleteId, memberId);
        await member.core.refresh();
      },
      (lines) => lines.length === 1,
    );
  },
  goneMembers: async () => {
    const { core, athleteId, member } = await sharedWithAMember();
    await core.refresh();
    await followsWrite(
      () => core.goneMembers(),
      async () => {
        await member.core.leave(athleteId);
        await core.refresh();
      },
      (lines) => lines.length === 1,
    );
  },
  home: async () => {
    const { core } = setup();
    const casey = await core.addAthlete({ name: 'Casey' });
    await core.addAthlete({ name: 'Sam' });
    await followsWrite(() => core.home(), () => core.switchAthlete(casey), (home) => home.athlete?.id === casey);
  },
  phoneAccount: async () => {
    const { core } = setup();
    await followsWrite(() => core.phoneAccount(), () => signInWithCode(core, 'casey@example.com'), (phone) => phone.state !== 'signed-out');
  },
  fieldMode: async () => {
    const { core } = setup();
    await followsWrite(() => core.fieldMode(), () => core.setFieldMode(true), (on) => on);
  },
  buttonSize: async () => {
    const { core } = setup();
    await followsWrite(() => core.buttonSize(), () => core.setButtonSize('bleacher'), (size) => size === 'bleacher');
  },
  sync: async () => {
    const { core } = setup();
    await followsWrite(() => core.sync(), () => core.addAthlete({ name: 'Casey' }), (sync) => sync.notSynced === 1);
  },
  canInvite: async () => {
    const { core } = setup();
    const athleteId = await core.addAthlete({ name: 'Casey' });
    await followsWrite(() => core.canInvite(athleteId), () => signInWithCode(core, 'casey@example.com'), (can) => can);
  },
  isOwner: async () => {
    const { core, server } = setup();
    const athleteId = await core.addAthlete({ name: 'Casey' });
    await signInWithCode(core, 'casey@example.com');
    const token = await core.createInvite(athleteId);
    const member = otherAccount(server);
    await signInWithCode(member.core, 'sam@example.com');
    await followsWrite(() => member.core.isOwner(athleteId), () => member.core.acceptInvite(token), (owner) => !owner);
  },
  gameSetup: async () => {
    const { core } = setup();
    const athleteId = await core.addAthlete({ name: 'Casey' });
    await followsWrite(() => core.gameSetup(athleteId), () => core.startGame({ athleteId, ...GAME_SETUP, ...QUARTERS }), (next) => next.opponentName === 'Hawks');
  },
  seasonSetup: async () => {
    const { core } = setup();
    const athleteId = await core.addAthlete({ name: 'Casey' });
    await followsWrite(() => core.seasonSetup(athleteId), () => core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-01', jerseyNumber: '7' }), (next) => next.numbers.basketball === '7');
  },
  seasons: async () => {
    const { core } = setup();
    const athleteId = await core.addAthlete({ name: 'Casey' });
    await followsWrite(() => core.seasons(athleteId), () => core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-01', jerseyNumber: '7' }), (next) => next.some((entry) => entry.number === '7'));
  },
  // its reads run in parallel, so each of its Games is ended in turn
  gameFeed: async () => {
    const { core } = setup();
    const athleteId = await core.addAthlete({ name: 'Casey' });
    const start = () => core.startGame({ athleteId, ...GAME_SETUP, ...QUARTERS });
    const gameIds = [await start(), await start(), await start()];
    for (const [ended, gameId] of gameIds.entries()) {
      await followsWrite(() => core.gameFeed(athleteId), () => core.endGame(gameId, FINAL), (feed) => feed.games.length === ended + 1);
    }
  },
  practiceFocus: async () => {
    const { core } = setup();
    const athleteId = await core.addAthlete({ name: 'Casey' });
    const gameId = await core.startGame({ athleteId, ...GAME_SETUP, ...QUARTERS });
    await splitAt(core, gameId, 3, [10, 0], [0, 10]);
    await followsWrite(() => core.practiceFocus(athleteId), () => core.endGame(gameId, FINAL), (cards) => cards.length > 0);
  },
  gameSummary: async () => {
    const { core } = setup();
    const gameId = await basketballGame(core);
    await followsWrite(() => core.gameSummary(gameId), () => core.endGame(gameId, FINAL), (summary) => summary !== undefined);
  },
  backlogEntry: async () => {
    const { core } = setup();
    const athleteId = await core.addAthlete({ name: 'Casey' });
    const gameId = await core.backlogGame(backlogEntry(athleteId));
    await followsWrite(
      () => core.backlogEntry(gameId),
      () => core.editBacklog(gameId, { opponentName: 'Owls', gameDate: '2026-10-29', totals: BASKETBALL_TOTALS }),
      (entry) => entry?.opponentName === 'Owls',
    );
  },
  canRemoveGame: async () => {
    const { core } = setup();
    const gameId = await basketballGame(core);
    await followsWrite(() => core.canRemoveGame(gameId), () => core.endGame(gameId, FINAL), (can) => can);
  },
  correction: async () => {
    const { core } = setup();
    const gameId = await basketballGame(core);
    await followsWrite(() => core.correction(gameId), () => core.endGame(gameId, FINAL), (correction) => correction !== undefined);
  },
  photoCount: async () => {
    const { core } = setup();
    await followsWrite(() => core.photoCount(), () => core.addAthlete({ name: 'Casey', photo: new Blob(['jpeg bytes'], { type: 'image/jpeg' }) }), (count) => count === 1);
  },
  gameCopyText: async () => {
    const { core } = setup();
    const gameId = await basketballGame(core);
    await followsWrite(() => core.gameCopyText(gameId), () => core.endGame(gameId, FINAL), (text) => text !== undefined);
  },
  gameCard: async () => {
    const { core } = setup();
    const gameId = await basketballGame(core);
    await followsWrite(() => core.gameCard(gameId), () => core.endGame(gameId, FINAL), (card) => card !== undefined);
  },
  liveGame: async () => {
    const { core } = setup();
    const gameId = await basketballGame(core);
    await followsWrite(() => core.liveGame(gameId), () => core.recordTile(gameId, 'steal'), (game) => game?.tiles.steal === 1);
  },
};

test.each(Object.keys(LIVE_READ_MODELS) as (keyof LiveReads)[])('a live %s follows the write behind it', (name) => LIVE_READ_MODELS[name]());

// a live read is never a command, and a command never subscribes: the seam's two types keep them apart
// @ts-expect-error members is a server read, not a live one
export type LiveMembers = LiveReads['members'];
// @ts-expect-error home is a live read, so a command does not see it
export type CommandHome = CommandCore['home'];

// Seasons (ADR 0011): a started Season is a row, and a Game belongs to the Season its date falls in
const ZERO_LINE = { points: 0, fg: { made: 0, attempted: 0 }, ft: { made: 0, attempted: 0 }, rebounds: 0, assists: 0, plusMinus: 0 };

// one finished basketball Game on a date, with one made Free Throw, so it adds 1 point to its Season
async function scoredOn(core: Core, athleteId: string, gameDate: string) {
  const gameId = await core.startGame({ athleteId, opponentName: 'Hawks', gameDate, sport: 'basketball', periodFormat: 'quarters' });
  await core.recordFreeThrow(gameId, true);
  await core.endGame(gameId, { teamScore: 1, opponentScore: 0 });
  return gameId;
}
// how many finished Games the feed's current Season of a sport counts
const counted = (feed: GameFeed, sport: string) => {
  const season = feed.seasons.find((s) => s.sport === sport);
  return feed.games.filter((g) => g.sport === sport && g.season === season?.id).length;
};

test("a Season started today starts its sport's season line from zero, and Home gives its number", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  for (const day of ['27', '28', '29']) await scoredOn(core, athleteId, `2026-10-${day}`);

  const before = await core.gameFeed(athleteId);
  expect(before.seasons.find((s) => s.sport === 'basketball')?.line.points).toBe(3);
  expect(counted(before, 'basketball')).toBe(3);
  expect((await core.home()).athlete?.numbers).toEqual({ basketball: '12', softball: '12', baseball: '12' });

  const id = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-30', jerseyNumber: '7' });
  const after = await core.gameFeed(athleteId);
  expect(after.seasons).toEqual([{ sport: 'basketball', line: ZERO_LINE, id, startDate: '2026-10-30' }]);
  expect(counted(after, 'basketball')).toBe(0);
  expect(after.games).toHaveLength(3);
  expect(after.games.map((g) => g.season)).toEqual([undefined, undefined, undefined]);
  const home = await core.home();
  expect(home.athlete?.numbers).toEqual({ basketball: '7', softball: '12', baseball: '12' });
  expect(home.athlete?.jerseyNumber).toBe('12');
});

test('a Backlogged Game dated before the start stays in the first Season, and a Game dated on the start date counts in the new one', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  for (const day of ['27', '28', '29']) await scoredOn(core, athleteId, `2026-10-${day}`);
  const id = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-30', jerseyNumber: '7' });

  await core.backlogGame(backlogEntry(athleteId, { gameDate: '2026-10-29' }));
  const backlogged = await core.gameFeed(athleteId);
  expect(backlogged.seasons.find((s) => s.sport === 'basketball')?.line).toEqual(ZERO_LINE);
  expect(counted(backlogged, 'basketball')).toBe(0);

  const scored = await scoredOn(core, athleteId, '2026-10-30');
  const feed = await core.gameFeed(athleteId);
  expect(counted(feed, 'basketball')).toBe(1);
  expect(feed.seasons.find((s) => s.sport === 'basketball')?.line.points).toBe(1);
  expect(feed.games.find((g) => g.id === scored)?.season).toBe(id);
});

test("starting a basketball Season leaves the softball season as it was", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const softball = await core.startGame({ athleteId, opponentName: 'Rams', gameDate: '2026-10-28', sport: 'softball', periodFormat: 'innings' });
  await core.endGame(softball, { teamScore: 0, opponentScore: 0 });
  await scoredOn(core, athleteId, '2026-10-28');
  const softballBefore = (await core.gameFeed(athleteId)).seasons.find((s) => s.sport === 'softball');
  expect(softballBefore).toBeDefined();

  await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-30', jerseyNumber: '7' });
  const after = await core.gameFeed(athleteId);
  expect(after.seasons.find((s) => s.sport === 'softball')).toEqual(softballBefore);
  expect(counted(after, 'softball')).toBe(1);
  const numbers = (await core.home()).athlete?.numbers;
  expect(numbers?.softball).toBe('12');
  expect(numbers?.basketball).toBe('7');
});

test('a Season that starts after today changes nothing today', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  await scoredOn(core, athleteId, '2026-10-29');
  const feedBefore = await core.gameFeed(athleteId);
  // a first Season's entry has no id or start date keys at all (ADR 0011)
  expect(Object.keys(feedBefore.seasons[0]).sort()).toEqual(['line', 'sport']);
  const homeBefore = await core.home();

  await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-11-15', jerseyNumber: '7' });
  // the one change: a Season set after today ends the first Season's picker label, as Edit Athlete's list does (ADR 0011)
  expect(await core.gameFeed(athleteId)).toEqual({ ...feedBefore, picker: [{ ...feedBefore.picker[0], label: 'Before Nov 2026' }] });
  expect(await core.home()).toEqual(homeBefore);
});

test('a second Season in the same sport on the same start date is refused, and the store holds one', async () => {
  const { core, inspect } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey' });
  const id = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-30', jerseyNumber: '7' });
  const outbox = await inspect.outbox.count();

  await expect(core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-30', jerseyNumber: '9' })).rejects.toThrow(SEASON_REFUSED);
  expect(await inspect.seasons.count()).toBe(1);
  expect(await inspect.outbox.count()).toBe(outbox);
  expect(await inspect.seasons.get(id)).toMatchObject({ jersey_number: '7' });

  await expect(core.startSeason({ athleteId, sport: 'softball', startDate: '2026-10-30', jerseyNumber: '3' })).resolves.toEqual(expect.any(String));
  expect(await inspect.seasons.count()).toBe(2);

  await expect(core.startSeason({ athleteId, sport: 'basketball', startDate: '', jerseyNumber: '9' })).rejects.toThrow('A Season needs a start date');
  expect(await inspect.seasons.count()).toBe(2);

  // a date the pattern passes but Postgres refuses is refused too, and nothing is queued for it
  const queued = await inspect.outbox.count();
  await expect(core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-02-31', jerseyNumber: '9' })).rejects.toThrow(SEASON_NEEDS_DATE);
  await expect(core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-13-01', jerseyNumber: '9' })).rejects.toThrow(SEASON_NEEDS_DATE);
  expect(await inspect.seasons.count()).toBe(2);
  expect(await inspect.outbox.count()).toBe(queued);
  // 2028 is a leap year, so its 29th of February is a real day
  await expect(core.startSeason({ athleteId, sport: 'basketball', startDate: '2028-02-29', jerseyNumber: '9' })).resolves.toEqual(expect.any(String));
  expect(await inspect.seasons.count()).toBe(3);
});

test('an Athlete with no Game and a started Season has a zero season for that sport', async () => {
  const { core, inspect } = setup(new Date(2026, 9, 30, 12));
  // the Athlete has a number, so a blank Season number must not fall back to it
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const id = await core.startSeason({ athleteId, sport: 'softball', startDate: '2026-10-30', jerseyNumber: ' ' });

  const feed = await core.gameFeed(athleteId);
  expect(feed.seasons).toEqual([
    { sport: 'softball', batting: expect.objectContaining({ atBats: 0, hits: 0 }), baserunning: { runs: 0, stolenBases: 0 }, id, startDate: '2026-10-30' },
  ]);
  expect(feed.games).toEqual([]);
  expect(await inspect.seasons.get(id)).toMatchObject({ jersey_number: null });
  expect((await core.home()).athlete?.numbers).toEqual({ basketball: '12', softball: null, baseball: '12' });
  expect((await core.seasonSetup(athleteId)).numbers).toEqual({ basketball: '12', softball: '', baseball: '12' });
});

test('Practice Focus returns the same cards before and after a Season is started', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  await finished(t, athleteId, '2026-10-21T18:00:00Z', (core, gameId) => splitAt(core, gameId, 3));
  expect(await t.core.practiceFocus(athleteId)).toEqual([FREE_THROWS]);

  await t.core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-25', jerseyNumber: '7' });
  expect(await t.core.practiceFocus(athleteId)).toEqual([FREE_THROWS]);
  expect(counted(await t.core.gameFeed(athleteId), 'basketball')).toBe(0);
});

test('a Game belongs to the Season with the latest start date on or before its date', async () => {
  const { core, inspect } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const a = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-20', jerseyNumber: '5' });
  const b = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-28', jerseyNumber: '7' });
  for (const day of ['19', '25', '29']) await scoredOn(core, athleteId, `2026-10-${day}`);

  const feed = await core.gameFeed(athleteId);
  expect(feed.games.map((g) => [g.gameDate, g.season])).toEqual([['2026-10-29', b], ['2026-10-25', a], ['2026-10-19', undefined]]);
  expect(feed.seasons.find((s) => s.sport === 'basketball')).toMatchObject({ id: b, line: { points: 1 } });
  expect(counted(feed, 'basketball')).toBe(1);
  expect((await core.home()).athlete?.numbers.basketball).toBe('7');

  // two Seasons on one start date (two Phones offline): the one made later takes the Games
  await inspect.seasons.add({ id: 'tie', athlete_id: athleteId, sport: 'basketball', start_date: '2026-10-28', jersey_number: '9', created_at: '2099-01-01T00:00:00.000Z', updated_at: '2099-01-01T00:00:00.000Z' });
  expect((await core.gameFeed(athleteId)).games.find((g) => g.gameDate === '2026-10-29')?.season).toBe('tie');
  expect((await core.home()).athlete?.numbers.basketball).toBe('9');
});

test('the Season form opens on today and each sport\'s last number', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  expect(await core.seasonSetup(athleteId)).toEqual({ startDate: '2026-10-30', numbers: { basketball: '12', softball: '12', baseball: '12' } });

  await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-11-15', jerseyNumber: '7' });
  expect((await core.seasonSetup(athleteId)).numbers).toEqual({ basketball: '7', softball: '12', baseball: '12' });

  const sam = await core.addAthlete({ name: 'Sam' });
  expect((await core.seasonSetup(sam)).numbers).toEqual({ basketball: '', softball: '', baseball: '' });
});

test('a started Season reaches the server and a second Phone', async () => {
  const { core, server, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const id = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-01', jerseyNumber: '7' });
  await core.flush();
  expect((await core.sync()).notSynced).toBe(0);

  const second = phoneOn(server);
  await signInWithCode(second.core, 'casey@example.com');
  expect(await second.inspect.seasons.get(id)).toEqual(await inspect.seasons.get(id));
});

test("a Member's Season goes up before it leaves, and Leave drops the Athlete's Seasons from its Phone", async () => {
  const { core, server, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey' });
  await signInWithCode(core, 'casey@example.com');
  const token = await core.createInvite(athleteId);
  const member = otherAccount(server);
  await signInWithCode(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);

  await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-01', jerseyNumber: '7' });
  await core.flush();
  await member.core.refresh();
  expect(await member.inspect.seasons.count()).toBe(1);

  // no flush before Leave: Leave uploads the Member's Season first, then drops the Athlete's Seasons
  await member.core.startSeason({ athleteId, sport: 'softball', startDate: '2026-10-02', jerseyNumber: '3' });
  await member.core.leave(athleteId);
  expect(await member.inspect.seasons.count()).toBe(0);
  expect(await member.inspect.outbox.count()).toBe(0);

  await core.refresh();
  expect(await inspect.seasons.count()).toBe(2);
  expect(await inspect.seasons.toArray()).toEqual(expect.arrayContaining([expect.objectContaining({ sport: 'softball', jersey_number: '3' })]));
});

test("a Game's share card carries the number of the Season it belongs to", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey Jones', jerseyNumber: '12' });
  const first = await scoredOn(core, athleteId, '2026-10-28');
  await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-29', jerseyNumber: '7' });
  const second = await scoredOn(core, athleteId, '2026-10-30');
  expect((await core.gameCard(first))?.mark).toBe('12');
  expect((await core.gameCard(second))?.mark).toBe('7');
  // a Game dated on the start date is the new Season's, and a Backlogged Game dated before it is the first Season's
  expect((await core.gameCard(await scoredOn(core, athleteId, '2026-10-29')))?.mark).toBe('7');
  expect((await core.gameCard(await core.backlogGame(backlogEntry(athleteId, { gameDate: '2026-10-27' }))))?.mark).toBe('12');

  // a basketball Season does not change softball
  const softball = await core.startGame({ athleteId, opponentName: 'Rams', gameDate: '2026-10-30', sport: 'softball', periodFormat: 'innings' });
  await core.endGame(softball, { teamScore: 2, opponentScore: 0 });
  expect((await core.gameCard(softball))?.mark).toBe('12');
});

test("a Game in a Season whose number is blank is marked with the Athlete's initials", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey Jones', jerseyNumber: '12' });
  const before = await scoredOn(core, athleteId, '2026-10-28');
  await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-29', jerseyNumber: '' });
  const during = await scoredOn(core, athleteId, '2026-10-30');
  expect((await core.gameCard(during))?.mark).toBe('CJ');
  expect((await core.gameCard(before))?.mark).toBe('12');
});

test('a Season for an Athlete the Phone does not hold is refused, and nothing is queued', async () => {
  const { core, inspect } = setup(new Date(2026, 9, 30, 12));
  await expect(core.startSeason({ athleteId: 'gone', sport: 'basketball', startDate: '2026-10-30', jerseyNumber: '7' })).rejects.toThrow('This Athlete is not on this Phone');
  expect(await inspect.seasons.count()).toBe(0);
  expect(await inspect.outbox.count()).toBe(0);
});

test('startSeason refuses a jersey number holding U+0000, with no Season written or queued, and takes the same Season without it', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  const start = (jerseyNumber: string) => t.core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-30', jerseyNumber });
  const outbox = await t.inspect.outbox.count();

  for (const jerseyNumber of ['7\x00', '\x00']) {
    await expect(start(jerseyNumber)).rejects.toThrow("That name or number holds a character that can't be saved");
  }
  expect(await t.inspect.seasons.count()).toBe(0);
  expect(await t.inspect.outbox.count()).toBe(outbox);

  await expect(start('7')).resolves.toEqual(expect.any(String));
  await expect(t.core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-11-01', jerseyNumber: '8' })).resolves.toEqual(expect.any(String));
});

test('editSeason refuses a jersey number holding U+0000, with the Season row as it was and nothing queued', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const athleteId = await t.core.addAthlete({ name: 'Casey' });
  const id = await t.core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-30', jerseyNumber: '7' });
  const before = await t.inspect.seasons.get(id);
  const outbox = await t.inspect.outbox.count();

  await expect(t.core.editSeason({ id, startDate: '2026-10-30', jerseyNumber: '9\x00' })).rejects.toThrow("That name or number holds a character that can't be saved");
  expect(await t.inspect.seasons.get(id)).toEqual(before);
  expect(await t.inspect.outbox.count()).toBe(outbox);

  await t.core.editSeason({ id, startDate: '2026-10-30', jerseyNumber: '9' });
  expect(await t.inspect.seasons.get(id)).toMatchObject({ jersey_number: '9' });
});

test("moving a Season's start date back takes the Games on or after it", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  for (const day of ['27', '28', '29']) await scoredOn(core, athleteId, `2026-10-${day}`);
  const id = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-30', jerseyNumber: '7' });
  expect(counted(await core.gameFeed(athleteId), 'basketball')).toBe(0);

  await core.editSeason({ id, startDate: '2026-10-28', jerseyNumber: '7' });
  const feed = await core.gameFeed(athleteId);
  expect(counted(feed, 'basketball')).toBe(2);
  expect(feed.seasons.find((s) => s.sport === 'basketball')).toMatchObject({ id, startDate: '2026-10-28', line: { points: 2 } });
});

test("changing a Season's number changes Home's number for its sport and the mark of its Games", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey Jones', jerseyNumber: '12' });
  const before = await scoredOn(core, athleteId, '2026-10-27');
  const id = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-28', jerseyNumber: '7' });
  const during = await scoredOn(core, athleteId, '2026-10-29');

  await core.editSeason({ id, startDate: '2026-10-28', jerseyNumber: '9' });
  expect((await core.home()).athlete?.numbers.basketball).toBe('9');
  expect((await core.gameCard(during))?.mark).toBe('9');
  expect((await core.gameCard(before))?.mark).toBe('12');
});

test("removing a Season puts its Games back in one season, and Home's number is the Athlete's own again", async () => {
  const { core, inspect } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  for (const day of ['27', '28', '29']) await scoredOn(core, athleteId, `2026-10-${day}`);
  const id = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-28', jerseyNumber: '7' });
  expect(counted(await core.gameFeed(athleteId), 'basketball')).toBe(2);

  await core.removeSeason(id);
  const feed = await core.gameFeed(athleteId);
  expect(feed.seasons).toEqual([{ sport: 'basketball', line: expect.objectContaining({ points: 3 }) }]);
  expect(counted(feed, 'basketball')).toBe(3);
  expect(feed.games.map((g) => g.season)).toEqual([undefined, undefined, undefined]);
  expect((await core.home()).athlete?.numbers.basketball).toBe('12');
  expect((await core.seasonSetup(athleteId)).numbers.basketball).toBe('12');
  expect(await inspect.seasons.get(id)).toMatchObject({ removed: true });
  expect(await inspect.outbox.toArray()).toEqual(expect.arrayContaining([expect.objectContaining({ table: 'seasons', id })]));

  // a Game the removed Season held falls back with it: its card marks the Athlete's own number, and its summary names no Season
  const fallen = (await core.gameFeed(athleteId)).games.find((g) => g.gameDate === '2026-10-29')!.id;
  expect((await core.gameCard(fallen))?.mark).toBe('12');
  expect((await core.gameSummary(fallen))?.season).toBeUndefined();

  // a removed Season does not block its date: a new Season starts on the same day
  await expect(core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-28', jerseyNumber: '5' })).resolves.toEqual(expect.any(String));
  await expect(core.removeSeason(id)).rejects.toThrow('Only a started Season can be removed');
});

test('moving a Season onto another Season of its sport is refused', async () => {
  const { core, inspect } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const a = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-20', jerseyNumber: '5' });
  const b = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-28', jerseyNumber: '7' });
  await core.startSeason({ athleteId, sport: 'softball', startDate: '2026-10-25', jerseyNumber: '3' });
  const row = await inspect.seasons.get(b);
  const outbox = await inspect.outbox.count();

  await expect(core.editSeason({ id: b, startDate: '2026-10-20', jerseyNumber: '7' })).rejects.toThrow(SEASON_EDIT_REFUSED);
  expect(await inspect.seasons.get(b)).toEqual(row);
  expect(await inspect.outbox.count()).toBe(outbox);

  // a softball Season on the 25th does not block a basketball one
  await expect(core.editSeason({ id: b, startDate: '2026-10-25', jerseyNumber: '7' })).resolves.toBeUndefined();
  // its own date is no clash
  await expect(core.editSeason({ id: b, startDate: '2026-10-25', jerseyNumber: '8' })).resolves.toBeUndefined();
  await expect(core.editSeason({ id: b, startDate: '', jerseyNumber: '8' })).rejects.toThrow('A Season needs a start date');
  // a date that is not a real day is refused, as the pattern alone would let it through
  const beforeFeb = await inspect.seasons.get(b);
  await expect(core.editSeason({ id: b, startDate: '2026-02-31', jerseyNumber: '7' })).rejects.toThrow('A Season needs a start date');
  expect(await inspect.seasons.get(b)).toEqual(beforeFeb);
  await expect(core.editSeason({ id: 'missing', startDate: '2026-10-01', jerseyNumber: '' })).rejects.toThrow('Only a started Season can be edited');

  // a removed Season does not block either
  await core.removeSeason(a);
  await expect(core.editSeason({ id: b, startDate: '2026-10-20', jerseyNumber: '7' })).resolves.toBeUndefined();
});

test("the Seasons list gives each sport's Seasons newest first, then the first Season, with their numbers and labels", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  await scoredOn(core, athleteId, '2026-10-01');
  const softball = await core.startGame({ athleteId, opponentName: 'Rams', gameDate: '2026-10-02', sport: 'softball', periodFormat: 'innings' });
  await core.endGame(softball, { teamScore: 1, opponentScore: 0 });
  const a = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-09-15', jerseyNumber: '5' });
  const b = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-28', jerseyNumber: '' });
  const c = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-11-15', jerseyNumber: '9' });

  expect(await core.seasons(athleteId)).toEqual([
    { id: c, sport: 'basketball', startDate: '2026-11-15', number: '9', label: 'From Nov 2026' },
    { id: b, sport: 'basketball', startDate: '2026-10-28', endDate: '2026-11-15', number: null, label: 'Oct 2026 to now' },
    { id: a, sport: 'basketball', startDate: '2026-09-15', endDate: '2026-10-28', number: '5', label: 'Sep to Oct 2026' },
    { sport: 'basketball', endDate: '2026-09-15', number: '12', label: 'Before Sep 2026' },
    { sport: 'softball', number: '12', label: 'Up to now' },
  ]);

  await core.removeSeason(b);
  const after = await core.seasons(athleteId);
  expect(after.some((entry) => entry.id === b)).toBe(false);
  expect(after.find((entry) => entry.id === a)).toMatchObject({ endDate: '2026-11-15', label: 'Sep 2026 to now' });

  const sam = await core.addAthlete({ name: 'Sam' });
  expect(await core.seasons(sam)).toEqual([]);
});

test('a removed Season reaches a second Phone, which hides it', async () => {
  const { core, server, inspect } = setup();
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  await signInWithCode(core, 'casey@example.com');
  const id = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-01', jerseyNumber: '7' });
  await core.flush();

  const second = phoneOn(server);
  await signInWithCode(second.core, 'casey@example.com');
  expect((await second.core.home()).athlete?.numbers.basketball).toBe('7');

  // stamped later than the Season's own row: a download takes a row only when its edit is strictly later (ADR 0001)
  const later = createAppCore({ clock: () => new Date('2026-10-30T19:00:00Z'), store: inspect, server });
  await later.removeSeason(id);
  await later.flush();
  await second.core.refresh();

  expect((await second.core.home()).athlete?.numbers.basketball).toBe('12');
  expect(await second.inspect.seasons.get(id)).toMatchObject({ removed: true });
  expect((await second.core.seasons(athleteId)).filter((entry) => entry.id !== undefined)).toEqual([]);
});

test('a Season this Phone starts or edits carries removed: false, so its upload says so', async () => {
  const { core, inspect } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const id = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-01', jerseyNumber: '7' });
  expect(await inspect.seasons.get(id)).toMatchObject({ removed: false });

  await core.editSeason({ id, startDate: '2026-10-02', jerseyNumber: '8' });
  expect(await inspect.seasons.get(id)).toMatchObject({ removed: false });

  await core.removeSeason(id);
  expect(await inspect.seasons.get(id)).toMatchObject({ removed: true });
});

test('a Season that shares its start date with another keeps its date and takes a new number', async () => {
  const { core, inspect } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const a = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-20', jerseyNumber: '5' });
  // the twin a second Phone started on the same date, as its download left it
  await inspect.seasons.add({ id: 'twin', athlete_id: athleteId, sport: 'basketball', start_date: '2026-10-20', jersey_number: '6', removed: false, created_at: '2099-01-01T00:00:00.000Z', updated_at: '2099-01-01T00:00:00.000Z' });
  const c = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-25', jerseyNumber: '3' });

  // keeping its date saves, beside the twin
  await expect(core.editSeason({ id: a, startDate: '2026-10-20', jerseyNumber: '8' })).resolves.toBeUndefined();
  expect(await inspect.seasons.get(a)).toMatchObject({ start_date: '2026-10-20', jersey_number: '8' });
  await expect(core.editSeason({ id: 'twin', startDate: '2026-10-20', jerseyNumber: '9' })).resolves.toBeUndefined();

  // a move onto the twins' date is still refused, and the Season does not change
  const before = await inspect.seasons.get(c);
  await expect(core.editSeason({ id: c, startDate: '2026-10-20', jerseyNumber: '1' })).rejects.toThrow(SEASON_EDIT_REFUSED);
  expect(await inspect.seasons.get(c)).toEqual(before);

  // a move away from the shared date saves
  await expect(core.editSeason({ id: a, startDate: '2026-10-21', jerseyNumber: '8' })).resolves.toBeUndefined();
});

// the Games tab's picker (ADR 0011): each sport's Seasons, the current one first, each counting its own Games
test("the feed's picker has a sport's Seasons, the current one first, each counting its own Games", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  await scoredOn(core, athleteId, '2026-10-27');
  await scoredOn(core, athleteId, '2026-10-28');
  const id = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-29', jerseyNumber: '7' });
  await scoredOn(core, athleteId, '2026-10-30');

  const feed = await core.gameFeed(athleteId);
  expect(feed.picker).toEqual([
    { sport: 'basketball', line: expect.objectContaining({ points: 1 }), id, startDate: '2026-10-29', label: 'Oct 2026 to now' },
    { sport: 'basketball', line: expect.objectContaining({ points: 2 }), label: 'Before Oct 2026' },
  ]);
  expect(feed.games.filter((g) => g.season === id)).toHaveLength(1);
  expect(feed.games.filter((g) => g.season === undefined)).toHaveLength(2);
  // seasons keeps its shape: one basketball entry, the current Season, with no label
  expect(feed.seasons).toEqual([{ sport: 'basketball', line: expect.objectContaining({ points: 1 }), id, startDate: '2026-10-29' }]);
  expect(Object.keys(feed.seasons[0]).includes('label')).toBe(false);
});

test('a sport with no started Season has one entry in the picker, and an Athlete with no Game has none', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  await scoredOn(core, athleteId, '2026-10-29');

  const feed = await core.gameFeed(athleteId);
  expect(feed.picker).toEqual([{ sport: 'basketball', line: expect.objectContaining({ points: 1 }), label: 'Up to now' }]);
  expect(Object.keys(feed.picker[0]).sort()).toEqual(['label', 'line', 'sport']);

  const sam = await core.addAthlete({ name: 'Sam' });
  expect((await core.gameFeed(sam)).picker).toEqual([]);
});

test('the picker leaves out a Season with no finished Game unless it is the current one, and a removed Season', async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const a = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-10', jerseyNumber: '5' });
  await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-20', jerseyNumber: '6' });
  const c = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-28', jerseyNumber: '7' });
  // the Season from 11-15 is left out only because it has no Game: a future Season with a finished Game is listed (see the tests below)
  await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-11-15', jerseyNumber: '9' });
  await scoredOn(core, athleteId, '2026-10-05');
  await scoredOn(core, athleteId, '2026-10-12');
  await scoredOn(core, athleteId, '2026-10-29');

  const feed = await core.gameFeed(athleteId);
  expect(feed.picker.map((s) => s.id)).toEqual([c, a, undefined]);
  expect(feed.picker.map((s) => s.label)).toEqual(['Oct 2026 to now', 'Oct to Oct 2026', 'Before Oct 2026']);

  // the Game on the 12th falls back into the first Season, which then holds two Games
  await core.removeSeason(a);
  const after = await core.gameFeed(athleteId);
  expect(after.picker.map((s) => s.id)).toEqual([c, undefined]);
  expect(after.picker[1]).toMatchObject({ line: { points: 2 } });

  // a current Season with no Game of its sport stays, with zero batting
  const softball = await core.startSeason({ athleteId, sport: 'softball', startDate: '2026-10-30', jerseyNumber: '3' });
  const withSoftball = await core.gameFeed(athleteId);
  expect(withSoftball.picker.filter((s) => s.sport === 'softball')).toEqual([
    { sport: 'softball', batting: expect.objectContaining({ atBats: 0, hits: 0 }), baserunning: { runs: 0, stolenBases: 0 }, id: softball, startDate: '2026-10-30', label: 'Oct 2026 to now' },
  ]);
});

test("softball's picker keeps its own Seasons", async () => {
  const { core } = setup(new Date(2026, 9, 30, 12));
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const softballGameOn = async (gameDate: string) => {
    const gameId = await core.startGame({ athleteId, opponentName: 'Rams', gameDate, sport: 'softball', periodFormat: 'innings' });
    await core.endGame(gameId, { teamScore: 1, opponentScore: 0 });
  };
  await softballGameOn('2026-10-27');
  const id = await core.startSeason({ athleteId, sport: 'softball', startDate: '2026-10-29', jerseyNumber: '3' });
  await softballGameOn('2026-10-30');
  await scoredOn(core, athleteId, '2026-10-30');

  const feed = await core.gameFeed(athleteId);
  const softballs = feed.picker.filter((s) => s.sport === 'softball');
  expect(softballs.map((s) => s.id)).toEqual([id, undefined]);
  expect(softballs.map((s) => s.label)).toEqual(['Oct 2026 to now', 'Before Oct 2026']);
  for (const season of softballs) {
    expect(season).toHaveProperty('batting');
    expect(season).toHaveProperty('baserunning');
    expect(season).not.toHaveProperty('line');
  }
  expect(feed.picker.filter((s) => s.sport === 'basketball')).toHaveLength(1);
});

// a future Season with a finished Game is listed in the picker, after the current one (ADR 0011)
test("a Game dated after a future Season's start is in that Season's entry, which follows the current one", async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const { core } = t;
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  await scoredOn(core, athleteId, '2026-10-29');
  const future = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-11-15', jerseyNumber: '9' });
  // made on that day's clock, since startGame refuses a Game dated after today; the picker reads it from the 2026-10-30 core
  await scoredOn(coreAt(t, '2026-11-20T12:00:00'), athleteId, '2026-11-20');

  const feed = await core.gameFeed(athleteId);
  // the first Season is the current one, so it comes first; the future Season has a Game, so it is listed
  expect(feed.picker.map((s) => [s.id, s.label])).toEqual([
    [undefined, 'Before Nov 2026'],
    [future, 'From Nov 2026'],
  ]);
  expect(feed.picker[0]).toMatchObject({ line: { points: 1 } });
  expect(feed.picker[1]).toMatchObject({ line: { points: 1 } });
  expect(feed.seasons).toEqual([{ sport: 'basketball', line: expect.objectContaining({ points: 1 }) }]);
});

test('every finished Game of a sport is counted by exactly one entry of the picker', async () => {
  const t = setup(new Date(2026, 9, 30, 12));
  const { core } = t;
  const athleteId = await core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const a = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-10', jerseyNumber: '5' });
  const b = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-20', jerseyNumber: '6' });
  const removed = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-22', jerseyNumber: '8' });
  await core.removeSeason(removed);
  const c = await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-11-15', jerseyNumber: '9' });
  // a future Season with no Game: left out of the picker
  await core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-12-01', jerseyNumber: '3' });
  const s = await core.startSeason({ athleteId, sport: 'softball', startDate: '2026-10-28', jerseyNumber: '4' });
  for (const day of ['05', '12', '23', '29']) await scoredOn(core, athleteId, `2026-10-${day}`);
  await scoredOn(coreAt(t, '2026-11-20T12:00:00'), athleteId, '2026-11-20');
  // a softball Game before its Season, and one in it
  for (const gameDate of ['2026-10-27', '2026-10-29']) {
    const gameId = await core.startGame({ athleteId, opponentName: 'Rams', gameDate, sport: 'softball', periodFormat: 'innings' });
    await core.endGame(gameId, { teamScore: 1, opponentScore: 0 });
  }

  const feed = await core.gameFeed(athleteId);
  // basketball: the current Season, then the future Season with a Game, then the earlier ones newest first
  expect(feed.picker.filter((p) => p.sport === 'basketball').map((p) => [p.id, p.label])).toEqual([
    [b, 'Oct 2026 to now'],
    [c, 'From Nov 2026'],
    [a, 'Oct to Oct 2026'],
    [undefined, 'Before Oct 2026'],
  ]);
  expect(feed.picker.filter((p) => p.sport === 'softball').map((p) => p.id)).toEqual([s, undefined]);

  for (const { sport } of feed.seasons) {
    const counted = feed.picker
      .filter((entry) => entry.sport === sport)
      .flatMap((entry) => feed.games.filter((g) => g.sport === sport && g.season === entry.id).map((g) => g.id));
    expect(new Set(counted).size).toBe(counted.length);
    expect([...counted].sort()).toEqual(feed.games.filter((g) => g.sport === sport).map((g) => g.id).sort());
  }
});
