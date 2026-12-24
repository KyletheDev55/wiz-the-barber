import { getSupabaseClient, escapeHtml, formatMoney } from './supabase-client.js';
import { customerServicePriceCents } from '../supabase/functions/_shared/pricing.mjs';
import { releaseCanceledSession } from './checkout-api.js';
import { resolveBarber } from './barber-context.js';

const serviceList = document.getElementById('service-list');
const dateList = document.getElementById('date-list');
const timeList = document.getElementById('time-list');
let continueButton = document.getElementById('continue-payment-btn');
const feedback = document.getElementById('booking-feedback');
const summary = {
  service: document.getElementById('summary-service'),
  date: document.getElementById('summary-date'),
  time: document.getElementById('summary-time'),
  duration: document.getElementById('summary-duration'),
  price: document.getElementById('summary-price'),
};
const availableTimes = ['10:30 AM', '12:00 PM', '1:30 PM', '3:00 PM', '4:30 PM', '6:00 PM', '7:30 PM', '9:00 PM'];
let selectedService = null;
let selectedDate = null;
let selectedTime = null;
let availabilityRequestId = 0;
let barber;

if (continueButton) {
  const replacement = continueButton.cloneNode(true);
  continueButton.replaceWith(replacement);
  continueButton = replacement;
}

function showFeedback(message, isError = true) {
  if (!feedback) return;
  feedback.textContent = message;
  feedback.className = `font-body text-body-md text-center ${isError ? 'text-light-error' : 'text-success'}`;
  feedback.hidden = false;
}

function losAngelesNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    minutes: Number(values.hour) * 60 + Number(values.minute),
  };
}

function timeAsMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})\s(AM|PM)$/.exec(value);
  if (!match) return 0;
  return (Number(match[1]) % 12) * 60 + Number(match[2]) +
    (match[3] === 'PM' ? 12 * 60 : 0);
}

function durationLabel(minutes) {
  return minutes >= 60
    ? `${Math.floor(minutes / 60)} hr${minutes % 60 ? ` ${minutes % 60} min` : ''}`
    : `${minutes} min`;
}

function setSelected(container, selector, target, classes, resetClasses) {
  container.querySelectorAll(selector).forEach((item) => {
    item.classList.remove(...classes);
    item.classList.add(...resetClasses);
  });
  target.classList.remove(...resetClasses);
  target.classList.add(...classes);
  target.classList.add('selected');
}

function updateSummary() {
  if (selectedService) {
    summary.service.textContent = selectedService.title;
    summary.duration.textContent = durationLabel(selectedService.duration_minutes);
    summary.price.textContent = formatMoney(customerServicePriceCents(selectedService.price_cents));
  }
  summary.date.textContent = selectedDate?.label || '—';
  summary.time.textContent = selectedTime || '—';
}

function renderDates() {
  const now = losAngelesNow();
  const [year, month, day] = now.date.split('-').map(Number);
  const today = new Date(Date.UTC(year, month - 1, day, 12));
  const dates = Array.from({ length: 14 }, (_, offset) => {
    const date = new Date(today);
    date.setUTCDate(today.getUTCDate() + offset);
    const value = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
    return {
      value,
      label: date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }),
      weekday: date.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }),
      monthDay: date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
    };
  });
  const firstAvailableDate = dates.find((date) => !daysOff.has(date.value));
  selectedDate = firstAvailableDate ? { value: firstAvailableDate.value, label: firstAvailableDate.label } : null;
  dateList.innerHTML = dates.map((date, index) => `
    <button type="button" data-date-value="${date.value}" data-date-label="${date.label}" ${daysOff.has(date.value) ? 'disabled aria-disabled="true"' : ''}
      class="date-option ${daysOff.has(date.value) ? 'border border-light-outline-variant bg-red-50 text-red-800 opacity-60 cursor-not-allowed' : selectedDate?.value === date.value ? 'selected border-2 border-light-secondary bg-light-secondary-container' : 'border border-light-outline-variant bg-light-surface-container-lowest'} rounded-md py-3 px-2 flex flex-col items-center gap-1">
      <span class="font-body text-label-sm">${date.weekday}</span>
      <span class="font-mono text-mono-md tabular-nums">${date.monthDay}</span>
      ${daysOff.has(date.value) ? '<span class="font-body text-[10px]">Unavailable</span>' : ''}
    </button>`).join('');
}

function renderTimeOptions(times) {
  if (!times.length) {
    timeList.innerHTML = '<p class="col-span-full text-sm text-light-on-surface-variant">No available times for this service on this date. Choose another date or service.</p>';
    selectedTime = null;
    return;
  }

  if (!times.includes(selectedTime)) selectedTime = times[0];
  timeList.innerHTML = times.map((time) => `
    <button type="button" data-time="${time}"
      class="time-option ${time === selectedTime ? 'selected border-2 border-light-secondary bg-light-secondary-container text-light-on-secondary-container' : 'border border-light-outline-variant bg-light-surface-container-lowest text-light-on-surface'} rounded-full py-2.5 px-3 font-mono text-mono-sm tabular-nums">
      ${time}
    </button>`).join('');
}

async function loadAvailability() {
  const requestId = ++availabilityRequestId;
  continueButton.disabled = true;
  if (feedback?.classList.contains('text-light-error')) feedback.hidden = true;
  if (!selectedDate || !selectedService) {
    selectedTime = null;
    timeList.innerHTML = '<p class="col-span-full text-sm text-light-on-surface-variant">No available dates or services. Please contact the studio.</p>';
    updateSummary();
    return false;
  }
  timeList.innerHTML = '<p class="col-span-full text-sm text-light-on-surface-variant">Checking available times…</p>';
  try {
    const { data: slots, error } = await getSupabaseClient().rpc('available_booking_times', {
      appointment_date: selectedDate.value,
      service_id: selectedService.id,
    });
    if (requestId !== availabilityRequestId) return false;
    if (error) throw error;
    if (!Array.isArray(slots) || slots.some((slot) => !availableTimes.includes(slot.slot))) {
      throw new Error('The booking service returned invalid availability.');
    }
    const now = losAngelesNow();
    const available = new Set(slots.map((slot) => slot.slot));
    const times = availableTimes.filter((time) => available.has(time) &&
      (selectedDate.value !== now.date || timeAsMinutes(time) > now.minutes));
    renderTimeOptions(times);
    updateSummary();
    continueButton.disabled = !selectedTime;
    return true;
  } catch (error) {
    if (requestId !== availabilityRequestId) return false;
    console.error('Could not load appointment availability.', error);
    selectedTime = null;
    timeList.innerHTML = '<p class="col-span-full text-sm text-light-error" role="alert">Could not load available times. Please refresh and try again.</p>';
    updateSummary();
    showFeedback('Could not load available times. Please refresh and try again.');
    return false;
  }
}
timeList.addEventListener('click', (event) => {
  const button = event.target.closest('.time-option');
  if (!button) return;
  setSelected(timeList, '.time-option', button,
    ['selected', 'border-2', 'border-light-secondary', 'bg-light-secondary-container', 'text-light-on-secondary-container'],
    ['border', 'border-light-outline-variant', 'bg-light-surface-container-lowest', 'text-light-on-surface']);
  selectedTime = button.dataset.time;
  updateSummary();
});

function renderServices(services) {
  if (!services.length) {
    serviceList.innerHTML = '<p class="font-body text-body-md text-light-on-surface-variant">No services are currently available to book.</p>';
    summary.service.textContent = 'No service available';
    summary.duration.textContent = '—';
    summary.price.textContent = formatMoney(0);
    continueButton.disabled = true;
    return;
  }
  const requested = new URLSearchParams(window.location.search).get('service');
  const initiallySelected = services.find((service) => service.id === requested || service.title === requested) || services[0];
  selectedService = initiallySelected;
  serviceList.innerHTML = services.map((service) => {
    const isSelected = service.id === initiallySelected.id;
    return `<button type="button" data-service-id="${escapeHtml(service.id)}"
      class="service-option ${isSelected ? 'selected border-2 border-light-secondary bg-light-secondary-container' : 'border border-light-outline-variant bg-light-surface-container-lowest'} text-left rounded-md p-gutter-md flex flex-col gap-gutter-xs">
      <span class="flex items-center justify-between gap-gutter-sm w-full">
        <span class="font-body text-title-md">${escapeHtml(service.title)}</span>
        <span class="font-mono text-mono-md tabular-nums">${formatMoney(customerServicePriceCents(service.price_cents))}</span>
      </span>
      <span class="font-body text-body-md">${durationLabel(service.duration_minutes)} · ${escapeHtml(service.description)}</span>
    </button>`;
  }).join('');
  const count = document.querySelector('#step-service-heading')?.parentElement?.querySelector('span');
  if (count) count.textContent = `${services.length} service${services.length === 1 ? '' : 's'}`;
  serviceList.addEventListener('click', (event) => {
    const button = event.target.closest('.service-option');
    if (!button) return;
    setSelected(serviceList, '.service-option', button,
      ['selected', 'border-2', 'border-light-secondary', 'bg-light-secondary-container'],
      ['border', 'border-light-outline-variant', 'bg-light-surface-container-lowest']);
    selectedService = services.find((service) => service.id === button.dataset.serviceId) || null;
    updateSummary();
    loadAvailability();
  });
}

dateList.addEventListener('click', (event) => {
  const button = event.target.closest('.date-option');
  if (!button || button.disabled) return;
  setSelected(dateList, '.date-option', button,
    ['selected', 'border-2', 'border-light-secondary', 'bg-light-secondary-container'],
    ['border', 'border-light-outline-variant', 'bg-light-surface-container-lowest']);
  selectedDate = { value: button.dataset.dateValue, label: button.dataset.dateLabel };
  updateSummary();
  loadAvailability();
});

async function loadServices() {
  const client = getSupabaseClient();
  let servicesQuery = client
    .from('services')
    .select('id,title,description,duration_minutes,price_cents')
    .eq('is_visible', true)
    .eq('is_published', true)
    .order('title');
  let daysOffQuery = client.from('barber_days_off').select('day');
  if (barber.id) {
    servicesQuery = servicesQuery.eq('barber_id', barber.id);
    daysOffQuery = daysOffQuery.eq('barber_id', barber.id);
  }
  const [servicesResult, daysOffResult] = await Promise.all([
    servicesQuery,
    daysOffQuery,
  ]);
  if (servicesResult.error) throw servicesResult.error;
  if (daysOffResult.error) throw daysOffResult.error;
  daysOff = new Set((daysOffResult.data || []).map((dayOff) => dayOff.day));
  renderDates();
  renderServices(servicesResult.data || []);
  await loadAvailability();
}

let daysOff = new Set();
continueButton.disabled = true;

try {
  barber = await resolveBarber();
  document.getElementById('booking-heading').textContent = `Book with ${barber.display_name}`;
  document.getElementById('summary-barber').textContent = barber.display_name;
  if (barber.slug !== 'wiz') {
    document.title = `Book with ${barber.display_name}`;
    document.getElementById('booking-introduction').textContent = `Reserve an appointment with ${barber.display_name}.`;
    document.querySelector('header').hidden = true;
    document.querySelector('footer').hidden = true;
  }
  if (sessionStorage.getItem('wiz-barber-checkout-session')) {
    const previous = await releaseCanceledSession();
    if (!previous.released && !previous.paid) {
      throw new Error('Could not release the previous unpaid checkout session. Please refresh and try again.');
    }
    if (previous.paid) {
      sessionStorage.removeItem('wiz-barber-pending-booking');
      showFeedback(previous.needsReview
        ? 'Your previous payment needs review. Contact the artist before booking again.'
        : 'Your previous payment was received. Select a service and time to make another booking.', previous.needsReview);
    }
  }
  await loadServices();
  updateSummary();
  document.getElementById('book-form').style.visibility = 'visible';
} catch (error) {
  console.error('Could not load bookable services.', error);
  renderDates();
  timeList.innerHTML = '<p class="col-span-full text-sm text-light-error" role="alert">Availability is unavailable. Please refresh and try again.</p>';
  summary.service.textContent = 'Services unavailable';
  summary.duration.textContent = '—';
  summary.price.textContent = '—';
  showFeedback(error instanceof Error ? error.message : 'Could not load services. Please refresh and try again.');
  continueButton.disabled = true;
  document.getElementById('book-form').style.visibility = 'visible';
}

continueButton?.addEventListener('click', async (event) => {
  event.preventDefault();
  const name = document.getElementById('guest-name');
  const phone = document.getElementById('guest-phone');
  const email = document.getElementById('guest-email');
  if (!name.reportValidity() || !phone.reportValidity() || !email.reportValidity()) return;
  if (!selectedService || !selectedDate || !selectedTime) {
    showFeedback('Select a service, date, and time before continuing.');
    return;
  }

  const requestedTime = selectedTime;
  if (!await loadAvailability()) return;
  if (selectedTime !== requestedTime) {
    showFeedback('That time is no longer available. Please choose another time.');
    return;
  }
  const booking = {
    serviceId: selectedService.id,
    barberSlug: barber.slug,
    serviceTitle: selectedService.title,
    servicePriceCents: customerServicePriceCents(selectedService.price_cents),
    date: selectedDate.value,
    time: selectedTime,
    name: name.value.trim(),
    phone: phone.value.trim(),
    email: email.value.trim(),
  };
  try {
    sessionStorage.setItem('wiz-barber-pending-booking', JSON.stringify(booking));
    window.location.assign(`checkout.html?barber=${encodeURIComponent(barber.slug)}`);
  } catch (error) {
    console.error('Could not save booking details for checkout.', error);
    showFeedback('Could not continue to checkout. Please try again.');
  }
});
