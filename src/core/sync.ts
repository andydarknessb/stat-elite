import type { Table } from 'dexie';
import type { AthleteRow, EventRow, GameRow, OutboxRow, SeasonRow, Store } from './store';
import { RowRefused, type Server, type SyncedTable, type UploadRow } from './server';
import type { createPhoneAccount } from './phoneAccount';
import type { createOtherPhones } from './otherPhones';
import { labelled } from './words';

/** Settings key: the seq of the row the server last refused. Home's Refused Row notice reads it while that row still waits (#208, #237). */
const REFUSED_ROW = 'refusedRow';
const NOT_SYNCED = 'Not everything on this Athlete has synced yet';
/** What Sign out says when the phone is not cleared: rows still queued, or the server refuses or cannot be reached. */
export const SIGN_OUT_REFUSED = 'Could not sign out. Wait for everything to sync and check the connection, then try again.';

// The phone keeps its own columns of a downloaded row, whatever more the server sends.
const pick = <T, K extends keyof T>(row: T, keys: K[]): Pick<T, K> => Object.fromEntries(keys.map((key) => [key, row[key]])) as Pick<T, K>;
const athleteOf = (row: AthleteRow): AthleteRow => pick(row, ['id', 'owner_id', 'name', 'jersey_number', 'created_at', 'updated_at']);
const gameOf = (row: GameRow): GameRow =>
  pick(row, ['id', 'athlete_id', 'sport', 'period_format', 'opponent_name', 'game_date', 'created_at', 'updated_at', 'recorded_by', 'totals', 'removed', 'three_pointers']);
const seasonOf = (row: SeasonRow): SeasonRow =>
  pick(row, ['id', 'athlete_id', 'sport', 'start_date', 'jersey_number', 'created_at', 'updated_at', 'removed']);
const eventOf = (row: EventRow): EventRow =>
  pick(row, [
    'id', 'game_id', 'seq', 'client_ts', 'period', 'type', 'retracts_id', 'court_x', 'court_y', 'shot_value', 'made', 'team_score', 'opponent_score', 'outcome', 'rbi', 'pitch', 'base', 'stolen',
  ]);

// the downloaded rows the phone does not hold yet, given what the store already has under their ids
const lacking = <T>(rows: T[], held: (T | undefined)[]): T[] => rows.filter((_, i) => held[i] === undefined);
// latest edit wins (ADR 0001): a downloaded Athlete, Game or Season replaces the phone's copy only when its edit is later
const later = (row: { updated_at: string }, held?: { updated_at: string }) =>
  !held || Date.parse(row.updated_at) > Date.parse(held.updated_at);

/** Sync (GLOSSARY: Sync): the Outbox, the upload, the download and the rule that one of them runs at a time, with what must upload or download before a command's step. */
export function createSync({ store, server, phone, others, chooseOpening }: {
  store: Store;
  server: Server;
  phone: ReturnType<typeof createPhoneAccount>;
  others: ReturnType<typeof createOtherPhones>;
  chooseOpening: () => Promise<void>;
}) {
  // Every write queues its row for upload in the same transaction (ADR 0001), then tries to upload. The Game table is always in scope, since append reads the Game (ADR 0005).
  const write = async <T>(tables: Table[], scope: () => Promise<T>): Promise<T> => {
    const result = await store.transaction('rw', [...new Set([...tables, store.games, store.outbox])], scope);
    void flush();
    return result;
  };
  const queue = (table: SyncedTable, id: string) => store.outbox.add({ table, id });

  // the row an outbox entry names, as it is now, and the id of its Athlete: a Game names its Athlete, an Event its Game
  const loadRow = async ({ table, id }: OutboxRow): Promise<{ row: UploadRow; athleteId?: string } | undefined> => {
    if (table === 'athletes') {
      const athlete = await store.athletes.get(id);
      return athlete && { row: athlete, athleteId: id };
    }
    if (table === 'games') {
      const game = await store.games.get(id);
      return game && { row: game, athleteId: game.athlete_id };
    }
    if (table === 'seasons') {
      const season = await store.seasons.get(id);
      return season && { row: season, athleteId: season.athlete_id };
    }
    const event = await store.events.get(id);
    return event && { row: event, athleteId: (await store.games.get(event.game_id))?.athlete_id };
  };

  // the tables a download or a drop writes together, so each runs in one transaction over them
  const phoneRows = [store.athletes, store.athletePhotos, store.games, store.events, store.seasons, store.settings];
  // drops Athletes the phone no longer shares: their Games, Events, Seasons, photo and marker go with them
  const dropAthletes = async (ids: string[]) => {
    const gone = new Set(await store.games.where('athlete_id').anyOf(ids).primaryKeys());
    await store.events.filter((e) => gone.has(e.game_id)).delete();
    await store.games.bulkDelete([...gone]);
    await store.seasons.where('athlete_id').anyOf(ids).delete();
    await store.athletePhotos.bulkDelete(ids);
    await store.athletes.bulkDelete(ids);
    await others.forgetAthletes(ids, [...gone]);
  };

  // clears every table on this phone, as a sign-out or a deletion leaves it
  const clearPhone = () => store.transaction('rw', store.tables, () => Promise.all(store.tables.map((table) => table.clear())));
  // uploads one queued row as it is now; false when the server does not take it, and the row stays queued.
  // A refusal (RowRefused) is recorded for Home by its row's seq; a dropped connection is not one, so it records nothing.
  const sendEntry = async (entry: OutboxRow): Promise<boolean> => {
    const loaded = await loadRow(entry);
    if (!loaded) {
      await store.outbox.delete(entry.seq!);
      return true;
    }
    const athlete = await store.athletes.get(loaded.athleteId ?? '');
    try {
      await server.upload(entry.table, { ...loaded.row, owner_id: athlete?.owner_id });
    } catch (error) {
      // shortcut: one seq is kept, so a refused row that lands while an earlier one still waits clears the notice until the next drain, upgrade with a set of refused seqs
      if (error instanceof RowRefused) await store.settings.put({ key: REFUSED_ROW, value: String(entry.seq) });
      return false;
    }
    await store.outbox.delete(entry.seq!);
    return true;
  };
  const queuedOn = async (athleteId: string) => {
    for (const entry of await store.outbox.toArray()) {
      if ((await loadRow(entry))?.athleteId === athleteId) return true;
    }
    return false;
  };

  // Brings the account's rows down: Athletes, Games and Seasons the phone lacks or holds an older edit of, Events it lacks.
  // Fetched before the transaction, since Dexie cannot span the network. Nothing here is queued for upload.
  // `leaving` is the Athlete a Member's own Leave drops: its drop records no removal.
  // shortcut: every visible Event is fetched on each sign-in, launch and reconnect, not only the missing ones, fine for one child's Games; upgrade with a per-Game seq cursor when a season's Events get slow to fetch
  const bringDown = async (leaving?: string) => {
    const before = await server.session();
    const [athletes, games, events, seasons] = await Promise.all([
      server.download('athletes'),
      server.download('games'),
      server.download('events'),
      server.download('seasons'),
    ]);
    // the Members of each Athlete this account owns, read before the session check below: a Session that ends during a read reads as none, and the check drops it
    const owned = before === undefined ? [] : athletes.filter((a) => a.owner_id === before);
    const memberReads = await Promise.all(
      owned.map(async (athlete) => ({
        athlete,
        members: await server.members(athlete.id).catch((error: unknown) => {
          console.error(error);
          return undefined;
        }),
      })),
    );
    // Athletes are dropped or marked only for an account signed in both before and after the downloads: a signed-out or lapsed session drops none
    const me = before !== undefined && before === (await server.session()) ? before : undefined;
    await store.transaction('rw', phoneRows, async () => {
      // a shared Athlete the server no longer sends was shared with this phone, so its Owner removed this account or it left (ADR 0004).
      // An Athlete this phone made is never marked, so a sign-in as another account cannot delete its unsynced rows.
      const sent = new Set(athletes.map((a) => a.id));
      const departed = me === undefined ? [] : (await others.sharedAthletes(me)).filter((id) => !sent.has(id));
      if (departed.length > 0) {
        const dropped = (await store.athletes.bulkGet(departed)).filter((a): a is AthleteRow => a !== undefined);
        await dropAthletes(departed);
        await others.markRemoved(dropped.filter((a) => a.id !== leaving));
      }
      // an Athlete the server sends again is not removed any more, so a line still waiting for its OK goes
      await others.clearRemoved(athletes.map((a) => a.id));
      if (me !== undefined) {
        await others.markShared(athletes.filter((a) => a.owner_id !== me).map((a) => a.id), me);
        for (const { athlete, members } of memberReads) if (members) await others.keepMembers(athlete, members.map(labelled));
      }
      const athleteRows = athletes.map(athleteOf);
      const athleteHeld = await store.athletes.bulkGet(athleteRows.map((r) => r.id));
      // ownership moves only on the server (ADR 0004), so a held Athlete takes the server's owner even when its own edit is not newer
      for (const [i, row] of athleteRows.entries()) {
        const held = athleteHeld[i];
        if (held && held.owner_id !== row.owner_id) await store.athletes.update(row.id, { owner_id: row.owner_id });
      }
      await store.athletes.bulkPut(athleteRows.filter((r, i) => later(r, athleteHeld[i])));
      const gameRows = games.map(gameOf);
      const gameHeld = await store.games.bulkGet(gameRows.map((r) => r.id));
      // a Game this phone lacks was recorded by another phone (ADR 0009), so it is marked; a row the phone holds never is
      await others.markReceived(lacking(gameRows, gameHeld).map((r) => r.id));
      await store.games.bulkPut(gameRows.filter((r, i) => later(r, gameHeld[i])));
      // a Season is not a recording, so it is never marked received
      const seasonRows = seasons.map(seasonOf);
      const seasonHeld = await store.seasons.bulkGet(seasonRows.map((r) => r.id));
      await store.seasons.bulkPut(seasonRows.filter((r, i) => later(r, seasonHeld[i])));
      // an Event never changes, so the phone takes only the ones it lacks
      const eventRows = events.map(eventOf);
      await store.events.bulkAdd(lacking(eventRows, await store.events.bulkGet(eventRows.map((r) => r.id))));
      // only a download that confirmed the session counts: an unconfirmed one may have come back empty (ADR 0007), so it chooses nothing either
      if (me !== undefined) {
        await chooseOpening();
        await phone.confirmDownload(me);
      }
    });
  };

  /** One download in its turn: it waits for any task in flight, as the one-at-a-time rule asks. */
  const download = () => exclusive(bringDown);

  // Uploads in sequence order, each row as it is now. A row the server cannot take stays queued, and so do the rows behind it.
  // shortcut: a row the server refuses holds up every row behind it until someone fixes it, upgrade when a row behind it should upload past the refusal
  const drain = async () => {
    const owner = await server.session();
    if (!owner) {
      await phone.noteEndedSession();
      return;
    }
    await phone.remember(owner);
    // a sign-in downloads before anything uploads, so the server's newer copies land before this phone's older ones go up
    if (await phone.needsDownload(owner)) {
      try {
        await bringDown();
        await phone.markDownloaded(owner);
      } catch (error) {
        // the marker stays unset, so the next flush tries again; uploads go on, and the server keeps the later edit either way
        console.error(error);
      }
    }
    // signing in makes the account the Owner of the phone's Athletes
    await store.athletes
      .toCollection()
      .filter((a) => a.owner_id === undefined)
      .modify({ owner_id: owner });
    // a Game recorded before sign-in takes its Recorder now, while it still waits to upload; a downloaded Game is not this phone's
    const waiting = (await store.outbox.toArray()).flatMap((entry) => (entry.table === 'games' ? [entry.id] : []));
    await store.games
      .where('id')
      .anyOf(waiting)
      .and((g) => g.recorded_by === undefined)
      .modify({ recorded_by: owner });
    for (const entry of await store.outbox.orderBy('seq').toArray()) {
      if (!(await sendEntry(entry))) return;
    }
  };
  // one task at a time, each starting after the one before it has finished: a drain, or the account's deletion
  let draining: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const run = draining.then(task);
    draining = run.catch(console.error);
    return run;
  };
  const after = (task: () => Promise<void>): Promise<void> => exclusive(task).catch(console.error);
  const flush = () => after(drain);
  // launch and reconnect: the download runs again, after any drain in flight, then the queue uploads (ADR 0004)
  const refresh = () =>
    after(async () => {
      await phone.forgetDownload();
      await drain();
    });

  /** The first download of a sign-in (ADR 0007): rejects unless the download confirms this phone's session. */
  function firstDownload(): Promise<void> {
    return exclusive(async () => {
      await bringDown();
      if (!(await phone.downloadConfirmed())) {
        throw new Error('The Athletes were not downloaded: the session could not be confirmed');
      }
    });
  }

  /** Makes the signed-in account a Member of the Invite's Athlete and brings its rows down; resolves to the Athlete's id (ADR 0004). */
  async function acceptInvite(token: string): Promise<string> {
    // cleared first, so a download that fails after the accept is retried by the next flush
    await phone.forgetDownload();
    const athleteId = await server.acceptInvite(token);
    await exclusive(bringDown);
    return athleteId;
  }

  /** A Member leaves an Athlete: its queued rows upload first, then the Athlete drops from this phone (ADR 0004). */
  async function leave(athleteId: string): Promise<void> {
    // once the membership is gone the server refuses this phone's rows on the Athlete, so they upload first and the leave waits for them
    await flush();
    // this Athlete's rows go up past other Athletes' rows the server refuses, which stay queued
    for (const entry of await store.outbox.orderBy('seq').toArray()) {
      if ((await loadRow(entry))?.athleteId === athleteId) await sendEntry(entry);
    }
    if (await queuedOn(athleteId)) {
      // a removed Member's download no longer sends the Athlete, so it drops it; if the download fails, the rows still wait
      try {
        // queued like a drain, so a deletion that starts meanwhile waits for it and it cannot refill the phone
        await exclusive(() => bringDown(athleteId));
      } catch {
        throw new Error(NOT_SYNCED);
      }
      if (await store.athletes.get(athleteId)) throw new Error(NOT_SYNCED);
      return;
    }
    await server.leave(athleteId);
    // the drop may take the chosen Athlete, so the Phone chooses again in the same transaction
    await store.transaction('rw', phoneRows, async () => {
      await dropAthletes([athleteId]);
      await chooseOpening();
    });
    void flush();
  }

  /** Signs this phone out once its queue has uploaded; a queued row or a server refusal keeps the phone as it is. */
  async function signOut(): Promise<void> {
    // as leave does, the queue uploads first; a row the server refuses stays queued and refuses the sign-out
    await flush();
    return exclusive(async () => {
      if ((await store.outbox.count()) > 0) throw new Error(SIGN_OUT_REFUSED);
      try {
        await server.signOut();
      } catch {
        throw new Error(SIGN_OUT_REFUSED);
      }
      await clearPhone();
    });
  }

  /** Deletes the account on the server and clears this phone; an Account the phone cannot reach refuses. */
  function deleteAccount(): Promise<void> {
    return exclusive(async () => {
      const live = await server.session();
      // a remembered Account with no live session may still exist on the server, so this refuses rather than clear the phone, unless the server ended its session: then it clears without a server call
      await phone.refuseIfUnreachable(live);
      // a phone not signed in has no account on the server, so only its own rows go
      if (live !== undefined) await server.deleteAccount();
      await clearPhone();
    });
  }

  /** The sync badge's read: the rows that live only on this phone, and whether the server refused one. It awaits only the store. */
  async function status(): Promise<{ notSynced: number; refused: boolean }> {
    const pending = await store.outbox.toArray();
    // the notice holds only while the refused row is still queued: its landing or its drop from the Outbox ends it
    const refusedSeq = (await store.settings.get(REFUSED_ROW))?.value;
    return {
      notSynced: new Set(pending.map(({ table, id }) => `${table}:${id}`)).size,
      refused: pending.some(({ seq }) => String(seq) === refusedSeq),
    };
  }

  return { write, queue, flush, refresh, status, download, firstDownload, acceptInvite, leave, signOut, deleteAccount };
}
