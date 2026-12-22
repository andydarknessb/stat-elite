import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import {
  BUTTON_SIZES,
  arcPreset,
  movesFrom,
  periodLabel,
  zoneOf,
  SCORE_MAX,
  SEASON_EDIT_REFUSALS,
  SEASON_REFUSALS,
  SIGN_OUT_REFUSED,
  type AppCore,
  type BacklogEntry,
  type Base,
  type ButtonSize,
  type Correction,
  type CorrectionEvent,
  type GameFormat,
  type GameSetup,
  type FeedGame,
  type GameFeed,
  type Home,
  type LiveGame,
  type DeletionSummary,
  type Member,
  type PickedSeason,
  type Scores,
  type Season,
  type SeasonEntry,
  type SeasonSetup,
  type TileEventType,
} from './core/appCore';
import { HALF_COURT, THREE_POINT_LINE } from './core/court';
import { backlogProblem, countFields, notWhole, textOf, totalsOf, type CountField } from './core/totals';
import { shrinkPhoto } from './photo';
import {
  BASE_LABELS,
  baseLabel,
  clockOf,
  EVENT_LABELS,
  fateLine,
  freeThrowLabel,
  gameDateText,
  gameLineText,
  initials,
  OUTCOME_LABELS,
  outcomeLabel,
  PITCH_LABELS,
  periodStartLabel,
  rateText,
  resultOf,
  shotLabel,
  shotTallyText,
  signed,
  syncText,
  TILE_LABELS,
  undoLabel,
  zoneLabel,
} from './core/words';
import { CodeTooSoon, InviteRefused } from './core/server';
import { renderShareCard } from './core/shareCard';
import { OUTCOMES, PITCHES, type BaseMove, type Outcome, type Pitch } from './core/store';
import { InstallPrompt } from './InstallPrompt';
import { SeamProvider, useCommand, useLive, type Run } from './screenSeam';

export function App({ core }: { core: AppCore }) {
  return (
    <SeamProvider core={core}>
      <Screens />
    </SeamProvider>
  );
}

function Screens() {
  const home = useLive((live) => live.home(), []);
  // where the Recorder starts: signed out, the first download, signed in, or the session ended (ADR 0007)
  const phone = useLive((live) => live.phoneAccount(), []);
  // the Game the Recorder just ended stays on screen, showing its Final Score, until Done
  const [ended, setEnded] = useState<string>();
  // an Invite link opens its own screen until the invitee is done with it
  const [invite, setInvite] = useState(() => new URLSearchParams(location.search).get('invite') ?? undefined);
  // Field mode marks the root, and theme.css gives it the light tokens over the dark default
  const fieldMode = useLive((live) => live.fieldMode(), [], { optional: true });
  useEffect(() => {
    // before the first read, index.html has already marked the root from the copy below: leave it alone
    if (fieldMode === undefined) return;
    if (fieldMode) document.documentElement.dataset.field = '';
    else delete document.documentElement.dataset.field;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', fieldMode ? '#FFFFFF' : '#0B1020');
    document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', fieldMode ? 'light' : 'dark');
    // the copy index.html reads on the next cold load; a refused localStorage leaves the Dexie read to decide
    try {
      localStorage.setItem('field-mode', fieldMode ? 'on' : 'off');
    } catch {
      // the settings table still decides
    }
  }, [fieldMode]);
  if (invite) {
    const done = () => {
      history.replaceState(null, '', location.pathname);
      setInvite(undefined);
    };
    return <InviteScreen token={invite} onDone={done} />;
  }
  if (!home || !phone) return null;
  const gameId = home.liveGameId ?? ended;
  // a Game on screen, Game Complete included, holds the sign-in screen off until Done
  if (!gameId && phone.state === 'signed-out') return <SignInScreen />;
  if (!gameId && (phone.state === 'first-download' || (phone.state === 'session-ended' && phone.firstDownload))) return <FirstDownload />;
  return (
    <>
      <RemovedAthletes />
      <GoneMembers />
      <NotSynced />
      {!home.athlete ? (
        <FirstRun />
      ) : !gameId ? (
        <HomeScreen athlete={home.athlete} next={home.next} />
      ) : (
        <LiveGame gameId={gameId} onEnded={setEnded} onDone={() => setEnded(undefined)} />
      )}
    </>
  );
}

/** An Invite link. Signed out, the invitee signs in with the same form as the first screen, the Invite's token held here while the code is typed; signed in, accepting it makes them a Member. */
function InviteScreen({ token, onDone }: { token: string; onDone: () => void }) {
  const phone = useLive((live) => live.phoneAccount(), []);
  const { run } = useCommand();
  const [athleteName, setAthleteName] = useState<string>();
  const [error, setError] = useState<unknown>();
  // bumped by Retry, so the accept runs again with the link kept
  const [attempt, setAttempt] = useState(0);
  // a phone whose session ended is not signed in until its remembered address signs in again (ADR 0007)
  const signedIn = phone?.state === 'signed-in' || phone?.state === 'first-download';
  useEffect(() => {
    if (!signedIn) return;
    run((core) => core.acceptInvite(token), {
      onDone: setAthleteName,
      onRefused: (refused) => setError(refused),
    });
  }, [token, signedIn, attempt]);
  if (!phone) return null;
  if (!signedIn) {
    return (
      <main>
        <h1>Join an Athlete</h1>
        <p>Sign in with your email to become a Member.</p>
        <SignInForm remembered={phone.state === 'signed-out' ? undefined : phone.email} />
      </main>
    );
  }
  if (athleteName) {
    return (
      <main>
        <h1>You&apos;re a Member of {athleteName}</h1>
        <p>The Athlete and its Games are on this phone.</p>
        <button className="primary" onClick={onDone}>Continue</button>
      </main>
    );
  }
  if (error) {
    // a failure that is not a refusal keeps the link: Retry tries again, and Continue drops it beside it
    const refused = error instanceof InviteRefused;
    return (
      <main>
        <p role="alert">{refusalMessage(error)}</p>
        {!refused && (
          <button className="primary" onClick={() => { setError(undefined); setAttempt((n) => n + 1); }}>Retry</button>
        )}
        <button className={refused ? 'primary' : undefined} onClick={onDone}>Continue</button>
      </main>
    );
  }
  return <main><p>Joining…</p></main>;
}

/** What a link that cannot be accepted says, in the words the invitee needs. */
function refusalMessage(error: unknown): string {
  if (!(error instanceof InviteRefused)) return 'Could not join. Check the connection and try again.';
  if (error.reason === 'own') return 'This is your own invite link.';
  if (error.reason === 'used') return 'This invite link has already been used.';
  if (error.reason === 'expired') return 'This invite link has expired. Ask for a new one.';
  return 'This invite link is not valid.';
}

/** Home's notice when the server ended this phone's session: recording still works, and the remembered address's code syncs it again (ADR 0007). */
function SignInAgain() {
  const phone = useLive((live) => live.phoneAccount(), [], { optional: true });
  if (phone?.state !== 'session-ended') return null;
  return (
    <section className="card" aria-label="Sign in again">
      <h2>Sign in again to sync</h2>
      <p>Recording still works on this phone.</p>
      <SignInForm remembered={phone.email} />
    </section>
  );
}

/** Home's notice while the server refuses a row: the row stays on this phone, and the notice clears once that row leaves the Outbox (#208, #237). */
function RefusedRow() {
  const sync = useLive((live) => live.sync(), [], { optional: true });
  if (!sync?.refused) return null;
  return (
    <section className="card">
      <p>Some Games can&apos;t upload right now. They&apos;re safe on this phone.</p>
    </section>
  );
}

/** Invite co-parent, for the Owner of a signed-in Athlete: makes an Invite, then offers its link to the share sheet (ADR 0004). */
function InviteCoParent({ athleteId, name }: { athleteId: string; name: string }) {
  const canInvite = useLive((live) => live.canInvite(athleteId), [athleteId], { optional: true });
  const [link, setLink] = useState<string>();
  const { run, alert } = useCommand();
  if (!canInvite) return null;
  const makeInvite = () =>
    run((core) => core.createInvite(athleteId), {
      onDone: (token) => setLink(`${location.origin}/?invite=${token}`),
      message: 'Could not make an invite. Check the connection and try again.',
    });
  if (!link) {
    return (
      <>
        <button onClick={makeInvite}>Invite co-parent</button>
        {alert && <p role="alert">{alert}</p>}
      </>
    );
  }
  return (
    <>
      <p>Invite for {name}</p>
      <p style={{ overflowWrap: 'anywhere' }}>{link}</p>
      <p>Works once, and for 7 days.</p>
      {/* without the share sheet the link above is copied by hand; a cancelled share is not an error */}
      {'share' in navigator && (
        <button onClick={() => void navigator.share({ url: link, title: 'Join StatElite' }).catch(() => undefined)}>
          Share invite link
        </button>
      )}
    </>
  );
}

/** The Members of a shared Athlete: the Owner sees them and removes one; a Member leaves (ADR 0004). Leave and Remove ask first, on the confirm card the Game summary's Remove uses. */
function Members({ athleteId, name }: { athleteId: string; name: string }) {
  const canInvite = useLive((live) => live.canInvite(athleteId), [athleteId], { optional: true });
  const owner = useLive((live) => live.isOwner(athleteId), [athleteId], { optional: true });
  // a boolean, not the read: the first read and each re-emission must not re-run the load, and a sign-in again ends session-ended (#294)
  const sessionEnded = useLive((live) => live.phoneAccount(), [], { optional: true })?.state === 'session-ended';
  const [members, setMembers] = useState<Member[]>();
  // nothing leaves or is removed until the confirm card's button is tapped (#205)
  const [leaving, setLeaving] = useState(false);
  const [removing, setRemoving] = useState<Member>();
  const { run, alert, clear } = useCommand();
  // the load has its own alert, so its Retry leaves a failed Leave or Remove message alone (#278)
  const loads = useCommand();
  const online = useOnline();
  const load = () =>
    loads.run((core) => core.members(athleteId), {
      onDone: setMembers,
      // a refused load clears the list, so no stale Member or Remove stands beside the alert (#297)
      onRefused: () => setMembers(undefined),
      message: 'Could not load the Members. Check the connection and try again.',
    });
  // the load waits for the connection: offline, the list shows its line instead, and reconnecting loads it (#278)
  useEffect(() => {
    if (canInvite && online) load();
  }, [athleteId, canInvite, online, sessionEnded]);
  // the load's alert goes as the Phone goes offline, so the reconnect's first render cannot show a stale one (#290)
  useEffect(() => {
    if (!online) loads.clear();
  }, [online]);
  if (owner === undefined) return null;
  if (!owner) {
    return (
      <>
        {!leaving && <button onClick={() => setLeaving(true)}>Leave</button>}
        {leaving && (
          <section className="card">
            <p>{`Leave ${name}? ${name}, its Games and this phone's photo leave this phone, and coming back takes a new Invite.`}</p>
            <button
              onClick={() => run((core) => core.leave(athleteId), { message: 'Could not leave. Wait for everything to sync, then try again.' })}
            >
              Yes, leave
            </button>
            <button onClick={() => { clear(); setLeaving(false); }}>Cancel</button>
          </section>
        )}
        {alert && <p role="alert">{alert}</p>}
      </>
    );
  }
  if (!canInvite) return null;
  const remove = (memberId: string) =>
    run((core) => core.removeMember(athleteId, memberId), {
      onDone: () => {
        setRemoving(undefined);
        load();
      },
      message: 'Could not remove. Check the connection and try again.',
    });
  // offline, the confirm card and a failed Remove's message stay up; only the list waits for the connection (#290)
  return (
    <section>
      <h2>Members</h2>
      {online ? (
        <>
          {loads.alert && (
            <>
              <p role="alert">{loads.alert}</p>
              <button className="primary" onClick={() => { loads.clear(); load(); }}>
                Retry
              </button>
            </>
          )}
          {members?.length === 0 && <p>No Members yet.</p>}
          <ul>
            {members?.map((member) => (
              <li key={member.member_id}>
                {member.label}{' '}
                <button onClick={() => { clear(); setRemoving(member); }}>Remove</button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>Members show when this phone is back online.</p>
      )}
      {removing && (
        <section className="card">
          <p>{`Remove ${removing.label}? They lose ${name} at their next sync, and anything they haven't synced is lost.`}</p>
          <button onClick={() => void remove(removing.member_id)}>Yes, remove</button>
          <button onClick={() => { clear(); setRemoving(undefined); }}>Cancel</button>
        </section>
      )}
      {alert && <p role="alert">{alert}</p>}
    </section>
  );
}

/** A line per Athlete an Owner removed this account from, until its OK clears it: the root, so Home and first run both show it (ADR 0004). */
function RemovedAthletes() {
  const removed = useLive((live) => live.removedAthletes(), []);
  const { run, alert } = useCommand();
  if (!removed?.length) return null;
  return (
    <>
      {removed.map(({ id, name }) => (
        <section key={id}>
          <p role="alert">You&apos;re no longer a Member of {name}. Anything not synced is gone.</p>
          <button className="primary" onClick={() => run((core) => core.clearRemovedAthlete(id))}>
            OK
          </button>
        </section>
      ))}
      {alert && <p role="alert">{alert}</p>}
    </>
  );
}

/** A line per Member an Owner's phone saw leave an Athlete, until its OK clears it: beside RemovedAthletes at the root (ADR 0004). */
function GoneMembers() {
  const gone = useLive((live) => live.goneMembers(), []);
  const { run, alert } = useCommand();
  if (!gone?.length) return null;
  return (
    <>
      {gone.map(({ athleteId, memberId, label, athleteName }) => (
        <section key={`${athleteId} ${memberId}`}>
          <p role="alert">{`${label} is no longer a Member of ${athleteName}.`}</p>
          <button className="primary" onClick={() => run((core) => core.clearGoneMember(athleteId, memberId))}>
            OK
          </button>
        </section>
      ))}
      {alert && <p role="alert">{alert}</p>}
    </>
  );
}

/** The sync badge: "All synced", or the rows that still live only on the phone once they have waited a second (#278). */
function NotSynced() {
  const sync = useLive((live) => live.sync(), [], { optional: true });
  if (!sync) return null;
  return <SyncCount count={sync.notSynced} />;
}

/** The count: at once when the first read finds rows waiting, else once they have waited a second (#278, #290). */
function SyncCount({ count }: { count: number }) {
  const waiting = count > 0;
  // an Outbox that empties after each tap online never shows a count: rows must have waited a second, and a clear shows at once.
  // Rows already waiting on the first read were written before this screen, so they are not a blip and show at once.
  const [waited, setWaited] = useState(waiting);
  useEffect(() => {
    if (!waiting) {
      setWaited(false);
      return;
    }
    const timer = setTimeout(() => setWaited(true), 1000);
    return () => clearTimeout(timer);
  }, [waiting]);
  return <p className="sync">{syncText(waited ? count : 0)}</p>;
}

/** The first screen on a phone with no Account and no live Game (ADR 0007): what the app is, the install card, then the sign-in form. */
function SignInScreen() {
  return (
    <main>
      <h1>StatElite</h1>
      <p>Record your Athlete&apos;s Games from the sideline, even with no signal.</p>
      <InstallPrompt />
      <SignInForm />
    </main>
  );
}

/** The first download of a sign-in: the Account's Athletes come down before the app opens, and Retry follows a failed one (ADR 0007). */
function FirstDownload() {
  const phone = useLive((live) => live.phoneAccount(), []);
  const { run, alert, clear } = useCommand();
  // the failure goes first, so Retry gives way to the progress text while the attempt runs (#184)
  const download = () => {
    clear();
    run((core) => core.firstDownload(), { block: true, message: 'Could not get your Athletes. Check the connection and try again.' });
  };
  useEffect(() => download(), []);
  // retrying cannot work once the server ended the session, so the sign-in form replaces Retry
  if (phone?.state === 'session-ended') {
    return (
      <main>
        <h1>Sign in again to sync</h1>
        <SignInForm remembered={phone.email} />
      </main>
    );
  }
  if (alert) {
    return (
      <main>
        <p role="alert">{alert}</p>
        <button className="primary" onClick={download}>Retry</button>
      </main>
    );
  }
  return <main><p>Getting your Athletes…</p></main>;
}

/** Whether the phone has a connection: the browser reports it, and the message clears when signal returns. */
function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}

/** The sign-in step of the first screen, the Invite screen and Sign in again: the email gets a 6-digit code, and typing it signs the Recorder in here. A phone whose session ended signs in with its remembered address only (ADR 0007). */
function SignInForm({ remembered }: { remembered?: string }) {
  const [typed, setTyped] = useState('');
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string>();
  const { run } = useCommand();
  const online = useOnline();
  const address = (remembered ?? typed).trim();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(undefined);
    run((core) => core.signIn(address), {
      onDone: () => setSent(true),
      onRefused: (refusal) =>
        setError(
          refusal instanceof CodeTooSoon
            ? 'Wait a minute before asking for another code.'
            : 'Could not send the code. Check the connection and try again.',
        ),
    });
  };
  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    setError(undefined);
    run((core) => core.verifyCode(address, code.trim()), {
      onRefused: () => setError('That code did not work. Check it and try again, or send a new code.'),
    });
  };
  if (sent) {
    return (
      <form key="code" onSubmit={submitCode}>
        <p>Check your email and type the 6-digit code.</p>
        <label>
          Code
          <input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" required autoComplete="one-time-code" />
        </label>
        <button className="primary">Sign in</button>
        <button type="button" onClick={() => { setSent(false); setCode(''); setError(undefined); }}>Send a new code</button>
        {error && <p role="alert">{error}</p>}
      </form>
    );
  }
  return (
    <form key="email" onSubmit={submit}>
      <label>
        Email
        <input
          type="email"
          value={remembered ?? typed}
          onChange={(e) => setTyped(e.target.value)}
          readOnly={remembered !== undefined}
          required
          autoComplete="email"
        />
      </label>
      <p>We only use your email to sign you in. If you join someone&apos;s Athlete, they&apos;ll see it.</p>
      {!online && <p>You need a connection to sign in.</p>}
      <button className="primary">Send code</button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

/** No Athlete yet: Add Athlete, with the signed-in address and Sign out (ADR 0007), then the install card. */
function FirstRun() {
  const phone = useLive((live) => live.phoneAccount(), [], { optional: true });
  const [signingOut, setSigningOut] = useState(false);
  if (signingOut) return <SignOut onCancel={() => setSigningOut(false)} />;
  return (
    <>
      <AthleteForm />
      {phone && phone.state !== 'signed-out' && (
        <div className="signed-in">
          <p>Signed in as {phone.email}</p>
          <button onClick={() => setSigningOut(true)}>Sign out</button>
        </div>
      )}
      <InstallPrompt />
    </>
  );
}

type AthleteFields = NonNullable<Home['athlete']>;

/** Add Athlete (first run, or from Home) or, when given an Athlete, Edit Athlete. A photo picked in either sets this phone's photo; none picked keeps it. */
function AthleteForm({ athlete, onDone }: { athlete?: AthleteFields; onDone?: () => void }) {
  const [name, setName] = useState(athlete?.name ?? '');
  const [number, setNumber] = useState(athlete?.jerseyNumber ?? '');
  const [photo, setPhoto] = useState<File>();
  // the Season form open over this one: 'new' for a new Season, or the started Season being edited
  const [seasonForm, setSeasonForm] = useState<'new' | SeasonEntry>();
  const { run, alert } = useCommand();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    // a second tap while the save is in flight would add a second Athlete: run's block refuses it
    if (!name.trim()) return;
    // the photo is scaled inside the blocked command, so a second tap while it scales is refused as well
    run<unknown>(
      async (core) => {
        const fields = { name: name.trim(), jerseyNumber: number, photo: photo && (await shrinkPhoto(photo)) };
        return athlete ? core.editAthlete({ id: athlete.id, ...fields }) : core.addAthlete(fields);
      },
      { block: true, onDone: () => onDone?.() },
    );
  };
  // ahead of the form: Cancel on the Season form returns here with the typed name and number still in this component's state
  if (seasonForm && athlete) {
    const editing = seasonForm === 'new' ? undefined : seasonForm;
    // a new Season's Save returns to Home; an edit's Save returns here, as Cancel does, so the Seasons list shows the change
    return (
      <SeasonForm
        athleteId={athlete.id}
        season={editing}
        onDone={() => (editing ? setSeasonForm(undefined) : onDone?.())}
        onCancel={() => setSeasonForm(undefined)}
      />
    );
  }
  return (
    <main>
      <h1>{athlete ? 'Edit Athlete' : 'Add Athlete'}</h1>
      <form onSubmit={submit}>
        <label>
          Athlete name
          <input value={name} onChange={(e) => setName(e.target.value)} required autoComplete="off" />
        </label>
        <label>
          Number
          <input value={number} onChange={(e) => setNumber(e.target.value)} inputMode="numeric" autoComplete="off" />
        </label>
        {/* the saved number, not the one typed: a new number takes effect with a new Season */}
        {athlete?.jerseyNumber && <p className="quiet">{`New number this season? Start a new Season below and old Games keep #${athlete.jerseyNumber}`}</p>}
        <label>
          Photo (optional)
          <input type="file" accept="image/*" onChange={(e) => setPhoto(e.target.files?.[0])} />
        </label>
        {athlete && (
          <>
            {/* the Photo field unmounts with this form, so a photo still in state would save without showing: opening a Season form clears it */}
            <SeasonsList
              athleteId={athlete.id}
              onEdit={(season) => {
                setPhoto(undefined);
                setSeasonForm(season);
              }}
            />
            <button
              type="button"
              onClick={() => {
                setPhoto(undefined);
                setSeasonForm('new');
              }}
            >
              Start a new Season
            </button>
          </>
        )}
        {/* above the buttons: a tap on the button scrolls it into view, and an alert below it can land off the bottom edge */}
        {alert && <p role="alert">{alert}</p>}
        <button className="primary">{athlete ? 'Save' : 'Add Athlete'}</button>
        {onDone && (
          <button type="button" onClick={onDone}>
            Cancel
          </button>
        )}
      </form>
    </main>
  );
}

/** Start a new Season (ADR 0011), or edit a started one when given: the Season form, reached from Edit Athlete. */
function SeasonForm({ athleteId, season, onDone, onCancel }: { athleteId: string; season?: SeasonEntry; onDone: () => void; onCancel: () => void }) {
  const setup = useLive((live) => live.seasonSetup(athleteId), [athleteId]);
  if (!setup) return null;
  return <SeasonFields athleteId={athleteId} season={season} setup={setup} onDone={onDone} onCancel={onCancel} />;
}

/** The fields hold what the user types from the first render on. Changing the Sport refills the number with that sport's last one. An edit shows the Season's own sport, date and number, and its Sport stays. */
function SeasonFields({ athleteId, season, setup, onDone, onCancel }: { athleteId: string; season?: SeasonEntry; setup: SeasonSetup; onDone: () => void; onCancel: () => void }) {
  const [sport, setSport] = useState<GameFormat['sport']>(season?.sport ?? 'basketball');
  const [startDate, setStartDate] = useState(season?.startDate ?? setup.startDate);
  const [number, setNumber] = useState(season ? (season.number ?? '') : setup.numbers.basketball);
  const { run, alert } = useCommand();
  const [refusal, setRefusal] = useState<string>();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (startDate === '') return;
    // a started Season always has an id; the first Season has no form to edit it in
    if (season?.id) {
      const id = season.id;
      run((core) => core.editSeason({ id, startDate, jerseyNumber: number }), {
        block: true,
        // the same rule as the start path: App Core's sentence when it names the refusal, else the seam's default
        onRefused: (error) => setRefusal(error instanceof Error && SEASON_EDIT_REFUSALS.includes(error.message) ? error.message : undefined),
        onDone: () => onDone(),
      });
      return;
    }
    // a second tap before the Season is saved would start a second one: run's block refuses it
    run((core) => core.startSeason({ athleteId, sport, startDate, jerseyNumber: number }), {
      block: true,
      // App Core's own sentence when it names the refusal; any other failure keeps the seam's default
      onRefused: (error) => setRefusal(error instanceof Error && SEASON_REFUSALS.includes(error.message) ? error.message : undefined),
      onDone: () => onDone(),
    });
  };
  return (
    <main>
      <h1>{season ? 'Edit Season' : 'Start a new Season'}</h1>
      <form onSubmit={submit}>
        <label>
          Sport
          <select
            value={sport}
            disabled={season !== undefined}
            onChange={(e) => {
              const next = e.target.value as GameFormat['sport'];
              setSport(next);
              setNumber(setup.numbers[next]);
            }}
          >
            <option value="basketball">Basketball</option>
            <option value="softball">Softball</option>
            <option value="baseball">Baseball</option>
          </select>
        </label>
        <label>
          Start date
          <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} required />
        </label>
        <label>
          Number
          <input value={number} onChange={(e) => setNumber(e.target.value)} inputMode="numeric" autoComplete="off" />
        </label>
        {/* above the buttons, as AthleteForm places it: the alert sits directly above Save, where a Recorder reaching Save reads it */}
        {/* refused for a reason App Core names, its sentence; otherwise the seam's default */}
        {alert && <p role="alert">{refusal ?? alert}</p>}
        <button className="primary">Save</button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </form>
    </main>
  );
}

/** Edit Athlete's Seasons: each sport's started Seasons newest first, then its first Season. A started one is edited (through onEdit) or removed after its confirm card; the first has neither. */
function SeasonsList({ athleteId, onEdit }: { athleteId: string; onEdit: (season: SeasonEntry) => void }) {
  // optional: Edit Athlete renders without the list, so a refused read leaves the form up
  const seasons = useLive((live) => live.seasons(athleteId), [athleteId], { optional: true });
  // nothing is removed until the confirm card's button is tapped, as Members' Remove asks first (#205)
  const [removing, setRemoving] = useState<{ id: string; name: string }>();
  if (!seasons?.length) return null;
  // the card shows only while its Season is still listed: another Phone may have removed it, and a card for a gone Season would only refuse
  const open = removing && seasons.some((season) => season.id === removing.id) ? removing : undefined;
  return (
    <section aria-label="Seasons">
      <h2>Seasons</h2>
      <ul className="season-list">
        {seasons.map((season) => {
          const name = `${SPORT_LABELS[season.sport]} ${season.label}`;
          const id = season.id;
          return (
            <li key={id ?? `first-${season.sport}`} className="season-row">
              <span>{name}</span>
              <span>{season.number ? `#${season.number}` : 'No number'}</span>
              {id && (
                <>
                  <button type="button" aria-label={`Edit ${name}`} onClick={() => onEdit(season)}>
                    Edit
                  </button>
                  <button type="button" aria-label={`Remove ${name}`} onClick={() => setRemoving({ id, name })}>
                    Remove
                  </button>
                </>
              )}
              {/* the card opens in its own row, so the row whose Remove was tapped is on screen with it */}
              {open && open.id === id && (
                <RemoveSeasonCard season={open} onDone={() => setRemoving(undefined)} onCancel={() => setRemoving(undefined)} />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The confirm card for one Season's Remove, opened in that Season's row as Members' Remove card asks first. Its own blocked command: a second tap before the card closes is refused, not run twice, and nothing carries over to another Season. */
function RemoveSeasonCard({ season, onDone, onCancel }: { season: { id: string; name: string }; onDone: () => void; onCancel: () => void }) {
  const { run, alert } = useCommand();
  const card = useRef<HTMLElement>(null);
  // once, when the card opens: focus scrolls a row that is partly off screen into view, and lands a keyboard or screen-reader user on the card
  useEffect(() => {
    card.current?.focus();
  }, []);
  return (
    <section ref={card} tabIndex={-1} aria-label={`Remove ${season.name}?`} className="card">
      <p>{`Remove ${season.name}? Its Games go back into the Season before it.`}</p>
      <button type="button" onClick={() => run((core) => core.removeSeason(season.id), { block: true, onDone })}>
        Remove Season
      </button>
      <button type="button" onClick={onCancel}>
        Keep Season
      </button>
      {alert && <p role="alert">{alert}</p>}
    </section>
  );
}

/** Draws a stored photo. Keyed by Athlete at the call site, so a switch never shows the previous photo. */
function AthletePhoto({ photo }: { photo: Blob }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const objectUrl = URL.createObjectURL(photo);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [photo]);
  return url ? <img src={url} alt="" /> : null;
}

/** Game setup: the Athlete's last Game prefills it, so starting is usually one tap. */
function GameSetupForm({ athleteId, onCancel }: { athleteId: string; onCancel: () => void }) {
  const setup = useLive((live) => live.gameSetup(athleteId), [athleteId]);
  if (!setup) return null;
  return <SetupFields athleteId={athleteId} setup={setup} onCancel={onCancel} />;
}

/** The fields hold what the user types from the first render on; the prefill only seeds them. */
function SetupFields({ athleteId, setup, onCancel }: { athleteId: string; setup: GameSetup; onCancel: () => void }) {
  const [sport, setSport] = useState(setup.sport);
  const [periods, setPeriods] = useState(setup.basketballPeriods);
  const [threePointers, setThreePointers] = useState(setup.threePointers);
  const [opponent, setOpponent] = useState(setup.opponentName);
  const [gameDate, setGameDate] = useState(setup.gameDate);
  // a second tap before the Game shows on screen would start a second Game: run's block refuses it
  const { run, alert, busy } = useCommand();
  // a Game is recorded as it is played, so a date after today (the prefilled day) has no Start
  const valid = opponent.trim() !== '' && gameDate !== '' && gameDate <= setup.gameDate;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    const format: GameFormat =
      sport === 'basketball' ? { sport, periodFormat: periods } : { sport, periodFormat: 'innings' };
    run((core) => core.startGame({ athleteId, opponentName: opponent, gameDate, threePointers, ...format }), { block: true });
  };
  return (
    <main>
      <h1>Game setup</h1>
      <form onSubmit={submit}>
        <label>
          Sport
          <select value={sport} onChange={(e) => setSport(e.target.value as GameFormat['sport'])}>
            <option value="basketball">Basketball</option>
            <option value="softball">Softball</option>
            <option value="baseball">Baseball</option>
          </select>
        </label>
        <label>
          Period format
          {sport === 'basketball' ? (
            <select value={periods} onChange={(e) => setPeriods(e.target.value as GameSetup['basketballPeriods'])}>
              <option value="quarters">Quarters</option>
              <option value="halves">Halves</option>
              <option value="eighths">8 Periods</option>
            </select>
          ) : (
            <select value="innings" disabled>
              <option value="innings">Innings</option>
            </select>
          )}
        </label>
        {sport === 'basketball' && (
          <label>
            Three-pointers
            <select value={threePointers ? 'on' : 'off'} onChange={(e) => setThreePointers(e.target.value === 'on')}>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </label>
        )}
        <label>
          Opponent
          <input value={opponent} onChange={(e) => setOpponent(e.target.value)} required autoComplete="off" />
        </label>
        <label>
          Date
          <input type="date" value={gameDate} max={setup.gameDate} onChange={(e) => setGameDate(e.target.value)} required />
        </label>
        <button className="primary" disabled={!valid || busy}>
          Start
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        {alert && <p role="alert">{alert}</p>}
      </form>
    </main>
  );
}

/** The photo: tapping it switches to the next Athlete. A switch the store refuses says so and keeps the Athlete on screen (#42). */
function SwitchPhoto({ athlete, next }: { athlete: AthleteFields; next: Home['next'] }) {
  const { run, alert } = useCommand();
  return (
    <>
      <button
        className="photo"
        disabled={!next}
        aria-label={next ? `Switch to ${next.name}` : athlete.name}
        onClick={() => {
          if (next) run((core) => core.switchAthlete(next.id));
        }}
      >
        {athlete.photo ? (
          <AthletePhoto key={athlete.id} photo={athlete.photo} />
        ) : (
          // a downloaded Athlete has no photo here: photos stay on the phone that picked them
          <span className="photo-placeholder" aria-hidden="true">
            {initials(athlete.name)}
          </span>
        )}
      </button>
      {alert && <p role="alert">{alert}</p>}
    </>
  );
}

function HomeScreen({ athlete, next }: { athlete: AthleteFields; next: Home['next'] }) {
  const [form, setForm] = useState<'add' | 'edit' | 'setup' | 'settings' | 'backlog' | 'correct'>();
  const [tab, setTab] = useState<Tab>('home');
  // the finished Game whose summary is open, from either tab
  const [summary, setSummary] = useState<string>();
  // the Games tab's sport and Season, held here so a summary's Back returns to them; a change of Athlete clears them
  const [chosen, setChosen] = useState<Season['sport']>();
  const [chosenKey, setChosenKey] = useState<string>();
  // a change of Athlete closes the forms that belong to the Athlete they were opened over; an Edit past Game belongs to its own Game
  const [shown, setShown] = useState(athlete.id);
  if (athlete.id !== shown) {
    setShown(athlete.id);
    setChosen(undefined);
    setChosenKey(undefined);
    if (form === 'edit' || form === 'setup' || (form === 'backlog' && !summary)) setForm(undefined);
  }
  // the number beside the Athlete is the one of the sport the season card reports, or the Athlete's own when no card is on screen; nothing until this Athlete reports
  const [report, setReport] = useState<{ athleteId: string; sport: Season['sport'] | null }>();
  const reported = report?.athleteId === athlete.id ? report : undefined;
  const number = !reported ? null : reported.sport ? athlete.numbers[reported.sport] : athlete.jerseyNumber;
  if (form === 'setup') {
    return <GameSetupForm athleteId={athlete.id} onCancel={() => setForm(undefined)} />;
  }
  if (form === 'settings') return <SettingsScreen onDone={() => setForm(undefined)} />;
  // ahead of the summary below: an Edit opens this form over the summary it came from, and Save or Cancel returns to that summary
  if (form === 'backlog') {
    return (
      <BacklogForm
        athleteId={athlete.id}
        athleteName={athlete.name}
        gameId={summary}
        onDone={(savedGameId) => {
          setForm(undefined);
          if (savedGameId) setSummary(savedGameId);
        }}
      />
    );
  }
  // a finished recorded Game's Edit (ADR 0012): over its summary, and not closed by a change of Athlete, as a Backlogged Game's edit is not
  if (form === 'correct' && summary) return <CorrectionForm gameId={summary} athleteName={athlete.name} onDone={() => setForm(undefined)} />;
  if (form) {
    return <AthleteForm athlete={form === 'edit' ? athlete : undefined} onDone={() => setForm(undefined)} />;
  }
  if (summary) {
    return (
      <GameSummary
        gameId={summary}
        onBack={() => setSummary(undefined)}
        onEdit={() => setForm('backlog')}
        onCorrect={() => setForm('correct')}
        onRemoved={() => {
          setSummary(undefined);
          setTab('home');
        }}
      />
    );
  }
  if (tab === 'games' || tab === 'insights') {
    return (
      <div className="tab-screen">
        {tab === 'games' ? (
          <GamesTab key={athlete.id} athleteId={athlete.id} onOpen={setSummary} chosen={chosen} setChosen={setChosen} chosenKey={chosenKey} setChosenKey={setChosenKey} />
        ) : (
          <InsightsTab athleteId={athlete.id} />
        )}
        <TabBar tab={tab} onTab={setTab} />
      </div>
    );
  }
  return (
    <div className="tab-screen">
      <main>
        <header className="home-head">
          <div className="wordmark" role="img" aria-label="StatElite">
            <span>STAT</span>
            <span>ELITE</span>
          </div>
          <button className="icon-button" aria-label="Settings" onClick={() => setForm('settings')}>
            <Icon name="settings" />
          </button>
        </header>
        <SignInAgain />
        <RefusedRow />
        <div className="athlete">
          <SwitchPhoto athlete={athlete} next={next} />
          <h1>{athlete.name}</h1>
          {number && <p className="number">#{number}</p>}
          <div className="athlete-actions">
            <button className="icon-button" aria-label="Edit" onClick={() => setForm('edit')}>
              <Icon name="edit" />
            </button>
            <button className="icon-button" aria-label="Add Athlete" onClick={() => setForm('add')}>
              <Icon name="addAthlete" />
            </button>
          </div>
        </div>
        <button className="primary" onClick={() => setForm('setup')}>
          Start Game
        </button>
        <button onClick={() => setForm('backlog')}>Add past Game</button>
        {/* keyed by Athlete: a switch starts its feed empty, so the number waits for this Athlete's report and not the last one's */}
        <SeasonAndRecent
          // its own key: the Sharing section below is keyed by the Athlete too, and two siblings with one key leave the last Athlete's card on screen
          key={`feed:${athlete.id}`}
          athleteId={athlete.id}
          onOpen={setSummary}
          onShow={(shownSport) =>
            shownSport === undefined
              ? setReport(undefined)
              : setReport((was) => (was?.athleteId === athlete.id && was.sport === shownSport ? was : { athleteId: athlete.id, sport: shownSport }))
          }
        />
        {/* keyed by Athlete: a switch remounts the link and the Members, so neither keeps the last Athlete's */}
        <section key={athlete.id} className="card sharing" aria-label="Sharing">
          <InviteCoParent athleteId={athlete.id} name={athlete.name} />
          <Members athleteId={athlete.id} name={athlete.name} />
        </section>
      </main>
      <InstallPrompt />
      <TabBar tab={tab} onTab={setTab} />
    </div>
  );
}

const SIZE_LABELS: Record<ButtonSize, string> = { compact: 'Compact', standard: 'Standard', bleacher: 'Bleacher' };

type Tab = 'home' | 'games' | 'insights';

/** Stroke icons, drawn in the text's color; the paths are feather-style, MIT. */
const ICONS = {
  home: (
    <>
      <path d="M3 11l9-7 9 7" />
      <path d="M5 10v10h14V10" />
    </>
  ),
  games: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4M16 3v4" />
    </>
  ),
  insights: <path d="M4 20h16M7 16v-5M12 16V6M17 16v-8" />,
  edit: <path d="M17 3a2.83 2.83 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />,
  addAthlete: (
    <>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M19 8v6M22 11h-6" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </>
  ),
};

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg className="glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {ICONS[name]}
    </svg>
  );
}

/** The bottom tabs: Home, Games and Insights, each an icon over its label (plan: navigation). */
function TabBar({ tab, onTab }: { tab: Tab; onTab: (tab: Tab) => void }) {
  return (
    <nav className="tabs" aria-label="Tabs">
      <button aria-current={tab === 'home' ? 'page' : undefined} onClick={() => onTab('home')}>
        <span className="tab-icon">
          <Icon name="home" />
        </span>
        Home
      </button>
      <button aria-current={tab === 'games' ? 'page' : undefined} onClick={() => onTab('games')}>
        <span className="tab-icon">
          <Icon name="games" />
        </span>
        Games
      </button>
      <button aria-current={tab === 'insights' ? 'page' : undefined} onClick={() => onTab('insights')}>
        <span className="tab-icon">
          <Icon name="insights" />
        </span>
        Insights
      </button>
    </nav>
  );
}

const GROUP_LABELS: Record<FeedGame['group'], string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  'this-week': 'This Week',
  earlier: 'Earlier',
};

/** Finished Games grouped Today, Yesterday, This Week, Earlier; each row opens that Game's summary. */
function FeedRows({ games, onOpen }: { games: FeedGame[]; onOpen: (gameId: string) => void }) {
  if (games.length === 0) return <p>No finished Games yet.</p>;
  return (
    <>
      {(Object.keys(GROUP_LABELS) as FeedGame['group'][]).map((group) => {
        const rows = games.filter((game) => game.group === group);
        if (rows.length === 0) return null;
        return (
          <section key={group} className="feed-group" aria-label={GROUP_LABELS[group]}>
            <h2>{GROUP_LABELS[group]}</h2>
            {rows.map((game) => (
              <ResultRow key={game.id} game={game} onOpen={onOpen} />
            ))}
          </section>
        );
      })}
    </>
  );
}

const SPORT_LABELS: Record<Season['sport'], string> = { basketball: 'Basketball', softball: 'Softball', baseball: 'Baseball' };

/** A Season's key in the Games tab's picker: its id, or 'first' for the first Season, which has no row (ADR 0011). */
const keyOf = (s: PickedSeason) => s.id ?? 'first';

/** Home's season card: a chip for each sport with a finished Game or a started Season, its headline numbers and its current Season's Games count. The chip choice is screen state, and onShow reports the sport shown. */
function SeasonCard({ feed, onShow }: { feed: GameFeed; onShow: (sport: Season['sport']) => void }) {
  const [chosen, setChosen] = useState<Season['sport']>();
  const seasons = feed.seasons;
  const season = seasons.find((s) => s.sport === chosen) ?? seasons[0];
  const showing = season?.sport;
  useEffect(() => {
    if (showing) onShow(showing);
  }, [showing]);
  if (!season) return null;
  const games = feed.games.filter((game) => game.sport === season.sport && game.season === season.id).length;
  const stats: [string, string][] =
    season.sport === 'basketball'
      ? [
          ['Points', String(season.line.points)],
          ['Rebounds', String(season.line.rebounds)],
          ['Plus/Minus', signed(season.line.plusMinus)],
        ]
      : [
          ['AVG', rateText(season.batting.avg)],
          ['OBP', rateText(season.batting.obp)],
          ['SLG', rateText(season.batting.slg)],
        ];
  return (
    <section className="card" aria-label="Season">
      <div className="chips">
        {seasons.map((s) => (
          <button key={s.sport} className="chip" aria-pressed={s.sport === season.sport} onClick={() => setChosen(s.sport)}>
            {SPORT_LABELS[s.sport]}
          </button>
        ))}
      </div>
      <p className="games">
        {games} {games === 1 ? 'Game' : 'Games'}
      </p>
      <dl className="stats">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** A finished Game as a result row: its W, L or T, Opponent, date and line, Plus/Minus on basketball, and the Final Score. Opens the Game's summary (plan: Result rows). */
function ResultRow({ game, onOpen }: { game: FeedGame; onOpen: (gameId: string) => void }) {
  const { team, opponent } = game.final;
  const { letter, name } = resultOf(game.final);
  return (
    <button className="result-row" onClick={() => onOpen(game.id)}>
      <span className="badge" role="img" aria-label={name}>
        {letter}
      </span>
      <span className="result-text">
        <span className="opponent">{game.opponent}</span>
        <span className="line">
          {gameDateText(game.gameDate, new Date())} · {gameLineText(game)}
        </span>
        {game.sport === 'basketball' && <span className="line">Plus/Minus {game.backlogged ? '—' : signed(game.line.plusMinus)}</span>}
      </span>
      <span className="final">
        {team}–{opponent}
      </span>
    </button>
  );
}

/** Home's season card, shown once the Athlete has a finished Game or a started Season, then its three most recent finished Games as result rows. */
function SeasonAndRecent({ athleteId, onOpen, onShow }: { athleteId: string; onOpen: (gameId: string) => void; onShow: (sport: Season['sport'] | null | undefined) => void }) {
  const feed = useLive((live) => live.gameFeed(athleteId), [athleteId]);
  const card = feed !== undefined && feed !== null && (feed.games.length > 0 || feed.seasons.some((s) => s.id));
  // the card reports its own sport; once the feed has loaded with no card, null tells Home the Athlete's own number is the one beside it
  useEffect(() => {
    if (feed && !card) onShow(null);
  }, [feed === undefined || feed === null, card]);
  // leaving Home withdraws the report, so the number waits for the next one
  useEffect(() => () => onShow(undefined), []);
  if (!feed) return null;
  return (
    <>
      {/* keyed by Athlete: a switch opens its own season on its first sport, not the one chosen for the last */}
      {card && <SeasonCard key={athleteId} feed={feed} onShow={onShow} />}
      <section className="card" aria-label="Recent Games">
        <h2>Recent Games</h2>
        {feed.games.length === 0 && <p>No finished Games yet.</p>}
        {feed.games.slice(0, 3).map((game) => (
          <ResultRow key={game.id} game={game} onOpen={onOpen} />
        ))}
      </section>
    </>
  );
}

/** A sport's season tiles on the Games tab: basketball's six totals, or softball and baseball's batting, runs, stolen bases and Games count. */
function SeasonTiles({ season, games }: { season: Season; games: number }) {
  const stats: [string, string][] =
    season.sport === 'basketball'
      ? [
          ['Points', String(season.line.points)],
          ['FG', `${season.line.fg.made}/${season.line.fg.attempted}`],
          ['FT', `${season.line.ft.made}/${season.line.ft.attempted}`],
          ['Rebounds', String(season.line.rebounds)],
          ['Assists', String(season.line.assists)],
          ['Plus/Minus', signed(season.line.plusMinus)],
        ]
      : [
          ['AVG', rateText(season.batting.avg)],
          ['OBP', rateText(season.batting.obp)],
          ['SLG', rateText(season.batting.slg)],
          ['H/AB', `${season.batting.hits}/${season.batting.atBats}`],
          ['RBI', String(season.batting.rbi)],
          ['Runs', String(season.baserunning.runs)],
          ['Stolen bases', String(season.baserunning.stolenBases)],
          ['Games', String(games)],
        ];
  return (
    <section className="card" aria-label="Season">
      <dl className="stats">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** The Games tab: All, then a chip for each sport with finished Games. A sport with more than one Season shows a Season picker under the chips, the current Season chosen until another is picked (ADR 0011); HomeScreen holds the choice, so it survives a summary; the chosen Season's season tiles sit above its Games, which the feed filters to it. */
function GamesTab({
  athleteId,
  onOpen,
  chosen,
  setChosen,
  chosenKey,
  setChosenKey,
}: {
  athleteId: string;
  onOpen: (gameId: string) => void;
  chosen: Season['sport'] | undefined;
  setChosen: (sport: Season['sport'] | undefined) => void;
  chosenKey: string | undefined;
  setChosenKey: (key: string | undefined) => void;
}) {
  const feed = useLive((live) => live.gameFeed(athleteId), [athleteId]);
  if (!feed) return null;
  const seasons = feed.seasons;
  const season = seasons.find((s) => s.sport === chosen);
  // the sport's Seasons the picker shows; the one chosen is the current Season, which comes first, unless another was picked
  const picks = chosen ? feed.picker.filter((s) => s.sport === chosen) : [];
  const picked: PickedSeason | undefined = picks.find((s) => keyOf(s) === chosenKey) ?? picks[0];
  // the picker is empty only with no Game and no Season, when seasons is the fallback zero basketball entry: that sport then shows its whole season, which is no Game
  const games = season ? feed.games.filter((game) => game.sport === season.sport && (!picked || game.season === picked.id)) : feed.games;
  // a sport or All starts over on that sport's current Season
  const choose = (sport?: Season['sport']) => {
    setChosen(sport);
    setChosenKey(undefined);
  };
  return (
    <main>
      <h1>Games</h1>
      <div className="chips">
        <button className="chip" aria-pressed={!season} onClick={() => choose()}>
          All
        </button>
        {seasons.map((s) => (
          <button key={s.sport} className="chip" aria-pressed={s.sport === season?.sport} onClick={() => choose(s.sport)}>
            {SPORT_LABELS[s.sport]}
          </button>
        ))}
      </div>
      {picked && picks.length > 1 && (
        <div className="chips" role="group" aria-label="Seasons">
          {picks.map((s) => (
            <button key={keyOf(s)} className="chip" aria-pressed={keyOf(s) === keyOf(picked)} onClick={() => setChosenKey(keyOf(s))}>
              {s.label}
            </button>
          ))}
        </div>
      )}
      {season && <SeasonTiles season={picked ?? season} games={games.length} />}
      <FeedRows games={games} onOpen={onOpen} />
    </main>
  );
}

/** The Insights tab: Practice Focus cards from the Athlete's last 5 Games, each with its drill (GLOSSARY: Practice Focus). */
function InsightsTab({ athleteId }: { athleteId: string }) {
  const cards = useLive((live) => live.practiceFocus(athleteId), [athleteId]);
  if (!cards) return null;
  return (
    <main>
      <h1>Insights</h1>
      {cards.length === 0 && <p>Nothing stands out in the last 5 Games.</p>}
      {cards.map((card) => (
        <section className="card" key={card.drill}>
          <h2>{card.title}</h2>
          <p>{card.drill}</p>
        </section>
      ))}
    </main>
  );
}

/** The Team's label: the Athlete's name, cut with "…" if it does not fit, then the text after it, which is never cut. */
function ScoreLabel({ name, children }: { name: string; children: ReactNode }) {
  return (
    <span className="score-label">
      <span className="score-name">{name}</span> <span>{children}</span>
    </span>
  );
}

/** A finished Game's summary, a result card: its badge and Final Score, the Opponent, date and the Athlete's line; basketball adds Plus/Minus, Playing Share and the tiles. */
function GameSummary({
  gameId,
  onBack,
  onEdit,
  onCorrect,
  onRemoved,
}: {
  gameId: string;
  onBack: () => void;
  onEdit: () => void;
  onCorrect: () => void;
  onRemoved: () => void;
}) {
  const game = useLive((live) => live.gameSummary(gameId), [gameId]);
  // only a Backlogged Game its Recorder entered has an entry to edit (ADR 0005); its Recorder can remove any finished Game (ADR 0008)
  const backlog = useLive((live) => live.backlogEntry(gameId), [gameId], { optional: true });
  // a finished recorded Game its Recorder is on corrects with Events (ADR 0012); the two Edits never both apply
  const correction = useLive((live) => live.correction(gameId), [gameId], { optional: true });
  const removable = useLive((live) => live.canRemoveGame(gameId), [gameId], { optional: true });
  // Remove asks first, and the confirm step says only what leaves the app: the Game is hidden, not erased (ADR 0006)
  const [confirming, setConfirming] = useState(false);
  const { run, alert, clear } = useCommand();
  // the Game was removed on another phone or tab, so there is nothing to show: the summary leaves (#164)
  useEffect(() => {
    if (game === null) onBack();
  }, [game]);
  if (!game) return null;
  const { letter, name } = resultOf(game.final);
  const made = game.spots.filter((spot) => spot.made).length;
  return (
    <main>
      <button onClick={onBack}>Back</button>
      <section className="card">
        <div className="result-head">
          <span className="badge" role="img" aria-label={name}>
            {letter}
          </span>
          <p className="final">
            <ScoreLabel name={game.athleteName}>
              {game.final.team} – Opponent {game.final.opponent}
            </ScoreLabel>
          </p>
        </div>
        <h1>{game.opponent}</h1>
        <p>{gameDateText(game.gameDate, new Date())}</p>
        <p>{gameLineText(game)}</p>
        {game.spots.length > 0 && (
          <HalfCourt label={`Half court: ${made} made, ${game.spots.length - made} missed`}>
            {game.spots.map((spot, i) => (
              <circle
                key={i}
                className={spot.made ? 'shot-dot make' : 'shot-dot miss'}
                cx={toFt(spot.x, widthFt)}
                cy={toFt(spot.y, lengthFt)}
                r="1.5"
              />
            ))}
          </HalfCourt>
        )}
        {game.sport === 'basketball' && (
          <>
            <p>
              Plus/Minus {game.backlogged ? '—' : signed(game.line.plusMinus)} · Playing Share{' '}
              {game.backlogged ? '—' : `${Math.round(game.playingShare * 100)}%`}
            </p>
            <p>{(['steal', 'block', 'turnover', 'foul'] as const).map((type) => `${TILE_LABELS[type]} ${game.tiles[type]}`).join(' · ')}</p>
          </>
        )}
      </section>
      {backlog && <button onClick={onEdit}>Edit</button>}
      {correction && <button onClick={onCorrect}>Edit</button>}
      {removable && !confirming && <button onClick={() => setConfirming(true)}>Remove</button>}
      {removable && confirming && (
        <section className="card">
          <p>Remove this Game? It leaves the Games feed and the season line on every phone, and the app can't bring it back.</p>
          {alert && <p role="alert">{alert}</p>}
          <button onClick={() => run((core) => core.removeGame(gameId), { onDone: onRemoved })}>Yes, remove</button>
          <button onClick={() => { clear(); setConfirming(false); }}>Cancel</button>
        </section>
      )}
    </main>
  );
}

/** Add past Game (no gameId) or Edit past Game: a Backlogged Game, entered from its Totals (ADR 0005). Loads its prefill before the fields, as GameSetupForm does. */
function BacklogForm({
  athleteId,
  athleteName,
  gameId,
  onDone,
}: {
  athleteId: string;
  athleteName: string;
  gameId?: string;
  onDone: (savedGameId?: string) => void;
}) {
  const setup = useLive((live) => live.gameSetup(athleteId), [athleteId]);
  const entry = useLive((live) => (gameId ? live.backlogEntry(gameId) : Promise.resolve(undefined)), [gameId]);
  // an Edit labels the Game's own Athlete: another tab can change the selected one while this form is open
  const summary = useLive((live) => (gameId ? live.gameSummary(gameId) : Promise.resolve(undefined)), [gameId]);
  // the Game left this phone with its Athlete: the form returns, and its summary leaves too. A removal keeps the entry, so the form stays until Cancel or Save (#164)
  useEffect(() => {
    if (gameId && entry === null) onDone();
  }, [entry]);
  if (!setup || (gameId && !entry)) return null;
  return (
    <BacklogFields
      athleteId={athleteId}
      athleteName={summary?.athleteName ?? athleteName}
      gameId={gameId}
      setup={setup}
      entry={entry ?? undefined}
      onDone={onDone}
    />
  );
}

/** The fields hold what the Recorder types from the first render on; the prefill only seeds them. */
function BacklogFields({
  athleteId,
  athleteName,
  gameId,
  setup,
  entry,
  onDone,
}: {
  athleteId: string;
  athleteName: string;
  gameId?: string;
  setup: GameSetup;
  entry?: BacklogEntry;
  onDone: (savedGameId?: string) => void;
}) {
  const [sport, setSport] = useState<GameFormat['sport']>(entry?.sport ?? setup.sport);
  const [opponent, setOpponent] = useState(entry?.opponentName ?? '');
  const [gameDate, setGameDate] = useState(entry?.gameDate ?? '');
  // by key, so a sport's typed counts stay put when the sport changes: the keys do not overlap
  const [text, setText] = useState<Record<string, string>>(() => (entry ? textOf(entry.totals) : {}));
  // a second tap before the save lands would write a second Game: run's block refuses it
  const { run, alert, busy } = useCommand();
  const typed = (key: string) => text[key] ?? '';
  const scores: CountField[] = [
    ['teamScore', `${athleteName} score`],
    ['opponentScore', 'Opponent score'],
  ];
  const counts = countFields(sport);
  const fields: CountField[] = [...scores, ...counts];
  const field = ([key, label]: CountField) => (
    <label key={key}>
      {key === 'teamScore' ? <ScoreLabel name={athleteName}>score</ScoreLabel> : label}
      <input
        value={typed(key)}
        onChange={(e) => setText((current) => ({ ...current, [key]: e.target.value }))}
        inputMode="numeric"
        autoComplete="off"
      />
    </label>
  );
  // a count is a whole number or the form says which one is not: no coercion, no rounding
  const notWholeField = notWhole(fields, text);
  const ready = opponent.trim() !== '' && gameDate !== '' && typed('teamScore').trim() !== '' && typed('opponentScore').trim() !== '';
  const draft = ready && !notWholeField ? { sport, opponentName: opponent.trim(), gameDate, totals: totalsOf(sport, text) } : undefined;
  const problem = notWholeField ? `${notWholeField[1]} must be a whole number.` : draft && backlogProblem(draft, setup.gameDate);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft || problem) return;
    if (gameId) run((core) => core.editBacklog(gameId, draft), { block: true, onDone: () => onDone() });
    else run((core) => core.backlogGame({ athleteId, ...draft }), { block: true, onDone });
  };
  return (
    <main>
      <h1>{gameId ? 'Edit past Game' : 'Add past Game'}</h1>
      <form onSubmit={submit}>
        <label>
          Sport
          <select value={sport} disabled={gameId !== undefined} onChange={(e) => setSport(e.target.value as GameFormat['sport'])}>
            <option value="basketball">Basketball</option>
            <option value="softball">Softball</option>
            <option value="baseball">Baseball</option>
          </select>
        </label>
        <label>
          Opponent
          <input value={opponent} onChange={(e) => setOpponent(e.target.value)} required autoComplete="off" />
        </label>
        <label>
          Date
          <input type="date" value={gameDate} max={setup.gameDate} onChange={(e) => setGameDate(e.target.value)} required />
        </label>
        <h2>Final Score</h2>
        <div className="counts">{scores.map(field)}</div>
        <h2>Totals</h2>
        <p className="quiet">Optional. A blank count is 0.</p>
        <div className="counts">{counts.map(field)}</div>
        {/* above the buttons, as AthleteForm places it: the alert sits directly above Save, where a Recorder reaching Save reads it */}
        {problem && <p role="alert">{problem}</p>}
        {alert && <p role="alert">{alert}</p>}
        {!ready && <p className="quiet">Opponent, Date and both scores are needed to save.</p>}
        <button className="primary" disabled={!draft || problem !== undefined || busy}>
          Save
        </button>
        <button type="button" onClick={() => onDone()}>
          Cancel
        </button>
      </form>
    </main>
  );
}

/** Edit Game (ADR 0012): a finished recorded Game's Recorder corrects its details, Final Score and counted Events. Loads its prefill before the fields, as BacklogForm does. */
function CorrectionForm({ gameId, athleteName, onDone }: { gameId: string; athleteName: string; onDone: () => void }) {
  const correction = useLive((live) => live.correction(gameId), [gameId]);
  // an Edit labels the Game's own Athlete: another tab can select another one while this form is open
  const summary = useLive((live) => live.gameSummary(gameId), [gameId]);
  // the Game was removed, here or on another phone: the form returns, and its summary leaves too (#164)
  useEffect(() => {
    if (correction === null) onDone();
  }, [correction]);
  if (!correction) return null;
  return <CorrectionFields gameId={gameId} athleteName={summary?.athleteName ?? athleteName} correction={correction} onDone={onDone} />;
}

/** An Event as the entry controls make it, before its Period is set: Omit over each kind of Event, so each keeps its own fields. */
type DistributeOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type CorrectionEntry = DistributeOmit<CorrectionEvent, 'period'>;

/** A counted Event's row on the Edit screen, in the words the live screen's Undo uses (words.ts). */
function correctionLabel(event: CorrectionEvent): string {
  switch (event.type) {
    // a Shot names its Zone too, so two Shots of one result read apart (GLOSSARY: Zone)
    case 'shot':
      return `${shotLabel(event.value, event.made)} · ${zoneLabel(zoneOf(event.x, event.y, event.value))}`;
    case 'free_throw':
      return freeThrowLabel(event.made);
    case 'plate_appearance':
      return event.rbi > 0 ? `${outcomeLabel(event.outcome)} · ${event.rbi} RBI` : outcomeLabel(event.outcome);
    case 'baserunning':
      return baseLabel(event.base, event.stolen);
    default:
      return TILE_LABELS[event.type];
  }
}

/** The fields hold what the Recorder types from the first render on; the prefill only seeds them. Remove hides a counted Event and an Add holds a new one: nothing is written until Save. */
function CorrectionFields({ gameId, athleteName, correction, onDone }: { gameId: string; athleteName: string; correction: Correction; onDone: () => void }) {
  const [opponent, setOpponent] = useState(correction.opponentName);
  const [gameDate, setGameDate] = useState(correction.gameDate);
  const [teamScore, setTeamScore] = useState(String(correction.final.team));
  const [opponentScore, setOpponentScore] = useState(String(correction.final.opponent));
  // the counted Events Remove hides, by id, and the Events Add holds, in the order they were added
  const [removed, setRemoved] = useState<string[]>([]);
  const [added, setAdded] = useState<CorrectionEvent[]>([]);
  // the Period whose Add panel is open; one at a time. Its armed Outcome and Stole belong to that panel, so closing it clears them
  const [adding, setAdding] = useState<number>();
  const [armed, setArmed] = useState<Outcome>();
  const [stealing, setStealing] = useState(false);
  // a second tap before the save lands would write a second Correction: run's block refuses it
  const { run, alert, busy } = useCommand();
  // a removed id that another phone's Correction retracted is no longer live, and the core refuses a Correction that names it
  const hidden = removed.filter((id) => correction.events.some((event) => event.id === id));
  const today = correction.today;
  const whole = (text: string) => /^\d+$/.test(text) && Number(text) <= SCORE_MAX;
  const scoresWhole = whole(teamScore) && whole(opponentScore);
  const ready = opponent.trim() !== '' && gameDate !== '' && gameDate <= today && scoresWhole;
  // the Events the Game counts as it is edited: the counted ones not hidden, then the added ones
  const counted = [...correction.events.filter((event) => !hidden.includes(event.id)), ...added];
  const toggle = (period: number) => {
    setAdding(adding === period ? undefined : period);
    setArmed(undefined);
    setStealing(false);
  };
  const addEvent = (period: number, entry: CorrectionEntry) => setAdded((list) => [...list, { ...entry, period }]);
  const submit = () => {
    if (!ready) return;
    run((core) => core.correctGame(gameId, { opponentName: opponent.trim(), gameDate, final: { team: Number(teamScore), opponent: Number(opponentScore) }, removed: hidden, added }), {
      block: true,
      onDone,
    });
  };
  return (
    <main>
      <h1>Edit Game</h1>
      <label>
        Opponent
        <input value={opponent} onChange={(e) => setOpponent(e.target.value)} required autoComplete="off" />
      </label>
      <label>
        Date
        <input type="date" value={gameDate} max={today} onChange={(e) => setGameDate(e.target.value)} required />
      </label>
      <section className="card">
        <h2>Final Score</h2>
        <div className="counts">
          <label>
            <ScoreLabel name={athleteName}>score</ScoreLabel>
            <input value={teamScore} onChange={(e) => setTeamScore(e.target.value)} inputMode="numeric" autoComplete="off" />
          </label>
          <label>
            Opponent score
            <input value={opponentScore} onChange={(e) => setOpponentScore(e.target.value)} inputMode="numeric" autoComplete="off" />
          </label>
        </div>
      </section>
      {Array.from({ length: correction.lastPeriod }, (_, i) => i + 1).map((period) => {
        const name = periodLabel(correction.periodFormat, period);
        const existing = correction.events.filter((event) => event.period === period && !hidden.includes(event.id));
        const pending = added.flatMap((event, index) => (event.period === period ? [{ event, index }] : []));
        // this Period's counts, as its entry controls show them: its counted Events as edited
        const inPeriod = counted.filter((event) => event.period === period);
        const freeThrows = inPeriod.flatMap((event) => (event.type === 'free_throw' ? [event.made] : []));
        const tiles = Object.fromEntries(
          (Object.keys(TILE_LABELS) as TileEventType[]).map((type) => [type, inPeriod.filter((event) => event.type === type).length]),
        ) as Record<TileEventType, number>;
        const open = adding === period;
        return (
          <section key={period} className="card" aria-label={name}>
            <h2>{name}</h2>
            <ul>
              {existing.map((event) => (
                <li key={event.id}>
                  {correctionLabel(event)}{' '}
                  <button aria-label={`Remove ${correctionLabel(event)}`} onClick={() => setRemoved((list) => [...list, event.id])}>
                    Remove
                  </button>
                </li>
              ))}
              {pending.map(({ event, index }) => (
                <li key={`added:${index}`}>
                  {correctionLabel(event)}{' '}
                  <button aria-label={`Remove ${correctionLabel(event)}`} onClick={() => setAdded((list) => list.filter((_, i) => i !== index))}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
            <button aria-label={open ? `Close ${name}` : `Add to ${name}`} aria-expanded={open} onClick={() => toggle(period)}>
              {open ? 'Close' : 'Add'}
            </button>
            {open &&
              (correction.sport === 'basketball' ? (
                <>
                  <ShotEntry threePointers={correction.threePointers} tally="" onShot={(shot) => addEvent(period, { type: 'shot', ...shot })} />
                  <FreeThrowRow
                    made={freeThrows.filter(Boolean).length}
                    attempted={freeThrows.length}
                    onFreeThrow={(made) => addEvent(period, { type: 'free_throw', made })}
                  />
                  <StatTiles tiles={tiles} onTile={(type) => addEvent(period, { type })} />
                </>
              ) : (
                <section className="plate-appearance" aria-label="Plate Appearance">
                  <PlateAppearanceEntry
                    pending={armed}
                    onPending={setArmed}
                    onPlateAppearance={(pa) => {
                      setArmed(undefined);
                      addEvent(period, { type: 'plate_appearance', ...pa });
                    }}
                  />
                  {/* the live row's shape without the Diamond: a Correction has no 'on base' state */}
                  <div className="base-moves" role="group" aria-label="Base">
                    <button className={stealing ? 'primary' : undefined} aria-pressed={stealing} onClick={() => setStealing(!stealing)}>
                      Stole
                    </button>
                    {(Object.keys(BASE_LABELS) as BaseMove[]).map((base) => (
                      <button
                        key={base}
                        onClick={() => {
                          setStealing(false);
                          addEvent(period, { type: 'baserunning', base, stolen: stealing });
                        }}
                      >
                        {BASE_LABELS[base]}
                      </button>
                    ))}
                  </div>
                </section>
              ))}
          </section>
        );
      })}
      {/* above Save, where a Recorder reaching Save reads it, as BacklogFields places it */}
      {gameDate > today && <p role="alert">A Game can't be dated after today.</p>}
      {!scoresWhole && <p role="alert">Scores are whole numbers from 0 to {SCORE_MAX}.</p>}
      {alert && <p role="alert">{alert}</p>}
      {(opponent.trim() === '' || gameDate === '') && <p className="quiet">Opponent, Date and Final Score are needed to save.</p>}
      <button className="primary" disabled={!ready || busy} onClick={submit}>
        Save
      </button>
      <button onClick={() => onDone()}>Cancel</button>
    </main>
  );
}

/** Settings: Button Size, the phone setting the live screen reads (GLOSSARY: Button Size). */
function SettingsScreen({ onDone }: { onDone: () => void }) {
  const size = useLive((live) => live.buttonSize(), []);
  const [deleting, setDeleting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const phone = useLive((live) => live.phoneAccount(), [], { optional: true });
  const field = useLive((live) => live.fieldMode(), []);
  // a setting the store refused: the alert shows until a setting lands
  const { run, alert } = useCommand();
  if (deleting) return <DeleteAccount onCancel={() => setDeleting(false)} />;
  if (signingOut) return <SignOut onCancel={() => setSigningOut(false)} />;
  if (!size || field == null) return null;
  return (
    <main>
      <section className="card">
        <h1>Settings</h1>
        <div className="sizes" role="group" aria-label="Button Size">
          {BUTTON_SIZES.map((option) => (
            <button
              key={option}
              aria-pressed={option === size}
              className={option === size ? 'primary' : undefined}
              onClick={() => run((core) => core.setButtonSize(option))}
            >
              {SIZE_LABELS[option]}
            </button>
          ))}
        </div>
        <button
          aria-pressed={field}
          className={field ? 'primary' : undefined}
          onClick={() => run((core) => core.setFieldMode(!field))}
        >
          Field mode
        </button>
        {alert && <p role="alert">{alert}</p>}
      </section>
      {phone && phone.state !== 'signed-out' && (
        <>
          <p>Signed in as {phone.email}</p>
          <button onClick={() => setSigningOut(true)}>Sign out</button>
        </>
      )}
      <button onClick={() => setDeleting(true)}>Delete my account and all data</button>
      <button className="primary" onClick={onDone}>
        Done
      </button>
    </main>
  );
}

/** Names what happens to each Athlete, then deletes: the account on the server, and everything on this phone. */
function DeleteAccount({ onCancel }: { onCancel: () => void }) {
  const [summary, setSummary] = useState<DeletionSummary>();
  const [unreadable, setUnreadable] = useState(false);
  const phone = useLive((live) => live.phoneAccount(), []);
  const { run, alert, busy } = useCommand();
  // a passing Athlete's Member comes from the server, so the list waits for it and says so when it cannot load
  useEffect(() => {
    run((core) => core.deletionSummary(), {
      onDone: setSummary,
      onRefused: () => setUnreadable(true),
      message: 'Could not load what deleting removes. Check the connection and try again.',
    });
  }, []);
  if (unreadable) {
    return (
      <main>
        <h1>Delete my account and all data</h1>
        <p role="alert">{alert}</p>
        <button onClick={onCancel}>Cancel</button>
      </main>
    );
  }
  if (!summary || !phone) return null;
  // on success the phone has no Athlete, so App shows first run and this screen goes
  const remove = () => run((core) => core.deleteAccount(), { block: true, message: 'Could not delete. Check the connection and try again.' });
  // a session the server ended clears only this phone: the Account stays on the server until its address signs in again
  const ended = phone.state === 'session-ended';
  return (
    <main>
      <section className="card">
        <h1>{ended ? 'Clear this phone' : 'Delete my account and all data'}</h1>
        <p>
          {ended ? (
            'This only clears this phone. Your Account and its data stay on the server. Sign in again first to delete them.'
          ) : (
            <>
              {phone.state !== 'signed-out' ? 'This deletes your account from the server and clears this phone.' : 'This clears this phone.'} It cannot be
              undone.
            </>
          )}
        </p>
        <ul>
          {summary.athletes.length === 0 && <li>Athletes: none</li>}
          {summary.athletes.map((athlete, i) => (
            <li key={i}>{fateLine(athlete)}</li>
          ))}
          <li>Photos on this phone: {summary.photos}</li>
          <li>Not yet synced: {summary.unsynced}</li>
        </ul>
      </section>
      <button disabled={busy} onClick={remove}>
        {ended ? 'Clear this phone' : 'Delete everything'}
      </button>
      <button disabled={busy} onClick={onCancel}>
        Cancel
      </button>
      {alert && <p role="alert">{alert}</p>}
    </main>
  );
}

/** Sign out: says what the phone loses and keeps, then clears this phone; the Account and its rows stay on the server. */
function SignOut({ onCancel }: { onCancel: () => void }) {
  const photos = useLive((live) => live.photoCount(), []);
  const { run, alert, busy } = useCommand();
  if (photos === undefined) return null;
  // on success the phone has no Athlete, so App shows first run and this screen goes
  const signOut = () => run((core) => core.signOut(), { block: true, message: SIGN_OUT_REFUSED });
  return (
    <main>
      <section className="card">
        <h1>Sign out</h1>
        <p>
          This clears this phone. Your Athletes and Games stay on your Account. Photos are only on this phone and can&apos;t be brought
          back.
        </p>
        <ul>
          <li>Photos on this phone: {photos}</li>
        </ul>
      </section>
      <button disabled={busy} onClick={signOut}>
        Sign out
      </button>
      <button disabled={busy} onClick={onCancel}>
        Cancel
      </button>
      {alert && <p role="alert">{alert}</p>}
    </main>
  );
}

/** One side of the Team–Opponent strip: its label, a − count + row. */
function ScoreSide({ label, value, onAdjust }: { label: string; value: number; onAdjust: (delta: 1 | -1) => void }) {
  return (
    <div className="side" role="group" aria-label={label}>
      <span className="score-name">{label}</span>
      <div>
        <button aria-label={`${label} -1`} disabled={value === 0} onClick={() => onAdjust(-1)}>
          −
        </button>
        <span className="count">{value}</span>
        <button aria-label={`${label} +1`} disabled={value >= SCORE_MAX} onClick={() => onAdjust(1)}>
          +
        </button>
      </div>
    </div>
  );
}

/** End Game: the Final Score, prefilled from the strip. Submit stays disabled until both sides have a whole number. */
function EndGameForm({
  formRef,
  run,
  gameId,
  athleteName,
  score,
  onEnded,
  onCancel,
}: {
  formRef: RefObject<HTMLFormElement | null>;
  run: Run;
  gameId: string;
  athleteName: string;
  score: Scores;
  onEnded: () => void;
  onCancel: () => void;
}) {
  const [team, setTeam] = useState(String(score.team));
  const [opponent, setOpponent] = useState(String(score.opponent));
  const whole = (text: string) => /^\d+$/.test(text) && Number(text) <= SCORE_MAX;
  const valid = whole(team) && whole(opponent);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    // leaves the Game on screen before the store closes it, so Home does not flash in between
    onEnded();
    // a refused End Game leaves the Game live, and the live screen says so
    run((core) => core.endGame(gameId, { teamScore: Number(team), opponentScore: Number(opponent) }));
  };
  return (
    <form ref={formRef} onSubmit={submit}>
      <h2>Final Score</h2>
      <label>
        <ScoreLabel name={athleteName}>final</ScoreLabel>
        <input value={team} onChange={(e) => setTeam(e.target.value)} inputMode="numeric" autoComplete="off" />
      </label>
      <label>
        Opponent final
        <input value={opponent} onChange={(e) => setOpponent(e.target.value)} inputMode="numeric" autoComplete="off" />
      </label>
      {!valid && <p role="alert">Scores are whole numbers from 0 to {SCORE_MAX}.</p>}
      <button className="primary" disabled={!valid}>
        Save Final Score
      </button>
      <button type="button" onClick={onCancel}>
        Keep playing
      </button>
    </form>
  );
}

/** Game Complete, shown once End Game closes the Game: a result card (trophy, Final, the W/L/T badge and Final Score, the Athlete's line, Plus/Minus), then Share card and Copy text below it. */
function GameComplete({ gameId, onDone }: { gameId: string; onDone: () => void }) {
  const game = useLive((live) => live.gameSummary(gameId), [gameId]);
  // the text is read before the tap, so the click reaches the clipboard with no await in between (iOS drops the gesture across one)
  const text = useLive((live) => live.gameCopyText(gameId), [gameId], { optional: true });
  // the outcome shows for 2 seconds in place, no modal; a new object per tap restarts the timer
  const [copied, setCopied] = useState<{ label: string }>();
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(undefined), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  // the card is drawn as the sheet opens, so a tap on Share card reaches the share sheet with no await in between (iOS drops the gesture across one)
  const card = useLive((live) => live.gameCard(gameId), [gameId], { optional: true });
  const [image, setImage] = useState<File>();
  const [drawFailed, setDrawFailed] = useState(false);
  useEffect(() => {
    if (!card) return;
    // a card that re-emits aborts the render it supersedes; that abort is not a failure
    const controller = new AbortController();
    setImage(undefined);
    setDrawFailed(false);
    renderShareCard(card, controller.signal).then(
      (png) => setImage(new File([png], 'statelite-final.png', { type: 'image/png' })),
      (error: Error) => {
        if (error.name === 'AbortError') return;
        console.error(error);
        setDrawFailed(true);
      },
    );
    return () => controller.abort();
  }, [card]);
  // the drawn card's preview: one object URL per image, revoked when the image goes
  const [preview, setPreview] = useState<string>();
  useEffect(() => {
    if (!image) return;
    const url = URL.createObjectURL(image);
    setPreview(url);
    return () => {
      URL.revokeObjectURL(url);
      setPreview(undefined);
    };
  }, [image]);
  // the Game was removed on another phone or tab: Game Complete goes Home (#164). liveGame does not read removed, so the summary's null is the signal
  useEffect(() => {
    if (game === null) onDone();
  }, [game]);
  if (!game) return null;
  // the phone cannot share files: the image downloads instead
  const download = (file: File) => {
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const shareCard = () => {
    if (!image) return;
    if (navigator.canShare?.({ files: [image] })) {
      // a cancelled share is not an error; any other refusal downloads the image
      void navigator.share({ files: [image] }).catch((error: Error) => {
        if (error.name !== 'AbortError') download(image);
      });
      return;
    }
    download(image);
  };
  const copy = () => {
    if (!text) return;
    // a missing clipboard API lands on the same Copy failed label as a refused write
    const written = navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('no clipboard'));
    written.then(
      () => setCopied({ label: 'Copied' }),
      () => setCopied({ label: 'Copy failed' }),
    );
  };
  const { letter, name } = resultOf(game.final);
  const won = letter === 'W';
  return (
    <>
      <section className="card" aria-label="Game Complete">
        <div className="result-head">
          {/* the trophy and the gold letter mark a win; a loss or a tie has the plain badge the result rows use */}
          {won && (
            <svg
              className="trophy"
              viewBox="0 0 24 24"
              width="28"
              height="28"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 0 1-3 3" />
            </svg>
          )}
          <h1>Final</h1>
        </div>
        <div className="result-head">
          <span className={won ? 'badge result-badge' : 'badge'} role="img" aria-label={name}>
            {letter}
          </span>
          <p className="final">
            {/* each name gives way with "…"; the scores and the dash keep their width */}
            <span className="score-label">
              <span className="score-name">{game.athleteName}</span>{' '}
              <span className="score-text">{game.final.team} –</span>{' '}
              <span className="score-name">{game.opponent}</span>{' '}
              <span className="score-text">{game.final.opponent}</span>
            </span>
          </p>
        </div>
        <p>{gameLineText(game)}</p>
        {game.sport === 'basketball' && <p>Plus/Minus {signed(game.line.plusMinus)}</p>}
      </section>
      {/* the space is held while the card draws; a card that cannot be drawn leaves none */}
      {!drawFailed && (
        <div className="share-preview">
          {preview && (
            <img src={preview} alt={`Share card: ${game.athleteName} vs ${game.opponent}, ${game.final.team}–${game.final.opponent}`} />
          )}
        </div>
      )}
      <button className="primary" disabled={image === undefined} onClick={shareCard}>
        Share card
      </button>
      {drawFailed && <p role="status">Share card could not be drawn</p>}
      <button disabled={!text} onClick={copy}>
        Copy text
      </button>
      <p role="status">{copied?.label}</p>
    </>
  );
}

const toFt = (spot: number, feet: number) => (spot / 100) * feet;
const { widthFt, lengthFt, basketFt } = HALF_COURT;

/** The half court drawn to scale: its lines, then the Spots a caller marks on it. Shot entry and the Summary both draw it (#276). */
function HalfCourt({ label, children, ...props }: ComponentProps<'svg'> & { label: string }) {
  return (
    <svg
      className="court"
      viewBox={`0 0 ${widthFt} ${lengthFt}`}
      style={{ aspectRatio: `${widthFt} / ${lengthFt}` }}
      role="img"
      aria-label={label}
      {...props}
    >
      <rect x="0" y="0" width={widthFt} height={lengthFt} />
      <path d={THREE_POINT_LINE} />
      <circle cx={widthFt / 2} cy={basketFt} r="0.75" />
      {children}
    </svg>
  );
}

/** A tap on the half court, and the value the arc presets it to, until MAKE or MISS records it. */
type PendingShot = { x: number; y: number; value: 2 | 3 };
// a keyboard Recorder's Spot starts in the key, a 2 (#248); one arrow press moves it 2% of the court, about a foot
const KEY_START = { x: 50, y: 40 };
const ARROW_STEP = 2;
const ARROW_STEPS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const clampSpot = (n: number) => Math.min(100, Math.max(0, n));

/** Shot entry: tap the spot, then MAKE or MISS. Nothing is saved until the result tap (plan: Shot entry). */
function ShotEntry({
  threePointers,
  tally,
  onShot,
  onTurnOnThreePointers,
}: {
  threePointers: boolean;
  tally: string;
  /** `refused` puts the Spot back if the store refuses the Shot */
  onShot: (shot: PendingShot & { made: boolean }, refused: () => void) => void;
  /** Shown only when given; `onDone` runs once the store has turned Three-Pointers on */
  onTurnOnThreePointers?: (onDone: () => void) => void;
}) {
  const [pending, setPending] = useState<PendingShot>();
  const court = useRef<SVGSVGElement>(null);
  // with Three-Pointers off every Shot is a 2; the preset stays underneath, so turning them on gives a Spot already tapped its value
  const value = pending && (threePointers ? pending.value : 2);
  // the court is drawn in feet, so a spot is read off the box as 0–100 on each axis
  const place = (e: MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * 100;
    const y = ((e.clientY - box.top) / box.height) * 100;
    setPending({ x, y, value: arcPreset(x, y) });
  };
  // an arrow key steps the pending Spot, or the key's start when none is pending; the preset follows it as a tap's does (#248)
  const nudge = (e: KeyboardEvent<SVGSVGElement>) => {
    const step = ARROW_STEPS[e.key];
    if (!step) return;
    e.preventDefault();
    const from = pending ?? KEY_START;
    const x = clampSpot(from.x + step[0] * ARROW_STEP);
    const y = clampSpot(from.y + step[1] * ARROW_STEP);
    setPending({ x, y, value: arcPreset(x, y) });
  };
  // the court's name says the Zone its Shot would count in, from the Spot and its current value (#248)
  const name = pending && value ? `Half court, ${zoneLabel(zoneOf(pending.x, pending.y, value))}, ${value}PT` : 'Half court';
  // the arc presets the value; the Recorder can flip it until the result tap
  const flip = () => {
    if (pending) setPending({ ...pending, value: pending.value === 2 ? 3 : 2 });
  };
  // the spot clears at the tap and comes back if the store refuses the Shot, so a retry records the same spot
  const record = (made: boolean) => {
    if (!pending || !value) return;
    const spot = pending;
    setPending(undefined);
    onShot({ x: spot.x, y: spot.y, value, made }, () => setPending((current) => current ?? spot));
  };
  // the 3PT button that replaces this one is disabled until a Spot is picked, so the court takes a keyboard Recorder's focus (#248)
  const turnOn = () =>
    onTurnOnThreePointers?.(() => {
      if (!pending) court.current?.focus();
    });
  return (
    <div className="shot-entry">
      <HalfCourt ref={court} label={name} tabIndex={0} onClick={place} onKeyDown={nudge}>
        {pending && <circle className="spot" cx={toFt(pending.x, widthFt)} cy={toFt(pending.y, lengthFt)} r="1.5" />}
      </HalfCourt>
      <div className="shot-controls" role="group" aria-label="Shot result">
        {threePointers ? (
          <button aria-pressed={value === 3} disabled={!pending} onClick={flip}>
            3PT
          </button>
        ) : (
          onTurnOnThreePointers && (
            <button className="turn-on" onClick={turnOn}>
              Turn on 3PT
            </button>
          )
        )}
        <button className="make" disabled={!pending} onClick={() => record(true)}>
          MAKE
        </button>
        <button className="miss" disabled={!pending} onClick={() => record(false)}>
          MISS
        </button>
        <p className="shot-count">{tally}</p>
      </div>
    </div>
  );
}

/** The Free Throw row: MAKE and MISS record one, and the count reads made/attempted. */
function FreeThrowRow({ made, attempted, onFreeThrow }: { made: number; attempted: number; onFreeThrow: (made: boolean) => void }) {
  return (
    <div className="free-throws" role="group" aria-label="Free Throw">
      <button className="make" onClick={() => void onFreeThrow(true)}>
        MAKE
      </button>
      <span className="ft-count">
        <small>Free Throws</small>
        <span className="count">
          {made}/{attempted}
        </span>
      </span>
      <button className="miss" onClick={() => void onFreeThrow(false)}>
        MISS
      </button>
    </div>
  );
}

/** The stat tiles: one tap records a Stat; `flash` is the tile LiveGame flashes once the store saves it. */
function StatTiles({ tiles, flash, onTile }: { tiles: Record<TileEventType, number>; flash?: TileEventType; onTile: (type: TileEventType) => void }) {
  return (
    <div className="tiles">
      {(Object.keys(TILE_LABELS) as TileEventType[]).map((type) => (
        <button key={type} className={flash === type ? 'tile flash' : 'tile'} onClick={() => void onTile(type)}>
          {TILE_LABELS[type]} <span className="count">{tiles[type]}</span>
        </button>
      ))}
    </div>
  );
}

/** The Outcome grid and its RBI chips. The armed Outcome stays in LiveGame: Undo and Next period clear it, and the batting line hides while it is up. */
function PlateAppearanceEntry({
  pending,
  onPending,
  onPlateAppearance,
}: {
  pending?: Outcome;
  onPending: (outcome?: Outcome) => void;
  onPlateAppearance: (entry: { outcome: Outcome; rbi: number }) => void;
}) {
  return (
    <>
      <div className="outcomes" role="group" aria-label="Outcome">
        <div className="group-head">
          <span className="group-label">Outcome</span>
        </div>
        {OUTCOMES.map((outcome) => (
          <button key={outcome} aria-pressed={pending === outcome} className={pending === outcome ? 'primary' : undefined} onClick={() => onPending(outcome)}>
            {OUTCOME_LABELS[outcome]}
          </button>
        ))}
      </div>
      {pending && (
        <div className="rbi" role="group" aria-label="RBI">
          <div className="group-head">
            <span className="group-label">RBI?</span>
            <button onClick={() => onPending(undefined)}>Cancel</button>
          </div>
          {[0, 1, 2, 3, 4].map((rbi) => (
            <button key={rbi} onClick={() => onPlateAppearance({ outcome: pending, rbi })}>
              {rbi} RBI
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** The Base row, up while the Athlete is on base. Stole stays in LiveGame: a Game Complete unmounts this row, and Stole must survive it. */
function BaserunningEntry({
  onBase,
  stealing,
  onStealing,
  onBaserunning,
}: {
  onBase?: Base;
  stealing: boolean;
  onStealing: (stealing: boolean) => void;
  onBaserunning: (move: { base: BaseMove; stolen: boolean }) => void;
}) {
  if (!onBase) return null;
  return (
    <div className="base-moves" role="group" aria-label="Base">
      <Diamond onBase={onBase} />
      <button className={stealing ? 'primary' : undefined} aria-pressed={stealing} onClick={() => onStealing(!stealing)}>
        Stole
      </button>
      {movesFrom(onBase).map((base) => (
        <button key={base} onClick={() => void onBaserunning({ base, stolen: stealing })}>
          {BASE_LABELS[base]}
        </button>
      ))}
    </div>
  );
}

/** The Athlete-only diamond: a dot on the base they hold (plan: softball and baseball live screen). */
function Diamond({ onBase }: { onBase: Base }) {
  const dot: Record<Base, [number, number]> = { first: [70, 40], second: [40, 10], third: [10, 40] };
  return (
    <svg className="diamond" viewBox="0 0 80 80" width="88" height="88" role="img" aria-label={`On ${onBase}`}>
      <polygon points="40,70 70,40 40,10 10,40" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx={dot[onBase][0]} cy={dot[onBase][1]} r="7" fill="currentColor" />
    </svg>
  );
}

/** Bleacher: two swipe pages, Shots then Other stats, under a switch that shows the page in view and scrolls to the other on tap, and a sideways swipe that starts off the pages turns the page too (#247). */
function BleacherPages({ shots, otherStats }: { shots: ReactNode; otherStats: ReactNode }) {
  const pages = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState<'Shots' | 'Other stats'>('Shots');
  // a swipe or a tap that moves the pages past half their width puts the other page in view
  const onScroll = () => {
    const el = pages.current;
    if (el) setInView(el.scrollLeft * 2 >= el.clientWidth ? 'Other stats' : 'Shots');
  };
  const show = (page: 'Shots' | 'Other stats') => {
    const el = pages.current;
    if (el) el.scrollTo({ left: page === 'Other stats' ? el.clientWidth : 0, behavior: 'smooth' });
  };
  // a sideways swipe that starts off the pages turns the page, so a thumb on the dock or the score strip works too
  useEffect(() => {
    // where a swipe started, copied out of the touch; .pages and the open Shifts list scroll sideways themselves, and the End Game form sits over the pages, so a touch there is left to the browser
    let start: { x: number; y: number } | undefined;
    const onTouchStart = (e: TouchEvent) => {
      start = e.touches.length === 1 && !(e.target as Element).closest('.pages, .shift-list, form') ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : undefined;
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (!start) return;
      const dx = e.changedTouches[0].clientX - start.x;
      const dy = e.changedTouches[0].clientY - start.y;
      start = undefined;
      // 48px sideways and more than up or down; a tap or a short drag leaves the page where it is
      if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy)) show(dx < 0 ? 'Other stats' : 'Shots');
    };
    const passive = { passive: true };
    document.addEventListener('touchstart', onTouchStart, passive);
    document.addEventListener('touchend', onTouchEnd, passive);
    return () => {
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('touchend', onTouchEnd);
    };
  }, []);
  return (
    <>
      <div className="sizes pages-switch">
        {(['Shots', 'Other stats'] as const).map((page) => (
          <button key={page} aria-pressed={inView === page} className={inView === page ? 'primary' : undefined} onClick={() => show(page)}>
            {page}
          </button>
        ))}
      </div>
      <div className="pages" ref={pages} onScroll={onScroll}>
        <section className="page" aria-label="Shots">
          {shots}
        </section>
        <section className="page" aria-label="Other stats">
          {otherStats}
        </section>
      </div>
    </>
  );
}

function LiveGame({ gameId, onEnded, onDone }: { gameId: string; onEnded: (gameId: string) => void; onDone: () => void }) {
  // the live Game re-reads each second, so the Shift timer and Playing Share keep running
  // shortcut: re-reads every Event of the Game each second, fine for one Game; upgrade to a UI-side clock if a Game's read gets slow
  const [second, setSecond] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSecond((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const game = useLive((live) => live.liveGame(gameId), [gameId, second]);
  const size = useLive((live) => live.buttonSize(), [], { optional: true }) ?? 'standard';
  const field = useLive((live) => live.fieldMode(), [], { optional: true }) ?? false;
  // the toast for the last tap, shown 3 seconds; each call sets a new object, so a repeated label still restarts the timer
  const [toast, setToast] = useState<{ label: string }>();
  // a write the store refused: the alert shows until the next write lands
  const { run, alert } = useCommand();
  const [ending, setEnding] = useState(false);
  // the Final Score form opens at the screen's bottom edge, so Keep playing sits about where End Game was (#245)
  const endForm = useRef<HTMLFormElement>(null);
  const bringFormIntoView = () => endForm.current?.scrollIntoView({ block: 'end' });
  useLayoutEffect(() => {
    if (ending) bringFormIntoView();
  }, [ending]);
  // the dock's height, plus the gap above it, is what a control scrolls clear of: each control's scroll margin reads it (theme.css).
  // A callback ref, so the observer follows the dock wherever it mounts: the Game loads after the first render, and a final Game unmounts the dock.
  const dockObserver = useRef<ResizeObserver | undefined>(undefined);
  const dock = useCallback((el: HTMLDivElement | null) => {
    dockObserver.current?.disconnect();
    if (!el) {
      document.documentElement.style.removeProperty('--dock-clear');
      return;
    }
    const fit = () => document.documentElement.style.setProperty('--dock-clear', `${el.offsetHeight + 8}px`);
    dockObserver.current = new ResizeObserver(fit);
    dockObserver.current.observe(el);
    fit();
  }, []);
  // the Outcome picked on softball or baseball, waiting for its RBI chip
  const [pending, setPending] = useState<Outcome>();
  // the Stole option: on while the next base move is a steal
  const [stealing, setStealing] = useState(false);
  // bumped on each Sub, so the strip restarts its pulse
  const [pulse, setPulse] = useState(0);
  // the Game line opens into the closed Shifts list; closed by default
  const [shiftsOpen, setShiftsOpen] = useState(false);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(undefined), 3000);
    return () => clearTimeout(timer);
  }, [toast]);
  // the tile tapped last, flashed for 700 ms; each tap sets a new object, so a repeated tap restarts the flash
  const [flash, setFlash] = useState<{ type: TileEventType }>();
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(undefined), 700);
    return () => clearTimeout(timer);
  }, [flash]);
  // the Game was removed on another phone or tab, so the live screen goes Home (#164)
  useEffect(() => {
    if (game === null) onDone();
  }, [game]);
  if (!game) return null;
  if (game.final) {
    // Undo End Game until Done: it retracts the End Game, and the Game returns to the live screen (ADR 0001)
    return (
      <main>
        <GameComplete gameId={gameId} onDone={onDone} />
        {alert && <p role="alert">{alert}</p>}
        <button onClick={() => run((core) => core.undo(gameId))}>Undo End Game</button>
        <button onClick={onDone}>
          Done
        </button>
      </main>
    );
  }
  // a write that lands clears the alert and runs onDone; one the store refuses shows the alert, runs onRefused to put back what the tap cleared, and leaves the screen as it was. Live taps never block.
  const tap = (type: TileEventType) =>
    run((core) => core.recordTile(gameId, type), {
      onDone: () => {
        setToast({ label: TILE_LABELS[type] });
        setFlash({ type });
      },
    });
  const tapFreeThrow = (made: boolean) => run((core) => core.recordFreeThrow(gameId, made), { onDone: () => setToast({ label: freeThrowLabel(made) }) });
  const tapPitch = (pitch: Pitch) => run((core) => core.recordPitch(gameId, pitch), { onDone: () => setToast({ label: PITCH_LABELS[pitch] }) });
  // the armed Outcome clears at the tap and comes back if the store refuses it
  const pick = ({ outcome, rbi }: { outcome: Outcome; rbi: number }) => {
    setPending(undefined);
    run((core) => core.recordPlateAppearance(gameId, { outcome, rbi }), {
      onDone: () => setToast({ label: outcomeLabel(outcome, game.count?.strikeout) }),
      onRefused: () => setPending((current) => current ?? outcome),
    });
  };
  // Stole clears at the tap and comes back if the store refuses the move
  const tapBase = ({ base, stolen }: { base: BaseMove; stolen: boolean }) => {
    setStealing(false);
    run((core) => core.recordBaserunning(gameId, { base, stolen }), {
      onDone: () => setToast({ label: baseLabel(base, stolen) }),
      onRefused: () => setStealing(stolen),
    });
  };
  // the Spot comes back through refused if the store refuses the Shot (ShotEntry)
  const tapShot = (shot: PendingShot & { made: boolean }, refused: () => void) =>
    run((core) => core.recordShot(gameId, shot), {
      onDone: () => setToast({ label: shotLabel(shot.value, shot.made) }),
      onRefused: refused,
    });
  const turnOnThreePointers = (onDone: () => void) => run((core) => core.turnOnThreePointers(gameId), { onDone });
  const adjust = (side: 'team' | 'opponent', delta: 1 | -1) => {
    run((core) => core.adjustScore(gameId, side, delta), { onDone: () => setToast({ label: EVENT_LABELS.score }) });
  };
  const undo = () => {
    run((core) => core.undo(gameId), {
      onDone: () => {
        setToast(undefined);
        setPending(undefined);
      },
    });
  };
  // the toast and the pulse wait for the write, so a refused Sub shows neither
  const sub = () => {
    const label = game.onCourt ? EVENT_LABELS.sub_out : EVENT_LABELS.sub_in;
    run((core) => core.toggleSub(gameId), {
      onDone: () => {
        setToast({ label });
        setPulse((n) => n + 1);
      },
    });
  };
  const nextPeriod = () => {
    run((core) => core.nextPeriod(gameId), {
      onDone: () => {
        setToast({ label: periodStartLabel(game.sport) });
        setPending(undefined);
      },
    });
  };
  // the Shift on court, if any: its timer and Plus/Minus so far
  const current = game.onCourt ? game.shifts.at(-1) : undefined;
  // the closed Shifts, for the Game line's list; the Shift on court is on the timer line
  const closed = game.onCourt ? game.shifts.slice(0, -1) : game.shifts;
  const shots = (
    <>
      <ShotEntry threePointers={game.threePointers} tally={shotTallyText(game)} onShot={tapShot} onTurnOnThreePointers={turnOnThreePointers} />
      <FreeThrowRow made={game.freeThrows.made} attempted={game.freeThrows.attempted} onFreeThrow={tapFreeThrow} />
    </>
  );
  const otherStats = <StatTiles tiles={game.tiles} flash={flash?.type} onTile={tap} />;
  // softball and baseball: one tap on an Outcome, then its RBI chip records the Plate Appearance
  const plateAppearance = (
    <section className="plate-appearance" aria-label="Plate Appearance">
      {/* optional: the Count shows in the Pitch label's row once a Pitch is logged, so it adds no line */}
      <div className="pitches" role="group" aria-label="Pitch">
        <div className="group-head">
          <span className="group-label">Pitch (optional)</span>
          {game.count && <span className="pitch-count">Count {game.count.balls}-{game.count.strikes}</span>}
        </div>
        {PITCHES.map((pitch) => (
          <button key={pitch} onClick={() => void tapPitch(pitch)}>
            {PITCH_LABELS[pitch]}
          </button>
        ))}
      </div>
      <PlateAppearanceEntry pending={pending} onPending={setPending} onPlateAppearance={pick} />
      <BaserunningEntry onBase={game.onBase} stealing={stealing} onStealing={setStealing} onBaserunning={tapBase} />
      {/* softball: the batting line leaves the screen while the RBI or Base group is up; it stays in the page (#273) */}
      <dl className="batting" hidden={Boolean(pending || game.onBase)}>
        {[
          ['AVG', rateText(game.batting.avg)],
          ['OBP', rateText(game.batting.obp)],
          ['SLG', rateText(game.batting.slg)],
        ].map(([stat, value]) => (
          <div key={stat} className="batting-card">
            <dt>{stat}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
  return (
    <main className={`live ${size}`}>
      {/* the screen's one heading, read by a screen reader and not shown (#249) */}
      <h1 className="visually-hidden">{`${game.athleteName}'s live ${game.sport} Game`}</h1>
      {game.sport === 'basketball' && (
        <section className="shift" aria-label="Shift">
          <button className={game.onCourt ? 'primary' : undefined} onClick={sub}>
            {game.onCourt ? 'Sub Out' : 'Sub In'}
          </button>
          <div>
            <div className="game-line">
              <button
                className="game"
                aria-expanded={shiftsOpen}
                aria-controls={shiftsOpen ? 'shift-list' : undefined}
                onClick={() => setShiftsOpen(!shiftsOpen)}
              >
                <span className="timer">{current ? `On court ${clockOf(current.ms)} · Shift ${signed(current.plusMinus)}` : 'On bench'}</span>
                <span>
                  {shiftsOpen
                    ? 'Shifts'
                    : `Playing Share ${Math.round(game.playingShare * 100)}% · ${game.shifts.length} ${game.shifts.length === 1 ? 'Shift' : 'Shifts'} · Plus/Minus ${signed(game.plusMinus)}`}
                </span>
              </button>
              {shiftsOpen && (
                <ol id="shift-list" aria-label="Shifts" className="shift-list">
                  {closed.map((shift, i) => (
                    <li key={i}>{`Shift ${i + 1} · ${clockOf(shift.ms)} · ${signed(shift.plusMinus)}`}</li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        </section>
      )}
      <section key={pulse} className={pulse ? 'strip pulse' : 'strip'} aria-label="Score">
        <ScoreSide label={game.athleteName} value={game.score.team} onAdjust={(delta) => adjust('team', delta)} />
        <ScoreSide label="Opponent" value={game.score.opponent} onAdjust={(delta) => adjust('opponent', delta)} />
      </section>
      {/* on screen right under the score, not below the Period row the Recorder may not see */}
      {alert && <p role="alert">{alert}</p>}
      {game.sport !== 'basketball' ? (
        plateAppearance
      ) : size === 'bleacher' ? (
        <BleacherPages shots={shots} otherStats={otherStats} />
      ) : (
        <>
          {shots}
          {otherStats}
        </>
      )}
      {/* one dock at the bottom: Undo, the Period row and the End Game form, which stay on screen while the stat tiles scroll under them */}
      <div className="dock" ref={dock}>
        <div className="undo-slot">
          <button className="undo" disabled={!game.undoable} onClick={undo}>
            {game.undoable ? `Undo (last Event): ${undoLabel(game.undoable, game.sport)}` : 'Undo (last Event)'}
          </button>
          {/* the toast covers the Undo button it names; its status region is mounted from the start, so each new text is announced (#246) */}
          <div className="toast" role="status">
            {toast && (
              <>
                <span>
                  <span aria-hidden="true">✓</span> {toast.label}
                </span>
                <button onClick={undo}>Undo</button>
              </>
            )}
          </div>
        </div>
        {/* the Period sits on the End Game row, so the live screen keeps its height at every Button Size */}
        <div className="period-row">
          <span className="period">{game.periodLabel}</span>
          <button onClick={nextPeriod}>{periodStartLabel(game.sport)}</button>
          {/* a second tap while the form is open only brings it back into view */}
          <button className={ending ? 'primary' : undefined} aria-expanded={ending} onClick={() => (ending ? bringFormIntoView() : setEnding(true))}>
            End Game
          </button>
          <button
            aria-label="Field mode"
            aria-pressed={field}
            className={field ? 'primary sun' : 'sun'}
            onClick={() => run((core) => core.setFieldMode(!field))}
          >
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
            </svg>
          </button>
        </div>
        {ending && (
          <EndGameForm
            formRef={endForm}
            run={run}
            gameId={gameId}
            athleteName={game.athleteName}
            score={game.score}
            onCancel={() => setEnding(false)}
            onEnded={() => {
              setEnding(false);
              onEnded(gameId);
            }}
          />
        )}
      </div>
    </main>
  );
}
