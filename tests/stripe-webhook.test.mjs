import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';

test('verified webhooks reconcile current Stripe state and retry busy refunds', async (t) => {
  const originalDeno = globalThis.Deno;
  const originalFetch = globalThis.fetch;
  const secret = 'whsec_fake';
  const connectSecret = 'whsec_connect_fake';
  const bookingId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const barberId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const processed = new Set();
  const checkoutCalls = [];
  let refundCalls = 0;
  let handler;
  globalThis.Deno = {
    env: { get: (name) => ({
      STRIPE_WEBHOOK_SECRET: secret, STRIPE_CONNECT_WEBHOOK_SECRET: connectSecret, STRIPE_SECRET_KEY: 'sk_test_fake',
      SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY: 'test-key',
    })[name] },
    serve: (callback) => { handler = callback; },
  };
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.host === 'example.test') {
      const path = url.pathname.replace('/rest/v1/', '');
      if (path === 'stripe_webhook_events' && options.method === 'GET') {
        const id = url.searchParams.get('event_id').replace('eq.', '');
        return Response.json(processed.has(id) ? [{ event_id: id }] : []);
      }
      if (path === 'stripe_webhook_events' && options.method === 'POST') {
        processed.add(JSON.parse(options.body).event_id);
        return new Response(null, { status: 201 });
      }
      if (path === 'rpc/apply_checkout_event') {
        checkoutCalls.push(JSON.parse(options.body));
        return Response.json(null);
      }
      if (path === 'rpc/apply_refund_event') return Response.json(++refundCalls > 1);
      if (path === 'barber_stripe_accounts' && options.method === 'PATCH') return Response.json([]);
      throw new Error(`Unexpected booking request: ${url}`);
    }
    if (url.pathname === '/v1/checkout/sessions/cs_test_Test123') {
      return Response.json({
        id: 'cs_test_Test123', payment_intent: 'pi_Test123', payment_status: 'paid',
        status: 'complete', livemode: false, amount_total: 4254, currency: 'usd',
        metadata: { booking_id: bookingId, barber_id: barberId },
      });
    }
    if (url.pathname === '/v1/payment_intents/pi_Test123') {
      return Response.json({
        id: 'pi_Test123', status: 'succeeded', transfer_data: { destination: 'acct_Test123', amount: 4000 },
        latest_charge: { transfer: 'tr_Test123', balance_transaction: { fee: 153 } },
      });
    }
    if (url.pathname === '/v1/refunds/re_Test123') {
      return Response.json({
        id: 're_Test123', payment_intent: 'pi_Test123', amount: 2000, status: 'succeeded',
        metadata: { booking_id: bookingId },
      });
    }
    if (url.pathname === '/v1/accounts/acct_Test123') {
      return Response.json({ id: 'acct_Test123', capabilities: { transfers: 'active' },
        payouts_enabled: true, details_submitted: true });
    }
    throw new Error(`Unexpected Stripe request: ${url}`);
  };
  t.after(() => {
    globalThis.Deno = originalDeno;
    globalThis.fetch = originalFetch;
  });
  await import('../supabase/functions/stripe-webhook/index.ts');
  const send = (event, signingSecret = secret) => {
    const body = JSON.stringify(event);
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', signingSecret).update(`${timestamp}.${body}`).digest('hex');
    return handler(new Request('https://example.test', {
      method: 'POST', headers: { 'Stripe-Signature': `t=${timestamp},v1=${signature}` }, body,
    }));
  };
  const checkout = {
    id: 'evt_Checkout1', type: 'checkout.session.expired', livemode: false,
    data: { object: { id: 'cs_test_Test123', status: 'expired', payment_status: 'unpaid' } },
  };
  assert.equal((await send(checkout)).status, 200);
  assert.equal(checkoutCalls.length, 1);
  assert.equal(checkoutCalls[0].p_payment_status, 'paid');
  assert.equal(checkoutCalls[0].p_transfer_amount, 4000);
  assert.equal(checkoutCalls[0].p_actual_fee_cents, 153);
  assert.equal((await send(checkout)).status, 200);
  assert.equal(checkoutCalls.length, 1);

  const refund = {
    id: 'evt_Refund1', type: 'refund.updated', livemode: false,
    data: { object: { id: 're_Test123' } },
  };
  assert.equal((await send(refund)).status, 503);
  assert.equal(processed.has(refund.id), false);
  assert.equal((await send(refund)).status, 200);
  assert.equal(processed.has(refund.id), true);
  assert.equal((await send({ ...checkout, id: 'evt_Live1', livemode: true })).status, 400);
  const account = { id: 'evt_Account1', type: 'account.updated', livemode: false,
    data: { object: { id: 'acct_Test123' } } };
  assert.equal((await send(account, 'whsec_wrong')).status, 400);
  assert.equal((await send(account, connectSecret)).status, 200);
  assert.equal(processed.has(account.id), true);
});
