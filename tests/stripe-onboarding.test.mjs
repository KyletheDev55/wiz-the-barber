import assert from 'node:assert/strict';
import { test } from 'node:test';

test('hosted onboarding is idempotent and existing-account authorization is bound to the barber', async (t) => {
  const users = {
    a: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    b: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    c: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  };
  const barbers = {
    [users.a]: '11111111-1111-4111-8111-111111111111',
    [users.b]: '22222222-2222-4222-8222-222222222222',
    [users.c]: '33333333-3333-4333-8333-333333333333',
  };
  const accounts = new Map();
  const states = new Map();
  let createdAccounts = 0;
  let handler;
  const originalDeno = globalThis.Deno;
  const originalFetch = globalThis.fetch;
  globalThis.Deno = {
    env: { get: (name) => ({
      SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY: 'test-key',
      BARBER_USER_ID: '99999999-9999-4999-8999-999999999999',
      STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_CONNECT_CLIENT_ID: 'ca_Test123',
      APP_BASE_URL: 'https://example.test',
    })[name] },
    serve: (callback) => { handler = callback; },
  };
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === '/auth/v1/user') {
      return Response.json({ id: users[options.headers.Authorization.replace('Bearer ', '')], email_confirmed_at: '2026-01-01' });
    }
    if (url.host === 'example.test') {
      const path = url.pathname.replace('/rest/v1/', '');
      if (path === 'barbers') {
        const user = url.searchParams.get('user_id').replace('eq.', '');
        return Response.json([{ id: barbers[user], slug: 'test', display_name: 'Test' }]);
      }
      if (path === 'booking_settings') return Response.json([]);
      if (path === 'barber_stripe_accounts') {
        if (options.method === 'POST') {
          const value = JSON.parse(options.body);
          if (!accounts.has(value.barber_id)) accounts.set(value.barber_id, {
            ...value, created_at: new Date().toISOString(),
          });
          return Response.json([]);
        }
        const barberId = url.searchParams.get('barber_id').replace('eq.', '');
        const account = accounts.get(barberId);
        if (options.method === 'PATCH' && account) Object.assign(account, JSON.parse(options.body));
        return Response.json(account ? [{ ...account }] : []);
      }
      if (path === 'stripe_oauth_states') {
        if (options.method === 'POST') {
          const state = JSON.parse(options.body);
          states.set(state.state, state);
          return Response.json([state]);
        }
        const state = states.get(url.searchParams.get('state').replace('eq.', ''));
        const expectedBarber = url.searchParams.get('barber_id').replace('eq.', '');
        if (!state || state.barber_id !== expectedBarber || state.consumed_at) return Response.json([]);
        state.consumed_at = new Date().toISOString();
        return Response.json([state]);
      }
      throw new Error(`Unexpected booking request: ${url}`);
    }
    if (url.host === 'api.stripe.com' && url.pathname === '/v1/accounts' && options.method === 'POST') {
      createdAccounts += 1;
      assert.equal(options.headers['Idempotency-Key'], `barber-connect-test-${barbers[users.a]}`);
      assert.equal(options.body.get('capabilities[transfers][requested]'), 'true');
      return Response.json({ id: 'acct_New123' });
    }
    if (url.host === 'api.stripe.com' && url.pathname === '/v1/account_links') {
      assert.equal(options.body.get('account'), 'acct_New123');
      return Response.json({ url: 'https://connect.stripe.com/setup/test' });
    }
    if (url.host === 'connect.stripe.com' && url.pathname === '/oauth/token') {
      return Response.json({ stripe_user_id: 'acct_Existing123', livemode: false });
    }
    if (url.host === 'api.stripe.com' && url.pathname.startsWith('/v1/accounts/')) {
      return Response.json({
        country: 'US', details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' },
      });
    }
    throw new Error(`Unexpected Stripe request: ${url}`);
  };
  t.after(() => {
    globalThis.Deno = originalDeno;
    globalThis.fetch = originalFetch;
  });
  await import('../supabase/functions/manage-dashboard/index.ts');
  const invoke = (user, action, payload = {}) => handler(new Request('https://example.test', {
    method: 'POST', headers: { Authorization: `Bearer ${user}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, payload }),
  }));
  assert.equal((await invoke('a', 'startStripeOnboarding')).status, 200);
  assert.equal((await invoke('a', 'startStripeOnboarding')).status, 200);
  assert.equal(createdAccounts, 1);
  assert.equal((await (await invoke('a', 'refreshStripeStatus')).json()).ready, true);

  const started = await (await invoke('b', 'startExistingStripe')).json();
  const authorize = new URL(started.url);
  assert.equal(authorize.hostname, 'connect.stripe.com');
  const state = authorize.searchParams.get('state');
  assert.equal((await invoke('c', 'finishExistingStripe', { state, code: 'ac_Test123' })).status, 409);
  assert.equal((await invoke('b', 'finishExistingStripe', { state, code: 'ac_Test123' })).status, 200);
  assert.equal(accounts.get(barbers[users.b]).stripe_account_id, 'acct_Existing123');
  assert.equal((await invoke('b', 'finishExistingStripe', { state, code: 'ac_Test123' })).status, 409);
});
