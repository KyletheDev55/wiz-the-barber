import {
  getSupabaseClient,
  escapeHtml,
  formatDate,
  formatMoney,
  formatTime,
} from './supabase-client.js';
import { customerServicePriceCents } from '../supabase/functions/_shared/pricing.mjs';

const main = document.querySelector('main');
let client;
const page = window.location.pathname.split('/').pop();
let data;
let calendarDate = new Date();
calendarDate.setHours(0, 0, 0, 0);
let calendarView = 'daily';
let stripeStatusMessage = 'Connect Stripe to accept paid bookings.';
let connectReturn = '';
if (page === 'settings.html') {
  const query = new URLSearchParams(window.location.search);
  const code = query.get('code');
  const state = query.get('state');
  connectReturn = query.get('connect') || '';
  if (code && state) {
    sessionStorage.setItem('wiz-connect-callback', JSON.stringify({ code, state }));
  } else if (query.has('error')) {
    stripeStatusMessage = 'Stripe authorization was not completed. Try connecting again.';
  }
  if (code || state || connectReturn || query.has('error')) {
    window.history.replaceState(null, '', window.location.pathname);
  }
}

function messageBox(message, error = false) {
  return `<p class="rounded border ${error ? 'border-red-500 text-red-200' : 'border-dark-outline-variant text-dark-on-surface-variant'} p-3" role="${error ? 'alert' : 'status'}">${escapeHtml(message)}</p>`;
}

if (main) {
  const badge = document.querySelector('[href="appointments.html"] [data-component-variant="numeric"]');
  if (badge) badge.textContent = '0';
  main.innerHTML = messageBox('Loading live business data…');
}

function servicePrice(service) {
  return Number.isInteger(Number(service.PriceCents))
    ? Number(service.PriceCents)
    : Number(service.price_cents) || 0;
}

function serviceTitle(service) {
  return service.title || service.Service || '';
}

function bookingPrice(appointment) {
  const service = Number.isInteger(Number(appointment.PriceCents)) ? Number(appointment.PriceCents) : 0;
  const tip = Number.isInteger(Number(appointment.TipCents)) ? Number(appointment.TipCents) : 0;
  const refund = data?.refunds?.find((item) => item.booking_id === appointment.BookingId);
  return Math.max(0, service + tip - (refund?.status === 'succeeded' ? Number(refund.amount_cents) : 0));
}

function bookingStatus(appointment) {
  return String(appointment.BookingStatus || 'confirmed');
}

function isPaid(appointment) {
  return appointment.PaymentStatus === 'paid';
}

function appointmentTimestamp(appointment) {
  return new Date(`${appointment.Date}T12:00:00`).getTime();
}

function byDateAndTime(left, right) {
  return `${left.Date} ${left.Time}`.localeCompare(`${right.Date} ${right.Time}`);
}

function appointmentsForService(service) {
  return data.appointments.filter((appointment) =>
    appointment.ServiceId === service.id || appointment.Service === service.title
  );
}

function renderHeader(title, description = '') {
  return `<header class="flex flex-col gap-2 border-b border-dark-outline-variant pb-6 sm:flex-row sm:items-end sm:justify-between">
    <div><p class="font-mono text-xs uppercase tracking-widest text-gold-soft">Wiz the Barber · Studio</p>
      <h1 class="font-headline text-3xl text-warm-white">${escapeHtml(title)}</h1>
      ${description ? `<p class="mt-1 text-sm text-dark-on-surface-variant">${escapeHtml(description)}</p>` : ''}
    </div>
  </header>`;
}

function renderKpi(label, value, note = '') {
  return `<article class="rounded-md border border-dark-outline-variant bg-dark-surface-container p-5">
    <p class="text-sm text-dark-on-surface-variant">${escapeHtml(label)}</p>
    <p class="mt-2 font-headline text-3xl text-warm-white tabular-nums">${escapeHtml(value)}</p>
    ${note ? `<p class="mt-1 text-xs text-dark-on-surface-variant">${escapeHtml(note)}</p>` : ''}
  </article>`;
}

function renderEmpty(message) {
  return `<p class="p-5 text-sm text-dark-on-surface-variant">${escapeHtml(message)}</p>`;
}

function setAppointmentBadge() {
  const badge = document.querySelector('[href="appointments.html"] [data-component-variant="numeric"]');
  if (badge) badge.textContent = String(data.appointments.filter((appointment) =>
    bookingStatus(appointment) === 'confirmed'
  ).length);
}

function renderOverview() {
  const now = new Date();
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const weekStart = new Date(now);
  weekStart.setDate(now.getDate() - now.getDay());
  weekStart.setHours(0, 0, 0, 0);
  const nextWeek = new Date(weekStart);
  nextWeek.setDate(weekStart.getDate() + 7);
  const thisMonth = `${todayKey.slice(0, 7)}`;
  const active = data.appointments.filter((appointment) => bookingStatus(appointment) !== 'canceled');
  const today = active.filter((appointment) => appointment.Date === todayKey).sort(byDateAndTime);
  const week = active.filter((appointment) => {
    const time = appointmentTimestamp(appointment);
    return time >= weekStart.getTime() && time < nextWeek.getTime();
  });
  const upcoming = active.filter((appointment) => appointment.Date >= todayKey);
  const revenue = data.appointments.filter((appointment) =>
    isPaid(appointment) && String(appointment.Date).startsWith(thisMonth)
  ).reduce((sum, appointment) => sum + bookingPrice(appointment), 0);
  const customers = new Set(active.map((appointment) => appointment.Phone || appointment.Email || appointment.Name));
  const completed = data.appointments.filter((appointment) => bookingStatus(appointment) === 'completed').length;
  const todayRevenue = today.reduce((sum, appointment) => sum + (isPaid(appointment) ? bookingPrice(appointment) : 0), 0);

  main.innerHTML = `${renderHeader('Dashboard Overview', 'Live information from customer bookings and verified payments.')}
    <section class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      ${renderKpi("Today's appointments", today.length, `${formatMoney(todayRevenue)} paid`)}
      ${renderKpi('Appointments this week', week.length)}
      ${renderKpi('Upcoming appointments', upcoming.length, 'From today onward')}
      ${renderKpi('Revenue this month', formatMoney(revenue), 'Paid appointments only')}
      ${renderKpi('Total customers', customers.size)}
      ${renderKpi('Completed appointments', completed)}
    </section>
    <section class="rounded-md border border-dark-outline-variant bg-dark-surface-container">
      <div class="flex items-center justify-between border-b border-dark-outline-variant p-5">
        <div><h2 class="font-headline text-xl text-warm-white">Today's Schedule</h2>
          <p class="text-sm text-dark-on-surface-variant">${today.length} appointment${today.length === 1 ? '' : 's'}</p></div>
        <a href="appointments.html" class="text-sm text-gold-soft hover:underline">All appointments</a>
      </div>
      ${today.length ? `<div class="divide-y divide-dark-outline-variant">${today.map((appointment) => `
        <div class="flex flex-wrap items-center justify-between gap-3 p-5">
          <div><p class="font-mono text-sm text-gold-soft">${escapeHtml(formatTime(appointment.Time))}</p>
            <p class="font-medium text-warm-white">${escapeHtml(appointment.Name)}</p>
            <p class="text-sm text-dark-on-surface-variant">${escapeHtml(appointment.Service)} · ${Number(appointment.ServiceDurationMinutes) || 0} min</p></div>
          <div class="text-right"><p class="font-mono text-warm-white">${formatMoney(bookingPrice(appointment))}</p>
            <p class="text-xs capitalize text-dark-on-surface-variant">${escapeHtml(bookingStatus(appointment))} · ${escapeHtml(appointment.PaymentStatus || 'paid')}</p></div>
        </div>`).join('')}</div>` : renderEmpty('No appointments booked for today.')}</section>`;
}

function renderAppointments() {
  const rows = [...data.appointments].sort(byDateAndTime).map((appointment) => {
    const refund = data.refunds.find((item) => item.booking_id === appointment.BookingId);
    return `
    <tr class="border-t border-dark-outline-variant">
      <td class="p-4 font-medium text-warm-white">${escapeHtml(appointment.Name)}</td>
      <td class="p-4 text-dark-on-surface-variant">${escapeHtml(appointment.Phone)}${appointment.Email ? `<br>${escapeHtml(appointment.Email)}` : ''}</td>
      <td class="p-4 text-warm-white">${escapeHtml(appointment.Service)}</td>
      <td class="p-4 font-mono text-sm text-dark-on-surface-variant">${escapeHtml(formatDate(appointment.Date))}<br>${escapeHtml(formatTime(appointment.Time))}</td>
      <td class="p-4 font-mono text-warm-white">${formatMoney(bookingPrice(appointment))}</td>
      <td class="p-4 text-sm capitalize text-dark-on-surface-variant">${escapeHtml(bookingStatus(appointment).replaceAll('_', ' '))} · ${escapeHtml(appointment.PaymentStatus || 'paid')}${refund ? `<br>Refund: ${escapeHtml(refund.status.replaceAll('_', ' '))} (${formatMoney(refund.amount_cents)})` : ''}</td>
      <td class="p-4 text-right">${bookingStatus(appointment) === 'confirmed' ? `
        <button data-status="completed" data-id="${escapeHtml(appointment.BookingId)}" class="mr-2 rounded border border-dark-outline-variant px-3 py-1 text-sm text-warm-white hover:border-gold-soft">Complete</button>
        <button data-status="canceled" data-id="${escapeHtml(appointment.BookingId)}" class="rounded border border-red-800 px-3 py-1 text-sm text-red-200 hover:border-red-400">Cancel</button>`
        : bookingStatus(appointment) === 'cancellation_pending' && !['failed', 'needs_review'].includes(refund?.status)
          ? `<button data-status="canceled" data-id="${escapeHtml(appointment.BookingId)}" class="rounded border border-dark-outline-variant px-3 py-1 text-sm text-warm-white">Check refund</button>`
          : refund?.last_error ? escapeHtml(refund.last_error) : '—'}</td>
    </tr>`;
  }).join('');
  main.innerHTML = `${renderHeader('Appointments', 'Confirmed customer bookings and their payment status.')}
    <section class="overflow-x-auto rounded-md border border-dark-outline-variant bg-dark-surface-container">
      <table class="w-full min-w-[850px] text-left text-sm"><thead><tr class="text-xs uppercase text-dark-on-surface-variant">
        <th class="p-4">Customer</th><th class="p-4">Contact</th><th class="p-4">Service</th>
        <th class="p-4">Date / time</th><th class="p-4">Price</th><th class="p-4">Status</th><th class="p-4"></th>
      </tr></thead><tbody>${rows || `<tr><td colspan="7">${renderEmpty('No appointments have been booked yet.')}</td></tr>`}</tbody></table>
    </section>`;
  main.querySelectorAll('[data-status]').forEach((button) => {
    button.addEventListener('click', async () => {
      const appointment = data.appointments.find((item) => item.BookingId === button.dataset.id);
      if (button.dataset.status === 'canceled' && bookingStatus(appointment) === 'confirmed') {
        const notice = data.barber
          ? `Cancel this appointment? The refund is ${data.barber.refundPercent}% of the discounted service and tip. Included fees are not refunded.`
          : 'Cancel this appointment? The current checkout does not automatically issue a refund.';
        if (!window.confirm(notice)) return;
      }
      button.disabled = true;
      try {
        await runAction('updateAppointmentStatus', { id: button.dataset.id, status: button.dataset.status });
        await loadPage();
      } catch (error) {
        reportError(error);
        button.disabled = false;
      }
    });
  });
}

function renderCalendar() {
  const dateKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const dateLabel = (date, options) => date.toLocaleDateString('en-US', options);
  const appointmentsOn = (date) => data.appointments.filter((appointment) =>
    appointment.Date === dateKey(date) && bookingStatus(appointment) !== 'canceled'
  ).sort(byDateAndTime);
  const appointmentCard = (appointment) => `
    <article class="rounded border border-dark-outline-variant bg-dark-surface-container p-3">
      <div class="flex items-start justify-between gap-3">
        <p class="font-mono text-sm text-gold-soft">${escapeHtml(formatTime(appointment.Time))}</p>
        <span class="rounded-full bg-dark-secondary-container px-2 py-0.5 text-xs capitalize text-dark-on-secondary-container">${escapeHtml(bookingStatus(appointment))}</span>
      </div>
      <p class="mt-1 font-medium text-warm-white">${escapeHtml(appointment.Name)}</p>
      <p class="mt-1 text-sm text-dark-on-surface-variant">${escapeHtml(appointment.Service)}</p>
    </article>`;
  const weekStart = new Date(calendarDate);
  weekStart.setDate(calendarDate.getDate() - calendarDate.getDay());
  const weekDates = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(weekStart);
    date.setDate(weekStart.getDate() + index);
    return date;
  });
  const monthStart = new Date(calendarDate.getFullYear(), calendarDate.getMonth(), 1);
  const monthGridStart = new Date(monthStart);
  monthGridStart.setDate(1 - monthStart.getDay());
  const monthDates = Array.from({ length: 42 }, (_, index) => {
    const date = new Date(monthGridStart);
    date.setDate(monthGridStart.getDate() + index);
    return date;
  });
  let viewMarkup;
  if (calendarView === 'daily') {
    viewMarkup = `<section class="rounded-md border border-dark-outline-variant bg-dark-surface-container p-4">
        <h2 class="font-headline text-xl text-warm-white">${escapeHtml(dateLabel(calendarDate, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }))}</h2>
        <div class="mt-4 grid gap-3">${appointmentsOn(calendarDate).map(appointmentCard).join('') || renderEmpty('No appointments booked for this day.')}</div>
      </section>`;
  } else if (calendarView === 'weekly') {
    viewMarkup = `<section class="grid gap-3 sm:grid-cols-2 xl:grid-cols-7">${weekDates.map((date) => {
        const appointments = appointmentsOn(date);
        return `<article class="min-h-40 rounded-md border border-dark-outline-variant bg-dark-surface-container p-3">
          <h2 class="font-medium text-warm-white">${escapeHtml(dateLabel(date, { weekday: 'short' }))} <span class="font-mono text-sm text-dark-on-surface-variant">${date.getDate()}</span></h2>
          <div class="mt-3 grid gap-2">${appointments.map(appointmentCard).join('') || '<p class="text-sm text-dark-on-surface-variant">No appointments</p>'}</div>
        </article>`;
      }).join('')}</section>`;
  } else {
    viewMarkup = `<div class="grid grid-cols-7 text-center text-xs uppercase text-dark-on-surface-variant">
        ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => `<p class="py-2">${day}</p>`).join('')}
      </div>
      <section class="grid grid-cols-7 gap-1">${monthDates.map((date) => {
        const inMonth = date.getMonth() === calendarDate.getMonth();
        const appointments = appointmentsOn(date);
        const day = dateKey(date);
        const isDayOff = data.dayOffDates.includes(day);
        const dayLabel = dateLabel(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
        const appearance = isDayOff
          ? 'border-red-500 bg-red-950/50 shadow-[0_0_16px_rgba(239,68,68,0.55)] ring-1 ring-red-500'
          : inMonth
            ? 'border-dark-outline-variant bg-dark-surface-container'
            : 'border-dark-outline-variant/50 bg-dark-surface-container-low opacity-60';
        return `<button type="button" data-day-off-toggle="${day}" aria-label="${escapeHtml(`${dayLabel}${isDayOff ? ', day off. Double-click or press Enter to reopen.' : '. Double-click or press Enter to mark as a day off.'}`)}" aria-pressed="${isDayOff}" class="min-h-24 w-full overflow-hidden rounded border ${appearance} p-1.5 text-left transition-shadow sm:min-h-28 sm:p-2">
          <p class="mb-1 font-mono text-xs ${inMonth ? 'text-warm-white' : 'text-dark-on-surface-variant'}">${date.getDate()}</p>
          ${isDayOff ? '<p class="mb-1 text-[10px] font-semibold uppercase tracking-wide text-red-200">Day off</p>' : ''}
          <div class="grid gap-1">${appointments.map((appointment) => `
            <p title="${escapeHtml(appointment.Name)} · ${escapeHtml(appointment.Service)}" class="truncate rounded bg-dark-secondary-container px-1 py-0.5 text-[10px] text-dark-on-secondary-container sm:text-xs">
              ${escapeHtml(formatTime(appointment.Time))} ${escapeHtml(appointment.Name)}
            </p>`).join('')}</div>
        </button>`;
      }).join('')}</section>`;
  }
  const rangeLabel = calendarView === 'daily'
    ? dateLabel(calendarDate, { month: 'long', day: 'numeric', year: 'numeric' })
    : calendarView === 'weekly'
      ? `${dateLabel(weekDates[0], { month: 'short', day: 'numeric' })} – ${dateLabel(weekDates[6], { month: 'short', day: 'numeric', year: 'numeric' })}`
      : dateLabel(calendarDate, { month: 'long', year: 'numeric' });
  const period = calendarView === 'daily' ? 'day' : calendarView === 'weekly' ? 'week' : 'month';

  main.innerHTML = `${renderHeader('Calendar', 'View appointments by day, week, or month.')}
    <div class="flex flex-wrap items-center justify-between gap-4">
      <div class="inline-flex rounded border border-dark-outline-variant bg-dark-surface-container-lowest p-1" role="group" aria-label="Calendar view">
        <button type="button" data-calendar-view="daily" aria-pressed="${calendarView === 'daily'}" class="rounded px-3.5 py-1.5 text-sm ${calendarView === 'daily' ? 'bg-dark-secondary text-dark-on-secondary' : 'text-dark-on-surface-variant hover:text-warm-white'}">Daily</button>
        <button type="button" data-calendar-view="weekly" aria-pressed="${calendarView === 'weekly'}" class="rounded px-3.5 py-1.5 text-sm ${calendarView === 'weekly' ? 'bg-dark-secondary text-dark-on-secondary' : 'text-dark-on-surface-variant hover:text-warm-white'}">Weekly</button>
        <button type="button" data-calendar-view="monthly" aria-pressed="${calendarView === 'monthly'}" class="rounded px-3.5 py-1.5 text-sm ${calendarView === 'monthly' ? 'bg-dark-secondary text-dark-on-secondary' : 'text-dark-on-surface-variant hover:text-warm-white'}">Monthly</button>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button id="calendar-prev" type="button" aria-label="Previous ${period}" class="rounded border border-dark-outline-variant px-3 py-2 text-warm-white">Previous</button>
        <button id="calendar-today" type="button" class="rounded border border-dark-outline-variant px-3 py-2 text-warm-white">Today</button>
        <button id="calendar-next" type="button" aria-label="Next ${period}" class="rounded border border-dark-outline-variant px-3 py-2 text-warm-white">Next</button>
      </div>
      <h2 class="w-full text-center font-headline text-xl text-warm-white sm:w-auto">${escapeHtml(rangeLabel)}</h2>
    </div>
    ${calendarView === 'monthly' ? '<p class="text-sm text-dark-on-surface-variant">Double-click a date square (or focus it and press Enter) to toggle a day off. Red dates cannot be booked by customers.</p>' : ''}
    ${viewMarkup}`;
  main.querySelectorAll('[data-calendar-view]').forEach((button) => button.addEventListener('click', () => {
    calendarView = button.dataset.calendarView;
    renderCalendar();
  }));
  main.querySelectorAll('[data-day-off-toggle]').forEach((button) => {
    const toggleDayOff = async () => {
      const date = button.dataset.dayOffToggle;
      if (!date || button.disabled) return;
      button.disabled = true;
      try {
        await runAction('setDayOff', {
          date,
          unavailable: !data.dayOffDates.includes(date),
        });
        await loadPage();
      } catch (error) {
        reportError(error);
        button.disabled = false;
      }
    };
    button.addEventListener('dblclick', (event) => {
      event.preventDefault();
      toggleDayOff();
    });
    button.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        toggleDayOff();
      }
    });
  });
  document.getElementById('calendar-prev').addEventListener('click', () => {
    if (calendarView === 'monthly') {
      calendarDate = new Date(calendarDate.getFullYear(), calendarDate.getMonth() - 1, 1);
    } else {
      calendarDate.setDate(calendarDate.getDate() - (calendarView === 'daily' ? 1 : 7));
    }
    renderCalendar();
  });
  document.getElementById('calendar-next').addEventListener('click', () => {
    if (calendarView === 'monthly') {
      calendarDate = new Date(calendarDate.getFullYear(), calendarDate.getMonth() + 1, 1);
    } else {
      calendarDate.setDate(calendarDate.getDate() + (calendarView === 'daily' ? 1 : 7));
    }
    renderCalendar();
  });
  document.getElementById('calendar-today').addEventListener('click', () => {
    calendarDate = new Date();
    calendarDate.setHours(0, 0, 0, 0);
    renderCalendar();
  });
}

function customerGroups() {
  const customers = new Map();
  for (const appointment of data.appointments) {
    const key = String(appointment.Phone || appointment.Email || appointment.Name).trim().toLowerCase();
    const customer = customers.get(key) || {
      name: appointment.Name,
      phone: appointment.Phone || '',
      email: appointment.Email || '',
      appointments: [],
    };
    customer.appointments.push(appointment);
    customers.set(key, customer);
  }
  return Array.from(customers.values()).map((customer) => ({
    ...customer,
    appointments: customer.appointments.sort(byDateAndTime),
  })).sort((left, right) => left.name.localeCompare(right.name));
}

function renderCustomers(selectedKey = '') {
  const customers = customerGroups();
  const selected = customers.find((customer) =>
    String(customer.phone || customer.email || customer.name).toLowerCase() === selectedKey
  ) || customers[0];
  const rows = customers.map((customer) => {
    const key = String(customer.phone || customer.email || customer.name).toLowerCase();
    const spent = customer.appointments.reduce((total, appointment) =>
      total + (isPaid(appointment) ? bookingPrice(appointment) : 0), 0);
    return `<tr data-customer-key="${escapeHtml(key)}" class="cursor-pointer border-t border-dark-outline-variant hover:bg-dark-surface-container-high">
      <td class="p-4 font-medium text-warm-white">${escapeHtml(customer.name)}</td>
      <td class="p-4 text-dark-on-surface-variant">${escapeHtml(customer.phone)}${customer.email ? `<br>${escapeHtml(customer.email)}` : ''}</td>
      <td class="p-4 text-right font-mono text-warm-white">${customer.appointments.length}</td>
      <td class="p-4 text-right font-mono text-gold-soft">${formatMoney(spent)}</td>
    </tr>`;
  }).join('');
  const selectedSpent = selected?.appointments.reduce((total, appointment) =>
    total + (isPaid(appointment) ? bookingPrice(appointment) : 0), 0) || 0;
  const history = selected?.appointments.slice().reverse().map((appointment) => `
    <li class="flex justify-between gap-3 border-t border-dark-outline-variant py-3 text-sm">
      <span>${escapeHtml(appointment.Service)}<br><span class="text-xs text-dark-on-surface-variant">${escapeHtml(formatDate(appointment.Date))} · ${escapeHtml(formatTime(appointment.Time))}</span></span>
      <span class="font-mono text-gold-soft">${formatMoney(bookingPrice(appointment))}</span>
    </li>`).join('') || '';
  main.innerHTML = `${renderHeader('Customers', 'Customer details are derived from completed and confirmed bookings.')}
    <section class="grid gap-5 xl:grid-cols-5">
      <div class="overflow-x-auto rounded-md border border-dark-outline-variant bg-dark-surface-container xl:col-span-3">
        <table class="w-full min-w-[560px] text-left text-sm"><thead><tr class="text-xs uppercase text-dark-on-surface-variant">
          <th class="p-4">Customer</th><th class="p-4">Contact</th><th class="p-4 text-right">Visits</th><th class="p-4 text-right">Paid</th>
        </tr></thead><tbody>${rows || `<tr><td colspan="4">${renderEmpty('No customers yet. Customer records appear after the first booking.')}</td></tr>`}</tbody></table>
      </div>
      <aside class="rounded-md border border-dark-outline-variant bg-dark-surface-container p-5 xl:col-span-2">
        ${selected ? `<h2 class="font-headline text-2xl text-warm-white">${escapeHtml(selected.name)}</h2>
          <p class="mt-2 text-sm text-dark-on-surface-variant">${escapeHtml(selected.phone)}${selected.email ? ` · ${escapeHtml(selected.email)}` : ''}</p>
          <p class="mt-4 text-sm text-dark-on-surface-variant">${selected.appointments.length} appointments · ${formatMoney(selectedSpent)} paid</p>
          <h3 class="mt-6 font-medium text-warm-white">Appointment history</h3><ul class="mt-2">${history}</ul>`
          : renderEmpty('Select a customer to see their history.')}</aside>
    </section>`;
  main.querySelectorAll('[data-customer-key]').forEach((row) => row.addEventListener('click', () => renderCustomers(row.dataset.customerKey)));
}

function renderPayments() {
  const paid = data.appointments.filter(isPaid);
  const revenue = paid.reduce((sum, appointment) => sum + bookingPrice(appointment), 0);
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const currentMonthPaid = paid.filter((appointment) => String(appointment.Date).startsWith(currentMonth));
  const currentMonthRevenue = currentMonthPaid.reduce((sum, appointment) => sum + bookingPrice(appointment), 0);
  const pending = data.pendingPayments;
  const rows = data.appointments.slice().sort(byDateAndTime).reverse().map((appointment) => `
    <tr class="border-t border-dark-outline-variant">
      <td class="p-4 text-warm-white">${escapeHtml(appointment.Name)}</td>
      <td class="p-4 text-dark-on-surface-variant">${escapeHtml(appointment.Service)}</td>
      <td class="p-4 font-mono text-sm text-dark-on-surface-variant">${escapeHtml(formatDate(appointment.Date))} · ${escapeHtml(formatTime(appointment.Time))}</td>
      <td class="p-4 text-right font-mono text-warm-white">${formatMoney(bookingPrice(appointment))}</td>
      <td class="p-4 text-right text-sm capitalize text-dark-on-surface-variant">${escapeHtml(appointment.PaymentStatus || 'paid')}</td>
    </tr>`).join('');
  main.innerHTML = `${renderHeader('Payments & Revenue', 'Revenue includes Stripe payments confirmed by the payment webhook. Free demo bookings are recorded as $0.')}
    <section class="grid gap-4 sm:grid-cols-3">
      ${renderKpi('Paid revenue', formatMoney(revenue))}
      ${renderKpi('Revenue this month', formatMoney(currentMonthRevenue))}
      ${renderKpi('Paid appointments', paid.length)}
    </section>
    <section class="rounded-md border border-dark-outline-variant bg-dark-surface-container">
      <div class="border-b border-dark-outline-variant p-5"><h2 class="font-headline text-xl text-warm-white">Payment history</h2><p class="text-sm text-dark-on-surface-variant">${pending} checkout${pending === 1 ? '' : 's'} awaiting payment</p></div>
      <div class="overflow-x-auto"><table class="w-full min-w-[700px] text-left text-sm"><thead><tr class="text-xs uppercase text-dark-on-surface-variant">
        <th class="p-4">Customer</th><th class="p-4">Service</th><th class="p-4">Date</th><th class="p-4 text-right">Amount</th><th class="p-4 text-right">Status</th>
      </tr></thead><tbody>${rows || `<tr><td colspan="5">${renderEmpty('No payments or bookings yet.')}</td></tr>`}</tbody></table></div>
    </section>
    ${data.barber?.isPlatformOwner ? `<section class="rounded-md border border-dark-outline-variant bg-dark-surface-container p-5">
      <h2 class="font-headline text-xl text-warm-white">Platform payment reconciliation</h2>
      <p class="mt-2 text-sm text-dark-on-surface-variant">Net is calculated from recorded customer payments, barber transfers, and actual Stripe fees. Disputes and other Stripe balance adjustments are not included.</p>
      <button id="platform-metrics" type="button" class="mt-3 rounded border border-dark-outline-variant px-4 py-2 text-warm-white">Load platform totals</button>
      <p id="platform-metrics-feedback" class="mt-3 text-sm text-dark-on-surface-variant" role="status"></p>
    </section>` : ''}`;
  document.getElementById('platform-metrics')?.addEventListener('click', async () => {
    const feedback = document.getElementById('platform-metrics-feedback');
    try {
      const result = await runAction('platformMetrics');
      feedback.textContent = `${result.livemode ? 'Live' : 'Test'}: ${result.metrics.bookings} paid bookings; ${formatMoney(result.metrics.reconciledNetCents)} reconciled net; ${result.metrics.unreconciledCount} awaiting fee data; ${result.metrics.needsReviewCount} need review.`;
    } catch (error) {
      feedback.textContent = error instanceof Error ? error.message : 'Could not load platform totals.';
      feedback.className = 'mt-3 text-sm text-red-300';
    }
  });
}

function renderServices() {
  const serviceStats = (service) => {
    const appointments = appointmentsForService(service).filter((appointment) => bookingStatus(appointment) !== 'canceled');
    const revenue = appointments.filter(isPaid).reduce((sum, appointment) => sum + bookingPrice(appointment), 0);
    return { appointments: appointments.length, revenue };
  };
  const rows = data.services.map((service) => {
    const stats = serviceStats(service);
    return `<tr class="border-t border-dark-outline-variant align-top">
      <td class="p-4"><p class="font-medium text-warm-white">${escapeHtml(service.title)}</p><p class="mt-1 text-sm text-dark-on-surface-variant">${escapeHtml(service.description)}</p></td>
      <td class="p-4 text-dark-on-surface-variant">${Number(service.duration_minutes)} min</td>
      <td class="p-4 font-mono text-gold-soft">${formatMoney(servicePrice(service))}</td>
      <td class="p-4"><label class="inline-flex items-center gap-2 text-sm text-warm-white"><input data-visible="${escapeHtml(service.id)}" type="checkbox" ${service.is_visible ? 'checked' : ''} class="rounded border-dark-outline-variant bg-dark-surface-container-lowest text-gold-soft"><span>${service.is_visible ? 'Visible' : 'Hidden'}</span></label>
        <p class="mt-1 text-xs text-dark-on-surface-variant">${service.is_published ? 'Published' : 'Draft'}</p></td>
      <td class="p-4 text-sm text-dark-on-surface-variant">${stats.appointments} booked · ${formatMoney(stats.revenue)}</td>
      <td class="p-4 text-right"><div class="flex justify-end gap-2">
        <button data-edit-service="${escapeHtml(service.id)}" class="rounded border border-dark-outline-variant px-3 py-1.5 text-warm-white hover:border-gold-soft">Edit</button>
        ${service.is_published ? '' : `<button data-publish-service="${escapeHtml(service.id)}" class="rounded border border-gold-soft px-3 py-1.5 text-gold-soft">Publish</button>`}
        <button data-delete-service="${escapeHtml(service.id)}" class="rounded border border-red-900 px-3 py-1.5 text-red-200">Delete</button>
      </div></td>
    </tr>`;
  }).join('');
  main.innerHTML = `<div class="flex flex-wrap items-end justify-between gap-4">
      ${renderHeader('Services', 'Edit your catalog. Hidden services remain in this list but are not bookable by customers.')}
      <button id="add-service" type="button" class="inline-flex items-center gap-2 rounded bg-dark-secondary px-4 py-2.5 font-medium text-dark-on-secondary hover:bg-gold">
        <span aria-hidden="true">+</span> Add Service
      </button>
    </div>
    <section class="overflow-x-auto rounded-md border border-dark-outline-variant bg-dark-surface-container">
      <table class="w-full min-w-[850px] text-left text-sm"><thead><tr class="text-xs uppercase text-dark-on-surface-variant">
        <th class="p-4">Service</th><th class="p-4">Duration</th><th class="p-4">Price</th><th class="p-4">Visibility</th><th class="p-4">Bookings / paid</th><th class="p-4"></th>
      </tr></thead><tbody>${rows || `<tr><td colspan="6">${renderEmpty('No services yet. Add and publish a service above.')}</td></tr>`}</tbody></table>
    </section>
    <div id="service-modal" hidden class="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/70 p-4">
      <section role="dialog" aria-modal="true" aria-labelledby="service-modal-heading" class="my-auto w-full max-w-2xl rounded-md border border-dark-outline-variant bg-dark-surface-container p-5 shadow-2xl">
        <div class="flex items-start justify-between gap-4">
          <div><p class="font-mono text-xs uppercase tracking-widest text-gold-soft">Service catalog</p>
            <h2 id="service-modal-heading" class="mt-1 font-headline text-2xl text-warm-white">Add and publish a service</h2></div>
          <button id="service-modal-close" type="button" aria-label="Close dialog" class="rounded border border-dark-outline-variant px-3 py-1.5 text-warm-white hover:border-gold-soft">Close</button>
        </div>
        <form id="service-form" class="mt-5 grid gap-4 sm:grid-cols-2">
          <input id="service-id" type="hidden">
          <label class="text-sm text-dark-on-surface-variant">Title<input id="service-title" required maxlength="100" class="mt-1 w-full rounded border-dark-outline-variant bg-dark-surface-container-lowest text-warm-white"></label>
          <label class="text-sm text-dark-on-surface-variant">Duration (minutes)<input id="service-duration" type="number" min="5" max="720" step="5" required class="mt-1 w-full rounded border-dark-outline-variant bg-dark-surface-container-lowest text-warm-white"></label>
          <label class="text-sm text-dark-on-surface-variant sm:col-span-2">Description<textarea id="service-description" maxlength="1000" rows="3" class="mt-1 w-full rounded border-dark-outline-variant bg-dark-surface-container-lowest text-warm-white"></textarea></label>
          <label class="text-sm text-dark-on-surface-variant">Price (USD)<input id="service-price" type="number" min="0" step="0.01" required aria-describedby="service-price-details" class="mt-1 w-full rounded border-dark-outline-variant bg-dark-surface-container-lowest text-warm-white"></label>
          <p id="service-price-details" class="self-end text-sm text-dark-on-surface-variant" aria-live="polite">Enter a price to see the processing fee and customer price.</p>
          <label class="flex items-center gap-2 self-end text-sm text-warm-white"><input id="service-visible" type="checkbox" checked class="rounded border-dark-outline-variant bg-dark-surface-container-lowest text-gold-soft">Visible to customers when published</label>
          <p id="service-feedback" class="text-sm sm:col-span-2" role="status"></p>
          <div class="flex justify-end gap-2 sm:col-span-2">
            <button id="service-modal-cancel" type="button" class="rounded border border-dark-outline-variant px-4 py-2 text-warm-white">Cancel</button>
            <button id="service-submit" class="rounded bg-dark-secondary px-4 py-2 font-medium text-dark-on-secondary hover:bg-gold">Publish service</button>
          </div>
        </form>
      </section>
    </div>`;

  const modal = document.getElementById('service-modal');
  const form = document.getElementById('service-form');
  const feedback = document.getElementById('service-feedback');
  const submitButton = document.getElementById('service-submit');
  const heading = document.getElementById('service-modal-heading');
  const priceInput = document.getElementById('service-price');
  const priceDetails = document.getElementById('service-price-details');
  const updatePriceDetails = () => {
    const price = Number(priceInput.value);
    const cents = Math.round(price * 100);
    if (!priceInput.value || !priceInput.validity.valid || !Number.isSafeInteger(cents)) {
      priceDetails.textContent = 'Enter a valid price to see the processing fee and customer price.';
      return;
    }
    const customerPrice = customerServicePriceCents(cents);
    priceDetails.textContent = `Processing fee: ${formatMoney(customerPrice - cents)} · Customer price: ${formatMoney(customerPrice)}`;
  };
  priceInput.addEventListener('input', updatePriceDetails);
  let modalTrigger;
  const closeModal = () => {
    modal.hidden = true;
    document.body.classList.remove('overflow-hidden');
    modalTrigger?.focus();
  };
  const openModal = (service) => {
    modalTrigger = document.activeElement;
    form.reset();
    document.getElementById('service-id').value = '';
    document.getElementById('service-visible').checked = true;
    document.getElementById('service-title').value = '';
    document.getElementById('service-description').value = '';
    document.getElementById('service-duration').value = '';
    document.getElementById('service-price').value = '';
    feedback.textContent = '';
    heading.textContent = service ? 'Edit service' : 'Add and publish a service';
    submitButton.textContent = service ? 'Save and publish' : 'Publish service';
    if (service) {
      document.getElementById('service-id').value = service.id;
      document.getElementById('service-title').value = service.title;
      document.getElementById('service-description').value = service.description;
      document.getElementById('service-duration').value = service.duration_minutes;
      document.getElementById('service-price').value = (servicePrice(service) / 100).toFixed(2);
      document.getElementById('service-visible').checked = service.is_visible;
    }
    updatePriceDetails();
    modal.hidden = false;
    document.body.classList.add('overflow-hidden');
    document.getElementById('service-title').focus();
  };
  document.getElementById('add-service').addEventListener('click', () => openModal());
  document.getElementById('service-modal-close').addEventListener('click', closeModal);
  document.getElementById('service-modal-cancel').addEventListener('click', closeModal);
  modal.addEventListener('click', (event) => {
    if (event.target === modal) closeModal();
  });
  modal.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeModal();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...modal.querySelectorAll('button:not(:disabled), input:not([type="hidden"]):not(:disabled), textarea:not(:disabled)')];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const id = document.getElementById('service-id').value;
    const payload = {
      id: id || undefined,
      title: document.getElementById('service-title').value.trim(),
      description: document.getElementById('service-description').value.trim(),
      durationMinutes: Number(document.getElementById('service-duration').value),
      priceCents: Math.round(Number(document.getElementById('service-price').value) * 100),
      isVisible: document.getElementById('service-visible').checked,
      isPublished: true,
    };
    submitButton.disabled = true;
    try {
      await runAction(id ? 'updateService' : 'createService', payload);
      closeModal();
      await loadPage();
    } catch (error) {
      if (!modal.hidden) {
        feedback.textContent = error instanceof Error ? error.message : 'Could not save this service.';
        feedback.className = 'text-sm text-red-300 sm:col-span-2';
      } else {
        reportError(error);
      }
    } finally {
      if (submitButton.isConnected) submitButton.disabled = false;
    }
  });
  main.querySelectorAll('[data-edit-service]').forEach((button) => button.addEventListener('click', () => {
    const service = data.services.find((item) => item.id === button.dataset.editService);
    if (!service) return;
    openModal(service);
  }));
  main.querySelectorAll('[data-visible]').forEach((checkbox) => checkbox.addEventListener('change', async () => {
    const service = data.services.find((item) => item.id === checkbox.dataset.visible);
    if (!service) return;
    try {
      await runAction('updateService', {
        id: service.id,
        title: service.title,
        description: service.description,
        durationMinutes: service.duration_minutes,
        priceCents: servicePrice(service),
        isVisible: checkbox.checked,
        isPublished: service.is_published,
      });
      await loadPage();
    } catch (error) {
      reportError(error);
      checkbox.checked = !checkbox.checked;
    }
  }));
  main.querySelectorAll('[data-publish-service]').forEach((button) => button.addEventListener('click', async () => {
    const service = data.services.find((item) => item.id === button.dataset.publishService);
    if (!service) return;
    try {
      await runAction('updateService', {
        id: service.id,
        title: service.title,
        description: service.description,
        durationMinutes: service.duration_minutes,
        priceCents: servicePrice(service),
        isVisible: service.is_visible,
        isPublished: true,
      });
      await loadPage();
    } catch (error) {
      reportError(error);
    }
  }));
  main.querySelectorAll('[data-delete-service]').forEach((button) => button.addEventListener('click', async () => {
    if (!window.confirm('Delete this service from the barber catalog and customer booking page? Past appointments will keep their saved service details.')) return;
    try {
      await runAction('deleteService', { id: button.dataset.deleteService });
      await loadPage();
    } catch (error) {
      reportError(error);
    }
  }));
}

function renderSettings() {
  const barber = data.barber;
  const bookingLink = new URL('../customer/booking.html', window.location.href);
  if (barber) bookingLink.searchParams.set('barber', barber.slug);
  const promos = data.promos.map((promo) => `<li class="flex flex-wrap items-center justify-between gap-3 border-t border-dark-outline-variant py-3">
    <div><p class="font-mono text-warm-white">${escapeHtml(promo.code)}</p><p class="text-xs text-dark-on-surface-variant">${Number(promo.percent_off)}% off · ${promo.is_active ? 'Active' : 'Inactive'}</p></div>
    <div class="flex gap-2"><button data-toggle-promo="${escapeHtml(promo.id)}" data-active="${String(promo.is_active)}" class="rounded border border-dark-outline-variant px-3 py-1 text-sm text-warm-white">${promo.is_active ? 'Deactivate' : 'Activate'}</button>
      <button data-delete-promo="${escapeHtml(promo.id)}" class="rounded border border-red-900 px-3 py-1 text-sm text-red-200">Delete</button></div>
  </li>`).join('');
  main.innerHTML = `${renderHeader('Business Settings', 'Manage your booking page, contact information, and promotions.')}
    ${barber ? `<section class="rounded-md border border-dark-outline-variant bg-dark-surface-container p-5">
      <h2 class="font-headline text-xl text-warm-white">Stripe payments</h2>
      <p class="mt-2 text-sm text-dark-on-surface-variant">Complete secure Stripe onboarding to receive your service price and tips. Test and live accounts are configured separately by the platform.</p>
      <p id="connect-feedback" class="mt-3 text-sm text-dark-on-surface-variant" role="status">${escapeHtml(stripeStatusMessage)}</p>
      <div class="mt-4 flex flex-wrap gap-3">
        <button id="connect-new" type="button" class="rounded bg-dark-secondary px-4 py-2 font-medium text-dark-on-secondary hover:bg-gold">Set up Stripe</button>
        <button id="connect-existing" type="button" class="rounded border border-dark-outline-variant px-4 py-2 text-warm-white">Connect existing Stripe account</button>
        <button id="connect-refresh" type="button" class="rounded border border-dark-outline-variant px-4 py-2 text-warm-white">Check Stripe status</button>
      </div>
    </section>
    <section class="rounded-md border border-dark-outline-variant bg-dark-surface-container p-5">
      <h2 class="font-headline text-xl text-warm-white">Your booking page</h2>
      <a class="mt-2 block break-all text-gold-soft underline" href="${escapeHtml(bookingLink.href)}">${escapeHtml(bookingLink.href)}</a>
      <form id="profile-form" class="mt-4 grid gap-4 sm:grid-cols-2">
        <label class="text-sm text-dark-on-surface-variant">Business name<input id="profile-name" required maxlength="100" value="${escapeHtml(barber.displayName)}" class="mt-1 w-full rounded border-dark-outline-variant bg-dark-surface-container-lowest text-warm-white"></label>
        <label class="text-sm text-dark-on-surface-variant">Preferred cancellation contact<select id="profile-contact-preference" class="mt-1 w-full rounded border-dark-outline-variant bg-dark-surface-container-lowest text-warm-white">
          <option value="phone" ${barber.contactPreference !== 'email' ? 'selected' : ''}>Phone</option>
          <option value="email" ${barber.contactPreference === 'email' ? 'selected' : ''}>Email</option>
        </select></label>
        <label class="text-sm text-dark-on-surface-variant">Phone<input id="profile-phone" type="tel" maxlength="30" value="${escapeHtml(barber.contactPhone || '')}" class="mt-1 w-full rounded border-dark-outline-variant bg-dark-surface-container-lowest text-warm-white"></label>
        <label class="text-sm text-dark-on-surface-variant">Email<input id="profile-email" type="email" maxlength="254" value="${escapeHtml(barber.contactEmail || '')}" class="mt-1 w-full rounded border-dark-outline-variant bg-dark-surface-container-lowest text-warm-white"></label>
        <label class="text-sm text-dark-on-surface-variant">Cancellation refund percentage<input id="profile-refund" type="number" min="0" max="100" step="1" required value="${Number(barber.refundPercent)}" class="mt-1 w-full rounded border-dark-outline-variant bg-dark-surface-container-lowest text-warm-white"></label>
        <p class="self-end text-sm text-dark-on-surface-variant">The percentage applies to the discounted service and tip only; included fees are not refunded.</p>
        <button class="justify-self-start rounded bg-dark-secondary px-4 py-2 font-medium text-dark-on-secondary hover:bg-gold">Save business details</button>
      </form>
      <p id="profile-feedback" class="mt-3 text-sm" role="status"></p>
    </section>` : ''}
    <section class="rounded-md border border-amber-700 bg-dark-surface-container p-5">
      <h2 class="font-headline text-xl text-warm-white">Temporary test55% free booking</h2>
      <p class="mt-2 text-sm text-dark-on-surface-variant">While enabled, anyone who enters this code can book for free. Turn it off as soon as the demo is over.</p>
      <label class="mt-4 flex items-center gap-3 text-warm-white"><input id="test55-toggle" type="checkbox" ${data.test55Enabled ? 'checked' : ''} class="rounded border-dark-outline-variant bg-dark-surface-container-lowest text-gold-soft"><span>${data.test55Enabled ? 'Enabled' : 'Disabled'}</span></label>
      <p id="test55-feedback" class="mt-2 text-sm" role="status"></p>
    </section>
    <section class="rounded-md border border-dark-outline-variant bg-dark-surface-container p-5">
      <h2 class="font-headline text-xl text-warm-white">Create a percentage promo code</h2>
      <form id="promo-form" class="mt-4 grid gap-4 sm:grid-cols-[1fr_160px_auto]">
        <label class="text-sm text-dark-on-surface-variant">Promo code<input id="promo-new-code" required minlength="2" maxlength="32" pattern="[A-Za-z0-9][A-Za-z0-9_-]{1,31}" class="mt-1 w-full rounded border-dark-outline-variant bg-dark-surface-container-lowest uppercase text-warm-white"></label>
        <label class="text-sm text-dark-on-surface-variant">Percent off<input id="promo-new-percent" type="number" min="1" max="100" step="1" required class="mt-1 w-full rounded border-dark-outline-variant bg-dark-surface-container-lowest text-warm-white"></label>
        <button class="self-end rounded bg-dark-secondary px-4 py-2 font-medium text-dark-on-secondary hover:bg-gold">Create promo</button>
      </form>
      <p id="promo-feedback" class="mt-3 text-sm" role="status"></p>
      <h3 class="mt-6 font-medium text-warm-white">Your promo codes</h3>
      <ul class="mt-2">${promos || renderEmpty('No promo codes created yet.')}</ul>
    </section>`;
  document.getElementById('connect-new')?.addEventListener('click', () => beginStripeConnection('startStripeOnboarding'));
  document.getElementById('connect-existing')?.addEventListener('click', () => beginStripeConnection('startExistingStripe'));
  document.getElementById('connect-refresh')?.addEventListener('click', refreshStripeStatus);
  document.getElementById('profile-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const feedback = document.getElementById('profile-feedback');
    try {
      await runAction('updateProfile', {
        displayName: document.getElementById('profile-name').value,
        contactPreference: document.getElementById('profile-contact-preference').value,
        contactPhone: document.getElementById('profile-phone').value,
        contactEmail: document.getElementById('profile-email').value,
        refundPercent: Number(document.getElementById('profile-refund').value),
      });
      await loadPage();
    } catch (error) {
      feedback.textContent = error instanceof Error ? error.message : 'Could not save your business details.';
      feedback.className = 'mt-3 text-sm text-red-300';
    }
  });
  const toggle = document.getElementById('test55-toggle');
  toggle.addEventListener('change', async () => {
    const feedback = document.getElementById('test55-feedback');
    toggle.disabled = true;
    try {
      await runAction('setTest55Enabled', { enabled: toggle.checked });
      feedback.textContent = toggle.checked ? 'Test booking bypass enabled.' : 'Test booking bypass disabled.';
      feedback.className = 'mt-2 text-sm text-emerald-300';
      await loadPage();
    } catch (error) {
      toggle.checked = !toggle.checked;
      feedback.textContent = error instanceof Error ? error.message : 'Could not update the test code setting.';
      feedback.className = 'mt-2 text-sm text-red-300';
      toggle.disabled = false;
    }
  });
  document.getElementById('promo-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const feedback = document.getElementById('promo-feedback');
    try {
      await runAction('createPromo', {
        code: document.getElementById('promo-new-code').value.trim(),
        percentOff: Number(document.getElementById('promo-new-percent').value),
        isActive: true,
      });
      feedback.textContent = 'Promo code created.';
      feedback.className = 'mt-3 text-sm text-emerald-300';
      await loadPage();
    } catch (error) {
      feedback.textContent = error instanceof Error ? error.message : 'Could not create promo code.';
      feedback.className = 'mt-3 text-sm text-red-300';
    }
  });
  main.querySelectorAll('[data-toggle-promo]').forEach((button) => button.addEventListener('click', async () => {
    const promo = data.promos.find((item) => item.id === button.dataset.togglePromo);
    if (!promo) return;
    try {
      await runAction('updatePromo', {
        id: promo.id,
        code: promo.code,
        percentOff: promo.percent_off,
        isActive: !promo.is_active,
      });
      await loadPage();
    } catch (error) {
      reportError(error);
    }
  }));
  main.querySelectorAll('[data-delete-promo]').forEach((button) => button.addEventListener('click', async () => {
    if (!window.confirm('Delete this promo code?')) return;
    try {
      await runAction('deletePromo', { id: button.dataset.deletePromo });
      await loadPage();
    } catch (error) {
      reportError(error);
    }
  }));
}

async function managerRequest(body) {
  const { data: result, error } = await client.functions.invoke('manage-dashboard', { body });
  if (error) {
    let message = error.message;
    if (error.context instanceof Response) {
      try {
        const responseBody = await error.context.clone().json();
        if (typeof responseBody?.error === 'string') message = responseBody.error;
      } catch (parseError) {
        console.error('Could not read the dashboard error response.', parseError);
      }
    }
    throw new Error(message);
  }
  if (result?.error) throw new Error(result.error);
  return result;
}

async function runAction(action, payload = {}) {
  return await managerRequest({ action, payload });
}

function showStripeStatus(message, error = false) {
  stripeStatusMessage = message;
  const feedback = document.getElementById('connect-feedback');
  if (feedback) {
    feedback.textContent = message;
    feedback.className = `mt-3 text-sm ${error ? 'text-red-300' : 'text-dark-on-surface-variant'}`;
  }
}

async function beginStripeConnection(action) {
  const buttons = main.querySelectorAll('#connect-new, #connect-existing, #connect-refresh');
  buttons.forEach((button) => { button.disabled = true; });
  showStripeStatus('Opening secure Stripe onboarding…');
  try {
    const result = await runAction(action);
    const url = new URL(result.url);
    if (url.protocol !== 'https:' || (url.hostname !== 'stripe.com' && !url.hostname.endsWith('.stripe.com'))) {
      throw new Error('Stripe returned an invalid onboarding link.');
    }
    window.location.assign(url.href);
  } catch (error) {
    console.error('Could not start Stripe onboarding.', error);
    showStripeStatus(error instanceof Error ? error.message : 'Could not start Stripe onboarding.', true);
    buttons.forEach((button) => { button.disabled = false; });
  }
}

async function refreshStripeStatus() {
  showStripeStatus('Checking Stripe account status…');
  try {
    const status = await runAction('refreshStripeStatus');
    const mode = status.livemode ? 'live' : 'test';
    showStripeStatus(!status.connected
      ? `No ${mode} Stripe account is connected.`
      : status.ready
        ? `Your ${mode} Stripe account is ready to receive transfers and payouts.`
        : `Your ${mode} Stripe account is not ready. Continue Stripe onboarding or check its requirements.`);
  } catch (error) {
    console.error('Could not check Stripe account status.', error);
    showStripeStatus(error instanceof Error ? error.message : 'Could not check Stripe status.', true);
  }
}

function reportError(error) {
  console.error('Dashboard action failed.', error);
  const existing = main.querySelector('[role="alert"]');
  if (existing) existing.remove();
  main.insertAdjacentHTML('afterbegin', messageBox(
    error instanceof Error ? error.message : 'The requested change could not be completed.',
    true,
  ));
}

function renderPage() {
  setAppointmentBadge();
  if (page === 'dashboard.html') renderOverview();
  else if (page === 'calender.html') renderCalendar();
  else if (page === 'appointments.html') renderAppointments();
  else if (page === 'customers.html') renderCustomers();
  else if (page === 'servicesmgmnt.html') renderServices();
  else if (page === 'payments.html') renderPayments();
  else if (page === 'settings.html') renderSettings();
}

async function loadPage() {
  const result = await managerRequest({ action: 'dashboardData', payload: {} });
  data = {
    appointments: (result.appointments || []).filter((appointment) =>
      ['confirmed', 'completed', 'canceled', 'cancellation_pending'].includes(bookingStatus(appointment)) ||
      appointment.PaymentStatus === 'paid_needs_review'
    ),
    services: result.services || [],
    promos: result.promos || [],
    refunds: result.refunds || [],
    dayOffDates: (result.dayOffDates || []).map((dayOff) => dayOff.day),
    test55Enabled: result.test55Enabled === true,
    barber: result.barber,
    pendingPayments: (result.appointments || []).filter((appointment) =>
      appointment.PaymentStatus === 'pending'
    ).length,
  };
  if (result.barber?.isNew && page !== 'settings.html') {
    window.location.assign('/barber/settings.html?connect=start');
    return;
  }
  renderPage();
  main.style.visibility = 'visible';
}

async function initialize() {
  try {
    client = getSupabaseClient();
    const { data: sessionData, error } = await client.auth.getSession();
    if (error) throw error;
    if (!sessionData.session) {
      window.location.assign('/barber/login.html');
      return;
    }
    await loadPage();
    if (page === 'settings.html') {
      const callback = sessionStorage.getItem('wiz-connect-callback');
      if (callback) {
        sessionStorage.removeItem('wiz-connect-callback');
        try {
          const { code, state } = JSON.parse(callback);
          await runAction('finishExistingStripe', { code, state });
          await refreshStripeStatus();
        } catch (error) {
          console.error('Could not finish connecting the Stripe account.', error);
          showStripeStatus(error instanceof Error ? error.message : 'Could not connect Stripe.', true);
        }
      } else if (connectReturn === 'refresh' || connectReturn === 'start') {
        await beginStripeConnection('startStripeOnboarding');
      } else if (connectReturn === 'return') {
        await refreshStripeStatus();
      }
    }
    window.setInterval(async () => {
      const activeElement = document.activeElement;
      const editing = activeElement instanceof HTMLInputElement ||
        activeElement instanceof HTMLTextAreaElement ||
        activeElement instanceof HTMLSelectElement;
      const dialogOpen = Boolean(main.querySelector('[role="dialog"]:not([hidden])'));
      if (document.hidden || editing || dialogOpen) return;
      try {
        await loadPage();
      } catch (error) {
        reportError(error);
      }
    }, 30000);
  } catch (error) {
    console.error('Could not load barber dashboard data.', error);
    main.innerHTML = `${renderHeader('Dashboard data unavailable')}
      ${messageBox(error instanceof Error ? error.message : 'Could not load dashboard data.', true)}
      <p class="text-sm text-dark-on-surface-variant">Check your Supabase configuration and deployed dashboard function, then reload.</p>`;
    main.style.visibility = 'visible';
  }
}

initialize();
