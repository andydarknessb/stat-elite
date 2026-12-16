import type { AthleteFate, FeedGame, Line, LiveGame, Zone } from './appCore';
import type { Batting, StrikeKind, Undoable, UndoableType } from './eventLog';
import type { BaseMove, Outcome, Pitch, TileEventType } from './store';
import type { MemberRow } from './server';

/** The basketball tile Events' labels, on the live screen and in the Totals form. */
export const TILE_LABELS: Record<TileEventType, string> = {
  reb_off: 'OREB',
  reb_def: 'DREB',
  assist: 'AST',
  steal: 'STL',
  block: 'BLK',
  turnover: 'TO',
  foul: 'FOUL',
};

/** Labels for every Event Undo can retract, except a Free Throw or Shot, which name their result, and a Period start, which names its sport (see undoLabel). */
export const EVENT_LABELS: Record<Exclude<UndoableType, 'free_throw' | 'shot' | 'period_start'>, string> = {
  ...TILE_LABELS,
  sub_in: 'Sub In',
  sub_out: 'Sub Out',
  score: 'Score',
  game_end: 'End Game',
  plate_appearance: 'Plate Appearance',
  pitch: 'Pitch',
  baserunning: 'Base',
};

/** Pitch button labels, in the order the plan lists them (plan: optional Pitches). */
export const PITCH_LABELS: Record<Pitch, string> = {
  ball: 'Ball',
  called_strike: 'Called strike',
  swinging_strike: 'Swinging strike',
  foul: 'Foul',
};

/** Outcome button labels, as the plan's Outcome grid names them (plan: softball/baseball Outcomes). */
export const OUTCOME_LABELS: Record<Outcome, string> = {
  single: '1B',
  double: '2B',
  triple: '3B',
  home_run: 'HR',
  walk: 'Walk',
  hit_by_pitch: 'Hit by pitch',
  reached_on_error: 'Error',
  fielders_choice: "Fielder's choice",
  strikeout: 'Strikeout',
  ground_out: 'Ground out',
  fly_out: 'Fly out',
  line_out: 'Line out',
  sac_fly: 'Sac fly',
  sac_bunt: 'Sac bunt',
};

/** A batting rate as a scorebook prints it: .333, 1.000; a dash while its denominator is zero. */
export const rateText = (rate?: number) => (rate === undefined ? '—' : rate.toFixed(3).replace(/^0/, ''));

/** An Outcome's label; a strikeout names how it was marked (GLOSSARY: Strikeout looking, Strikeout swinging). */
export const outcomeLabel = (outcome: Outcome, strikeout?: StrikeKind) =>
  outcome === 'strikeout' && strikeout ? `Strikeout ${strikeout}` : OUTCOME_LABELS[outcome];

/** Where the Athlete on base goes, as the diamond names it; a steal says so (GLOSSARY: Baserunning). */
export const BASE_LABELS: Record<BaseMove, string> = { second: '2nd', third: '3rd', home: 'Scored', out: 'Out' };
export const baseLabel = (base: BaseMove, stolen?: boolean) => `${BASE_LABELS[base]}${stolen ? ' (Stole)' : ''}`;

export const freeThrowLabel = (made?: boolean) => (made ? 'Free Throw made' : 'Free Throw missed');
export const shotLabel = (value: 2 | 3 | undefined, made?: boolean) => `${made ? 'Made' : 'Missed'} ${value}PT`;
/** A Zone in words, as the court names the place a Shot would count (GLOSSARY: Zone). */
const ZONE_LABELS: Record<Zone, string> = {
  rim: 'Rim',
  'mid-left': 'Mid-range left',
  'mid-center': 'Mid-range center',
  'mid-right': 'Mid-range right',
  'three-left': 'Three-point left',
  'three-center': 'Three-point center',
  'three-right': 'Three-point right',
};
export const zoneLabel = (zone: Zone) => ZONE_LABELS[zone];
/** A Shift's time as m:ss. */
export const clockOf = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

/** A Period's end in words: basketball advances by Next period, softball and baseball by Next inning (plan: Periods). */
export const periodStartLabel = (sport: LiveGame['sport']) => (sport === 'basketball' ? 'Next period' : 'Next inning');

export const undoLabel = (undoable: Undoable, sport: LiveGame['sport']) =>
  undoable.type === 'free_throw'
    ? freeThrowLabel(undoable.made)
    : undoable.type === 'shot'
      ? shotLabel(undoable.value, undoable.made)
      : undoable.type === 'period_start'
        ? periodStartLabel(sport)
        : undoable.base
          ? baseLabel(undoable.base, undoable.stolen)
          : undoable.pitch
            ? PITCH_LABELS[undoable.pitch]
            : undoable.outcome
              ? outcomeLabel(undoable.outcome, undoable.strikeout)
              : EVENT_LABELS[undoable.type];

/** A Game's result: the letter its badge shows and the word it reads (W Won, L Lost, T Tied). */
export const resultOf = ({ team, opponent }: { team: number; opponent: number }) =>
  team > opponent ? { letter: 'W', name: 'Won' } : team < opponent ? { letter: 'L', name: 'Lost' } : { letter: 'T', name: 'Tied' };

/** The first letter of each of the first two names, upper-cased: "Casey Jones" is CJ. */
export const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => [...word][0].toUpperCase()).join('');

/** What deleting does to one Athlete, in the words the Recorder reads before it confirms (ADR 0004). */
export const fateLine = (athlete: AthleteFate): string => {
  if (athlete.fate === 'removed') return `${athlete.name}: removed from this phone.`;
  if (athlete.fate === 'passes') return `${athlete.name}: passes to ${athlete.to}, with its Games and Events.`;
  if (athlete.fate === 'deleted') {
    return `${athlete.name}: deleted with ${athlete.games} ${athlete.games === 1 ? 'Game' : 'Games'} and their Events.`;
  }
  return `${athlete.name}: you leave it; the Games you recorded stay with it.`;
};

/** A Game's stored calendar date in words: "Thu, Nov 5", with the year when it isn't this year. Read in UTC, so no time zone moves the day. */
export const gameDateText = (stored: string, today: Date) => {
  const [year, month, day] = stored.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: year === today.getFullYear() ? undefined : 'numeric',
    timeZone: 'UTC',
  }).format(Date.UTC(year, month - 1, day));
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthOf = (date: string) => MONTHS[Number(date.slice(5, 7)) - 1];
const monthYearOf = (date: string) => `${monthOf(date)} ${date.slice(0, 4)}`;

/**
 * A Season's label from its dates (ADR 0011): "Nov 2026 to now" for the current one, "Mar to Nov 2026" for a past one within a single calendar year, "Nov 2025 to Mar 2026" across calendar years, "Before Mar 2026" for the first Season, "From Jan 2027" for one that starts after today, and "Up to now" for the first Season of a sport with no started Season. Dates are YYYY-MM-DD, and today is the phone's local date.
 */
export const seasonLabel = (season: { startDate?: string; endDate?: string }, today: string): string => {
  const { startDate, endDate } = season;
  if (!startDate) return endDate ? `Before ${monthYearOf(endDate)}` : 'Up to now';
  if (startDate > today) return `From ${monthYearOf(startDate)}`;
  if (!endDate || endDate > today) return `${monthYearOf(startDate)} to now`;
  if (startDate.slice(0, 4) === endDate.slice(0, 4)) return `${monthOf(startDate)} to ${monthYearOf(endDate)}`;
  return `${monthYearOf(startDate)} to ${monthYearOf(endDate)}`;
};

/** A count with its sign, as Plus/Minus reads: +3, 0, -2. */
export const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/** The sync badge: "All synced" at zero, else the rows that still wait only on this phone (plan: Outbox). */
export const syncText = (notSynced: number) => (notSynced === 0 ? 'All synced' : `${notSynced} not synced · saved on this phone`);

/** The totals a season or a Game shows, in words. */
const lineText = (line: Line) =>
  `${line.points} PTS · FG ${line.fg.made}/${line.fg.attempted} · FT ${line.ft.made}/${line.ft.attempted} · ${line.rebounds} REB · ${line.assists} AST`;

/** The live screen's tally: each kind of attempt made over attempted, then the Athlete's points, which count all of them. With Three-Pointers off there are no 3s to list. */
export const shotTallyText = ({ shots, freeThrows, points, threePointers }: Pick<LiveGame, 'shots' | 'freeThrows' | 'points' | 'threePointers'>) =>
  [
    `2PT ${shots[2].made}/${shots[2].attempted}`,
    ...(threePointers ? [`3PT ${shots[3].made}/${shots[3].attempted}`] : []),
    `FT ${freeThrows.made}/${freeThrows.attempted}`,
    `${points} ${points === 1 ? 'pt' : 'pts'}`,
  ].join(' · ');

/** A batting line in words: hits over At-Bats, and RBI. */
const battingText = (batting: Batting) => `H/AB ${batting.hits}/${batting.atBats} · ${batting.rbi} RBI`;

/** A Game's stat line in words: the basketball line, or on softball and baseball the batting line with its runs and stolen bases. */
export const gameLineText = (game: Pick<FeedGame, 'sport' | 'line' | 'batting' | 'baserunning'>) =>
  game.sport === 'basketball'
    ? lineText(game.line)
    : `${battingText(game.batting)} · ${game.baserunning.runs} R · ${game.baserunning.stolenBases} SB`;

/** A Member as the Owner's list shows it: named by its sign-in email, or by when it joined when none was recorded. */
export type Member = MemberRow & { label: string };
export const labelled = (member: MemberRow): Member => ({
  ...member,
  label: member.email ?? `Joined ${new Date(member.joined_at).toLocaleDateString()}`,
});
