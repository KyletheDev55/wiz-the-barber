alter table public."Appointments"
  add column if not exists "TipCents" integer not null default 0 check ("TipCents" >= 0),
  add column if not exists "ProcessingFeeCents" integer not null default 0 check ("ProcessingFeeCents" >= 0),
  add column if not exists "CheckoutTotalCents" integer not null default 0 check ("CheckoutTotalCents" >= 0);

create or replace function public.reserve_appointment(appointment_payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  appointment_date date := (appointment_payload->>'Date')::date;
  appointment_time time := (appointment_payload->>'Time')::time;
  appointment_duration integer := (appointment_payload->>'ServiceDurationMinutes')::integer;
  booking_id uuid;
begin
  if appointment_date is null or appointment_time is null or
     appointment_duration is null or appointment_duration < 5 then
    raise exception 'Invalid appointment time or duration.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext(appointment_date::text));

  if exists (
    select 1
    from public."Appointments" as existing
    where existing."Date"::date = appointment_date
      and coalesce(existing."BookingStatus", 'confirmed') not in ('canceled', 'failed')
      and (
        coalesce(existing."BookingStatus", 'confirmed') <> 'checkout_pending'
        or existing."BookingCreatedAt" >= now() - interval '35 minutes'
      )
      and existing."Time"::time < appointment_time + make_interval(mins => appointment_duration)
      and existing."Time"::time +
        make_interval(mins => coalesce(nullif(existing."ServiceDurationMinutes", 0), 30)) > appointment_time
  ) then
    raise exception 'That appointment time is no longer available.' using errcode = '23P01';
  end if;

  insert into public."Appointments" (
    "Name",
    "Phone",
    "Email",
    "Service",
    "Date",
    "Time",
    "ServiceId",
    "ServiceDurationMinutes",
    "PriceCents",
    "OriginalPriceCents",
    "TipCents",
    "ProcessingFeeCents",
    "CheckoutTotalCents",
    "DiscountCode",
    "DiscountPercent",
    "PaymentStatus",
    "BookingStatus",
    "BookingCreatedAt"
  ) values (
    appointment_payload->>'Name',
    appointment_payload->>'Phone',
    appointment_payload->>'Email',
    appointment_payload->>'Service',
    appointment_date,
    appointment_time,
    (appointment_payload->>'ServiceId')::uuid,
    appointment_duration,
    (appointment_payload->>'PriceCents')::integer,
    (appointment_payload->>'OriginalPriceCents')::integer,
    coalesce((appointment_payload->>'TipCents')::integer, 0),
    coalesce((appointment_payload->>'ProcessingFeeCents')::integer, 0),
    coalesce((appointment_payload->>'CheckoutTotalCents')::integer, 0),
    appointment_payload->>'DiscountCode',
    (appointment_payload->>'DiscountPercent')::integer,
    appointment_payload->>'PaymentStatus',
    appointment_payload->>'BookingStatus',
    (appointment_payload->>'BookingCreatedAt')::timestamptz
  )
  returning "BookingId" into booking_id;

  return booking_id;
end;
$$;

revoke all on function public.reserve_appointment(jsonb) from public, anon, authenticated;
grant execute on function public.reserve_appointment(jsonb) to service_role;
