import { formatDate, formatMoney } from './supabase-client.js';

const checkoutForm = document.getElementById('checkout-form');
const checkoutResult = document.getElementById('checkout-result');
const checkoutError = document.getElementById('checkout-error');
const promoInput = document.getElementById('promo-code');
const promoFeedback = document.getElementById('promo-feedback');
const tipInput = document.getElementById('tip-amount');
const tipFeedback = document.getElementById('tip-feedback');
const payButton = document.getElementById('pay-button');
const applyPromoButton = document.getElementById('apply-promo');
const functionUrl = import.meta.env.VITE_SUPABASE_URL
  ? `${import.meta.env.VITE_SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/create-checkout`
  : '';
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const params = new URLSearchParams(window.location.search);
let booking = null;
let quote = null;
let quoteRequestId = 0;
let quoteRefreshTimer;

function showError(message) {
  checkoutError.textContent = message;
  checkoutError.hidden = false;
}

function showResult(message) {
  checkoutResult.textContent = message;
  checkoutResult.hidden = false;
  checkoutForm.hidden = true;
}

async function callCheckout(body) {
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

async function releaseCanceledSession() {
  const sessionId = sessionStorage.getItem('wiz-barber-checkout-session');
  if (!sessionId) return { released: false, paid: false };
  const result = await callCheckout({ action: 'expire', sessionId });
  if (result.expired || result.paid) {
    sessionStorage.removeItem('wiz-barber-checkout-session');
  }
  return { released: result.expired === true, paid: result.paid === true };
}

function getTipCents() {
  const rawAmount = tipInput.value.trim();
  if (!rawAmount) return 0;
  const amount = Number(rawAmount);
  const cents = Math.round(amount * 100);
  if (!Number.isFinite(amount) || amount < 0 || amount > 999999.99 ||
      Math.abs(amount * 100 - cents) > 0.000001) {
    throw new Error('Enter a tip from $0.00 to $999,999.99, using no more than two decimal places.');
  }
  return cents;
}

async function refreshQuote() {
  const requestId = ++quoteRequestId;
  quote = null;
  payButton.disabled = true;
  promoFeedback.textContent = 'Checking promo code…';
  promoFeedback.className = 'mt-2 text-sm text-stone-500';
  let tipCents;
  try {
    tipCents = getTipCents();
    tipInput.removeAttribute('aria-invalid');
    tipFeedback.textContent = tipCents ? 'Tip included in the checkout total.' : 'Tip is optional.';
    tipFeedback.className = 'text-right text-xs text-stone-500';
  } catch (error) {
    tipInput.setAttribute('aria-invalid', 'true');
    tipFeedback.textContent = error instanceof Error ? error.message : 'Enter a valid tip amount.';
    tipFeedback.className = 'text-right text-xs text-red-700';
    promoFeedback.textContent = 'Correct the tip amount before continuing.';
    promoFeedback.className = 'mt-2 text-sm text-red-700';
    return;
  }
  try {
    const result = await callCheckout({
      action: 'quote',
      serviceId: booking.serviceId,
      promoCode: promoInput.value.trim(),
      tipCents,
    });
    if (requestId !== quoteRequestId) return;
    if (typeof result !== 'object' || result === null || Array.isArray(result)) {
      throw new Error('The checkout service returned invalid price details.');
    }
    const amounts = [
      result.priceCents,
      result.discountCents,
      result.tipCents,
      result.processingFeeCents,
      result.totalCents,
    ];
    if (!amounts.every((amount) => Number.isSafeInteger(amount) && amount >= 0) ||
        result.tipCents !== tipCents) {
      throw new Error('The checkout service returned invalid price details.');
    }
    quote = result;
    document.getElementById('checkout-service').textContent = result.title;
    document.getElementById('price-before').textContent = formatMoney(result.priceCents);
    document.getElementById('price-discount').textContent =
      result.discountPercent ? `−${formatMoney(result.discountCents)} (${result.discountPercent}%)` : formatMoney(0);
    document.getElementById('price-processing-fee').textContent = formatMoney(result.processingFeeCents);
    document.getElementById('price-total').textContent = formatMoney(result.totalCents);
    payButton.textContent = result.totalCents === 0 ? 'Book free appointment' : 'Continue to secure payment';
    promoFeedback.textContent = result.promoCode
      ? `${result.promoCode} applied: ${result.discountPercent}% off.`
      : 'Enter a promo code, or continue with the full price.';
    promoFeedback.className = 'mt-2 text-sm text-emerald-700';
    payButton.disabled = false;
  } catch (error) {
    if (requestId !== quoteRequestId) return;
    quote = null;
    promoFeedback.textContent = error instanceof Error ? error.message : 'Could not validate promo code.';
    promoFeedback.className = 'mt-2 text-sm text-red-700';
  }
}

function refreshQuoteNow() {
  window.clearTimeout(quoteRefreshTimer);
  refreshQuote();
}

async function submitBooking() {
  if (!quote) {
    showError('Apply or clear your promo code before continuing.');
    return;
  }
  payButton.disabled = true;
  promoInput.disabled = true;
  tipInput.disabled = true;
  applyPromoButton.disabled = true;
  checkoutError.hidden = true;
  payButton.textContent = 'Preparing checkout…';
  try {
    const result = await callCheckout({
      action: 'create',
      serviceId: booking.serviceId,
      promoCode: promoInput.value.trim(),
      tipCents: quote.tipCents,
      booking: {
        name: booking.name,
        phone: booking.phone,
        email: booking.email,
        date: booking.date,
        time: booking.time,
      },
    });
    if (result.freeBooking) {
      sessionStorage.removeItem('wiz-barber-pending-booking');
      sessionStorage.removeItem('wiz-barber-checkout-session');
      window.location.assign('checkout.html?payment=free');
      return;
    }
    if (typeof result.checkoutUrl !== 'string' || typeof result.sessionId !== 'string') {
      throw new Error('Secure payment was not started. Please try again.');
    }
    sessionStorage.setItem('wiz-barber-checkout-session', result.sessionId);
    window.location.assign(result.checkoutUrl);
  } catch (error) {
    console.error('Could not create the booking checkout.', error);
    showError(error instanceof Error ? error.message : 'Could not start checkout. Please try again.');
    payButton.disabled = false;
    promoInput.disabled = false;
    tipInput.disabled = false;
    applyPromoButton.disabled = false;
    payButton.textContent = quote.totalCents === 0 ? 'Book free appointment' : 'Continue to secure payment';
  }
}

if (params.get('payment') === 'success') {
  sessionStorage.removeItem('wiz-barber-pending-booking');
  sessionStorage.removeItem('wiz-barber-checkout-session');
  showResult('Payment received. Your appointment will appear in the barber dashboard once Stripe confirms the payment.');
} else if (params.get('payment') === 'free') {
  sessionStorage.removeItem('wiz-barber-pending-booking');
  sessionStorage.removeItem('wiz-barber-checkout-session');
  showResult('Your free appointment is booked and has been added to the barber dashboard.');
} else {
  try {
    const rawBooking = sessionStorage.getItem('wiz-barber-pending-booking');
    booking = rawBooking ? JSON.parse(rawBooking) : null;
  } catch (error) {
    console.error('Could not read the pending booking details.', error);
  }

  if (!booking || typeof booking.serviceId !== 'string' || typeof booking.name !== 'string' ||
      typeof booking.phone !== 'string' || typeof booking.date !== 'string' ||
      typeof booking.time !== 'string') {
    showError('Your booking details are missing. Return to the booking page and select a service and time.');
    checkoutForm.hidden = true;
  } else {
    document.getElementById('checkout-service').textContent = booking.serviceTitle || '';
    document.getElementById('checkout-date').textContent = formatDate(booking.date, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    document.getElementById('checkout-time').textContent = booking.time;
    document.getElementById('checkout-name').textContent = booking.name;
    applyPromoButton.addEventListener('click', refreshQuoteNow);
    promoInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        refreshQuoteNow();
      }
    });
    payButton.addEventListener('click', submitBooking);
    tipInput.addEventListener('input', () => {
      quoteRequestId += 1;
      quote = null;
      payButton.disabled = true;
      window.clearTimeout(quoteRefreshTimer);
      quoteRefreshTimer = window.setTimeout(refreshQuote, 250);
    });
    if (params.get('payment') === 'cancelled') {
      payButton.disabled = true;
      releaseCanceledSession().then(async ({ released, paid }) => {
        if (paid) {
          sessionStorage.removeItem('wiz-barber-pending-booking');
          showResult('Payment was completed. Your appointment will appear in the barber dashboard once Stripe confirms it.');
          return;
        }
        if (!released) {
          showError('Could not release the canceled payment session. Please reload in a moment or choose a different time.');
          return;
        }
        showError('Payment was canceled, so the time is released and no appointment was booked. You can safely try again.');
        await refreshQuote();
      }).catch((error) => {
        console.error('Could not release the canceled payment session.', error);
        showError(error instanceof Error ? error.message : 'Could not release the canceled payment session.');
      });
    } else {
      refreshQuote();
    }
  }
}
