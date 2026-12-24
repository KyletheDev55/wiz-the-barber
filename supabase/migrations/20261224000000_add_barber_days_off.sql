create table if not exists public.barber_days_off (
  day date primary key
);

alter table public.barber_days_off enable row level security;

drop policy if exists "Public can view barber days off" on public.barber_days_off;
create policy "Public can view barber days off"
  on public.barber_days_off for select to anon, authenticated
  using (true);

revoke all on public.barber_days_off from anon, authenticated;
grant select on public.barber_days_off to anon, authenticated;
grant all on public.barber_days_off to service_role;

create or replace function public.lock_barber_day_off_date()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    perform pg_advisory_xact_lock(hashtext(old.day::text));
    return old;
  end if;

  perform pg_advisory_xact_lock(hashtext(new.day::text));
  return new;
end;
$$;

create or replace function public.reject_appointment_on_day_off()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtext(new."Date"::date::text));

  if exists (
    select 1
    from public.barber_days_off
    where day = new."Date"::date
  ) then
    raise exception 'The barber is unavailable on that date.'
      using errcode = '23P01';
  end if;

  return new;
end;
$$;

drop trigger if exists barber_days_off_lock_date on public.barber_days_off;
create trigger barber_days_off_lock_date
  before insert or update or delete on public.barber_days_off
  for each row execute function public.lock_barber_day_off_date();

drop trigger if exists appointments_reject_day_off on public."Appointments";
create trigger appointments_reject_day_off
  before insert or update of "Date" on public."Appointments"
  for each row execute function public.reject_appointment_on_day_off();

revoke all on function public.lock_barber_day_off_date() from public, anon, authenticated;
revoke all on function public.reject_appointment_on_day_off() from public, anon, authenticated;
