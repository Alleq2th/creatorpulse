-- Daily Pulse AI / Coach limits (services/aiQuota.js).
-- Run once in the Supabase SQL editor before deploying.
--
-- subject is "user:<auth user id>" for signed-in users, or "ip:<hash>" for
-- signed-out guests. Only the server (service role) can read or write it.

create table if not exists public.ai_daily_usage (
  subject    text        not null,
  feature    text        not null check (feature in ('pulse_ai', 'coach')),
  day        date        not null,
  count      integer     not null default 0,
  updated_at timestamptz not null default now(),
  primary key (subject, feature, day)
);

alter table public.ai_daily_usage enable row level security;
-- No policies: browsers (anon / authenticated keys) can't touch this table.

-- Checks and counts one request atomically. The day is taken from the
-- database clock in UTC, never from the caller.
create or replace function public.consume_ai_quota(p_subject text, p_feature text, p_limit integer)
returns table (allowed boolean, used integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day  date := (now() at time zone 'utc')::date;
  v_used integer;
begin
  insert into public.ai_daily_usage (subject, feature, day, count)
  values (p_subject, p_feature, v_day, 0)
  on conflict (subject, feature, day) do nothing;

  update public.ai_daily_usage
     set count = count + 1, updated_at = now()
   where subject = p_subject and feature = p_feature and day = v_day
     and count < p_limit
  returning count into v_used;

  if found then
    return query select true, v_used;
  else
    select u.count into v_used from public.ai_daily_usage u
     where u.subject = p_subject and u.feature = p_feature and u.day = v_day;
    return query select false, coalesce(v_used, 0);
  end if;
end;
$$;

revoke all on function public.consume_ai_quota(text, text, integer) from public, anon, authenticated;
grant execute on function public.consume_ai_quota(text, text, integer) to service_role;

-- Optional housekeeping: old rows can be deleted any time, e.g.
-- delete from public.ai_daily_usage where day < current_date - 30;
