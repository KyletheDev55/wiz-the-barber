import { stripeLivemode, stripeRequest } from "../_shared/stripe.ts";
import { checkoutEventPayload } from "../_shared/reconciliation.ts";

function response(body: string, status = 200) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain" },
  });
}

function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

function bytesToHex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function verifyStripeSignature(payload: string, header: string, secret: string) {
  const timestampMatch = /(?:^|,)t=(\d+)/.exec(header);
  const signatures = Array.from(header.matchAll(/(?:^|,)v1=([a-f0-9]+)/g), (match) => match[1]);
  if (!timestampMatch || signatures.length === 0) return false;
  const timestamp = Number(timestampMatch[1]);
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${payload}`),
  );
  const expected = bytesToHex(new Uint8Array(digest));
  return signatures.some((signature) => constantTimeEqual(signature, expected));
}

Deno.serve(async (request) => {
  if (request.method !== "POST") return response("Method not allowed.", 405);

  const webhookSecret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
  const connectWebhookSecret = Deno.env.get("STRIPE_CONNECT_WEBHOOK_SECRET");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const stripeSecret = Deno.env.get("STRIPE_SECRET_KEY");
  const signature = request.headers.get("Stripe-Signature");
  if (!webhookSecret || !supabaseUrl || !serviceRoleKey || !stripeSecret) {
    console.error("Stripe webhook is missing server configuration.");
    return response("Webhook is not configured.", 503);
  }
  const serverKey = serviceRoleKey;
  if (!signature) return response("Missing Stripe signature.", 400);

  const payload = await request.text();
  let validSignature = false;
  try {
    validSignature = await verifyStripeSignature(payload, signature, webhookSecret) ||
      Boolean(connectWebhookSecret && await verifyStripeSignature(payload, signature, connectWebhookSecret));
  } catch (error) {
    console.error("Could not verify Stripe webhook signature.", error);
    return response("Signature verification failed.", 400);
  }
  if (!validSignature) return response("Invalid Stripe signature.", 400);

  let event: Record<string, unknown>;
  try {
    event = JSON.parse(payload);
  } catch {
    return response("Invalid webhook JSON.", 400);
  }
  const eventType = typeof event.type === "string" ? event.type : "";
  const eventId = typeof event.id === "string" ? event.id : "";
  const livemode = event.livemode;
  if (!/^evt_[A-Za-z0-9]+$/.test(eventId) || typeof livemode !== "boolean" ||
      livemode !== stripeLivemode(stripeSecret)) {
    return response("Invalid event or Stripe mode.", 400);
  }
  const data = typeof event.data === "object" && event.data !== null ? event.data as Record<string, unknown> : {};
  const object = typeof data.object === "object" && data.object !== null
    ? data.object as Record<string, unknown> : {};
  const restBase = `${supabaseUrl.replace(/\/+$/, "")}/rest/v1`;
  async function rest(path: string, method = "GET", body?: unknown, prefer = "return=representation") {
    const result = await fetch(`${restBase}/${path}`, {
      method,
      headers: {
        apikey: serverKey,
        Authorization: `Bearer ${serverKey}`,
        "Content-Type": "application/json",
        Prefer: prefer,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!result.ok) {
      console.error("Could not reconcile verified Stripe event.", result.status, await result.text());
      throw new Error("Booking reconciliation failed.");
    }
    const text = await result.text();
    return text ? JSON.parse(text) : null;
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  try {
    const seen = await rest(`stripe_webhook_events?event_id=eq.${encodeURIComponent(eventId)}&select=event_id`);
    if (Array.isArray(seen) && seen.length) return response("Event already received.");

    if (["checkout.session.completed", "checkout.session.async_payment_succeeded",
      "checkout.session.async_payment_failed", "checkout.session.expired", "charge.updated"].includes(eventType)) {
      let sessionId = typeof object.id === "string" ? object.id : "";
      if (eventType === "charge.updated") {
        if (!/^ch_[A-Za-z0-9]+$/.test(sessionId)) return response("Invalid charge reference.", 400);
        const charge = await stripeRequest(stripeSecret, `charges/${encodeURIComponent(sessionId)}`);
        const intentId = typeof charge.payment_intent === "string" ? charge.payment_intent : "";
        if (!/^pi_[A-Za-z0-9]+$/.test(intentId)) {
          sessionId = "";
        } else {
          const appointments = await rest(
            `Appointments?StripePaymentIntentId=eq.${encodeURIComponent(intentId)}&select=StripeSessionId`,
          );
          if (!Array.isArray(appointments) || appointments.length > 1) {
            throw new Error("The charge could not be matched to a booking.");
          }
          sessionId = typeof appointments[0]?.StripeSessionId === "string" ? appointments[0].StripeSessionId : "";
        }
      }
      if (!sessionId && eventType === "charge.updated") {
        await rest("stripe_webhook_events?on_conflict=event_id", "POST", {
          event_id: eventId, event_type: eventType, livemode,
        }, "resolution=ignore-duplicates,return=minimal");
        return response("Charge has no linked booking.");
      }
      if (!new RegExp(`^cs_${livemode ? "live" : "test"}_[A-Za-z0-9]+$`).test(sessionId)) {
        return response("Invalid checkout reference.", 400);
      }
      const session = await stripeRequest(stripeSecret, `checkout/sessions/${encodeURIComponent(sessionId)}`);
      await rest("rpc/apply_checkout_event", "POST",
        await checkoutEventPayload(stripeSecret, sessionId, livemode, session, eventType));
    } else if (["refund.created", "refund.updated", "refund.failed"].includes(eventType)) {
      const refundId = typeof object.id === "string" ? object.id : "";
      if (!/^re_[A-Za-z0-9]+$/.test(refundId)) return response("Invalid refund reference.", 400);
      const refund = await stripeRequest(stripeSecret, `refunds/${encodeURIComponent(refundId)}`);
      const metadata = typeof refund.metadata === "object" && refund.metadata !== null
        ? refund.metadata as Record<string, unknown> : {};
      const bookingId = typeof metadata.booking_id === "string" ? metadata.booking_id : "";
      if (uuid.test(bookingId)) {
        if (refund.id !== refundId || typeof refund.payment_intent !== "string" ||
            typeof refund.amount !== "number" || typeof refund.status !== "string") {
          throw new Error("Stripe returned invalid refund details.");
        }
        const applied = await rest("rpc/apply_refund_event", "POST", {
          p_booking_id: bookingId, p_refund_id: refundId, p_payment_intent_id: refund.payment_intent,
          p_amount_cents: refund.amount, p_livemode: livemode, p_status: refund.status,
        });
        if (applied !== true) return response("Refund is still being processed.", 503);
      }
    } else if (eventType === "account.updated") {
      const accountId = typeof object.id === "string" ? object.id : "";
      if (!/^acct_[A-Za-z0-9]+$/.test(accountId)) return response("Invalid account reference.", 400);
      const account = await stripeRequest(stripeSecret, `accounts/${encodeURIComponent(accountId)}`);
      const capabilities = typeof account.capabilities === "object" && account.capabilities !== null
        ? account.capabilities as Record<string, unknown> : {};
      await rest(
        `barber_stripe_accounts?livemode=eq.${livemode}&stripe_account_id=eq.${encodeURIComponent(accountId)}`,
        "PATCH",
        {
          transfers_enabled: capabilities.transfers === "active" || capabilities.legacy_payments === "active",
          payouts_enabled: account.payouts_enabled === true,
          details_submitted: account.details_submitted === true,
          updated_at: new Date().toISOString(),
        },
      );
    }
    await rest("stripe_webhook_events?on_conflict=event_id", "POST", {
      event_id: eventId, event_type: eventType, livemode,
    }, "resolution=ignore-duplicates,return=minimal");
    return response("Event received.");
  } catch (error) {
    console.error("Stripe event reconciliation failed.", error);
    return response("Could not reconcile Stripe event.", 500);
  }
});
