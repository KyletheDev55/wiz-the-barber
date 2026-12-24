import assert from 'node:assert/strict';
import { test } from 'node:test';

test('cancellation reverses the exact refund, retries safely, and waits for Stripe success', async (t) => {
  const userId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const barberId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const bookingId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const operation = { booking_id: bookingId, barber_id: barberId, amount_cents: 2500, status: 'requested' };
  const appointment = {
    StripePaymentIntentId: 'pi_Test123', StripeSessionId: 'cs_test_Test123', StripeLivemode: false,
    StripeConnectedAccountId: 'acct_Test123', BarberTransferCents: 5000,
  };
  let handler;
  let reversalCalls = 0;
  let refundCalls = 0;
  let appointmentCanceled = false;
  let finishCalls = 0;
  const originalDeno = globalThis.Deno;
  const originalFetch = globalThis.fetch;
  globalThis.Deno = {
    env: { get: (name) => ({
      SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY: 'test-key',
      BARBER_USER_ID: '99999999-9999-4999-8999-999999999999', STRIPE_SECRET_KEY: 'sk_test_fake',
    })[name] },
    serve: (callback) => { handler = callback; },
  };
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === '/auth/v1/user') {
      return Response.json({ id: userId, email_confirmed_at: '2026-01-01' });
    }
    if (url.host === 'example.test') {
      const path = url.pathname.replace('/rest/v1/', '');
      if (path === 'barbers') return Response.json([{ id: barberId, slug: 'test', display_name: 'Test' }]);
      if (path === 'booking_settings') return Response.json([]);
      if (path === 'rpc/begin_booking_cancellation') return Response.json({ ...operation });
      if (path === 'rpc/claim_booking_refund') {
        const body = JSON.parse(options.body);
        if (operation.lease_token) return Response.json([]);
        operation.lease_token = body.p_lease_token;
        return Response.json([{ ...operation }]);
      }
      if (path === 'rpc/finish_booking_refund') {
        finishCalls += 1;
        operation.status = 'succeeded';
        operation.lease_token = null;
        appointmentCanceled = true;
        return Response.json([{ ...operation }]);
      }
      if (path === 'Appointments') {
        assert.equal(url.searchParams.get('BarberId'), `eq.${barberId}`);
        return Response.json([appointment]);
      }
      if (path === 'booking_refunds' && options.method === 'PATCH') {
        assert.equal(url.searchParams.get('lease_token'), `eq.${operation.lease_token}`);
        Object.assign(operation, JSON.parse(options.body));
        return Response.json([{ ...operation }]);
      }
      throw new Error(`Unexpected booking request: ${url}`);
    }
    if (url.pathname === '/v1/payment_intents/pi_Test123') {
      return Response.json({
        id: 'pi_Test123', status: 'succeeded', currency: 'usd', amount_received: 5284,
        metadata: { booking_id: bookingId },
        transfer_data: { destination: 'acct_Test123', amount: 5000 },
        latest_charge: { id: 'ch_Test123', transfer: 'tr_Test123' },
      });
    }
    if (url.pathname === '/v1/transfers/tr_Test123' && options.method === 'GET') {
      return Response.json({ id: 'tr_Test123', destination: 'acct_Test123', source_transaction: 'ch_Test123',
        currency: 'usd', amount: 5000, amount_reversed: 0 });
    }
    if (url.pathname === '/v1/transfers/tr_Test123/reversals') {
      reversalCalls += 1;
      assert.equal(options.body.get('amount'), '2500');
      assert.equal(options.headers['Idempotency-Key'], `booking-reversal-${bookingId}`);
      return Response.json({ id: 'trr_Test123', amount: 2500 });
    }
    if (url.pathname === '/v1/refunds' && options.method === 'POST') {
      refundCalls += 1;
      assert.equal(options.body.get('amount'), '2500');
      assert.equal(options.body.has('reverse_transfer'), false);
      assert.equal(options.headers['Idempotency-Key'], `booking-refund-${bookingId}`);
      if (refundCalls === 1) return Response.json({ error: 'temporary failure' }, { status: 500 });
      return Response.json({ id: 're_Test123', payment_intent: 'pi_Test123', amount: 2500, status: 'pending' });
    }
    if (url.pathname === '/v1/refunds/re_Test123') {
      return Response.json({ id: 're_Test123', payment_intent: 'pi_Test123', amount: 2500, status: 'succeeded' });
    }
    throw new Error(`Unexpected Stripe request: ${url}`);
  };
  t.after(() => {
    globalThis.Deno = originalDeno;
    globalThis.fetch = originalFetch;
  });
  await import('../supabase/functions/manage-dashboard/index.ts');
  const cancel = () => handler(new Request('https://example.test', {
    method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'updateAppointmentStatus', payload: { id: bookingId, status: 'canceled' } }),
  }));
  assert.equal((await cancel()).status, 502);
  assert.equal(reversalCalls, 1);
  assert.equal(operation.status, 'reversed');
  assert.equal(appointmentCanceled, false);
  const pending = await cancel();
  assert.equal(pending.status, 202);
  assert.equal((await pending.json()).refundStatus, 'pending');
  assert.equal(reversalCalls, 1);
  assert.equal(appointmentCanceled, false);
  assert.equal((await cancel()).status, 200);
  assert.equal(appointmentCanceled, true);
  assert.equal(finishCalls, 1);
  assert.equal((await cancel()).status, 200);
  assert.equal(refundCalls, 2);
  assert.equal(finishCalls, 1);
});
