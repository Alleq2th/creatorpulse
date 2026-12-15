-- 30-Day Creator Beta Programme (routes/beta.js, services/betaProgramme.js).
-- Run once in the Supabase SQL editor before deploying. Safe to run again.
--
-- One table. Beta creators are ordinary Supabase Auth users (auth.users); this
-- table only records their application and links to that user once they
-- register, so there is no second user table and no second login system.
--
-- Status flow (current):
--   pending -> approved -> active (the creator joins with the email they
--   applied with; the 30 days start that moment) -> completed / expired.
--   pending/approved -> rejected, and rejected -> pending/approved.
--   "registered" is only kept for creators who signed up under the old
--   invitation-code flow and never pressed Activate; they start automatically
--   next time they sign in. There are no invitation codes any more: the
--   invite_code_* columns are left in place (unused) so no data is lost.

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

-- ═══════════════════════════════════════════════════════════════════════════
-- Beta dashboard, daily testing, feedback centre and community
-- (services/betaDashboard.js). Added after the first two versions of this
-- file; everything below is safe to run again and keeps existing data.
-- ═══════════════════════════════════════════════════════════════════════════

-- Real usage, recorded by the server: logins, content creation sessions and
-- successful generations from the existing content engine.
create table if not exists public.beta_activity_events (
  id             uuid primary key default gen_random_uuid(),
  created_at     timestamptz not null default now(),
  application_id uuid not null references public.beta_applications(id) on delete cascade,
  user_id        uuid not null references auth.users(id) on delete cascade,
  event_type     text not null check (event_type in ('login','session','generation')),
  activity_date  date not null,
  day_number     integer not null check (day_number between 1 and 30),
  tool           text check (tool is null or char_length(tool) <= 60),
  template       text check (template is null or char_length(template) <= 80),
  platform       text check (platform is null or char_length(platform) <= 40),
  format         text check (format is null or char_length(format) <= 60)
);
create index if not exists beta_activity_events_app_created
  on public.beta_activity_events (application_id, created_at desc);
create index if not exists beta_activity_events_app_type
  on public.beta_activity_events (application_id, event_type, created_at desc);

-- One row per completed testing day. The primary key is what makes a day
-- impossible to complete twice. Only a successful generation creates a row.
create table if not exists public.beta_daily_progress (
  application_id uuid not null references public.beta_applications(id) on delete cascade,
  day_number     integer not null check (day_number between 1 and 30),
  user_id        uuid not null references auth.users(id) on delete cascade,
  activity_date  date not null,
  completed_at   timestamptz not null default now(),
  first_event_id uuid references public.beta_activity_events(id) on delete set null,
  primary key (application_id, day_number)
);

-- Feedback centre.
create table if not exists public.beta_feedback (
  id                uuid primary key default gen_random_uuid(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  application_id    uuid not null references public.beta_applications(id) on delete cascade,
  user_id           uuid not null references auth.users(id) on delete cascade,
  category          text not null check (category in ('general','bug','feature_request','design','content_quality','missing_feature','performance')),
  rating            integer not null check (rating between 1 and 5),
  description       text not null check (char_length(description) between 10 and 4000),
  related_feature   text not null check (char_length(related_feature) <= 60),
  attachments       jsonb not null default '[]'::jsonb,  -- [{ path, name, type, size }] in the beta-feedback bucket
  status            text not null default 'submitted'
                      check (status in ('submitted','under_review','planned','in_progress','resolved','declined')),
  status_changed_at timestamptz,
  admin_response    text check (admin_response is null or char_length(admin_response) <= 2000),
  updated_by        text
);
create index if not exists beta_feedback_app_created on public.beta_feedback (application_id, created_at desc);
create index if not exists beta_feedback_status_created on public.beta_feedback (status, created_at desc);

drop trigger if exists beta_feedback_touch on public.beta_feedback;
create trigger beta_feedback_touch
  before update on public.beta_feedback
  for each row execute function public.beta_applications_touch();

-- Admin settings, e.g. the WhatsApp group invitation link.
create table if not exists public.beta_settings (
  key        text primary key,
  value      text not null default '',
  updated_at timestamptz not null default now(),
  updated_by text
);

-- Same rule as beta_applications: only the server can read or write these.
alter table public.beta_activity_events enable row level security;
alter table public.beta_daily_progress  enable row level security;
alter table public.beta_feedback        enable row level security;
alter table public.beta_settings        enable row level security;
revoke all on public.beta_activity_events from anon, authenticated;
revoke all on public.beta_daily_progress  from anon, authenticated;
revoke all on public.beta_feedback        from anon, authenticated;
revoke all on public.beta_settings        from anon, authenticated;

-- Private storage for feedback screenshots and attachments. The server
-- uploads them and hands out short-lived links; the bucket is not public.
insert into storage.buckets (id, name, public, file_size_limit)
values ('beta-feedback', 'beta-feedback', false, 4194304)
on conflict (id) do nothing;

-- ═══════════════════════════════════════════════════════════════════════════
-- Admin workspace (services/betaAdmin.js). Added with Task 03.
-- ═══════════════════════════════════════════════════════════════════════════


alter table public.beta_applications
  add column if not exists programme_days integer,
  add column if not exists extended_days  integer not null default 0,
  add column if not exists completed_at   timestamptz,
  add column if not exists revoked_at     timestamptz,
  add column if not exists revoked_by     text,
  add column if not exists revoke_reason  text;

alter table public.beta_applications drop constraint if exists beta_applications_status_check;
alter table public.beta_applications add constraint beta_applications_status_check
  check (status in ('pending','approved','rejected','registered','active','completed','expired','revoked'));
alter table public.beta_applications drop constraint if exists beta_programme_days_check;
alter table public.beta_applications add constraint beta_programme_days_check
  check (programme_days is null or programme_days between 1 and 365);
alter table public.beta_applications drop constraint if exists beta_revoke_reason_check;
alter table public.beta_applications add constraint beta_revoke_reason_check
  check (revoke_reason is null or char_length(revoke_reason) <= 500);

create index if not exists beta_applications_active_expires
  on public.beta_applications (expires_at) where status = 'active';

-- Programmes can now be longer than 30 days (set by the admin, or extended).
alter table public.beta_activity_events drop constraint if exists beta_activity_events_day_number_check;
alter table public.beta_activity_events add constraint beta_activity_events_day_number_check
  check (day_number between 1 and 365);
alter table public.beta_daily_progress drop constraint if exists beta_daily_progress_day_number_check;
alter table public.beta_daily_progress add constraint beta_daily_progress_day_number_check
  check (day_number between 1 and 365);

-- Internal notes on feedback: admins only, never shown to creators.
alter table public.beta_feedback
  add column if not exists internal_notes jsonb not null default '[]'::jsonb;

-- Only the server reads or writes beta data. Row Level Security is on with no
-- policies, so the browser's anon and signed-in keys can't read any of it.
alter table public.beta_applications    enable row level security;
alter table public.beta_activity_events enable row level security;
alter table public.beta_daily_progress  enable row level security;
alter table public.beta_feedback        enable row level security;
alter table public.beta_settings        enable row level security;
revoke all on public.beta_applications    from anon, authenticated;
revoke all on public.beta_activity_events from anon, authenticated;
revoke all on public.beta_daily_progress  from anon, authenticated;
revoke all on public.beta_feedback        from anon, authenticated;
revoke all on public.beta_settings        from anon, authenticated;
update storage.buckets set public = false where id = 'beta-feedback';

-- ═══════════════════════════════════════════════════════════════════════════
-- Simpler joining, reminders and the end-of-beta question. Added with the
-- "no invitation codes, 30 days fixed" update. Safe to run again.
-- ═══════════════════════════════════════════════════════════════════════════

-- Reminder emails an admin sends to quiet creators.
alter table public.beta_applications
  add column if not exists last_reminder_at timestamptz,
  add column if not exists reminder_count   integer not null default 0;

-- The short question creators answer near the end of their 30 days.
alter table public.beta_applications
  add column if not exists survey_answered_at    timestamptz,
  add column if not exists survey_would_pay      text,
  add column if not exists survey_price          text,
  add column if not exists survey_testimonial    text,
  add column if not exists survey_testimonial_ok boolean not null default false;

alter table public.beta_applications drop constraint if exists beta_survey_would_pay_check;
alter table public.beta_applications add constraint beta_survey_would_pay_check
  check (survey_would_pay is null or survey_would_pay in ('yes', 'maybe', 'no'));

-- The programme length is fixed at 30 days now. An old 'programme_days'
-- setting, if one was saved, is simply ignored by the server.
