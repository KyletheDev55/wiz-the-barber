export {};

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
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const signature = request.headers.get("Stripe-Signature");
  if (!webhookSecret || !supabaseUrl || !serviceRoleKey) {
    console.error("Stripe webhook is missing server configuration.");
    return response("Webhook is not configured.", 503);
  }
  if (!signature) return response("Missing Stripe signature.", 400);

  const payload = await request.text();
  let validSignature = false;
  try {
    validSignature = await verifyStripeSignature(payload, signature, webhookSecret);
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
  const data = typeof event.data === "object" && event.data !== null
    ? event.data as Record<string, unknown>
    : {};
  const session = typeof data.object === "object" && data.object !== null
    ? data.object as Record<string, unknown>
    : {};
  const metadata = typeof session.metadata === "object" && session.metadata !== null
    ? session.metadata as Record<string, unknown>
    : {};
  const bookingId = typeof metadata.booking_id === "string" ? metadata.booking_id : "";
  if (!bookingId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(bookingId)) {
    return response("No valid booking reference.", 200);
  }

  const sessionId = typeof session.id === "string" ? session.id : "";
  const paymentIntentId = typeof session.payment_intent === "string" ? session.payment_intent : null;
  let update: Record<string, unknown> | null = null;
  let removePendingBooking = false;
  if ((eventType === "checkout.session.completed" ||
      eventType === "checkout.session.async_payment_succeeded") &&
      session.payment_status === "paid") {
    update = {
      BookingStatus: "confirmed",
      PaymentStatus: "paid",
      StripeSessionId: sessionId || null,
      StripePaymentIntentId: paymentIntentId,
    };
  } else if (eventType === "checkout.session.expired" ||
      eventType === "checkout.session.async_payment_failed") {
    removePendingBooking = true;
  }

  if (!update && !removePendingBooking) return response("Event received.");
  const baseUrl = `${supabaseUrl.replace(/\/+$/, "")}/rest/v1/Appointments`;
  const result = await fetch(
    `${baseUrl}?BookingId=eq.${encodeURIComponent(bookingId)}&BookingStatus=eq.checkout_pending`,
    {
      method: removePendingBooking ? "DELETE" : "PATCH",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: removePendingBooking ? undefined : JSON.stringify(update),
    },
  );
  if (!result.ok) {
    console.error("Could not update appointment from verified Stripe event.", result.status, await result.text());
    return response("Could not update booking.", 500);
  }
  return response("Event received.");
});
