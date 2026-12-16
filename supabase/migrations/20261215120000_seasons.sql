-- ADR 0011: a started Season. A Game stores no Season; it belongs to the one its date falls in.
create table seasons (
  id            uuid primary key,
  owner_id      uuid not null references auth.users (id) on delete cascade,
  athlete_id    uuid not null,
  sport         text not null check (sport in ('basketball', 'softball', 'baseball')),
  start_date    date not null,
  jersey_number text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),  -- set by the phone; latest edit wins (ADR 0001)
  -- a Season can only belong to an Athlete with the same owner
  foreign key (athlete_id, owner_id) references athletes (id, owner_id) on delete cascade
);
create index on seasons (owner_id);
create index on seasons (athlete_id);

alter table seasons enable row level security;
create policy own_seasons on seasons for all to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
-- a Member reads, starts and edits the Seasons of an Athlete it shares (spec #307)
create policy member_reads_seasons on seasons for select to authenticated
  using (exists (select 1 from members m where m.athlete_id = seasons.athlete_id and m.member_id = (select auth.uid())));
create policy member_starts_seasons on seasons for insert to authenticated
  with check (exists (select 1 from members m where m.athlete_id = seasons.athlete_id and m.member_id = (select auth.uid())));
create policy member_edits_seasons on seasons for update to authenticated
  using (exists (select 1 from members m where m.athlete_id = seasons.athlete_id and m.member_id = (select auth.uid())))
  with check (exists (select 1 from members m where m.athlete_id = seasons.athlete_id and m.member_id = (select auth.uid())));

-- A Season keeps its Athlete, as a Game does: without this a Member who owns another Athlete could move a shared Athlete's Season to its own.
create function season_keeps_athlete() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.athlete_id is distinct from old.athlete_id then
    raise exception 'a Season keeps its Athlete';
  end if;
  return new;
end $$;

create trigger seasons_keep_athlete before update on seasons for each row execute function season_keeps_athlete();

-- delete_my_account as 20261101120000 has it, with a shared Athlete's Seasons passing to its heir too.
create or replace function delete_my_account() returns void
language sql security definer set search_path = ''
as $$
  with heirs as (
    select distinct on (m.athlete_id) m.athlete_id, m.member_id as heir
    from public.members m join public.athletes a on a.id = m.athlete_id
    where a.owner_id = (select auth.uid())
    order by m.athlete_id, m.joined_at, m.member_id
  ), moved_athletes as (
    -- stamped, so the heir's phone takes the new owner at its next download (latest edit wins, ADR 0001)
    update public.athletes a set owner_id = h.heir, updated_at = now() from heirs h where a.id = h.athlete_id returning a.id
  ), moved_games as (
    update public.games g set owner_id = h.heir from heirs h where g.athlete_id = h.athlete_id returning g.id
  ), moved_events as (
    update public.events e set owner_id = h.heir
    from public.games g join heirs h on h.athlete_id = g.athlete_id
    where e.game_id = g.id returning e.id
  ), moved_seasons as (
    -- an inherited Athlete's Seasons pass to the heir with it
    update public.seasons s set owner_id = h.heir from heirs h where s.athlete_id = h.athlete_id returning s.id
  )
  delete from public.members m using heirs h where m.athlete_id = h.athlete_id and m.member_id = h.heir;
  delete from auth.users where id = (select auth.uid());
$$;
