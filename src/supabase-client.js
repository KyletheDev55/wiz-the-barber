import { createClient } from '@supabase/supabase-js';

let client;

export function getSupabaseClient() {
  if (client) return client;
  const url = import.meta.env.VITE_SUPABASE_URL;
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    throw new Error('Supabase is not configured. Add the public URL and publishable key to .env.local.');
  }
  client = createClient(url, key);
  return client;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

export function formatMoney(cents) {
  const amount = Number(cents);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(Number.isFinite(amount) ? amount / 100 : 0);
}

export function formatDate(date, options = { month: 'short', day: 'numeric', year: 'numeric' }) {
  const parsed = new Date(`${date}T12:00:00`);
  return Number.isNaN(parsed.getTime()) ? String(date ?? '') : parsed.toLocaleDateString('en-US', options);
}

export function formatTime(value) {
  if (typeof value !== 'string') return '';
  const match = /^([01]\d|2[0-3]):([0-5]\d)/.exec(value);
  if (!match) return value;
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

export function appointmentDateTime(appointment) {
  const date = formatDate(appointment.Date);
  const time = formatTime(appointment.Time);
  return [date, time].filter(Boolean).join(' · ');
}
