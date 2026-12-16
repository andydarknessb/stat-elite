import Dexie, { type EntityTable } from 'dexie';
import type { SyncedTable } from './server';

// Rows use the column names the migrations in supabase/migrations/ give, so the outbox (#9) can upload them as they are.
// They have no owner_id until sign-in makes the account their Owner.

export interface AthleteRow {
  id: string;
  /** The Owner's account: set at sign-in, so a row has none until then. */
  owner_id?: string;
  name: string;
  jersey_number: string | null;
  created_at: string;
  updated_at: string;
}

/** A photo lives in its own table so the Athlete row the outbox uploads never carries it (plan: photos stay on the phone). */
// Stored as bytes: WebKit refuses a Blob in an ephemeral IndexedDB (#217). A row a Phone stored before that holds the Blob in `photo`.
export interface AthletePhotoRow {
  athlete_id: string;
  bytes?: ArrayBuffer;
  type?: string;
  photo?: Blob;
}

/** Made of attempted for one kind of attempt: a Shot by value, or a Free Throw (GLOSSARY: Shot, Free Throw). */
export interface MadeAttempted {
  made: number;
  attempted: number;
}

/** A Backlogged Game's Totals (ADR 0005): the Final Score, and the counts of a basketball Game or a batting Game. */
export type GameTotals = { team: number; opponent: number } & (
  | { shots: Record<2 | 3, MadeAttempted>; freeThrows: MadeAttempted; tiles: Record<TileEventType, number> }
  | { outcomes: Record<Outcome, number>; rbi: number; runs: number; steals: number }
);

export interface GameRow {
  id: string;
  athlete_id: string;
  /** The Recorder's account: set at sign-in for a Game recorded before it; null once that account is deleted (ADR 0004). */
  recorded_by?: string | null;
  sport: 'basketball' | 'softball' | 'baseball';
  period_format: 'halves' | 'quarters' | 'eighths' | 'innings';
  opponent_name: string;
  game_date: string;
  created_at: string;
  updated_at: string;
  /** A Backlogged Game's Totals; a Game with Events has none (ADR 0005). */
  totals?: GameTotals | null;
  /** Set when the Recorder removes a finished Game: every phone hides it, and its row stays (ADR 0006, ADR 0008). */
  removed?: boolean;
  /** False when the Game has Three-Pointers off; a Game without it has them on (GLOSSARY: Three-Pointers). */
  three_pointers?: boolean;
}

/** A started Season (ADR 0011). `start_date` is `YYYY-MM-DD`; the first Season has no row. */
export interface SeasonRow {
  id: string;
  athlete_id: string;
  sport: GameRow['sport'];
  start_date: string;
  jersey_number: string | null;
  created_at: string;
  updated_at: string;
  /** Set when a started Season is removed: every phone hides it, and its row stays (ADR 0006). */
  removed?: boolean;
}

export const TILE_EVENT_TYPES = ['reb_off', 'reb_def', 'assist', 'steal', 'block', 'turnover', 'foul'] as const;
export type TileEventType = (typeof TILE_EVENT_TYPES)[number];

/** How a Plate Appearance ended (GLOSSARY: Outcome). Matches the outcome check in the migrations. */
export const OUTCOMES = [
  'single',
  'double',
  'triple',
  'home_run',
  'walk',
  'hit_by_pitch',
  'reached_on_error',
  'fielders_choice',
  'strikeout',
  'ground_out',
  'fly_out',
  'line_out',
  'sac_fly',
  'sac_bunt',
] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** One Pitch thrown during a Plate Appearance (GLOSSARY: Pitch). Matches the pitch check in the migrations. */
export const PITCHES = ['ball', 'called_strike', 'swinging_strike', 'foul'] as const;
export type Pitch = (typeof PITCHES)[number];

/** Where the Athlete on base moves: 2nd, 3rd, Scored (home) or Out (GLOSSARY: Baserunning). Matches the base check in the migrations. */
export const BASES = ['second', 'third', 'home', 'out'] as const;
export type BaseMove = (typeof BASES)[number];

export interface EventRow {
  id: string;
  game_id: string;
  seq: number;
  client_ts: string;
  period: number;
  /** A Period start: the Event that opens a Period, and carries it (GLOSSARY: Period). */
  type: TileEventType | 'shot' | 'free_throw' | 'sub_in' | 'sub_out' | 'score' | 'game_end' | 'retraction' | 'period_start' | 'plate_appearance' | 'pitch' | 'baserunning';
  /** The Event a Retraction cancels; null on every other Event. */
  retracts_id: string | null;
  /** A Shot's spot on the half court, each axis 0–100; null on every other Event. */
  court_x: number | null;
  court_y: number | null;
  /** A Shot's value, 2 or 3; null on every other Event. */
  shot_value: 2 | 3 | null;
  /** A Shot's or Free Throw's result: made or missed; null on every other Event. */
  made: boolean | null;
  /** A Score Snapshot's absolute scores, on 'score' and 'game_end' Events; null on every other Event. */
  team_score: number | null;
  opponent_score: number | null;
  /** A Plate Appearance's Outcome and RBI count (0–4); null on every other Event. */
  outcome: Outcome | null;
  rbi: number | null;
  /** A Pitch's result, on 'pitch' Events; null on every other Event. */
  pitch: Pitch | null;
  /** Where the Athlete on base moved, and whether it was a steal, on 'baserunning' Events; null on every other Event. */
  base: BaseMove | null;
  stolen: boolean | null;
}

/** A row waiting for upload. It names the row, not a copy: the outbox reads the row as it is when it uploads. */
export interface OutboxRow {
  seq?: number;
  table: SyncedTable;
  id: string;
}

/** The phone's local store: one Dexie (IndexedDB) database. */
export type Store = Dexie & {
  athletes: EntityTable<AthleteRow, 'id'>;
  athletePhotos: EntityTable<AthletePhotoRow, 'athlete_id'>;
  games: EntityTable<GameRow, 'id'>;
  events: EntityTable<EventRow, 'id'>;
  seasons: EntityTable<SeasonRow, 'id'>;
  /** Phone-only settings, never uploaded: the Athlete Home shows. */
  settings: EntityTable<{ key: string; value: string }, 'key'>;
  /** Rows not yet uploaded, in the order they were written (ADR 0001). */
  outbox: EntityTable<OutboxRow, 'seq'>;
};

export function openStore(name = 'stat-elite'): Store {
  const db = new Dexie(name) as Store;
  db.version(1).stores({
    athletes: 'id, created_at',
    games: 'id, athlete_id',
    events: 'id, &[game_id+seq]',
  });
  db.version(2).stores({
    athletePhotos: 'athlete_id',
    settings: 'key',
  });
  db.version(3)
    .stores({ outbox: '++seq' })
    // rows recorded before the outbox existed queue now, Athletes first, so the first sign-in uploads them (ADR 0001)
    .upgrade(async (tx) => {
      const athletes = await tx.table('athletes').toArray();
      const games = await tx.table('games').toArray();
      const events = await tx.table('events').orderBy('[game_id+seq]').toArray();
      await tx.table('outbox').bulkAdd([
        ...athletes.map(({ id }) => ({ table: 'athletes', id })),
        ...games.map(({ id }) => ({ table: 'games', id })),
        ...events.map(({ id }) => ({ table: 'events', id })),
      ]);
    });
  db.version(4).stores({ seasons: 'id, athlete_id' });
  return db;
}
