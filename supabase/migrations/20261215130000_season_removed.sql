-- A removed Season stays as a hidden row, so the removal Syncs as an edit and the latest edit wins (ADR 0001, the pattern of ADR 0006).
alter table seasons add column removed boolean not null default false;
