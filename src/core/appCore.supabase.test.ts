import 'fake-indexeddb/auto';
import type { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';
import { createAppCore, type AppCore } from './appCore';
import { createSupabaseServer } from './server';
import { openStore } from './store';
import { schemaDatabase, supabaseDouble } from './supabaseDouble';

const CODE = '123456';
let stores = 0;

// a phone: its own store, and its own Supabase client over the same database, as a second device would have
function phone(db: PGlite) {
  const name = `supabase-scenario-${++stores}`;
  const server = createSupabaseServer(supabaseDouble(db));
  const core = createAppCore({ clock: () => new Date('2026-10-30T18:00:00Z'), store: openStore(name), server });
  return { core, inspect: openStore(name) };
}
type Phone = ReturnType<typeof phone>;

async function signIn(core: AppCore, email: string) {
  await core.signIn(email);
  await core.verifyCode(email, CODE);
}

// after a command, the queue has uploaded: nothing is left unsynced on any of the phones
async function settled(...phones: Phone[]) {
  for (const { core } of phones) {
    await core.flush();
    expect((await core.sync()).notSynced).toBe(0);
  }
}

const TOTALS = {
  team: 40,
  opponent: 30,
  shots: { 2: { made: 1, attempted: 2 }, 3: { made: 0, attempted: 0 } },
  freeThrows: { made: 2, attempted: 3 },
  tiles: { reb_off: 0, reb_def: 1, assist: 2, steal: 0, block: 0, turnover: 1, foul: 0 },
};

test('an Owner and a Member record through the real adapter over the double: nothing is left unsynced, and a second Owner phone downloads the same Games', async () => {
  const db = await schemaDatabase();
  const owner = phone(db);
  const member = phone(db);
  const secondOwnerPhone = phone(db);

  await signIn(owner.core, 'casey@example.com');
  const athleteId = await owner.core.addAthlete({ name: 'Casey' });
  await settled(owner);
  const token = await owner.core.createInvite(athleteId);

  await signIn(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  await member.core.refresh();
  await settled(member);

  const basketball = await owner.core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-30', sport: 'basketball', periodFormat: 'quarters' });
  await settled(owner, member);
  await owner.core.recordShot(basketball, { x: 42.5, y: 18, value: 2, made: true });
  await settled(owner, member);
  await owner.core.recordFreeThrow(basketball, false);
  await settled(owner, member);
  await owner.core.recordTile(basketball, 'steal');
  await settled(owner, member);
  await owner.core.nextPeriod(basketball);
  await settled(owner, member);
  await owner.core.adjustScore(basketball, 'team', 1);
  await settled(owner, member);
  await owner.core.toggleSub(basketball);
  await settled(owner, member);
  await owner.core.endGame(basketball, { teamScore: 41, opponentScore: 37 });
  await settled(owner, member);

  const softball = await member.core.startGame({ athleteId, opponentName: 'Rams', gameDate: '2026-10-30', sport: 'softball', periodFormat: 'innings' });
  await settled(owner, member);
  await member.core.recordPitch(softball, 'ball');
  await settled(owner, member);
  await member.core.recordPitch(softball, 'called_strike');
  await settled(owner, member);
  await member.core.recordPlateAppearance(softball, { outcome: 'single', rbi: 1 });
  await settled(owner, member);
  await member.core.recordBaserunning(softball, { base: 'second', stolen: true });
  await settled(owner, member);
  await member.core.undo(softball);
  await settled(owner, member);
  await member.core.endGame(softball, { teamScore: 5, opponentScore: 4 });
  await settled(owner, member);

  await member.core.editAthlete({ id: athleteId, name: 'Casey J', jerseyNumber: '7' });
  await settled(owner, member);
  const backlog = await owner.core.backlogGame({ athleteId, sport: 'basketball', opponentName: 'Bulls', gameDate: '2026-10-29', totals: TOTALS });
  await settled(owner, member);
  await owner.core.editBacklog(backlog, { opponentName: 'Bulls', gameDate: '2026-10-29', totals: TOTALS });
  await settled(owner, member);
  await owner.core.removeGame(backlog);
  await settled(owner, member);

  await signIn(secondOwnerPhone.core, 'casey@example.com');
  await secondOwnerPhone.core.refresh();
  await settled(secondOwnerPhone);

  // launch and reconnect bring the account's rows down, so each phone reads the Games the others wrote
  await owner.core.refresh();
  await member.core.refresh();
  await settled(owner, member);
  const gameIds = async (core: AppCore) => (await core.gameFeed(athleteId)).games.map((g) => g.id).sort();
  const ownerGames = await gameIds(owner.core);
  expect(ownerGames).toEqual([basketball, softball].sort());
  expect(await gameIds(secondOwnerPhone.core)).toEqual(ownerGames);
  expect(await gameIds(member.core)).toEqual(ownerGames);
});

test('an Event the per-type CHECK refuses stays queued after a drain, and the phone counts it as not synced', async () => {
  const db = await schemaDatabase();
  const owner = phone(db);
  await signIn(owner.core, 'casey@example.com');
  const athleteId = await owner.core.addAthlete({ name: 'Casey' });
  const gameId = await owner.core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-30', sport: 'basketball', periodFormat: 'quarters' });
  await settled(owner);

  // a Shot with no spot: the schema's per-type CHECK refuses it on upload
  const refused = {
    id: '30000000-0000-0000-0000-0000000000bb',
    game_id: gameId,
    seq: 1,
    client_ts: '2026-10-30T18:00:00.000Z',
    period: 1,
    type: 'shot' as const,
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
  };
  await owner.inspect.events.add(refused);
  await owner.inspect.outbox.add({ table: 'events', id: refused.id });

  await owner.core.flush();
  await owner.core.flush();

  expect((await owner.core.sync()).notSynced).toBe(1);
  expect(await owner.inspect.outbox.toArray()).toEqual([expect.objectContaining({ table: 'events', id: refused.id })]);
});

test('a second Phone on the Account does not open on a Game another Phone started: home has no live Game, and recording on it writes nothing', async () => {
  const db = await schemaDatabase();
  const first = phone(db);
  const second = phone(db);

  await signIn(first.core, 'casey@example.com');
  const athleteId = await first.core.addAthlete({ name: 'Casey' });
  const gameId = await first.core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-30', sport: 'basketball', periodFormat: 'quarters' });
  await first.core.recordTile(gameId, 'steal');
  await settled(first);

  await signIn(second.core, 'casey@example.com');
  await second.core.refresh();
  await settled(second);
  expect((await second.core.home()).liveGameId).toBeUndefined();

  const before = { events: await second.inspect.events.count(), outbox: await second.inspect.outbox.count() };
  await expect(second.core.recordTile(gameId, 'steal')).rejects.toThrow();
  expect({ events: await second.inspect.events.count(), outbox: await second.inspect.outbox.count() }).toEqual(before);
});

test('a Game started with Three-Pointers off uploads through the real schema, and a second Phone on the Account reads them off at its download', async () => {
  const db = await schemaDatabase();
  const first = phone(db);
  const second = phone(db);

  await signIn(first.core, 'casey@example.com');
  const athleteId = await first.core.addAthlete({ name: 'Casey' });
  await first.core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-30', sport: 'basketball', periodFormat: 'quarters', threePointers: false });
  await settled(first);

  await signIn(second.core, 'casey@example.com');
  await second.core.refresh();
  await settled(second);
  expect((await second.core.gameSetup(athleteId)).threePointers).toBe(false);
});

test('the Recording Phone ends a Game and uploads it: a second Phone on the Account lists it as finished after refresh', async () => {
  const db = await schemaDatabase();
  const first = phone(db);
  const second = phone(db);

  await signIn(first.core, 'casey@example.com');
  const athleteId = await first.core.addAthlete({ name: 'Casey' });
  const gameId = await first.core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-30', sport: 'basketball', periodFormat: 'quarters' });
  await first.core.recordTile(gameId, 'steal');
  await settled(first);

  await signIn(second.core, 'casey@example.com');
  await second.core.refresh();
  await settled(second);

  await first.core.endGame(gameId, { teamScore: 41, opponentScore: 37 });
  await settled(first, second);
  await second.core.refresh();
  await settled(second);
  expect((await second.core.gameFeed(athleteId)).games.map((game) => game.id)).toEqual([gameId]);
});

test('accepting an Invite resolves to the Athlete’s name, and the Athlete is on the invitee’s Phone', async () => {
  const db = await schemaDatabase();
  const owner = phone(db);
  const member = phone(db);

  await signIn(owner.core, 'casey@example.com');
  const athleteId = await owner.core.addAthlete({ name: 'Casey' });
  await settled(owner);
  const token = await owner.core.createInvite(athleteId);

  await signIn(member.core, 'sam@example.com');
  expect(await member.core.acceptInvite(token)).toBe('Casey');
  expect(await member.inspect.athletes.get(athleteId)).toMatchObject({ id: athleteId, name: 'Casey' });
});

test('the Owner removes a Member: its next download lists the Athlete by name, and the OK clears it', async () => {
  const db = await schemaDatabase();
  const owner = phone(db);
  const member = phone(db);

  await signIn(owner.core, 'casey@example.com');
  const athleteId = await owner.core.addAthlete({ name: 'Casey' });
  await settled(owner);
  const token = await owner.core.createInvite(athleteId);

  await signIn(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  await member.core.refresh();
  await settled(member);

  const [{ member_id }] = await owner.core.members(athleteId);
  await owner.core.removeMember(athleteId, member_id);
  await member.core.refresh();
  await settled(member);

  expect(await member.core.removedAthletes()).toEqual([{ id: athleteId, name: 'Casey' }]);
  await member.core.clearRemovedAthlete(athleteId);
  expect(await member.core.removedAthletes()).toEqual([]);
});

test('a Member who leaves records no removal, whether its rows were synced or still queued on the Athlete', async () => {
  const db = await schemaDatabase();
  const owner = phone(db);
  const member = phone(db);

  await signIn(owner.core, 'casey@example.com');
  const athleteId = await owner.core.addAthlete({ name: 'Casey' });
  await settled(owner);
  const token = await owner.core.createInvite(athleteId);

  await signIn(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  await member.core.refresh();
  await settled(member);

  await member.core.leave(athleteId);
  expect(await member.inspect.athletes.get(athleteId)).toBeUndefined();
  expect(await member.core.removedAthletes()).toEqual([]);
});

test('a Member who leaves with rows still queued on the Athlete drops it and records no removal', async () => {
  const db = await schemaDatabase();
  const owner = phone(db);
  const member = phone(db);

  await signIn(owner.core, 'casey@example.com');
  const athleteId = await owner.core.addAthlete({ name: 'Casey' });
  await settled(owner);
  const token = await owner.core.createInvite(athleteId);

  await signIn(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  await member.core.refresh();
  await settled(member);
  const gameId = await member.core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-30', sport: 'basketball', periodFormat: 'quarters' });
  await settled(member);

  // the Owner removes the Member first, so the server refuses the rows this phone records next
  const [{ member_id }] = await owner.core.members(athleteId);
  await owner.core.removeMember(athleteId, member_id);
  await member.core.recordTile(gameId, 'steal');
  await member.core.flush();
  expect((await member.core.sync()).notSynced).toBeGreaterThan(0);

  await member.core.leave(athleteId);
  expect(await member.inspect.athletes.get(athleteId)).toBeUndefined();
  expect(await member.core.removedAthletes()).toEqual([]);
});

test('a Member starts a Season, and the Owner\'s Phone holds it after Sync', async () => {
  const db = await schemaDatabase();
  const owner = phone(db);
  const member = phone(db);

  await signIn(owner.core, 'casey@example.com');
  const athleteId = await owner.core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  await settled(owner);
  const token = await owner.core.createInvite(athleteId);

  await signIn(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  await member.core.refresh();
  await settled(member);

  // a start on the 1st is current in any time zone, where the clock reads the 29th or the 30th
  const id = await member.core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-01', jerseyNumber: '7' });
  await settled(member);
  await owner.core.refresh();
  await settled(owner);

  expect(await owner.inspect.seasons.get(id)).toMatchObject({ athlete_id: athleteId, sport: 'basketball', start_date: '2026-10-01', jersey_number: '7' });
  expect((await owner.core.home()).athlete?.numbers.basketball).toBe('7');
});

test('after the Owner deletes their Account, the Member who inherits the Athlete still holds its Season after Sync', async () => {
  const db = await schemaDatabase();
  const owner = phone(db);
  const member = phone(db);

  await signIn(owner.core, 'casey@example.com');
  const athleteId = await owner.core.addAthlete({ name: 'Casey' });
  const id = await owner.core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-01', jerseyNumber: '7' });
  await settled(owner);
  const token = await owner.core.createInvite(athleteId);

  await signIn(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  await member.core.refresh();
  await settled(member);
  expect(await member.inspect.seasons.get(id)).toMatchObject({ jersey_number: '7' });

  await owner.core.deleteAccount();
  await member.core.refresh();
  await settled(member);

  expect(await member.inspect.seasons.get(id)).toMatchObject({ jersey_number: '7' });
  // the Athlete now belongs to the Member's own Account, so the Season it starts next uploads
  const account = await member.core.phoneAccount();
  expect(account).toMatchObject({ state: 'signed-in' });
  expect(await member.inspect.athletes.get(athleteId)).toMatchObject({ owner_id: (account as { id: string }).id });

  // a Phone that holds nothing reads the Season and the Athlete from the server, so both survived the deletion there
  const fresh = phone(db);
  await signIn(fresh.core, 'sam@example.com');
  await settled(fresh);
  expect(await fresh.inspect.seasons.get(id)).toMatchObject({ jersey_number: '7' });
  expect(await fresh.inspect.athletes.get(athleteId)).toMatchObject({ owner_id: (account as { id: string }).id });

  await member.core.startSeason({ athleteId, sport: 'softball', startDate: '2026-10-02', jerseyNumber: '3' });
  await settled(member);
});

// a Phone whose clock the test moves: a download takes a row only when its edit is strictly later (ADR 0001)
function phoneAt(db: PGlite, at: string) {
  const name = `supabase-scenario-${++stores}`;
  const server = createSupabaseServer(supabaseDouble(db));
  const clock = { at };
  const core = createAppCore({ clock: () => new Date(clock.at), store: openStore(name), server });
  return { core, inspect: openStore(name), clock };
}

test("a Member's Phone edits and then removes a Season, and the Owner's Phone shows each result after Sync", async () => {
  const db = await schemaDatabase();
  const owner = phone(db);
  const member = phoneAt(db, '2026-10-30T19:00:00Z');

  await signIn(owner.core, 'casey@example.com');
  const athleteId = await owner.core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const id = await owner.core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-01', jerseyNumber: '7' });
  await settled(owner);
  const token = await owner.core.createInvite(athleteId);

  await signIn(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  await member.core.refresh();
  await settled(member);

  await member.core.editSeason({ id, startDate: '2026-09-15', jerseyNumber: '9' });
  await settled(member);
  await owner.core.refresh();
  await settled(owner);
  expect(await owner.inspect.seasons.get(id)).toMatchObject({ start_date: '2026-09-15', jersey_number: '9' });
  expect((await owner.core.home()).athlete?.numbers.basketball).toBe('9');

  // the removal is stamped later than the edit, so the Owner's download takes it
  member.clock.at = '2026-10-30T20:00:00Z';
  await member.core.removeSeason(id);
  await settled(member);
  await owner.core.refresh();
  await settled(owner);
  expect((await owner.core.home()).athlete?.numbers.basketball).toBe('12');
  expect((await owner.core.seasons(athleteId)).filter((entry) => entry.id !== undefined)).toEqual([]);
});

test("an edit stamped after another Phone's removal brings the Season back on every Phone, and a removal stamped after an edit hides it on every Phone", async () => {
  const db = await schemaDatabase();
  const owner = phoneAt(db, '2026-10-30T10:00:00Z');
  const member = phoneAt(db, '2026-10-30T11:00:00Z');
  const fresh = phoneAt(db, '2026-10-30T15:00:00Z');

  await signIn(owner.core, 'casey@example.com');
  const athleteId = await owner.core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const id = await owner.core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-01', jerseyNumber: '7' });
  await settled(owner);
  const token = await owner.core.createInvite(athleteId);

  await signIn(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  await member.core.refresh();
  await settled(member);

  // the Member removes the Season at 11:00; the Owner has not synced, and edits it at 12:00
  await member.core.removeSeason(id);
  await settled(member);
  owner.clock.at = '2026-10-30T12:00:00Z';
  await owner.core.editSeason({ id, startDate: '2026-10-01', jerseyNumber: '8' });
  await settled(owner);

  await member.core.refresh();
  await owner.core.refresh();
  await settled(member, owner);
  await signIn(fresh.core, 'casey@example.com');
  for (const { core } of [member, owner, fresh]) {
    expect((await core.home()).athlete?.numbers.basketball).toBe('8');
    expect(await core.seasons(athleteId)).toEqual(expect.arrayContaining([expect.objectContaining({ id, startDate: '2026-10-01', number: '8' })]));
  }

  // a softball Season: the Member edits its number at 13:00, and the Owner, not yet synced, removes it at 14:00
  owner.clock.at = '2026-10-30T12:30:00Z';
  const softball = await owner.core.startSeason({ athleteId, sport: 'softball', startDate: '2026-10-02', jerseyNumber: '5' });
  await settled(owner);
  await member.core.refresh();
  await settled(member);
  member.clock.at = '2026-10-30T13:00:00Z';
  await member.core.editSeason({ id: softball, startDate: '2026-10-02', jerseyNumber: '3' });
  await settled(member);
  owner.clock.at = '2026-10-30T14:00:00Z';
  await owner.core.removeSeason(softball);
  await settled(owner);

  await member.core.refresh();
  await owner.core.refresh();
  await settled(member, owner);
  const second = phoneAt(db, '2026-10-30T15:00:00Z');
  await signIn(second.core, 'casey@example.com');
  for (const { core } of [member, owner, second]) {
    expect((await core.seasons(athleteId)).filter((entry) => entry.sport === 'softball' && entry.id !== undefined)).toEqual([]);
    expect((await core.home()).athlete?.numbers.softball).toBe('12');
  }
});

// the Owner starts a Season, and its stored row is then left the way a build from before removals left it: no removed value.
// The Member accepts the Invite and holds the Season; the Owner's Phone stays un-synced from here on.
async function ownerStartsAndMemberHolds(db: PGlite) {
  const owner = phoneAt(db, '2026-10-30T10:00:00Z');
  const member = phoneAt(db, '2026-10-30T11:00:00Z');
  const fresh = phoneAt(db, '2026-10-30T15:00:00Z');

  await signIn(owner.core, 'casey@example.com');
  const athleteId = await owner.core.addAthlete({ name: 'Casey', jerseyNumber: '12' });
  const id = await owner.core.startSeason({ athleteId, sport: 'basketball', startDate: '2026-10-01', jerseyNumber: '7' });
  await settled(owner);
  await owner.inspect.seasons.where('id').equals(id).modify((row) => {
    delete row.removed;
  });
  expect(await owner.inspect.seasons.get(id)).not.toHaveProperty('removed');
  const token = await owner.core.createInvite(athleteId);

  await signIn(member.core, 'sam@example.com');
  await member.core.acceptInvite(token);
  await member.core.refresh();
  await settled(member);
  return { owner, member, fresh, athleteId, id };
}

test("a Season a Phone holds from before removals, with no removed value, is brought back by its later edit on every Phone", async () => {
  const db = await schemaDatabase();
  const { owner, member, fresh, athleteId, id } = await ownerStartsAndMemberHolds(db);

  // the Member removes the Season at 11:00; the Owner, not yet synced, edits it at 12:00
  await member.core.removeSeason(id);
  await settled(member);
  owner.clock.at = '2026-10-30T12:00:00Z';
  await owner.core.editSeason({ id, startDate: '2026-10-01', jerseyNumber: '8' });
  await settled(owner);

  await member.core.refresh();
  await owner.core.refresh();
  await settled(member, owner);
  await signIn(fresh.core, 'casey@example.com');
  for (const { core } of [member, owner, fresh]) {
    expect((await core.home()).athlete?.numbers.basketball).toBe('8');
    expect(await core.seasons(athleteId)).toEqual(expect.arrayContaining([expect.objectContaining({ id, startDate: '2026-10-01', number: '8' })]));
  }
});

test("a Season a Phone holds from before removals, with no removed value, is hidden on the Owner's Phone when a Member removes it and the Owner does not edit", async () => {
  const db = await schemaDatabase();
  const { owner, member, athleteId, id } = await ownerStartsAndMemberHolds(db);

  await member.core.removeSeason(id);
  await settled(member);
  await owner.core.refresh();
  await settled(owner);
  expect((await owner.core.home()).athlete?.numbers.basketball).toBe('12');
  expect((await owner.core.seasons(athleteId)).filter((entry) => entry.id !== undefined)).toEqual([]);
});

test('a Correction syncs through the real schema: nothing is refused, and the server holds the Retraction, the made 3 in an earlier Period and the new End Game', async () => {
  const db = await schemaDatabase();
  const owner = phone(db);
  await signIn(owner.core, 'casey@example.com');
  const athleteId = await owner.core.addAthlete({ name: 'Casey' });
  const gameId = await owner.core.startGame({ athleteId, opponentName: 'Hawks', gameDate: '2026-10-30', sport: 'basketball', periodFormat: 'quarters' });
  const miss = await owner.core.recordShot(gameId, { x: 10, y: 40, value: 3, made: false });
  await owner.core.nextPeriod(gameId);
  await owner.core.endGame(gameId, { teamScore: 40, opponentScore: 38 });
  await settled(owner);

  // the missed 3 is removed, a made 3 is added to Period 1, and the Final Score moves up by 3
  await owner.core.correctGame(gameId, {
    opponentName: 'Hawks',
    gameDate: '2026-10-30',
    final: { team: 43, opponent: 38 },
    removed: [miss.id],
    added: [{ period: 1, type: 'shot', x: 10, y: 40, value: 3, made: true }],
  });
  await settled(owner);
  expect(await owner.core.sync()).toEqual({ notSynced: 0, refused: false });

  const rows = (
    await db.query<{ type: string; period: number; retracts_id: string | null; shot_value: number | null; made: boolean | null; team_score: number | null; opponent_score: number | null }>(
      'select type, period, retracts_id, shot_value, made, team_score, opponent_score from events where game_id = $1 order by seq',
      [gameId],
    )
  ).rows;
  expect(rows.slice(-3)).toEqual([
    expect.objectContaining({ type: 'retraction', period: 1, retracts_id: miss.id }),
    expect.objectContaining({ type: 'shot', period: 1, shot_value: 3, made: true }),
    expect.objectContaining({ type: 'game_end', period: 2, team_score: 43, opponent_score: 38 }),
  ]);
});
