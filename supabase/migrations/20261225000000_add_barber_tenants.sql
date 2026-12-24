create table public.barbers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users(id),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  display_name text not null check (length(trim(display_name)) between 1 and 100),
  contact_phone text,
  contact_email text,
  contact_preference text check (contact_preference in ('phone', 'email')),
  refund_percent integer not null default 50 check (refund_percent between 0 and 100),
  created_at timestamptz not null default now()
);

insert into public.barbers (id, slug, display_name)
values ('00000000-0000-4000-8000-000000000001', 'wiz', 'Wiz the Barber');

create table public.barber_stripe_accounts (
  barber_id uuid not null references public.barbers(id),
  livemode boolean not null,
  stripe_account_id text,
  transfers_enabled boolean not null default false,
  payouts_enabled boolean not null default false,
  details_submitted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (barber_id, livemode),
  unique (livemode, stripe_account_id)
);

create table public.stripe_oauth_states (
  state uuid primary key default gen_random_uuid(),
  barber_id uuid not null references public.barbers(id),
  livemode boolean not null,
  created_at timestamptz not null default now(),
  consumed_at timestamptz
);

alter table public.services
  add column barber_id uuid not null default '00000000-0000-4000-8000-000000000001'
  references public.barbers(id);
alter table public.services drop constraint if exists services_title_key;
create unique index services_barber_title_unique on public.services (barber_id, title);

alter table public.promo_codes
  add column barber_id uuid not null default '00000000-0000-4000-8000-000000000001'
  references public.barbers(id);
drop index if exists public.promo_codes_code_upper_unique;
create unique index promo_codes_barber_code_unique
  on public.promo_codes (barber_id, upper(code));

alter table public.booking_settings
  add column barber_id uuid not null default '00000000-0000-4000-8000-000000000001'
  references public.barbers(id);
alter table public.booking_settings drop constraint booking_settings_pkey;
alter table public.booking_settings add primary key (barber_id);

alter table public.barber_days_off
  add column barber_id uuid not null default '00000000-0000-4000-8000-000000000001'
  references public.barbers(id);
alter table public.barber_days_off drop constraint barber_days_off_pkey;
alter table public.barber_days_off add primary key (barber_id, day);

alter table public."Appointments"
  add column "BarberId" uuid not null default '00000000-0000-4000-8000-000000000001'
  references public.barbers(id),
  add column "StripeLivemode" boolean,
  add column "StripeConnectedAccountId" text,
  add column "BarberTransferCents" integer,
  add column "PlatformFeeCents" integer,
  add column "ActualStripeFeeCents" integer,
  add column "StripeTransferId" text;
create index appointments_barber_date_time_idx
  on public."Appointments" ("BarberId", "Date", "Time");

create table public.booking_refunds (
  booking_id uuid primary key references public."Appointments"("BookingId"),
  barber_id uuid not null references public.barbers(id),
  amount_cents integer not null check (amount_cents >= 0),
  percent integer not null check (percent between 0 and 100),
  status text not null check (status in ('requested', 'reversed', 'pending', 'succeeded', 'failed', 'needs_review')),
  stripe_transfer_id text,
  stripe_reversal_id text,
  stripe_refund_id text,
  reversal_attempted_at timestamptz,
  refund_attempted_at timestamptz,
  last_error text,
  lease_token uuid,
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.stripe_webhook_events (
  event_id text primary key,
  livemode boolean not null,
  event_type text not null,
  processed_at timestamptz not null default now()
);

alter table public.barbers enable row level security;
alter table public.barber_stripe_accounts enable row level security;
alter table public.stripe_oauth_states enable row level security;
alter table public.booking_refunds enable row level security;
alter table public.stripe_webhook_events enable row level security;
create policy "Public can view barber profiles" on public.barbers
  for select to anon, authenticated using (true);
revoke all on public.barbers, public.barber_stripe_accounts, public.stripe_oauth_states, public.booking_refunds, public.stripe_webhook_events from public, anon, authenticated;
grant select (id, slug, display_name) on public.barbers to anon, authenticated;
grant all on public.barbers, public.barber_stripe_accounts, public.stripe_oauth_states, public.booking_refunds, public.stripe_webhook_events to service_role;

create function public.begin_booking_cancellation(p_barber_id uuid, p_booking_id uuid)
returns public.booking_refunds
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  appointment public."Appointments"%rowtype;
  existing public.booking_refunds%rowtype;
  v_refund_percent integer;
  refund_amount integer;
begin
  select * into appointment from public."Appointments"
  where "BookingId" = p_booking_id and "BarberId" = p_barber_id for update;
  if not found then
    raise exception 'Appointment not found.' using errcode = '22023';
  end if;
  select * into existing from public.booking_refunds where booking_id = p_booking_id;
  if found then
    return existing;
  end if;
  if coalesce(appointment."BookingStatus", '') <> 'confirmed' or
     coalesce(appointment."PaymentStatus", '') not in ('paid', 'free') then
    raise exception 'Only confirmed, paid or free appointments can be canceled.' using errcode = '22023';
  end if;
  select barber.refund_percent into v_refund_percent from public.barbers as barber where barber.id = p_barber_id;
  refund_amount := case when appointment."PaymentStatus" = 'free' then 0 else
    round((coalesce(appointment."PriceCents", 0) + coalesce(appointment."TipCents", 0)) * v_refund_percent / 100.0)::integer end;
  if refund_amount > 0 and appointment."StripePaymentIntentId" is null then
    raise exception 'Payment information is missing; contact support before canceling.' using errcode = '22023';
  end if;
  insert into public.booking_refunds (booking_id, barber_id, amount_cents, percent, status)
  values (p_booking_id, p_barber_id, refund_amount, v_refund_percent,
    case when refund_amount = 0 then 'succeeded' else 'requested' end)
  returning * into existing;
  update public."Appointments"
  set "BookingStatus" = case when refund_amount = 0 then 'canceled' else 'cancellation_pending' end
  where "BookingId" = p_booking_id;
  return existing;
end;
$$;

create function public.claim_booking_refund(p_barber_id uuid, p_booking_id uuid, p_lease_token uuid)
returns setof public.booking_refunds
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.booking_refunds set lease_token = p_lease_token,
    lease_until = now() + interval '2 minutes', updated_at = now()
  where barber_id = p_barber_id and booking_id = p_booking_id
    and status in ('requested', 'reversed', 'pending')
    and (lease_until is null or lease_until < now())
  returning *;
$$;

create function public.finish_booking_refund(p_barber_id uuid, p_booking_id uuid, p_lease_token uuid)
returns setof public.booking_refunds
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform 1 from public."Appointments"
  where "BookingId" = p_booking_id and "BarberId" = p_barber_id for update;
  if not found then return; end if;
  update public.booking_refunds set status = 'succeeded', lease_token = null,
    lease_until = null, last_error = null, updated_at = now()
  where barber_id = p_barber_id and booking_id = p_booking_id and lease_token = p_lease_token
    and status in ('requested', 'reversed', 'pending') and stripe_refund_id is not null;
  if not found then return; end if;
  update public."Appointments" set "BookingStatus" = 'canceled'
  where "BookingId" = p_booking_id and "BarberId" = p_barber_id
    and "BookingStatus" = 'cancellation_pending';
  if not found then
    raise exception 'Appointment cancellation state is inconsistent.' using errcode = '22023';
  end if;
  return query select * from public.booking_refunds where booking_id = p_booking_id;
end;
$$;

revoke all on function public.begin_booking_cancellation(uuid, uuid) from public, anon, authenticated;
revoke all on function public.claim_booking_refund(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.finish_booking_refund(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.begin_booking_cancellation(uuid, uuid) to service_role;
grant execute on function public.claim_booking_refund(uuid, uuid, uuid) to service_role;
grant execute on function public.finish_booking_refund(uuid, uuid, uuid) to service_role;

create function public.apply_checkout_event(
  p_booking_id uuid, p_session_id text, p_barber_id uuid, p_livemode boolean,
  p_payment_status text, p_session_status text, p_payment_intent_id text,
  p_amount_cents integer, p_currency text, p_transfer_id text, p_actual_fee_cents integer,
  p_destination text, p_transfer_amount integer
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  appointment public."Appointments"%rowtype;
  verified_payment_status text;
  has_conflict boolean := false;
begin
  select * into appointment from public."Appointments" where "BookingId" = p_booking_id for update;
  if not found then
    if p_payment_status <> 'paid' then return; end if;
    raise exception 'Booking not found for Stripe session.' using errcode = '22023';
  end if;
  if (appointment."StripeSessionId" is not null and appointment."StripeSessionId" <> p_session_id)
      or (p_barber_id is not null and appointment."BarberId" <> p_barber_id)
      or (appointment."StripeLivemode" is not null and appointment."StripeLivemode" <> p_livemode)
      or (p_payment_status = 'paid' and appointment."StripeConnectedAccountId" is not null and
        (appointment."StripeConnectedAccountId" is distinct from p_destination or
         appointment."BarberTransferCents" is distinct from p_transfer_amount))
      or (coalesce(appointment."CheckoutTotalCents", 0) > 0 and appointment."CheckoutTotalCents" <> p_amount_cents)
      or p_currency <> 'usd' then
    raise exception 'Stripe session does not match the booking.' using errcode = '22023';
  end if;
  if p_payment_status = 'paid' and p_payment_intent_id is not null then
    if appointment."BookingStatus" = 'checkout_pending' then
      perform pg_advisory_xact_lock(hashtext(appointment."BarberId"::text), hashtext(appointment."Date"::date::text));
      select exists (
        select 1 from public.barber_days_off
        where barber_id = appointment."BarberId" and day = appointment."Date"::date
      ) or exists (
        select 1 from public."Appointments" as other
        where other."BarberId" = appointment."BarberId" and other."Date"::date = appointment."Date"::date
          and other."BookingId" is distinct from appointment."BookingId"
          and coalesce(other."BookingStatus", 'confirmed') not in ('canceled', 'failed')
          and (coalesce(other."BookingStatus", 'confirmed') <> 'checkout_pending'
            or other."BookingCreatedAt" >= now() - interval '35 minutes')
          and other."Time"::time < appointment."Time"::time +
            make_interval(mins => coalesce(nullif(appointment."ServiceDurationMinutes", 0), 30))
          and other."Time"::time + make_interval(mins => coalesce(nullif(other."ServiceDurationMinutes", 0), 30))
            > appointment."Time"::time
      ) into has_conflict;
    end if;
    verified_payment_status := case
      when has_conflict then 'paid_needs_review'
      when appointment."StripeConnectedAccountId" is not null and coalesce(p_transfer_id, appointment."StripeTransferId") is null then 'paid_needs_review'
      when appointment."BookingStatus" = 'failed' or
        (appointment."BookingStatus" = 'canceled' and appointment."PaymentStatus" <> 'paid') then 'paid_needs_review'
      else 'paid' end;
    update public."Appointments"
    set "BookingStatus" = case when "BookingStatus" = 'checkout_pending' and has_conflict then 'failed'
          when "BookingStatus" = 'checkout_pending' then 'confirmed' else "BookingStatus" end,
        "PaymentStatus" = case when "BookingStatus" = 'cancellation_pending' then "PaymentStatus" else verified_payment_status end,
        "StripeSessionId" = p_session_id, "StripePaymentIntentId" = p_payment_intent_id,
        "StripeLivemode" = p_livemode, "StripeTransferId" = coalesce(p_transfer_id, "StripeTransferId"),
        "ActualStripeFeeCents" = coalesce(p_actual_fee_cents, "ActualStripeFeeCents")
    where "BookingId" = p_booking_id;
  elsif p_session_status in ('expired', 'payment_failed') and appointment."BookingStatus" = 'checkout_pending' then
    update public."Appointments" set "BookingStatus" = 'failed', "PaymentStatus" = 'failed',
      "StripeSessionId" = p_session_id
    where "BookingId" = p_booking_id;
  end if;
end;
$$;

create function public.apply_refund_event(
  p_booking_id uuid, p_refund_id text, p_payment_intent_id text,
  p_amount_cents integer, p_livemode boolean, p_status text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  operation public.booking_refunds%rowtype;
  appointment public."Appointments"%rowtype;
begin
  select * into appointment from public."Appointments" where "BookingId" = p_booking_id for update;
  if not found then return true; end if;
  select * into operation from public.booking_refunds where booking_id = p_booking_id for update;
  if not found then return true; end if;
  if operation.refund_attempted_at is null or operation.amount_cents <> p_amount_cents
      or appointment."StripePaymentIntentId" is distinct from p_payment_intent_id
      or (appointment."StripeLivemode" is not null and appointment."StripeLivemode" <> p_livemode)
      or (appointment."StripeLivemode" is null and
        left(coalesce(appointment."StripeSessionId", ''), 8) <>
          case when p_livemode then 'cs_live_' else 'cs_test_' end)
      or (operation.stripe_refund_id is not null and operation.stripe_refund_id <> p_refund_id) then
    raise exception 'Stripe refund does not match the booking.' using errcode = '22023';
  end if;
  if operation.lease_until is not null and operation.lease_until > now() then return false; end if;
  if p_status = 'succeeded' then
    if appointment."BookingStatus" not in ('cancellation_pending', 'canceled') then
      raise exception 'Appointment cancellation state is inconsistent.' using errcode = '22023';
    end if;
    update public.booking_refunds set status = 'succeeded', stripe_refund_id = p_refund_id,
      last_error = null, lease_token = null, lease_until = null, updated_at = now()
    where booking_id = p_booking_id;
    update public."Appointments" set "BookingStatus" = 'canceled' where "BookingId" = p_booking_id;
  elsif p_status in ('failed', 'canceled') and operation.status <> 'succeeded' then
    update public.booking_refunds set status = 'failed', stripe_refund_id = p_refund_id,
      last_error = 'Stripe reported that the refund failed. Contact support.',
      lease_token = null, lease_until = null, updated_at = now()
    where booking_id = p_booking_id;
  elsif p_status in ('pending', 'requires_action') and operation.status in ('requested', 'reversed', 'pending') then
    update public.booking_refunds set status = 'pending', stripe_refund_id = p_refund_id, updated_at = now()
    where booking_id = p_booking_id;
  end if;
  return true;
end;
$$;

revoke all on function public.apply_checkout_event(uuid, text, uuid, boolean, text, text, text, integer, text, text, integer, text, integer) from public, anon, authenticated;
revoke all on function public.apply_refund_event(uuid, text, text, integer, boolean, text) from public, anon, authenticated;
grant execute on function public.apply_checkout_event(uuid, text, uuid, boolean, text, text, text, integer, text, text, integer, text, integer) to service_role;
grant execute on function public.apply_refund_event(uuid, text, text, integer, boolean, text) to service_role;

create function public.platform_payment_metrics(p_livemode boolean)
returns jsonb
language sql
security definer
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'bookings', count(*) filter (where "PaymentStatus" in ('paid', 'paid_needs_review')),
    'reconciledNetCents', coalesce(sum("CheckoutTotalCents" - "BarberTransferCents" - "ActualStripeFeeCents")
      filter (where "PaymentStatus" = 'paid' and "BarberTransferCents" is not null and "ActualStripeFeeCents" is not null), 0),
    'unreconciledCount', count(*) filter (
      where "PaymentStatus" = 'paid' and "BarberTransferCents" is not null and "ActualStripeFeeCents" is null),
    'needsReviewCount', count(*) filter (where "PaymentStatus" = 'paid_needs_review')
  )
  from public."Appointments"
  where "StripeLivemode" = p_livemode;
$$;
revoke all on function public.platform_payment_metrics(boolean) from public, anon, authenticated;
grant execute on function public.platform_payment_metrics(boolean) to service_role;

create or replace function public.lock_barber_day_off_date()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    perform pg_advisory_xact_lock(hashtext(old.barber_id::text), hashtext(old.day::text));
    return old;
  end if;
  if tg_op = 'UPDATE' and (old.barber_id, old.day) is distinct from (new.barber_id, new.day) then
    raise exception 'Change a day off by deleting and recreating it.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext(new.barber_id::text), hashtext(new.day::text));
  return new;
end;
$$;

create or replace function public.reject_appointment_on_day_off()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtext(new."BarberId"::text), hashtext(new."Date"::date::text));
  if exists (
    select 1 from public.barber_days_off
    where barber_id = new."BarberId" and day = new."Date"::date
  ) then
    raise exception 'The barber is unavailable on that date.' using errcode = '23P01';
  end if;
  return new;
end;
$$;

drop trigger appointments_reject_day_off on public."Appointments";
create trigger appointments_reject_day_off
  before insert or update of "Date", "BarberId" on public."Appointments"
  for each row execute function public.reject_appointment_on_day_off();

create or replace function public.reserve_appointment(appointment_payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  appointment_date date := (appointment_payload->>'Date')::date;
  appointment_time time := (appointment_payload->>'Time')::time;
  appointment_duration integer := (appointment_payload->>'ServiceDurationMinutes')::integer;
  appointment_barber uuid := coalesce(
    (appointment_payload->>'BarberId')::uuid,
    '00000000-0000-4000-8000-000000000001'::uuid
  );
  booking_id uuid;
begin
  if appointment_date is null or appointment_time is null or
     appointment_duration is null or appointment_duration < 5 then
    raise exception 'Invalid appointment time or duration.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.services
    where id = (appointment_payload->>'ServiceId')::uuid and barber_id = appointment_barber
      and is_visible and is_published
  ) then
    raise exception 'The service does not belong to this barber.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtext(appointment_barber::text), hashtext(appointment_date::text));
  if exists (
    select 1 from public."Appointments" as existing
    where existing."BarberId" = appointment_barber and existing."Date"::date = appointment_date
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
    "BarberId", "Name", "Phone", "Email", "Service", "Date", "Time", "ServiceId",
    "ServiceDurationMinutes", "PriceCents", "OriginalPriceCents", "TipCents",
    "ProcessingFeeCents", "CheckoutTotalCents", "DiscountCode", "DiscountPercent",
    "PaymentStatus", "BookingStatus", "BookingCreatedAt", "StripeLivemode",
    "StripeConnectedAccountId", "BarberTransferCents", "PlatformFeeCents"
  ) values (
    appointment_barber, appointment_payload->>'Name', appointment_payload->>'Phone',
    appointment_payload->>'Email', appointment_payload->>'Service', appointment_date,
    appointment_time, (appointment_payload->>'ServiceId')::uuid, appointment_duration,
    (appointment_payload->>'PriceCents')::integer, (appointment_payload->>'OriginalPriceCents')::integer,
    coalesce((appointment_payload->>'TipCents')::integer, 0),
    coalesce((appointment_payload->>'ProcessingFeeCents')::integer, 0),
    coalesce((appointment_payload->>'CheckoutTotalCents')::integer, 0),
    appointment_payload->>'DiscountCode', (appointment_payload->>'DiscountPercent')::integer,
    appointment_payload->>'PaymentStatus', appointment_payload->>'BookingStatus',
    (appointment_payload->>'BookingCreatedAt')::timestamptz,
    (appointment_payload->>'StripeLivemode')::boolean,
    appointment_payload->>'StripeConnectedAccountId',
    (appointment_payload->>'BarberTransferCents')::integer,
    (appointment_payload->>'PlatformFeeCents')::integer
  ) returning "BookingId" into booking_id;
  return booking_id;
end;
$$;

create or replace function public.available_booking_times(appointment_date date, service_id uuid)
returns table (slot text)
language sql
security definer
set search_path = public, pg_temp
as $$
  with slots(slot, start_time) as (
    values ('10:30 AM', time '10:30'), ('12:00 PM', time '12:00'),
      ('1:30 PM', time '13:30'), ('3:00 PM', time '15:00'),
      ('4:30 PM', time '16:30'), ('6:00 PM', time '18:00'),
      ('7:30 PM', time '19:30'), ('9:00 PM', time '21:00')
  )
  select slots.slot
  from slots
  join public.services as service on service.id = service_id
    and service.is_visible and service.is_published
  where appointment_date between (now() at time zone 'America/Los_Angeles')::date
      and (now() at time zone 'America/Los_Angeles')::date + 13
    and not exists (
      select 1 from public.barber_days_off
      where barber_id = service.barber_id and day = appointment_date
    )
    and not exists (
      select 1 from public."Appointments" as existing
      where existing."BarberId" = service.barber_id and existing."Date"::date = appointment_date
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
