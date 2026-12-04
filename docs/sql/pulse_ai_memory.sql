-- Per-user Pulse AI creator memory.
-- Run once in the Supabase SQL editor before deploying the per-user memory change.
create table if not exists public.pulse_ai_memory (
  user_id uuid primary key references auth.users(id) on delete cascade,
  memory jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- The server reads and writes this table with the service key and always
-- scopes queries to the verified user id. RLS is enabled with no public
-- policies so the table cannot be read or written with the anon key.
alter table public.pulse_ai_memory enable row level security;
