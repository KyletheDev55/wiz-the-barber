create or replace function public.available_booking_times(appointment_date date, service_id uuid)
returns table (slot text)
language sql
security definer
set search_path = public, pg_temp
as $$
  with slots(slot, start_time) as (
    values
      ('10:30 AM', time '10:30'),
      ('12:00 PM', time '12:00'),
      ('1:30 PM', time '13:30'),
      ('3:00 PM', time '15:00'),
      ('4:30 PM', time '16:30'),
      ('6:00 PM', time '18:00'),
      ('7:30 PM', time '19:30'),
      ('9:00 PM', time '21:00')
  )
  select slots.slot
  from slots
  join public.services as service on service.id = service_id
    and service.is_visible and service.is_published
  where appointment_date between (now() at time zone 'America/Los_Angeles')::date
      and (now() at time zone 'America/Los_Angeles')::date + 13
    and not exists (
      select 1 from public.barber_days_off where day = appointment_date
    )
    and not exists (
      select 1
      from public."Appointments" as existing
      where existing."Date"::date = appointment_date
        and coalesce(existing."BookingStatus", 'confirmed') not in ('canceled', 'failed')
        and (
          coalesce(existing."BookingStatus", 'confirmed') <> 'checkout_pending'
          or existing."BookingCreatedAt" >= now() - interval '35 minutes'
        )
        and existing."Time"::time < slots.start_time + make_interval(mins => service.duration_minutes)
        and existing."Time"::time +
          make_interval(mins => coalesce(nullif(existing."ServiceDurationMinutes", 0), 30)) > slots.start_time
    )
  order by slots.start_time;
$$;

revoke all on function public.available_booking_times(date, uuid) from public;
grant execute on function public.available_booking_times(date, uuid) to anon, authenticated;
