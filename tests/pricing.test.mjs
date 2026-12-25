import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import { checkoutAmounts, customerServicePriceCents } from '../supabase/functions/_shared/pricing.mjs';
import { stripeAppOrigin } from '../supabase/functions/_shared/stripe.ts';

test('live Stripe return URLs require a secure application origin', () => {
  assert.equal(stripeAppOrigin('https://example.test/', true), 'https://example.test');
  assert.equal(stripeAppOrigin('http://127.0.0.1:5173', false), 'http://127.0.0.1:5173');
  assert.equal(stripeAppOrigin('http://127.0.0.1:5173', true), null);
  assert.equal(stripeAppOrigin('https://localhost', true), null);
  assert.equal(stripeAppOrigin('https://[::1]', true), null);
  assert.equal(stripeAppOrigin('http://example.test', false), null);
  assert.equal(stripeAppOrigin('https://example.test/path', true), null);
  assert.equal(stripeAppOrigin('https://user@example.test', true), null);
  assert.equal(stripeAppOrigin('not a URL', true), null);
});

test('service prices include the processing amount and round up to cents', () => {
  assert.equal(customerServicePriceCents(4000), 4254);
  assert.equal(customerServicePriceCents(0), 0);
  assert.equal(customerServicePriceCents(841), 1000);
  assert.equal(customerServicePriceCents(1), 135);
});

test('discounts apply to the service, while tips and the platform charge are grossed up', () => {
  assert.deepEqual(checkoutAmounts(4000, 50, 500), {
    priceCents: 4254,
    discountCents: 2060,
    discountedBaseCents: 2000,
    platformFeeCents: 100,
    processingFeeCents: 109,
    finalPriceCents: 2209,
    totalCents: 2709,
  });
  assert.equal(checkoutAmounts(4000, 0, 1000).totalCents, 5284);
  assert.equal(checkoutAmounts(4000, 100, 0).totalCents, 0);
  assert.equal(checkoutAmounts(4000, 100, 1000).totalCents, 1164);
  assert.equal(checkoutAmounts(0, 0, 0).totalCents, 0);
  assert.equal(checkoutAmounts(0, 0, 1000).totalCents, 1164);
});

test('checkout quotes and Stripe line items use the displayed service price', async (t) => {
  let handler;
  const originalDeno = globalThis.Deno;
  const originalFetch = globalThis.fetch;
  let stripeBody;
  let stripeRequests = 0;
  let connectedAccount = null;
  let accountReady = true;
  let reconciliations = 0;
  let sessionPaid = true;
  let appointmentStatus = 'paid';
  let reservations = 0;
  let stripeSecret = 'sk_test_fake';
  let appBaseUrl = 'https://example.test';
  const serviceId = '12345678-1234-4234-8234-123456789abc';
  const barberId = '00000000-0000-4000-8000-000000000001';
  const bookingId = '87654321-4321-4321-8321-cba987654321';
  globalThis.Deno = {
    env: { get: (name) => ({
      SUPABASE_URL: 'https://example.test',
      SUPABASE_SERVICE_ROLE_KEY: 'test-key',
      STRIPE_SECRET_KEY: stripeSecret,
      ALLOW_LEGACY_SANDBOX_CHECKOUT: 'true',
      APP_BASE_URL: appBaseUrl,
    })[name] },
    serve: (callback) => { handler = callback; },
  };
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('/rest/v1/services?')) {
      return Response.json([{ id: serviceId, barber_id: barberId, title: 'Cut', price_cents: 4000, duration_minutes: 30 }]);
    }
    if (path.includes('/rest/v1/barbers?')) {
      return Response.json(path.includes('slug=eq.wiz') ? [{ id: barberId, slug: 'wiz', display_name: 'Wiz' }] : []);
    }
    if (path.includes('/rest/v1/promo_codes?')) {
      return Response.json([{
        code: path.includes('FULL') ? 'FULL' : 'HALF',
        percent_off: path.includes('FULL') ? 100 : 50,
        is_active: true,
      }]);
    }
    if (path.includes('/rest/v1/barber_days_off?')) return Response.json([]);
    if (path.includes('/rest/v1/barber_stripe_accounts?')) {
      return Response.json(connectedAccount ? [{ stripe_account_id: connectedAccount }] : []);
    }
    if (path.includes('/rest/v1/rpc/reserve_appointment')) {
      reservations += 1;
      return Response.json(bookingId);
    }
    if (path.includes('/rest/v1/rpc/apply_checkout_event')) {
      reconciliations += 1;
      return Response.json(null);
    }
    if (path.includes('/rest/v1/Appointments?')) {
      return Response.json(path.includes('select=PaymentStatus') ? [{ PaymentStatus: appointmentStatus, BookingStatus: 'confirmed' }] : []);
    }
    if (path === 'https://api.stripe.com/v1/accounts/acct_Test123') {
      return Response.json({ country: 'US', details_submitted: true, payouts_enabled: accountReady,
        capabilities: { transfers: 'active' } });
    }
    if (path === 'https://api.stripe.com/v1/checkout/sessions/cs_test_Test123') {
      return Response.json({ id: 'cs_test_Test123', livemode: false, status: sessionPaid ? 'complete' : 'open',
        payment_status: sessionPaid ? 'paid' : 'unpaid', payment_intent: 'pi_Test123', amount_total: 2709, currency: 'usd',
        metadata: { booking_id: bookingId, barber_id: barberId } });
    }
    if (path.startsWith('https://api.stripe.com/v1/payment_intents/pi_Test123')) {
      return Response.json({ id: 'pi_Test123', status: 'succeeded',
        transfer_data: { destination: 'acct_Test123', amount: 2500 },
        latest_charge: { transfer: 'tr_Test123', balance_transaction: { fee: 109 } } });
    }
    if (path === 'https://api.stripe.com/v1/checkout/sessions') {
      stripeRequests += 1;
      stripeBody = options.body;
      return Response.json({ id: 'cs_test_123', client_secret: 'secret' });
    }
    throw new Error(`Unexpected request: ${path}`);
  };
  t.after(() => {
    globalThis.Deno = originalDeno;
    globalThis.fetch = originalFetch;
  });

  await import('../supabase/functions/create-checkout/index.ts');
  const request = (body) => handler(new Request('https://example.test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
  const invoke = async (body) => {
    const response = await request(body);
    assert.ok(response.ok, await response.clone().text());
    return response.json();
  };

  const quote = await invoke({ action: 'quote', serviceId, promoCode: 'HALF', tipCents: 500 });
  assert.equal(quote.priceCents, 4254);
  assert.equal(quote.discountCents, 2060);
  assert.equal(quote.totalCents, 2709);
  const fullPriceQuote = await invoke({ action: 'quote', serviceId, tipCents: 0 });
  assert.equal(fullPriceQuote.priceCents, 4254);
  assert.equal(fullPriceQuote.processingFeeCents, 154);
  assert.equal(fullPriceQuote.totalCents, 4254);

  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(tomorrow);
  await invoke({
    action: 'create', serviceId, promoCode: 'HALF', tipCents: 500,
    booking: { name: 'Test', phone: '5555555555', date, time: '10:30 AM' },
  });
  assert.equal(stripeBody.get('line_items[0][price_data][unit_amount]'), '2209');
  assert.equal(stripeBody.get('line_items[1][price_data][unit_amount]'), '500');
  assert.equal(stripeBody.has('line_items[2][price_data][unit_amount]'), false);
  assert.equal(stripeBody.get('adaptive_pricing[enabled]'), 'false');

  const booking = { name: 'Test', phone: '5555555555', date, time: '10:30 AM' };
  const changedQuote = await request({
    action: 'create', serviceId, promoCode: 'HALF', tipCents: 500, quotedTotalCents: 2708, booking,
  });
  assert.equal(changedQuote.status, 409);
  const rejectedFree = await request({ action: 'create-free', serviceId, promoCode: 'HALF', tipCents: 0, booking });
  assert.equal(rejectedFree.status, 409);
  const rejectedAutomatic = await request({ action: 'create', serviceId, promoCode: 'FULL', tipCents: 0, booking });
  assert.equal(rejectedAutomatic.status, 409);
  assert.equal(reservations, 1);
  const free = await invoke({ action: 'create-free', serviceId, promoCode: 'FULL', tipCents: 0, booking });
  assert.equal(free.freeBooking, true);
  assert.equal(reservations, 2);
  assert.equal(stripeRequests, 1);

  connectedAccount = 'acct_Test123';
  accountReady = false;
  const notReady = await request({ action: 'create', serviceId, tipCents: 0, booking });
  assert.equal(notReady.status, 409);
  assert.equal(reservations, 2);
  accountReady = true;
  await invoke({ action: 'create', serviceId, promoCode: 'HALF', tipCents: 500, booking });
  assert.equal(stripeBody.get('payment_intent_data[transfer_data][destination]'), 'acct_Test123');
  assert.equal(stripeBody.get('payment_intent_data[transfer_data][amount]'), '2500');
  assert.equal(reservations, 3);
  const verified = await invoke({ action: 'status', sessionId: 'cs_test_Test123' });
  assert.equal(verified.paid, true);
  assert.equal(verified.needsReview, false);
  assert.equal(reconciliations, 1);
  appointmentStatus = 'paid_needs_review';
  const review = await invoke({ action: 'status', sessionId: 'cs_test_Test123' });
  assert.equal(review.needsReview, true);
  sessionPaid = false;
  const pending = await invoke({ action: 'status', sessionId: 'cs_test_Test123' });
  assert.equal(pending.paid, false);
  assert.equal(reconciliations, 2);
  assert.equal((await request({ action: 'status', sessionId: 'cs_live_Test123' })).status, 400);
  stripeSecret = 'sk_live_fake';
  appBaseUrl = 'http://127.0.0.1:5173';
  const invalidLiveOrigin = await request({ action: 'create', serviceId, tipCents: 0, booking });
  assert.equal(invalidLiveOrigin.status, 503);
  assert.equal(reservations, 3);
  const wrongBarber = await request({ action: 'quote', serviceId, barberSlug: 'other', tipCents: 0 });
  assert.equal(wrongBarber.status, 400);
});

test('a free quote requires the customer to confirm before creating the booking', async () => {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        value: id === 'tip-amount' ? '0.00' : '',
        hidden: false,
        listeners: {},
        addEventListener(name, callback) { this.listeners[name] = callback; },
        setAttribute() {},
        removeAttribute() {},
        replaceChildren() {},
      });
    }
    return elements.get(id);
  };
  const storage = new Map([['wiz-barber-pending-booking', JSON.stringify({
    serviceId: 'service', name: 'Test', phone: '5555555555',
    date: '2030-01-01', time: '10:30 AM', servicePriceCents: 0,
  })]]);
  const actions = [];
  const source = (await readFile(new URL('../src/checkout-page.js', import.meta.url), 'utf8'))
    .replace(/^import .*;\r?\n/gm, '')
    .replace('import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY', '""');
  vm.runInNewContext(source, {
    document: { getElementById: element },
    window: { location: { search: '' }, setTimeout, clearTimeout },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    URLSearchParams, console,
    formatDate: (date) => date,
    formatMoney: (cents) => String(cents),
    callCheckout: async (body) => {
      actions.push(body.action);
      if (body.action === 'quote') {
        return { title: 'Free service', priceCents: 0, discountCents: 0, tipCents: 0,
          processingFeeCents: 0, totalCents: 0, supportsExplicitFreeConfirmation: true };
      }
      if (body.action === 'create-free') return { freeBooking: true };
      throw new Error(`Unexpected checkout action: ${body.action}`);
    },
  });
  await new Promise(setImmediate);
  assert.deepEqual(actions, ['quote']);
  assert.equal(element('confirm-free-booking').hidden, false);
  assert.equal(element('payment-instructions').hidden, true);
  await element('confirm-free-booking').listeners.click();
  assert.deepEqual(actions, ['quote', 'create-free']);
  assert.equal(storage.has('wiz-barber-pending-booking'), false);
  assert.equal(element('checkout-result').hidden, false);
});

test('checkout success waits for verification and shows payments needing review', async () => {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, { hidden: true, addEventListener() {} });
    return elements.get(id);
  };
  const storage = new Map([['wiz-barber-checkout-session', 'cs_test_Test123']]);
  let resolveVerification;
  const verification = new Promise((resolve) => { resolveVerification = resolve; });
  const source = (await readFile(new URL('../src/checkout-page.js', import.meta.url), 'utf8'))
    .replace(/^import .*;\r?\n/gm, '')
    .replace('import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY', '""');
  vm.runInNewContext(source, {
    document: { getElementById: element },
    window: { location: { search: '?payment=success&session_id=cs_test_Test123' } },
    sessionStorage: { removeItem: (key) => storage.delete(key) },
    URLSearchParams, console,
    verifyCheckoutSession: (id) => {
      assert.equal(id, 'cs_test_Test123');
      return verification;
    },
  });
  assert.equal(element('checkout-result').hidden, true);
  assert.equal(storage.has('wiz-barber-checkout-session'), true);
  resolveVerification({ paid: true, needsReview: true });
  await new Promise(setImmediate);
  assert.match(element('checkout-result').textContent, /needs review/i);
  assert.equal(storage.has('wiz-barber-checkout-session'), false);
});
