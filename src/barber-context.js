import { getSupabaseClient } from './supabase-client.js';

export async function resolveBarber(slug = new URLSearchParams(window.location.search).get('barber') || 'wiz') {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new Error('This barber booking link is invalid.');
  }
  const { data, error } = await getSupabaseClient()
    .from('barbers')
    .select('id,slug,display_name')
    .eq('slug', slug)
    .maybeSingle();
  if (error) {
    if (slug === 'wiz' && ['PGRST205', '42P01'].includes(error.code)) {
      return { id: null, slug: 'wiz', display_name: 'Wiz the Barber' };
    }
    throw error;
  }
  if (!data) throw new Error('This barber booking page could not be found.');
  return data;
}
