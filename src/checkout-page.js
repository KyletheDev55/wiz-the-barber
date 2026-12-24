import { formatDate, formatMoney } from './supabase-client.js';
import { callCheckout, releaseCanceledSession, verifyCheckoutSession } from './checkout-api.js';

const checkoutDetails = document.getElementById('checkout-details');
const stripeFormContainer = document.getElementById('checkout-form');
const stripeStatus = document.getElementById('stripe-status');
const paymentDetails = document.getElementById('payment-details');
const paymentInstructions = document.getElementById('payment-instructions');
const cancellationContact = document.getElementById('cancellation-contact');
const checkoutResult = document.getElementById('checkout-result');
const checkoutError = document.getElementById('checkout-error');
const promoInput = document.getElementById('promo-code');
const promoFeedback = document.getElementById('promo-feedback');
const tipInput = document.getElementById('tip-amount');
const tipFeedback = document.getElementById('tip-feedback');
const applyPromoButton = document.getElementById('apply-promo');
const freeBookingButton = document.getElementById('confirm-free-booking');
const stripePublishableKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY;
const params = new URLSearchParams(window.location.search);
let booking = null;
let quoteRequestId = 0;
let checkoutInitializationId = 0;
let quoteRefreshTimer;
let supportsExplicitFreeConfirmation = false;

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
  freeBookingButton.hidden = true;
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
        showResult(released.needsReview
          ? 'Payment received, but the appointment needs review. Contact the artist before assuming it is booked.'
          : 'Payment received. Your appointment will appear in the barber dashboard once Stripe confirms the payment.');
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
    tipFeedback.textContent = tipCents ? 'The total includes the tip and its fees.' : 'Tip is optional.';
    tipFeedback.className = 'text-right text-xs text-stone-500';
    const result = await callCheckout({
      action: 'quote',
      serviceId: booking.serviceId,
      barberSlug: booking.barberSlug || 'wiz',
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
    if (Number.isSafeInteger(booking.servicePriceCents) &&
        result.priceCents !== booking.servicePriceCents) {
      throw new Error('The service price has changed or checkout is not up to date. Return to booking or contact the studio.');
    }
    document.getElementById('checkout-service').textContent = result.title;
    document.getElementById('price-before').textContent = formatMoney(result.priceCents);
    document.getElementById('price-discount').textContent =
      result.discountPercent ? `−${formatMoney(result.discountCents)} (${result.discountPercent}%)` : formatMoney(0);
    document.getElementById('price-total').textContent = formatMoney(result.totalCents);
    cancellationContact.replaceChildren();
    const contact = result.cancellationContact;
    if (contact && ['phone', 'email'].includes(contact.method) && typeof contact.value === 'string') {
      cancellationContact.append('Contact artist if you need to cancel: ');
      const link = document.createElement('a');
      link.textContent = contact.value;
      link.href = contact.method === 'phone'
        ? `tel:${contact.value.replace(/[^\d+]/g, '')}`
        : `mailto:${encodeURIComponent(contact.value)}`;
      link.className = 'underline';
      cancellationContact.append(link);
    } else {
      cancellationContact.textContent = 'The artist has not set a cancellation contact. Please contact the artist before booking.';
    }
    promoFeedback.textContent = result.promoCode
      ? `${result.promoCode} applied: ${result.discountPercent}% off.`
      : 'Leave blank to pay full price.';
    promoFeedback.className = 'mt-2 text-sm text-emerald-700';
    if (result.totalCents === 0) {
      supportsExplicitFreeConfirmation = result.supportsExplicitFreeConfirmation === true;
      setPaymentStatus('No payment is required. Confirm your appointment below.');
      paymentInstructions.hidden = true;
      freeBookingButton.hidden = false;
      setCheckoutFieldsDisabled(false);
    } else {
      paymentInstructions.hidden = false;
      await initializeStripeForm(requestId, result);
    }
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
  freeBookingButton.hidden = true;
  setPaymentStatus('Updating the total and secure payment form…');
  window.clearTimeout(quoteRefreshTimer);
  quoteRefreshTimer = window.setTimeout(refreshQuote, 300);
}

freeBookingButton.addEventListener('click', async () => {
  freeBookingButton.disabled = true;
  setCheckoutFieldsDisabled(true);
  try {
    const result = await callCheckout({
      action: supportsExplicitFreeConfirmation ? 'create-free' : 'create',
      serviceId: booking.serviceId,
      barberSlug: booking.barberSlug || 'wiz',
      promoCode: promoInput.value.trim(),
      tipCents: getTipCents(),
      booking: {
        name: booking.name,
        phone: booking.phone,
        email: booking.email,
        date: booking.date,
        time: booking.time,
      },
    });
    if (!result.freeBooking) throw new Error('The free appointment could not be confirmed.');
    sessionStorage.removeItem('wiz-barber-pending-booking');
    sessionStorage.removeItem('wiz-barber-checkout-session');
    showResult('Your free appointment is booked and has been added to the barber dashboard.');
  } catch (error) {
    console.error('Could not confirm the free appointment.', error);
    showError(error instanceof Error ? error.message : 'Could not confirm the free appointment.');
    setCheckoutFieldsDisabled(false);
  } finally {
    freeBookingButton.disabled = false;
  }
});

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
      barberSlug: booking.barberSlug || 'wiz',
      promoCode: promoInput.value.trim(),
      tipCents: quoteDetails.tipCents,
      quotedTotalCents: quoteDetails.totalCents,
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
          showResult(result.needsReview
            ? 'Payment received, but the appointment needs review. Contact the artist before assuming it is booked.'
            : 'Payment received. Your appointment will appear in the barber dashboard once Stripe confirms the payment.');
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
  checkoutDetails.hidden = true;
  paymentDetails.hidden = true;
  const sessionId = params.get('session_id');
  if (!sessionId) {
    showError('The payment confirmation is missing. Contact the artist before booking again.');
  } else {
    verifyCheckoutSession(sessionId).then((result) => {
      if (!result.paid) {
        showResult('Payment has not been confirmed yet. Contact the artist before booking again.');
        return;
      }
      sessionStorage.removeItem('wiz-barber-pending-booking');
      sessionStorage.removeItem('wiz-barber-checkout-session');
      showResult(result.needsReview
        ? 'Payment received, but the appointment needs review. Contact the artist before assuming it is booked.'
        : 'Payment received. Your appointment is confirmed.');
    }).catch((error) => {
      console.error('Could not verify the checkout session.', error);
      showError('Could not verify payment. Contact the artist before booking again.');
    });
  }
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
    const barberSlug = booking.barberSlug || 'wiz';
    document.getElementById('back-to-booking').href = `booking.html?barber=${encodeURIComponent(barberSlug)}`;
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
