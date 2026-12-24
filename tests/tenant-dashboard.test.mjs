import assert from 'node:assert/strict';
import { test } from 'node:test';

test('authenticated dashboards can read and mutate only their own barber records', async (t) => {
  const users = {
    a: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    b: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  };
  const barbers = {
    [users.a]: '11111111-1111-4111-8111-111111111111',
    [users.b]: '22222222-2222-4222-8222-222222222222',
  };
  const services = [
    { id: '33333333-3333-4333-8333-333333333333', barber_id: barbers[users.a], title: 'A' },
    { id: '44444444-4444-4444-8444-444444444444', barber_id: barbers[users.b], title: 'B' },
  ];
  const appointments = [
    { BarberId: barbers[users.a], Name: 'A customer', BookingStatus: 'confirmed' },
    { BarberId: barbers[users.b], Name: 'B customer', BookingStatus: 'confirmed' },
  ];
  const originalDeno = globalThis.Deno;
  const originalFetch = globalThis.fetch;
  let handler;
  globalThis.Deno = {
    env: { get: (name) => ({
      SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY: 'test-key',
      BARBER_USER_ID: '99999999-9999-4999-8999-999999999999',
    })[name] },
    serve: (callback) => { handler = callback; },
  };
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === '/auth/v1/user') {
      const id = users[options.headers.Authorization.replace('Bearer ', '')];
      return id ? Response.json({ id, email_confirmed_at: '2026-01-01' }) : new Response('', { status: 401 });
    }
    const path = url.pathname.replace('/rest/v1/', '');
    if (path === 'barbers') {
      const user = url.searchParams.get('user_id')?.replace('eq.', '');
      return Response.json(barbers[user] ? [{
        id: barbers[user], slug: `barber-${user}`, display_name: 'Barber', refund_percent: 50,
      }] : []);
    }
    if (path === 'booking_settings' && options.method === 'POST') return Response.json([]);
    const barberFilter = url.searchParams.get(path === 'Appointments' ? 'BarberId' : 'barber_id');
    assert.ok(barberFilter?.startsWith('eq.'), `${path} was not scoped to a barber`);
    const barberId = barberFilter.slice(3);
    if (path === 'services') {
      const id = url.searchParams.get('id')?.replace('eq.', '');
      const matches = services.filter((service) => service.barber_id === barberId && (!id || id === service.id));
      if (options.method === 'PATCH') matches.forEach((service) => Object.assign(service, JSON.parse(options.body)));
      return Response.json(matches);
    }
    if (path === 'Appointments') return Response.json(appointments.filter((row) => row.BarberId === barberId));
    if (['promo_codes', 'booking_settings', 'barber_days_off', 'booking_refunds'].includes(path)) return Response.json([]);
    throw new Error(`Unexpected request: ${url}`);
  };
  t.after(() => {
    globalThis.Deno = originalDeno;
    globalThis.fetch = originalFetch;
  });
  await import('../supabase/functions/manage-dashboard/index.ts');
  const invoke = async (user, body) => handler(new Request('https://example.test', {
    method: 'POST',
    headers: { Authorization: `Bearer ${user}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
  const dashboardA = await (await invoke('a', { action: 'dashboardData' })).json();
  const dashboardB = await (await invoke('b', { action: 'dashboardData' })).json();
  assert.deepEqual(dashboardA.services.map((service) => service.title), ['A']);
  assert.deepEqual(dashboardB.services.map((service) => service.title), ['B']);
  assert.deepEqual(dashboardA.appointments.map((appointment) => appointment.Name), ['A customer']);
  assert.deepEqual(dashboardB.appointments.map((appointment) => appointment.Name), ['B customer']);

  const stolenUpdate = await invoke('a', { action: 'updateService', payload: {
    id: services[1].id, title: 'Stolen', description: '', durationMinutes: 30,
    priceCents: 4000, isVisible: true, isPublished: true,
  } });
  assert.equal(stolenUpdate.ok, false);
  assert.equal(services[1].title, 'B');
  assert.equal((await invoke('invalid', { action: 'dashboardData' })).status, 401);
});
