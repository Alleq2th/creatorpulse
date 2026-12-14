-- 30-Day Creator Beta Programme (routes/beta.js, services/betaProgramme.js).
-- Run once in the Supabase SQL editor before deploying. Safe to run again.
--
-- One table. Beta creators are ordinary Supabase Auth users (auth.users); this
-- table only records their application and links to that user once they
-- register, so there is no second user table and no second login system.
--
-- Status flow:
--   pending -> approved (invite code issued) -> registered (account created
--   with the code) -> active (creator pressed Activate; the 30 days start).
--   pending/approved -> rejected, and rejected -> pending/approved.
-- "Expired" is not stored: an active row whose expires_at has passed is
-- reported as expired by the server.

create extension if not exists pgcrypto;

create table if not exists public.beta_applications (
  id                uuid primary key default gen_random_uuid(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  -- What the creator filled in
  full_name         text not null check (char_length(full_name) between 2 and 120),
  email             text not null check (char_length(email) between 3 and 254 and position('@' in email) > 1),
  country           text not null check (char_length(country) between 2 and 80),
  tiktok_username   text not null check (char_length(tiktok_username) between 2 and 60),
  other_social      text check (other_social is null or char_length(other_social) <= 120),
  niche             text not null check (niche in (
                      'News','Sports','Finance','Business','Technology','AI','Education',
                      'Health','Entertainment','Politics','Science','Gaming','History','Other')),
  niche_other       text check (niche_other is null or char_length(niche_other) <= 60),
  content_type      text not null check (char_length(content_type) <= 60),
  posting_frequency text not null check (char_length(posting_frequency) <= 60),
  motivation        text not null check (char_length(motivation) between 20 and 2000),

  -- Review
  status            text not null default 'pending'
                      check (status in ('pending','approved','rejected','registered','active')),
  reviewed_at       timestamptz,
  reviewed_by       text,
  notes             jsonb not null default '[]'::jsonb,  -- [{ at, by, text }], admin only

  -- Invitation. Only a SHA-256 hash of the code is kept; the code itself is
  -- shown to the admin once, when it is generated. Cleared once used.
  invite_code_hash  text unique,
  invite_code_hint  text,          -- last 4 characters, so an admin can tell codes apart
  invite_created_at timestamptz,
  invite_expires_at timestamptz,

  -- Registration and the 30-day window
  user_id           uuid unique references auth.users(id) on delete set null,
  registered_at     timestamptz,
  activated_at      timestamptz,
  expires_at        timestamptz,

  constraint beta_active_has_window
    check (status <> 'active' or (activated_at is not null and expires_at is not null and expires_at > activated_at)),
  constraint beta_registered_has_user
    check (status not in ('registered','active') or registered_at is not null)
);

-- Invitation email delivery (added with automatic invitation emails). Kept as
-- ALTERs so running this file again upgrades a table created by the first
-- version of this script.
alter table public.beta_applications
  add column if not exists invite_email_status          text,
  add column if not exists invite_email_sent_at         timestamptz,
  add column if not exists invite_email_last_attempt_at timestamptz,
  add column if not exists invite_email_attempts        integer not null default 0,
  add column if not exists invite_email_error           text,
  add column if not exists invite_email_provider        text,
  add column if not exists invite_email_message_id      text;

alter table public.beta_applications drop constraint if exists beta_invite_email_status_check;
alter table public.beta_applications add constraint beta_invite_email_status_check
  check (invite_email_status is null or invite_email_status in ('sending','sent','failed','not_configured'));

-- One open application per email. A rejected creator may apply again.
create unique index if not exists beta_applications_open_email
  on public.beta_applications (lower(email))
  where status in ('pending','approved','registered','active');

create index if not exists beta_applications_status_created
  on public.beta_applications (status, created_at desc);

-- Keep updated_at honest.
create or replace function public.beta_applications_touch()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists beta_applications_touch on public.beta_applications;
create trigger beta_applications_touch
  before update on public.beta_applications
  for each row execute function public.beta_applications_touch();

-- Only the server (service role) reads or writes applications. With RLS on
-- and no policies, the browser's anon / authenticated keys cannot see this
-- table at all, so applicants' details and invite hashes never reach a client
-- except through the server's own checked endpoints.
alter table public.beta_applications enable row level security;
revoke all on public.beta_applications from anon, authenticated;
