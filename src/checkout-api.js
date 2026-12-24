const functionUrl = import.meta.env.VITE_SUPABASE_URL
  ? `${import.meta.env.VITE_SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/create-checkout`
  : '';
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

export async function callCheckout(body) {
  if (!functionUrl || !publishableKey) {
    throw new Error('Booking service is not configured. Set the Supabase URL and publishable key, then try again.');
  }
  const response = await fetch(functionUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: publishableKey,
      Authorization: `Bearer ${publishableKey}`,
    },
    body: JSON.stringify(body),
  });
  let result;
  try {
    result = await response.json();
  } catch (error) {
    console.error('Could not read the checkout response.', error);
    throw new Error('The booking service returned an invalid response.');
  }
  if (!response.ok) {
    throw new Error(typeof result.error === 'string' ? result.error : `Checkout failed (${response.status}).`);
  }
  return result;
}

export async function releaseCanceledSession(sessionId = sessionStorage.getItem('wiz-barber-checkout-session')) {
  if (!sessionId) return { released: false, paid: false };
  const result = await callCheckout({ action: 'expire', sessionId });
  if ((result.expired || result.paid) &&
      sessionStorage.getItem('wiz-barber-checkout-session') === sessionId) {
    sessionStorage.removeItem('wiz-barber-checkout-session');
  }
  return { released: result.expired === true, paid: result.paid === true, needsReview: result.needsReview === true };
}

export async function verifyCheckoutSession(sessionId) {
  try {
    return await callCheckout({ action: 'status', sessionId });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'Unknown checkout action.') throw error;
    return await callCheckout({ action: 'expire', sessionId });
  }
}
