import { getSupabaseClient, escapeHtml, formatMoney } from './supabase-client.js';
import { customerServicePriceCents } from '../supabase/functions/_shared/pricing.mjs';
import { resolveBarber } from './barber-context.js';

const featuredTitles = ['line up', "men's cut", "men's cut and beard trim"];
const haircutTitles = [
  "men's cut",
  "men's cut and beard trim",
  'line up',
  'taper edge',
  "kid's cut 17 and younger",
  "women's cut",
];
const specialtyTitles = ['wash and retwist', 'loc repair', 'bleach and tone', 'at home haircut'];

function normalizedTitle(title) {
  return String(title).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
}

function durationLabel(minutes) {
  const duration = Number(minutes);
  return duration >= 60
    ? `${Math.floor(duration / 60)} hr${duration % 60 ? ` ${duration % 60} min` : ''}`
    : `${duration} min`;
}

function orderedServices(services, titles) {
  const order = new Map(titles.map((title, index) => [normalizedTitle(title), index]));
  return [...services].sort((a, b) => {
    const aOrder = order.get(normalizedTitle(a.title));
    const bOrder = order.get(normalizedTitle(b.title));
    if (aOrder !== undefined || bOrder !== undefined) {
      return (aOrder ?? Number.MAX_SAFE_INTEGER) - (bOrder ?? Number.MAX_SAFE_INTEGER);
    }
    return a.title.localeCompare(b.title);
  });
}

function serviceCard(service, barber) {
  return `
    <article data-component-id="card-action" data-component-type="card" data-component-variant="action" class="h-full rounded-md border border-light-outline-variant bg-light-surface-container-lowest p-gutter-lg flex flex-col justify-between gap-gutter-lg transition-colors duration-state-change hover:border-gold">
      <header class="flex items-start justify-between gap-gutter-md">
        <div class="flex flex-col gap-gutter-xs">
          <h3 data-design-text-token="headline-md" class="font-headline text-headline-md text-light-on-surface">${escapeHtml(service.title)}</h3>
          <p data-design-text-token="mono-sm" class="font-mono text-mono-sm text-light-on-surface-variant">${durationLabel(service.duration_minutes)}</p>
        </div>
        <span data-design-text-token="mono-md" class="font-mono text-mono-md text-light-secondary tabular-nums">${escapeHtml(formatMoney(customerServicePriceCents(service.price_cents)).replace(/\.00$/, ''))}</span>
      </header>
      <div>
        <p data-design-text-token="body-md" class="font-body text-body-md text-light-on-surface-variant text-pretty">${escapeHtml(service.description)}</p>
      </div>
      <footer class="pt-gutter-sm border-t border-light-outline-variant flex items-center justify-between">
        <a href="booking.html?service=${encodeURIComponent(service.id)}&amp;barber=${encodeURIComponent(barber.slug)}" class="inline-flex items-center justify-center px-gutter-md py-2 rounded bg-light-primary text-light-on-primary hover:bg-light-primary-container transition-colors duration-state-change">
          <span data-design-text-token="label-lg" class="font-body text-label-lg">Book with ${escapeHtml(barber.display_name)}</span>
        </a>
      </footer>
    </article>`;
}

function renderGroup(grid, services, emptyMessage, barber) {
  grid.innerHTML = services.length
    ? services.map((service) => serviceCard(service, barber)).join('')
    : `<p class="rounded border border-light-outline-variant p-5 text-light-on-surface-variant">${emptyMessage}</p>`;
}

async function loadCatalog() {
  const client = getSupabaseClient();
  const barber = await resolveBarber();
  let query = client
    .from('services')
    .select('id,title,description,duration_minutes,price_cents')
    .eq('is_visible', true)
    .eq('is_published', true)
    .order('title');
  if (barber.id) query = query.eq('barber_id', barber.id);
  const { data: services, error } = await query;
  if (error) throw error;

  const publicMain = document.querySelector('main');
  const homeSection = document.getElementById('services');
  const catalog = services || [];
  const featuredGrid = document.querySelector('[data-service-grid="featured"]');
  const haircutGrid = document.querySelector('[data-service-grid="haircuts"]');
  const specialtyGrid = document.querySelector('[data-service-grid="specialty"]');

  if (homeSection) {
    const featured = featuredTitles
      .map((title) => catalog.find((service) => normalizedTitle(service.title) === normalizedTitle(title)))
      .filter(Boolean);
    if (featuredGrid) renderGroup(featuredGrid, featured, 'No featured services are currently available.', barber);
    homeSection.style.visibility = 'visible';
  }

  if (haircutGrid && specialtyGrid) {
    const specialtySet = new Set(specialtyTitles.map(normalizedTitle));
    const specialtyServices = catalog.filter((service) => {
      const title = normalizedTitle(service.title);
      const details = normalizedTitle(`${service.title} ${service.description}`);
      return specialtySet.has(title) || /\b(loc|retwist|color|bleach|tone|house|home)\b/.test(details);
    });
    const specialtyIds = new Set(specialtyServices.map((service) => service.id));
    const haircutServices = catalog.filter((service) => !specialtyIds.has(service.id));
    renderGroup(haircutGrid, orderedServices(haircutServices, haircutTitles), 'No haircut services are currently available.', barber);
    renderGroup(specialtyGrid, orderedServices(specialtyServices, specialtyTitles), 'No specialty services are currently available.', barber);
  }
  if (publicMain) publicMain.style.visibility = 'visible';
}

loadCatalog().catch((error) => {
  console.error('Could not load the customer service catalog.', error);
  const errorMessage = escapeHtml(error instanceof Error ? error.message : 'Could not load services. Please refresh and try again.');
  document.querySelectorAll('[data-service-grid]').forEach((grid) => {
    grid.innerHTML = `<p class="rounded border border-red-300 bg-red-50 p-5 text-red-800" role="alert">${errorMessage}</p>`;
  });
  const homeSection = document.getElementById('services');
  if (homeSection) homeSection.style.visibility = 'visible';
  const publicMain = document.querySelector('main');
  if (publicMain) publicMain.style.visibility = 'visible';
});
