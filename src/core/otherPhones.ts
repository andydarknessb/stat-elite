import type { Store } from './store';

/** Settings key prefix, one per Athlete another account owns and shared with this phone (ADR 0004). */
const SHARED = 'shared:';
/** Settings key prefix, one per Game this phone first received by download: another phone records it (ADR 0009). */
const RECEIVED = 'received:';
/** Settings key prefix, one per Athlete the Owner removed this account from, valued with its name: the line the phone shows until its OK (ADR 0004). */
const REMOVED = 'removed:';
/** Settings key prefix, one per Athlete this Owner's phone holds the Members of, valued with their ids and labels as the phone last saw them (ADR 0004). */
const MEMBERS = 'members:';
/** Settings key prefix, one per Member this Owner's phone saw leave an Athlete: the line it shows until its OK (ADR 0004). */
const GONE = 'gone:';
type KeptMember = { id: string; label: string };
const goneKey = (athleteId: string, memberId: string) => `${GONE}${athleteId} ${memberId}`;

/** A Member an Owner's phone saw leave one of its Athletes, named for the line that says so (ADR 0004). */
export type GoneMember = { athleteId: string; memberId: string; label: string; athleteName: string };

/** What this Phone knows about other Phones, held in its store: the five markers and an Owner's Members bookkeeping (ADR 0004, ADR 0009). */
export function createOtherPhones(store: Store) {
  /** Whether another Phone records the Game: this Phone first received it by download (ADR 0009). */
  async function isRecordedElsewhere(gameId: string): Promise<boolean> {
    return (await store.settings.get(RECEIVED + gameId)) !== undefined;
  }

  /** Refuses a Game another Phone records (ADR 0009): the one Recording Phone check. */
  async function refuseIfRecordedElsewhere(gameId: string): Promise<void> {
    if (await isRecordedElsewhere(gameId)) throw new Error('This Game is recorded on another Phone');
  }

  /** Whether another Phone records each Game, in the order given. It awaits only the store, so a live read keeps observing. */
  async function recordedElsewhere(gameIds: string[]): Promise<boolean[]> {
    return (await store.settings.bulkGet(gameIds.map((id) => RECEIVED + id))).map((row) => row !== undefined);
  }

  /** Marks Games this Phone first received by download (ADR 0009). */
  async function markReceived(gameIds: string[]): Promise<void> {
    await store.settings.bulkPut(gameIds.map((id) => ({ key: RECEIVED + id, value: 'received' })));
  }

  /** The Athletes another Account shared with this Phone, as this Account downloaded them. */
  async function sharedAthletes(me: string): Promise<string[]> {
    // a marker names the account that downloaded the Athlete, so only that account's sign-in drops it; one still holding 'shared' is from before, and counts as this account's
    return (await store.settings.where('key').startsWith(SHARED).toArray())
      .filter(({ value }) => value === me || value === 'shared')
      .map(({ key }) => key.slice(SHARED.length));
  }

  /** Marks Athletes another Account owns as shared with this Phone, naming the Account that downloaded them. */
  async function markShared(athleteIds: string[], me: string): Promise<void> {
    await store.settings.bulkPut(athleteIds.map((id) => ({ key: SHARED + id, value: me })));
  }

  /** Records the line for each Athlete the Owner removed this Account from, valued with its name. */
  async function markRemoved(athletes: { id: string; name: string }[]): Promise<void> {
    await store.settings.bulkPut(athletes.map((a) => ({ key: REMOVED + a.id, value: a.name })));
  }

  /** Clears removal lines: an Athlete the server sends again, or the line's OK. */
  async function clearRemoved(athleteIds: string[]): Promise<void> {
    await store.settings.bulkDelete(athleteIds.map((id) => REMOVED + id));
  }

  /** The removal lines this Phone holds, named, until each one's OK clears it (ADR 0004). It awaits only the store, so a live read keeps observing. */
  async function removedAthletes(): Promise<{ id: string; name: string }[]> {
    const lines = await store.settings.where('key').startsWith(REMOVED).toArray();
    return lines.map(({ key, value }) => ({ id: key.slice(REMOVED.length), name: value }));
  }

  /** An Owner's phone keeps each Athlete's Members as it last saw them: a kept one this read lacks is gone, and its line waits for OK (ADR 0004). */
  async function keepMembers(athlete: { id: string; name: string }, members: { member_id: string; label: string }[]): Promise<void> {
    // a Member listed again is no Member gone: its line, if it still waits for OK, goes
    await store.settings.bulkDelete(members.map((m) => goneKey(athlete.id, m.member_id)));
    const kept = (await store.settings.get(MEMBERS + athlete.id))?.value;
    for (const { id, label } of kept ? (JSON.parse(kept) as KeptMember[]) : []) {
      if (members.some((m) => m.member_id === id)) continue;
      const value = { athleteId: athlete.id, memberId: id, label, athleteName: athlete.name };
      await store.settings.put({ key: goneKey(athlete.id, id), value: JSON.stringify(value) });
    }
    await store.settings.put({ key: MEMBERS + athlete.id, value: JSON.stringify(members.map((m) => ({ id: m.member_id, label: m.label }))) });
  }

  /** A Member the Owner removes is no Member gone: the kept list drops it, so the next download adds no line. */
  async function forgetMember(athleteId: string, memberId: string): Promise<void> {
    const kept = (await store.settings.get(MEMBERS + athleteId))?.value;
    if (kept) {
      const rest = (JSON.parse(kept) as KeptMember[]).filter((m) => m.id !== memberId);
      await store.settings.put({ key: MEMBERS + athleteId, value: JSON.stringify(rest) });
    }
  }

  /** The gone Member lines this Phone holds, named, until each one's OK clears it (ADR 0004). It awaits only the store, so a live read keeps observing. */
  async function goneMembers(): Promise<GoneMember[]> {
    const lines = await store.settings.where('key').startsWith(GONE).toArray();
    return lines.map(({ value }) => JSON.parse(value) as GoneMember);
  }

  /** Clears one gone Member's line on its OK (ADR 0004). */
  async function clearGoneMember(athleteId: string, memberId: string): Promise<void> {
    await store.settings.delete(goneKey(athleteId, memberId));
  }

  /** Clears the markers of dropped Athletes and of their Games. `removed:` is not cleared here: the download writes it after the drop. */
  async function forgetAthletes(athleteIds: string[], gameIds: string[]): Promise<void> {
    await store.settings.bulkDelete([...athleteIds.map((id) => SHARED + id), ...athleteIds.map((id) => MEMBERS + id), ...gameIds.map((id) => RECEIVED + id)]);
    for (const id of athleteIds) await store.settings.where('key').startsWith(GONE + id + ' ').delete();
  }

  return {
    isRecordedElsewhere,
    refuseIfRecordedElsewhere,
    recordedElsewhere,
    markReceived,
    sharedAthletes,
    markShared,
    markRemoved,
    clearRemoved,
    removedAthletes,
    keepMembers,
    forgetMember,
    goneMembers,
    clearGoneMember,
    forgetAthletes,
  };
}
