import { formatDate, formatMoney } from './supabase-client.js';

const checkoutDetails = document.getElementById('checkout-details');
const stripeFormContainer = document.getElementById('checkout-form');
const stripeStatus = document.getElementById('stripe-status');
const paymentDetails = document.getElementById('payment-details');
const checkoutResult = document.getElementById('checkout-result');
const checkoutError = document.getElementById('checkout-error');
const promoInput = document.getElementById('promo-code');
const promoFeedback = document.getElementById('promo-feedback');
const tipInput = document.getElementById('tip-amount');
const tipFeedback = document.getElementById('tip-feedback');
const applyPromoButton = document.getElementById('apply-promo');
const functionUrl = import.meta.env.VITE_SUPABASE_URL
  ? `${import.meta.env.VITE_SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/create-checkout`
  : '';
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const stripePublishableKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY;
const params = new URLSearchParams(window.location.search);
let booking = null;
let quoteRequestId = 0;
let checkoutInitializationId = 0;
let quoteRefreshTimer;

function showError(message) {
  checkoutError.textContent = message;
  checkoutError.hidden = false;
}

function showResult(message) {
  checkoutResult.textContent = message;
  checkoutResult.hidden = false;
  checkoutError.hidden = true;
  checkoutDetails.hidden = true;
  paymentDetails.hidden = true;
}

function setPaymentStatus(message, isError = false) {
  stripeStatus.textContent = message;
  stripeStatus.className = isError ? 'mt-3 text-sm text-red-700' : 'mt-3 text-sm text-stone-500';
}

function setCheckoutFieldsDisabled(disabled) {
  promoInput.disabled = disabled;
  tipInput.disabled = disabled;
  applyPromoButton.disabled = disabled;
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

async function releaseCanceledSession(sessionId = sessionStorage.getItem('wiz-barber-checkout-session')) {
  if (!sessionId) return { released: false, paid: false };
  const result = await callCheckout({ action: 'expire', sessionId });
  if ((result.expired || result.paid) &&
      sessionStorage.getItem('wiz-barber-checkout-session') === sessionId) {
    sessionStorage.removeItem('wiz-barber-checkout-session');
  }
  return { released: result.expired === true, paid: result.paid === true };
}

async function loadStripeActions(checkout) {
  const slowLoadingTimer = window.setTimeout(() => {
    setPaymentStatus('Stripe is still preparing the secure payment form. Keep this page open.');
  }, 15000);
  let loadTimeout;
  try {
    return await Promise.race([
      checkout.loadActions(),
      new Promise((_, reject) => {
        loadTimeout = window.setTimeout(() => {
          reject(new Error('Stripe did not finish loading the secure payment form. Please try again.'));
        }, 45000);
      }),
    ]);
  } finally {
    window.clearTimeout(slowLoadingTimer);
    window.clearTimeout(loadTimeout);
  }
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
  checkoutInitializationId += 1;
  checkoutError.hidden = true;
  setCheckoutFieldsDisabled(true);
  stripeFormContainer.replaceChildren();
  stripeFormContainer.hidden = true;
  setPaymentStatus('Updating the total and secure payment form…');
  promoFeedback.textContent = 'Checking promo code…';
  promoFeedback.className = 'mt-2 text-sm text-stone-500';
  try {
    const previousSessionId = sessionStorage.getItem('wiz-barber-checkout-session');
    if (previousSessionId) {
      const released = await releaseCanceledSession(previousSessionId);
      if (requestId !== quoteRequestId) return;
      if (released.paid) {
        sessionStorage.removeItem('wiz-barber-pending-booking');
        showResult('Payment received. Your appointment will appear in the barber dashboard once Stripe confirms the payment.');
        return;
      }
      if (!released.released) {
        throw new Error('Could not release the previous unpaid checkout session.');
      }
      if (params.get('payment') === 'cancelled') {
        showError('Payment was canceled, so the time is released and no appointment was booked.');
      }
    }

    let tipCents;
    try {
      tipCents = getTipCents();
    } catch (error) {
      tipInput.setAttribute('aria-invalid', 'true');
      tipFeedback.textContent = error instanceof Error ? error.message : 'Enter a valid tip amount.';
      tipFeedback.className = 'text-right text-xs text-red-700';
      throw error;
    }
    tipInput.removeAttribute('aria-invalid');
    tipFeedback.textContent = tipCents ? 'Tip included in the checkout total.' : 'Tip is optional.';
    tipFeedback.className = 'text-right text-xs text-stone-500';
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
    document.getElementById('checkout-service').textContent = result.title;
    document.getElementById('price-before').textContent = formatMoney(result.priceCents);
    document.getElementById('price-discount').textContent =
      result.discountPercent ? `−${formatMoney(result.discountCents)} (${result.discountPercent}%)` : formatMoney(0);
    document.getElementById('price-processing-fee').textContent = formatMoney(result.processingFeeCents);
    document.getElementById('price-total').textContent = formatMoney(result.totalCents);
    promoFeedback.textContent = result.promoCode
      ? `${result.promoCode} applied: ${result.discountPercent}% off.`
      : 'Leave blank to pay full price.';
    promoFeedback.className = 'mt-2 text-sm text-emerald-700';
    await initializeStripeForm(requestId, result);
  } catch (error) {
    if (requestId !== quoteRequestId) return;
    const message = error instanceof Error ? error.message : 'Could not prepare secure checkout.';
    promoFeedback.textContent = message;
    promoFeedback.className = 'mt-2 text-sm text-red-700';
    setPaymentStatus(message, true);
    showError(message);
    setCheckoutFieldsDisabled(false);
  }
}

function refreshQuoteNow() {
  window.clearTimeout(quoteRefreshTimer);
  refreshQuote();
}

function scheduleQuoteRefresh() {
  quoteRequestId += 1;
  checkoutInitializationId += 1;
  checkoutError.hidden = true;
  stripeFormContainer.replaceChildren();
  stripeFormContainer.hidden = true;
  setPaymentStatus('Updating the total and secure payment form…');
  window.clearTimeout(quoteRefreshTimer);
  quoteRefreshTimer = window.setTimeout(refreshQuote, 300);
}

async function initializeStripeForm(requestId, quoteDetails) {
  const initializationId = ++checkoutInitializationId;
  const isCurrent = () => requestId === quoteRequestId &&
    initializationId === checkoutInitializationId;
  let sessionIdForAttempt = '';
  try {
    if (!stripePublishableKey || typeof window.Stripe !== 'function') {
      throw new Error('Embedded payment is not configured. Add VITE_STRIPE_PUBLISHABLE_KEY and reload.');
    }
    setPaymentStatus('Preparing secure payment form…');
    const result = await callCheckout({
      action: 'create',
      serviceId: booking.serviceId,
      promoCode: promoInput.value.trim(),
      tipCents: quoteDetails.tipCents,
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
      if (isCurrent()) {
        showResult('Your free appointment is booked and has been added to the barber dashboard.');
      }
      return;
    }
    if (typeof result.client_secret !== 'string' || typeof result.session_id !== 'string') {
      throw new Error('Secure payment was not started. Please try again.');
    }
    sessionIdForAttempt = result.session_id;
    sessionStorage.setItem('wiz-barber-checkout-session', result.session_id);
    if (!isCurrent()) {
      await releaseCanceledSession(sessionIdForAttempt);
      return;
    }

    const stripe = window.Stripe(stripePublishableKey);
    const checkout = stripe.initCheckoutFormSdk({
      clientSecret: Promise.resolve(result.client_secret),
    });
    const stripeForm = checkout.createForm({ layout: 'expanded' });
    stripeFormContainer.replaceChildren();
    stripeFormContainer.hidden = false;
    stripeForm.mount('#checkout-form');

    const loadActionsResult = await loadStripeActions(checkout);
    if (loadActionsResult.type !== 'success') {
      throw new Error('Could not load the secure payment form. Please try again.');
    }
    if (!isCurrent()) {
      await releaseCanceledSession(sessionIdForAttempt);
      return;
    }

    stripeForm.on('confirm', async (event) => {
      try {
        const confirmation = await loadActionsResult.actions.confirm({ formConfirmEvent: event });
        if (confirmation?.type === 'error') {
          throw new Error(confirmation.error?.message || 'Stripe could not confirm the payment.');
        }
      } catch (error) {
        console.error('Payment confirmation failed.', error);
        showError(error instanceof Error ? error.message : 'Payment could not be confirmed. Please try again.');
      }
    });
    setPaymentStatus('Enter your payment details and confirm payment in the Stripe form.');
    setCheckoutFieldsDisabled(false);
  } catch (error) {
    console.error('Could not initialize the Stripe checkout form.', error);
    if (!isCurrent()) {
      if (sessionIdForAttempt) {
        try {
          await releaseCanceledSession(sessionIdForAttempt);
        } catch (releaseError) {
          console.error('Could not release a stale checkout session.', releaseError);
        }
      }
      return;
    }
    stripeFormContainer.replaceChildren();
    stripeFormContainer.hidden = true;
    if (sessionIdForAttempt) {
      try {
        const result = await releaseCanceledSession(sessionIdForAttempt);
        if (result.paid) {
          sessionStorage.removeItem('wiz-barber-pending-booking');
          showResult('Payment received. Your appointment will appear in the barber dashboard once Stripe confirms the payment.');
          return;
        }
        if (!result.released) {
          throw new Error('The unpaid checkout session could not be released.');
        }
      } catch (releaseError) {
        console.error('Could not release the unpaid checkout session.', releaseError);
        setPaymentStatus('The payment form could not load, and the appointment hold could not be released. Reload before retrying.', true);
        showError('The appointment hold could not be released. Reload this page before retrying.');
        setCheckoutFieldsDisabled(true);
        return;
      }
      const message = error instanceof Error ? error.message : 'The secure payment form could not load.';
      setPaymentStatus('The embedded payment form could not load. The unpaid appointment hold was released; return to booking and try again.', true);
      showError(message);
      setCheckoutFieldsDisabled(false);
      return;
    }
    const message = error instanceof Error ? error.message : 'Could not start checkout. Please try again.';
    setPaymentStatus(message, true);
    showError(message);
    setCheckoutFieldsDisabled(false);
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
    checkoutDetails.hidden = true;
    paymentDetails.hidden = true;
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
    promoInput.addEventListener('input', scheduleQuoteRefresh);
    promoInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        refreshQuoteNow();
      }
    });
    tipInput.addEventListener('input', scheduleQuoteRefresh);
    refreshQuote();
  }
}
