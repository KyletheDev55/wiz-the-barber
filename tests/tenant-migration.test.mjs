import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('migration isolates calendars, payment state, refund snapshots, and private records', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key);
    create table public."Appointments" (
      "Name" text, "Phone" text, "Email" text, "Date" date, "Time" time
    );
  `);
  for (const name of [
    '20261217000000_add_service_to_appointments.sql',
    '20261222000000_add_live_booking_services_promos.sql',
    '20261223000000_add_checkout_tips_and_fees.sql',
    '20261224000000_add_barber_days_off.sql',
    '20261224010000_add_booking_availability.sql',
    '20261225000000_add_barber_tenants.sql',
  ]) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8'));
  }
  const legacy = '00000000-0000-4000-8000-000000000001';
  const other = '00000000-0000-4000-8000-000000000002';
  await db.query('insert into public.barbers(id, slug, display_name) values ($1, $2, $3)', [other, 'other', 'Other']);
  const firstService = (await db.query('select id from public.services where barber_id = $1 limit 1', [legacy])).rows[0].id;
  const otherService = (await db.query(
    `insert into public.services(barber_id, title, duration_minutes, price_cents)
     values ($1, 'Line Up', 30, 4000) returning id`, [other],
  )).rows[0].id;
  const date = (await db.query(`select ((now() at time zone 'America/Los_Angeles')::date + 1)::text as day`)).rows[0].day;
  const payload = (barberId, serviceId) => ({
    BarberId: barberId, ServiceId: serviceId, Name: 'Test', Phone: '5555555555',
    Service: 'Line Up', Date: date, Time: '10:30:00', ServiceDurationMinutes: 30,
    PriceCents: 4000, OriginalPriceCents: 4000, PaymentStatus: 'paid',
    BookingStatus: 'confirmed', BookingCreatedAt: new Date().toISOString(),
  });
  const reserve = (value) => db.query('select public.reserve_appointment($1::jsonb)', [JSON.stringify(value)]);
  const firstBooking = (await reserve(payload(legacy, firstService))).rows[0].reserve_appointment;
  await assert.rejects(reserve(payload(legacy, firstService)), /no longer available/);
  await assert.rejects(reserve(payload(legacy, otherService)), /does not belong/);
  let slots = await db.query('select slot from public.available_booking_times($1, $2)', [date, otherService]);
  assert.ok(slots.rows.some((row) => row.slot === '10:30 AM'));
  await reserve(payload(other, otherService));
  slots = await db.query('select slot from public.available_booking_times($1, $2)', [date, otherService]);
  assert.ok(!slots.rows.some((row) => row.slot === '10:30 AM'));
  await db.query('insert into public.barber_days_off(barber_id, day) values ($1, $2)', [legacy, date]);
  assert.equal((await db.query('select slot from public.available_booking_times($1, $2)', [date, firstService])).rows.length, 0);
  assert.ok((await db.query('select slot from public.available_booking_times($1, $2)', [date, otherService])).rows.length > 0);

  await db.query(`update public."Appointments" set "StripePaymentIntentId" = 'pi_test',
    "StripeSessionId" = 'cs_test_abc', "TipCents" = 500 where "BookingId" = $1`, [firstBooking]);
  await assert.rejects(db.query('select public.begin_booking_cancellation($1, $2)', [other, firstBooking]), /not found/);
  const cancellation = (await db.query('select (public.begin_booking_cancellation($1, $2)).*', [legacy, firstBooking])).rows[0];
  assert.equal(cancellation.amount_cents, 2250);
  await db.query('update public.barbers set refund_percent = 100 where id = $1', [legacy]);
  const retry = (await db.query('select (public.begin_booking_cancellation($1, $2)).*', [legacy, firstBooking])).rows[0];
  assert.equal(retry.amount_cents, 2250);
  const claim = await db.query('select * from public.claim_booking_refund($1, $2, $3)',
    [legacy, firstBooking, '77777777-7777-4777-8777-777777777777']);
  assert.equal(claim.rows.length, 1);
  const duplicate = await db.query('select * from public.claim_booking_refund($1, $2, $3)',
    [legacy, firstBooking, '88888888-8888-4888-8888-888888888888']);
  assert.equal(duplicate.rows.length, 0);
  await db.query('update public.booking_refunds set refund_attempted_at=now(), lease_token=null, lease_until=null where booking_id=$1', [firstBooking]);
  for (const status of ['pending', 'succeeded', 'failed']) {
    await db.query('select public.apply_refund_event($1, $2, $3, $4, $5, $6)',
      [firstBooking, 're_test', 'pi_test', 2250, false, status]);
  }
  assert.equal((await db.query('select status from public.booking_refunds where booking_id=$1', [firstBooking])).rows[0].status, 'succeeded');
  assert.equal((await db.query('select "BookingStatus" from public."Appointments" where "BookingId"=$1', [firstBooking])).rows[0].BookingStatus, 'canceled');

  for (const [percent, amount] of [[0, 0], [50, 2500], [75, 3750], [100, 5000]]) {
    await db.query('update public.barbers set refund_percent = $1 where id = $2', [percent, other]);
    const appointment = (await db.query(`insert into public."Appointments"
      ("BarberId", "Date", "Time", "PriceCents", "TipCents", "PaymentStatus", "BookingStatus", "StripePaymentIntentId")
      values ($1, $2, '15:00', 4000, 1000, 'paid', 'confirmed', 'pi_test') returning "BookingId"`,
    [other, date])).rows[0].BookingId;
    const result = (await db.query('select (public.begin_booking_cancellation($1, $2)).*', [other, appointment])).rows[0];
    assert.equal(result.amount_cents, amount);
    assert.equal(result.status, amount ? 'requested' : 'succeeded');
  }

  const stalePayload = { ...payload(other, otherService), Time: '12:00:00', BookingStatus: 'checkout_pending',
    PaymentStatus: 'pending', BookingCreatedAt: new Date(Date.now() - 40 * 60 * 1000).toISOString(),
    CheckoutTotalCents: 4254, StripeLivemode: false };
  const stale = (await reserve(stalePayload)).rows[0].reserve_appointment;
  await reserve({ ...payload(other, otherService), Time: '12:00:00' });
  await db.query('select public.apply_checkout_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
    [stale, 'cs_test_abc', other, false, 'paid', 'complete', 'pi_abc', 4254, 'usd', null, 154, null, null]);
  const late = (await db.query('select "BookingStatus", "PaymentStatus" from public."Appointments" where "BookingId"=$1', [stale])).rows[0];
  assert.deepEqual(late, { BookingStatus: 'failed', PaymentStatus: 'paid_needs_review' });

  await db.exec('set role anon');
  assert.equal((await db.query('select id, slug, display_name from public.barbers')).rows.length, 2);
  await assert.rejects(db.query('select user_id from public.barbers'), /permission denied/);
  await assert.rejects(db.query('select * from public."Appointments"'), /permission denied/);
  await assert.rejects(db.query('select * from public.booking_refunds'), /permission denied/);
});
