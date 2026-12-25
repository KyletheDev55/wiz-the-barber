import { checkoutAmounts } from "../_shared/pricing.mjs";
import { stripeAccountReady, stripeAppOrigin, stripeLivemode, stripeRequest } from "../_shared/stripe.ts";
import { checkoutEventPayload } from "../_shared/reconciliation.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type JsonRecord = Record<string, unknown>;

class BookingConflictError extends Error {}

const allowedTimes = new Set([
  "10:30 AM",
  "12:00 PM",
  "1:30 PM",
  "3:00 PM",
  "4:30 PM",
  "6:00 PM",
  "7:30 PM",
  "9:00 PM",
]);
const stripeMaximumCents = 99_999_999;

function respond(body: JsonRecord, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function stringValue(value: unknown, maximum: number) {
  return typeof value === "string" ? value.trim().slice(0, maximum) : "";
}

function parseTime(value: string) {
  const match = /^(\d{1,2}):([0-5]\d)\s(AM|PM)$/i.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  if (hour < 1 || hour > 12) return null;
  return (hour % 12) * 60 + Number(match[2]) +
    (match[3].toUpperCase() === "PM" ? 12 * 60 : 0);
}

function toPostgresTime(value: string) {
  const minutes = parseTime(value);
  if (minutes === null) return null;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}:00`;
}

function losAngelesNow() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    minutes: Number(values.hour) * 60 + Number(values.minute),
  };
}

function validEmail(value: string) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function jsonOrError(response: Response, description: string) {
  const text = await response.text();
  let result: unknown = null;
  if (text) {
    try {
      result = JSON.parse(text);
    } catch (error) {
      console.error(`Invalid JSON from ${description}.`, error);
      throw new Error(`${description} returned an invalid response.`);
    }
  }
  if (!response.ok) {
    const errorRecord = typeof result === "object" && result !== null ? result as JsonRecord : {};
    if (errorRecord.code === "23P01") {
      throw new BookingConflictError("That appointment time is no longer available.");
    }
    const message = typeof errorRecord.message === "string" ? errorRecord.message : `${description} failed.`;
    console.error(`${description} failed.`, response.status, message);
    throw new Error(`${description} is temporarily unavailable.`);
  }
  return result;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return respond({ error: "Method not allowed." }, 405);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return respond({ error: "Request body must be valid JSON." }, 400);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return respond({ error: "Invalid checkout request." }, 400);
  }

  const input = body as JsonRecord;
  const action = typeof input.action === "string" ? input.action : "create";
  if (!["quote", "create", "create-free", "expire", "status"].includes(action)) {
    return respond({ error: "Unknown checkout action." }, 400);
  }
  const booking = typeof input.booking === "object" && input.booking !== null &&
    !Array.isArray(input.booking) ? input.booking as JsonRecord : {};
  const serviceId = typeof input.serviceId === "string" ? input.serviceId : "";
  const barberSlug = input.barberSlug === undefined ? "wiz" : stringValue(input.barberSlug, 100);
  const promoCode = stringValue(input.promoCode, 32).toUpperCase();
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Checkout function is missing Supabase server configuration.");
    return respond({ error: "Booking service is not configured." }, 503);
  }
  const serverKey = serviceRoleKey;
  const restBase = `${supabaseUrl.replace(/\/+$/, "")}/rest/v1`;
  async function rest(path: string, method = "GET", data?: unknown) {
    const response = await fetch(`${restBase}/${path}`, {
      method,
      headers: {
        apikey: serverKey,
        Authorization: `Bearer ${serverKey}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    return await jsonOrError(response, "Booking data service");
  }

  try {
    if (action === "expire" || action === "status") {
      const sessionId = stringValue(input.sessionId, 255);
      const stripeSecret = Deno.env.get("STRIPE_SECRET_KEY");
      if (!stripeSecret || !/^cs_(test|live)_[A-Za-z0-9]+$/.test(sessionId)) {
        return respond({ error: "A valid Stripe Checkout session is required." }, 400);
      }
      const livemode = stripeLivemode(stripeSecret);
      if (!sessionId.startsWith(livemode ? "cs_live_" : "cs_test_")) {
        return respond({ error: "This checkout session belongs to a different Stripe mode." }, 400);
      }
      const sessionResponse = await fetch(
        `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
        { headers: { Authorization: `Bearer ${stripeSecret}` } },
      );
      const sessionResult = await jsonOrError(sessionResponse, "Stripe Checkout");
      if (typeof sessionResult !== "object" || sessionResult === null || Array.isArray(sessionResult)) {
        return respond({ error: "Stripe returned invalid checkout session data." }, 502);
      }
      const session = sessionResult as JsonRecord;
      const sessionMetadata = typeof session.metadata === "object" && session.metadata !== null
        ? session.metadata as JsonRecord
        : {};
      const bookingId = typeof sessionMetadata.booking_id === "string" ? sessionMetadata.booking_id : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(bookingId)) {
        return respond({ error: "This checkout session is not associated with a booking." }, 400);
      }

      const appointmentPath = `Appointments?BookingId=eq.${encodeURIComponent(bookingId)}&BookingStatus=eq.checkout_pending`;
      if (session.status === "complete" && session.payment_status === "paid") {
        const eventPayload = await checkoutEventPayload(stripeSecret, sessionId, livemode, session);
        await rest("rpc/apply_checkout_event", "POST", eventPayload);
        const rows = await rest(`Appointments?BookingId=eq.${encodeURIComponent(bookingId)}&select=PaymentStatus,BookingStatus`);
        const appointment = Array.isArray(rows) ? rows[0] : undefined;
        if (typeof appointment?.PaymentStatus !== "string" || typeof appointment?.BookingStatus !== "string") {
          throw new Error("The confirmed booking could not be loaded.");
        }
        return respond({ paid: true, needsReview: appointment.PaymentStatus !== "paid" ||
          !["confirmed", "completed"].includes(appointment.BookingStatus) });
      }
      if (action === "status") return respond({ paid: false, status: session.status });
      if (session.status === "open") {
        const expireResponse = await fetch(
          `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}/expire`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${stripeSecret}` },
          },
        );
        await jsonOrError(expireResponse, "Stripe Checkout expiration");
      } else if (session.status !== "expired") {
        return respond({ error: "This checkout session cannot be canceled." }, 409);
      }
      await rest(appointmentPath, "PATCH", { BookingStatus: "failed", PaymentStatus: "failed" });
      return respond({ expired: true });
    }

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(serviceId)) {
      return respond({ error: "Select a valid service." }, 400);
    }

    const serviceRows = await rest(`services?id=eq.${encodeURIComponent(serviceId)}&is_visible=eq.true&is_published=eq.true&select=*`);
    const service = Array.isArray(serviceRows) ? serviceRows[0] as JsonRecord | undefined : undefined;
    if (!service) return respond({ error: "That service is no longer available. Please choose another." }, 400);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(barberSlug) ||
        typeof service.barber_id !== "string") {
      return respond({ error: "The barber or service could not be found." }, 400);
    }
    const barberRows = await rest(
      `barbers?id=eq.${encodeURIComponent(service.barber_id)}&slug=eq.${encodeURIComponent(barberSlug)}&select=id,slug,display_name,contact_phone,contact_email,contact_preference`,
    );
    const barber = Array.isArray(barberRows) ? barberRows[0] as JsonRecord | undefined : undefined;
    if (!barber) return respond({ error: "The barber or service could not be found." }, 400);
    const barberFilter = `barber_id=eq.${encodeURIComponent(service.barber_id)}`;

    let percentOff = 0;
    let normalizedCode = "";
    if (promoCode) {
      if (promoCode === "TEST55%") {
        const settingsRows = await rest(`booking_settings?${barberFilter}&select=test55_enabled`);
        const enabled = Array.isArray(settingsRows) && settingsRows[0]?.test55_enabled === true;
        if (!enabled) return respond({ error: "The test booking code is currently disabled." }, 400);
        normalizedCode = "test55%";
        percentOff = 100;
      } else {
        const promoRows = await rest(`promo_codes?${barberFilter}&select=code,percent_off,is_active&code=eq.${encodeURIComponent(promoCode)}&is_active=eq.true`);
        const promo = Array.isArray(promoRows) ? promoRows[0] as JsonRecord | undefined : undefined;
        if (!promo || typeof promo.percent_off !== "number") {
          return respond({ error: "That promo code is invalid or inactive." }, 400);
        }
        normalizedCode = String(promo.code);
        percentOff = promo.percent_off;
      }
    }

    const basePrice = Number(service.price_cents);
    const durationMinutes = Number(service.duration_minutes);
    if (!Number.isInteger(basePrice) || basePrice < 0 ||
        !Number.isInteger(durationMinutes) || durationMinutes < 5) {
      console.error("The selected service has invalid price or duration data.", service.id);
      return respond({ error: "This service cannot be booked right now." }, 503);
    }
    const tipCents = input.tipCents === undefined ? 0 : input.tipCents;
    if (typeof tipCents !== "number" || !Number.isSafeInteger(tipCents) ||
        tipCents < 0 || tipCents > stripeMaximumCents) {
      return respond({ error: "Enter a valid tip amount." }, 400);
    }
    const { priceCents, discountCents, discountedBaseCents, platformFeeCents, processingFeeCents, finalPriceCents, totalCents } =
      checkoutAmounts(basePrice, percentOff, tipCents);
    if (!Number.isSafeInteger(totalCents) || totalCents > stripeMaximumCents) {
      return respond({ error: "The checkout total exceeds Stripe's maximum amount." }, 400);
    }
    if (totalCents > 0 && totalCents < 50) {
      return respond({ error: "The total is below Stripe's minimum charge of $0.50." }, 400);
    }

    if (action === "quote") {
      const contactMethod = barber.contact_preference;
      const contactValue = contactMethod === "phone" ? barber.contact_phone
        : contactMethod === "email" ? barber.contact_email : null;
      return respond({
        title: service.title,
        priceCents,
        discountPercent: percentOff,
        discountCents,
        tipCents,
        processingFeeCents,
        totalCents,
        promoCode: normalizedCode,
        barberName: barber.display_name,
        supportsExplicitFreeConfirmation: true,
        cancellationContact: typeof contactValue === "string" && contactValue
          ? { method: contactMethod, value: contactValue }
          : null,
      });
    }
    if (action === "create-free" && totalCents !== 0) {
      return respond({ error: "This booking is no longer free. Refresh the quote before continuing." }, 409);
    }
    if (action === "create" && totalCents === 0) {
      return respond({ error: "Confirm the free appointment using the booking button." }, 409);
    }
    if (action === "create" && input.quotedTotalCents !== undefined &&
        input.quotedTotalCents !== totalCents) {
      return respond({ error: "The price has changed. Refresh the quote before continuing." }, 409);
    }

    const name = stringValue(booking.name, 120);
    const phone = stringValue(booking.phone, 40);
    const email = stringValue(booking.email, 254);
    const date = typeof booking.date === "string" ? booking.date : "";
    const time = typeof booking.time === "string" ? booking.time : "";
    const postgresTime = toPostgresTime(time);
    if (!name || !phone || (email && !validEmail(email))) {
      return respond({ error: "Enter a valid name, phone number, and email address." }, 400);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !allowedTimes.has(time) || !postgresTime) {
      return respond({ error: "Select a valid appointment date and time." }, 400);
    }
    const now = losAngelesNow();
    const startMinutes = parseTime(time);
    const [year, month, day] = now.date.split("-").map(Number);
    const lastBookableDay = new Date(Date.UTC(year, month - 1, day + 13, 12));
    const latestDate = `${lastBookableDay.getUTCFullYear()}-${String(lastBookableDay.getUTCMonth() + 1).padStart(2, "0")}-${String(lastBookableDay.getUTCDate()).padStart(2, "0")}`;
    const parsedDate = new Date(`${date}T00:00:00Z`);
    const isRealDate = !Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === date;
    if (!isRealDate || date < now.date || date > latestDate ||
        (date === now.date && startMinutes !== null && startMinutes <= now.minutes)) {
      return respond({ error: "Choose an appointment time in the future." }, 400);
    }

    const dayOffRows = await rest(
      `barber_days_off?${barberFilter}&select=day&day=eq.${encodeURIComponent(date)}`,
    );
    if (Array.isArray(dayOffRows) && dayOffRows.length > 0) {
      return respond({ error: "The barber is unavailable on that date. Choose another day." }, 409);
    }

    let stripeSecret = "";
    let appBaseUrl = "";
    let livemode: boolean | null = null;
    let connectedAccountId: string | null = null;
    if (totalCents > 0) {
      stripeSecret = Deno.env.get("STRIPE_SECRET_KEY") || "";
      appBaseUrl = Deno.env.get("APP_BASE_URL") || "";
      if (!stripeSecret || !appBaseUrl) {
        console.error("Checkout function is missing Stripe or APP_BASE_URL configuration.");
        return respond({ error: "Secure payment is not configured yet." }, 503);
      }
      livemode = stripeLivemode(stripeSecret);
      const origin = stripeAppOrigin(appBaseUrl, livemode);
      if (!origin) {
        console.error("Checkout function has an invalid application origin.");
        return respond({ error: "Secure payment is not configured with a valid application origin." }, 503);
      }
      appBaseUrl = origin;
      const accounts = await rest(
        `barber_stripe_accounts?${barberFilter}&livemode=eq.${livemode}&select=stripe_account_id`,
      );
      const account = Array.isArray(accounts) ? accounts[0] as JsonRecord | undefined : undefined;
      if (account && typeof account.stripe_account_id === "string" &&
          /^acct_[A-Za-z0-9]+$/.test(account.stripe_account_id)) {
        const stripeAccount = await stripeRequest(stripeSecret, `accounts/${encodeURIComponent(account.stripe_account_id)}`);
        if (!stripeAccountReady(stripeAccount)) {
          return respond({ error: "This artist has not completed Stripe onboarding. Please contact the artist." }, 409);
        }
        connectedAccountId = account.stripe_account_id;
      } else if (account || livemode || service.barber_id !== "00000000-0000-4000-8000-000000000001" ||
          Deno.env.get("ALLOW_LEGACY_SANDBOX_CHECKOUT") !== "true") {
        return respond({ error: "This artist has not connected Stripe yet. Please contact the artist." }, 409);
      }
    }

    const appointmentRecord: JsonRecord = {
      Name: name,
      BarberId: service.barber_id,
      Phone: phone,
      Email: email || null,
      Service: String(service.title),
      Date: date,
      Time: postgresTime,
      ServiceId: service.id,
      ServiceDurationMinutes: durationMinutes,
      PriceCents: discountedBaseCents,
      OriginalPriceCents: basePrice,
      TipCents: tipCents,
      ProcessingFeeCents: processingFeeCents,
      CheckoutTotalCents: totalCents,
      StripeLivemode: livemode,
      StripeConnectedAccountId: connectedAccountId,
      BarberTransferCents: connectedAccountId ? discountedBaseCents + tipCents : null,
      PlatformFeeCents: platformFeeCents,
      DiscountCode: normalizedCode || null,
      DiscountPercent: percentOff || null,
      PaymentStatus: totalCents === 0 ? "free" : "pending",
      BookingStatus: totalCents === 0 ? "confirmed" : "checkout_pending",
      BookingCreatedAt: new Date().toISOString(),
    };

    const inserted = await rest("rpc/reserve_appointment", "POST", {
      appointment_payload: appointmentRecord,
    });
    const bookingId = typeof inserted === "string" ? inserted : "";
    if (!bookingId) {
      console.error("Appointment insert did not return BookingId.");
      return respond({ error: "Unable to save this appointment." }, 502);
    }

    if (totalCents === 0) {
      return respond({ success: true, freeBooking: true, bookingId }, 201);
    }

    const baseUrl = appBaseUrl.replace(/\/+$/, "");
    const params = new URLSearchParams({
      mode: "payment",
      ui_mode: "form",
      "allowed_payment_method_types[0]": "card",
      billing_address_collection: "auto",
      "phone_number_collection[enabled]": "false",
      "automatic_tax[enabled]": "false",
      "adaptive_pricing[enabled]": "false",
      return_url: `${baseUrl}/customer/checkout.html?payment=success&barber=${encodeURIComponent(barberSlug)}&session_id={CHECKOUT_SESSION_ID}`,
      client_reference_id: bookingId,
      expires_at: String(Math.floor(Date.now() / 1000) + 35 * 60),
      "metadata[booking_id]": bookingId,
      "metadata[promo_code]": normalizedCode,
      "metadata[tip_cents]": String(tipCents),
      "metadata[processing_fee_cents]": String(processingFeeCents),
      "metadata[checkout_total_cents]": String(totalCents),
      "metadata[barber_id]": String(service.barber_id),
      "payment_intent_data[metadata][booking_id]": bookingId,
      "payment_intent_data[metadata][barber_id]": String(service.barber_id),
    });
    if (connectedAccountId) {
      params.set("payment_intent_data[transfer_data][destination]", connectedAccountId);
      params.set("payment_intent_data[transfer_data][amount]", String(discountedBaseCents + tipCents));
    }
    const integrationIdentifier = Deno.env.get("STRIPE_CHECKOUT_INTEGRATION_IDENTIFIER");
    if (integrationIdentifier) {
      params.set("integration_identifier", integrationIdentifier);
    }
    const lineItems = [
      { name: String(service.title), amountCents: finalPriceCents },
      { name: "Tip", amountCents: tipCents },
    ].filter((lineItem) => lineItem.amountCents > 0);
    lineItems.forEach((lineItem, index) => {
      params.set(`line_items[${index}][quantity]`, "1");
      params.set(`line_items[${index}][price_data][currency]`, "usd");
      params.set(`line_items[${index}][price_data][unit_amount]`, String(lineItem.amountCents));
      params.set(`line_items[${index}][price_data][product_data][name]`, lineItem.name);
    });
    if (email) params.set("customer_email", email);

    let stripeResponse: Response;
    try {
      stripeResponse = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${stripeSecret}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "Stripe-Version": "2026-12-16.endive",
          "Idempotency-Key": `checkout-${bookingId}`,
        },
        body: params,
      });
    } catch (error) {
      console.error("Could not reach Stripe Checkout.", error);
      await rest(`Appointments?BookingId=eq.${encodeURIComponent(bookingId)}`, "DELETE");
      return respond({ error: "Could not reach secure payment. Please try again." }, 502);
    }

    const stripeSession = await stripeResponse.json().catch((error: unknown) => {
      console.error("Could not read Stripe Checkout response.", error);
      return null;
    });
    if (!stripeResponse.ok || !stripeSession || typeof stripeSession.id !== "string" ||
        typeof stripeSession.client_secret !== "string") {
      console.error("Stripe Checkout session creation failed.", stripeResponse.status);
      await rest(`Appointments?BookingId=eq.${encodeURIComponent(bookingId)}`, "DELETE");
      return respond({ error: "Could not start secure payment. Please try again." }, 502);
    }

    try {
      await rest(`Appointments?BookingId=eq.${encodeURIComponent(bookingId)}`, "PATCH", {
        StripeSessionId: stripeSession.id,
      });
    } catch (error) {
      console.error("Could not link Stripe Checkout to the appointment.", error);
      try {
        const expireResponse = await fetch(
          `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(stripeSession.id)}/expire`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${stripeSecret}` },
          },
        );
        if (!expireResponse.ok) {
          console.error("Could not expire the unlinked Stripe Checkout session.", expireResponse.status, await expireResponse.text());
        }
      } catch (expireError) {
        console.error("Could not reach Stripe to expire the unlinked session.", expireError);
      }
      try {
        await rest(`Appointments?BookingId=eq.${encodeURIComponent(bookingId)}`, "DELETE");
      } catch (cleanupError) {
        console.error("Could not remove the unlinked appointment reservation.", cleanupError);
      }
      return respond({ error: "Could not finish secure checkout setup. Please try again." }, 502);
    }
    return respond({
      success: true,
      client_secret: stripeSession.client_secret,
      session_id: stripeSession.id,
    }, 201);
  } catch (error) {
    if (error instanceof BookingConflictError) {
      return respond({ error: error.message }, 409);
    }
    const message = error instanceof Error ? error.message : "Booking request failed.";
    return respond({ error: message }, 502);
  }
});
