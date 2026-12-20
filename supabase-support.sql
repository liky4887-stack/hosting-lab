-- Run once in Supabase SQL Editor. Safe to re-run.
create schema if not exists lab_support;

create table if not exists lab_support.state (
  id text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists lab_support.keepalive (
  pool text primary key,
  pinged_at timestamptz not null default now()
);
create table if not exists lab_support.shard_health (
  id bigserial primary key,
  pool text, shard int, ok boolean, ms int, rows int,
  detail text, checked_at timestamptz not null default now()
);
create table if not exists lab_support.backup_catalog (
  id bigserial primary key,
  pool text, shard int, from_host text, to_host text,
  rows int, ms int, note text, created_at timestamptz not null default now()
);
create table if not exists lab_support.alias_state (
  pool text primary key, desired_alias text, current_alias text,
  state text, updated_at timestamptz not null default now()
);

-- Public keepalive for REST (anon) pings:
create table if not exists public.keepalive (
  pool text primary key,
  pinged_at timestamptz not null default now()
);
alter table public.keepalive enable row level security;
drop policy if exists "anon can read keepalive" on public.keepalive;
create policy "anon can read keepalive" on public.keepalive for select to anon using (true);
drop policy if exists "anon can upsert keepalive" on public.keepalive;
create policy "anon can upsert keepalive" on public.keepalive for all to anon using (true) with check (true);
