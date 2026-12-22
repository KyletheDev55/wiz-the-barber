create table if not exists public.services (
  id uuid primary key default gen_random_uuid(),
  title text not null unique,
  description text not null default '',
  duration_minutes integer not null check (duration_minutes between 5 and 720),
  price_cents integer not null check (price_cents >= 0),
  is_visible boolean not null default true,
  is_published boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.services (title, description, duration_minutes, price_cents)
values
  ('Men''s Cut', 'Precision haircut for all textures', 30, 6000),
  ('Men''s Cut and Beard Trim', 'Full haircut with detailed beard trim and shaping', 45, 7000),
  ('Line Up', 'Crisp hairline, temple, and neck edge-up', 30, 4000),
  ('Taper Edge', 'Clean taper blend around temples and nape with sharp edge-up', 30, 6000),
  ('Wash and Retwist', 'Thorough wash and detailed loc retwist', 120, 15000),
  ('Kid''s Cut (17 & Younger)', 'Patient, clean haircut for kids and teens 17 & younger', 30, 5000),
  ('Women''s Cut', 'Tailored cut and styling for all hair textures', 30, 6000),
  ('Bleach and Tone', 'Custom lightening and toning color service', 120, 12000),
  ('Loc Repair', 'Targeted loc repair and maintenance', 45, 5000),
  ('At Home Haircut', 'Private house call appointment at your location', 120, 25000)
on conflict (title) do nothing;

create table if not exists public.promo_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  percent_off integer not null check (percent_off between 1 and 100),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists promo_codes_code_upper_unique
  on public.promo_codes (upper(code));

create table if not exists public.booking_settings (
  id boolean primary key default true check (id),
  test55_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);

insert into public.booking_settings (id, test55_enabled)
values (true, true)
on conflict (id) do nothing;

alter table public."Appointments"
  add column if not exists "BookingId" uuid default gen_random_uuid(),
  add column if not exists "ServiceId" uuid,
  add column if not exists "ServiceDurationMinutes" integer,
  add column if not exists "PriceCents" integer,
  add column if not exists "OriginalPriceCents" integer,
  add column if not exists "DiscountCode" text,
  add column if not exists "DiscountPercent" integer,
  add column if not exists "PaymentStatus" text not null default 'paid',
  add column if not exists "BookingStatus" text not null default 'confirmed',
  add column if not exists "StripeSessionId" text,
  add column if not exists "StripePaymentIntentId" text,
  add column if not exists "BookingCreatedAt" timestamptz not null default now();

create unique index if not exists appointments_booking_id_unique
  on public."Appointments" ("BookingId");

create index if not exists appointments_date_time_idx
  on public."Appointments" ("Date", "Time");

alter table public.services enable row level security;
alter table public.promo_codes enable row level security;
alter table public.booking_settings enable row level security;
alter table public."Appointments" enable row level security;

drop policy if exists "Public can view published visible services" on public.services;
create policy "Public can view published visible services"
  on public.services for select to anon, authenticated
  using (is_visible and is_published);

revoke all on public.promo_codes from anon, authenticated;
revoke all on public.booking_settings from anon, authenticated;
revoke all on public."Appointments" from anon, authenticated;
revoke all on public.services from anon, authenticated;
grant select on public.services to anon, authenticated;
grant all on public.services, public.promo_codes, public.booking_settings, public."Appointments" to service_role;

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
