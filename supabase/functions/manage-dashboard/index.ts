import { exchangeStripeAuthorizationCode, stripeAccountReady, stripeAppOrigin, stripeLivemode, stripeRequest } from "../_shared/stripe.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type JsonRecord = Record<string, unknown>;

const legacyBarberId = "00000000-0000-4000-8000-000000000001";

function respond(body: JsonRecord, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function stringValue(value: unknown, maximum: number) {
  return typeof value === "string" ? value.trim().slice(0, maximum) : "";
}

function validId(value: unknown) {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function servicePayload(payload: JsonRecord) {
  const title = stringValue(payload.title, 100);
  const description = stringValue(payload.description, 1000);
  const durationMinutes = Number(payload.durationMinutes);
  const priceCents = Number(payload.priceCents);

  if (!title || !Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 720 ||
      !Number.isInteger(priceCents) || priceCents < 0 ||
      typeof payload.isVisible !== "boolean" || typeof payload.isPublished !== "boolean") {
    throw new Error("Enter a title, duration from 5 to 720 minutes, valid price, and visibility.");
  }

  return {
    title,
    description,
    duration_minutes: durationMinutes,
    price_cents: priceCents,
    is_visible: payload.isVisible,
    is_published: payload.isPublished,
    updated_at: new Date().toISOString(),
  };
}

async function getResponseData(response: Response) {
  const text = await response.text();
  let result: unknown = null;
  if (text) {
    try {
      result = JSON.parse(text);
    } catch (error) {
      console.error("Could not parse a Supabase response.", error);
      throw new Error("The data service returned an invalid response.");
    }
  }

  if (!response.ok) {
    const message = typeof result === "object" && result !== null &&
      typeof (result as JsonRecord).message === "string"
      ? String((result as JsonRecord).message)
      : "Supabase request failed.";
    console.error("Supabase dashboard request failed.", response.status, message);
    throw new Error("Unable to save or load dashboard data.");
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
    return respond({ error: "Invalid request." }, 400);
  }
  const input = body as JsonRecord;
  const payload = typeof input.payload === "object" && input.payload !== null &&
    !Array.isArray(input.payload) ? input.payload as JsonRecord : {};
  const action = typeof input.action === "string" ? input.action : "";

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const ownerId = Deno.env.get("BARBER_USER_ID");
  const authorization = request.headers.get("Authorization");
  if (!supabaseUrl || !serviceRoleKey || !ownerId) {
    console.error("Dashboard function is missing Supabase or BARBER_USER_ID configuration.");
    return respond({ error: "Dashboard service is not configured." }, 503);
  }
  const serverKey = serviceRoleKey;
  if (!authorization || !/^Bearer\s+\S+$/i.test(authorization)) {
    return respond({ error: "Sign in to manage the dashboard." }, 401);
  }

  const userResponse = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/auth/v1/user`, {
    headers: { apikey: serverKey, Authorization: authorization },
  });
  if (!userResponse.ok) {
    return respond({ error: "Your session is invalid. Sign in again." }, 401);
  }
  const user = await userResponse.json();
  if (!user || !validId(user.id)) {
    return respond({ error: "Your session is invalid. Sign in again." }, 401);
  }
  if (!user.email_confirmed_at) {
    return respond({ error: "Confirm your email before managing a barber account." }, 403);
  }

  const restBase = `${supabaseUrl.replace(/\/+$/, "")}/rest/v1`;
  async function rest(path: string, method = "GET", data?: unknown, prefer = "return=representation") {
    const response = await fetch(`${restBase}/${path}`, {
      method,
      headers: {
        apikey: serverKey,
        Authorization: `Bearer ${serverKey}`,
        "Content-Type": "application/json",
        Prefer: prefer,
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    return await getResponseData(response);
  }

  try {
    const userId = encodeURIComponent(user.id);
    let profileRows = await rest(`barbers?user_id=eq.${userId}&select=*`);
    let profile = Array.isArray(profileRows) ? profileRows[0] as JsonRecord | undefined : undefined;
    let profileCreated = false;
    if (!profile && user.id === ownerId) {
      await rest(`barbers?id=eq.${legacyBarberId}&user_id=is.null`, "PATCH", { user_id: user.id });
      profileRows = await rest(`barbers?user_id=eq.${userId}&select=*`);
      profile = Array.isArray(profileRows) ? profileRows[0] as JsonRecord | undefined : undefined;
      if (!profile || profile.id !== legacyBarberId) {
        return respond({ error: "The existing barber profile could not be claimed. Contact support." }, 409);
      }
    } else if (!profile) {
      await rest(
        "barbers?on_conflict=user_id",
        "POST",
        { user_id: user.id, slug: `barber-${crypto.randomUUID()}`, display_name: "Barber" },
        "resolution=ignore-duplicates,return=representation",
      );
      profileRows = await rest(`barbers?user_id=eq.${userId}&select=*`);
      profile = Array.isArray(profileRows) ? profileRows[0] as JsonRecord | undefined : undefined;
      profileCreated = true;
    }
    if (!profile || !validId(profile.id)) {
      console.error("Could not resolve authenticated barber profile.", user.id);
      return respond({ error: "Your barber profile could not be loaded." }, 503);
    }
    const barberId = String(profile.id);
    const barberFilter = `barber_id=eq.${encodeURIComponent(barberId)}`;
    const appointmentFilter = `BarberId=eq.${encodeURIComponent(barberId)}`;
    await rest(
      "booking_settings?on_conflict=barber_id",
      "POST",
      { barber_id: barberId, test55_enabled: false },
      "resolution=ignore-duplicates,return=representation",
    );

    function requireOwnedRow(result: unknown) {
      if (!Array.isArray(result) || result.length !== 1) {
        throw new Error("The requested record was not found in your account.");
      }
      return result;
    }

    if (["startStripeOnboarding", "refreshStripeStatus", "startExistingStripe", "finishExistingStripe"].includes(action)) {
      const stripeSecret = Deno.env.get("STRIPE_SECRET_KEY");
      const appBaseUrl = Deno.env.get("APP_BASE_URL");
      if (!stripeSecret || !appBaseUrl) {
        return respond({ error: "Stripe onboarding is not configured. Contact the platform administrator." }, 503);
      }
      const livemode = stripeLivemode(stripeSecret);
      const origin = stripeAppOrigin(appBaseUrl, livemode);
      if (!origin) {
        return respond({ error: "Stripe onboarding requires a valid application origin." }, 503);
      }
      const accountFilter = `${barberFilter}&livemode=eq.${livemode}`;
      let accountRows = await rest(`barber_stripe_accounts?${accountFilter}&select=*`);
      let accountRecord = Array.isArray(accountRows) ? accountRows[0] as JsonRecord | undefined : undefined;
      if (action === "startExistingStripe") {
        if (accountRecord) {
          return respond({ error: "A Stripe account is already being connected. Contact support to change it." }, 409);
        }
        const clientId = Deno.env.get("STRIPE_CONNECT_CLIENT_ID") || "";
        if (!/^ca_[A-Za-z0-9]+$/.test(clientId)) {
          return respond({ error: "Connecting an existing Stripe account is not configured. Contact support." }, 503);
        }
        const state = crypto.randomUUID();
        await rest("stripe_oauth_states", "POST", { state, barber_id: barberId, livemode });
        const authorize = new URL("https://connect.stripe.com/oauth/authorize");
        authorize.search = new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          scope: "read_write",
          redirect_uri: `${origin}/barber/settings.html`,
          state,
        }).toString();
        return respond({ url: authorize.toString(), livemode });
      }
      if (action === "finishExistingStripe") {
        if (accountRecord) {
          return respond({ error: "A Stripe account is already connected or being connected." }, 409);
        }
        const state = typeof payload.state === "string" ? payload.state : "";
        const code = typeof payload.code === "string" ? payload.code : "";
        if (!validId(state) || !/^ac_[A-Za-z0-9]+$/.test(code) || code.length > 1000) {
          return respond({ error: "Stripe authorization is invalid. Start again." }, 400);
        }
        const cutoff = encodeURIComponent(new Date(Date.now() - 15 * 60 * 1000).toISOString());
        const claimed = await rest(
          `stripe_oauth_states?state=eq.${encodeURIComponent(state)}&${barberFilter}&livemode=eq.${livemode}&consumed_at=is.null&created_at=gte.${cutoff}`,
          "PATCH",
          { consumed_at: new Date().toISOString() },
        );
        if (!Array.isArray(claimed) || claimed.length !== 1) {
          return respond({ error: "Stripe authorization expired or was already used. Start again." }, 409);
        }
        const token = await exchangeStripeAuthorizationCode(stripeSecret, code);
        if (token.livemode !== livemode || typeof token.stripe_user_id !== "string" ||
            !/^acct_[A-Za-z0-9]+$/.test(token.stripe_user_id)) {
          throw new Error("Stripe returned an account for the wrong mode or an invalid account.");
        }
        const stripeAccount = await stripeRequest(stripeSecret, `accounts/${encodeURIComponent(token.stripe_user_id)}`);
        if (stripeAccount.country !== "US") {
          return respond({ error: "Only US Stripe accounts are supported." }, 400);
        }
        await rest("barber_stripe_accounts?on_conflict=barber_id,livemode", "POST", {
          barber_id: barberId, livemode, stripe_account_id: token.stripe_user_id,
        }, "resolution=ignore-duplicates,return=representation");
        accountRows = await rest(`barber_stripe_accounts?${accountFilter}&select=*`);
        accountRecord = Array.isArray(accountRows) ? accountRows[0] as JsonRecord | undefined : undefined;
        if (!accountRecord || accountRecord.stripe_account_id !== token.stripe_user_id) {
          throw new Error("The Stripe connection could not be saved. Contact support.");
        }
        return respond({ connected: true, ready: stripeAccountReady(stripeAccount), livemode });
      }
      if (!accountRecord && action === "refreshStripeStatus") {
        return respond({ connected: false, ready: false, livemode });
      }
      if (!accountRecord) {
        await rest(
          "barber_stripe_accounts?on_conflict=barber_id,livemode",
          "POST",
          { barber_id: barberId, livemode },
          "resolution=ignore-duplicates,return=representation",
        );
        accountRows = await rest(`barber_stripe_accounts?${accountFilter}&select=*`);
        accountRecord = Array.isArray(accountRows) ? accountRows[0] as JsonRecord | undefined : undefined;
      }
      if (!accountRecord) throw new Error("Could not initialize the Stripe account record.");

      let stripeAccountId = typeof accountRecord.stripe_account_id === "string"
        ? accountRecord.stripe_account_id : "";
      if (!stripeAccountId && action === "refreshStripeStatus") {
        return respond({ connected: false, ready: false, livemode });
      }
      if (!stripeAccountId) {
        const createdAt = Date.parse(String(accountRecord.created_at));
        if (!Number.isFinite(createdAt) || Date.now() - createdAt > 23 * 60 * 60 * 1000) {
          return respond({ error: "Stripe account setup needs review before retrying. Contact support." }, 409);
        }
        const account = await stripeRequest(stripeSecret, "accounts", {
          method: "POST",
          idempotencyKey: `barber-connect-${livemode ? "live" : "test"}-${barberId}`,
          body: new URLSearchParams({
            country: "US",
            "controller[stripe_dashboard][type]": "express",
            "controller[fees][payer]": "application",
            "controller[losses][payments]": "application",
            "capabilities[transfers][requested]": "true",
            "metadata[barber_id]": barberId,
          }),
        });
        if (typeof account.id !== "string" || !/^acct_[A-Za-z0-9]+$/.test(account.id)) {
          throw new Error("Stripe returned an invalid connected account.");
        }
        stripeAccountId = account.id;
        await rest(`barber_stripe_accounts?${accountFilter}&stripe_account_id=is.null`, "PATCH", {
          stripe_account_id: stripeAccountId,
          updated_at: new Date().toISOString(),
        });
        accountRows = await rest(`barber_stripe_accounts?${accountFilter}&select=*`);
        accountRecord = Array.isArray(accountRows) ? accountRows[0] as JsonRecord | undefined : undefined;
        if (!accountRecord || accountRecord.stripe_account_id !== stripeAccountId) {
          throw new Error("Stripe account setup could not be saved. Contact support.");
        }
      }
      if (!/^acct_[A-Za-z0-9]+$/.test(stripeAccountId)) {
        throw new Error("The connected Stripe account record is invalid.");
      }
      if (action === "refreshStripeStatus") {
        const account = await stripeRequest(stripeSecret, `accounts/${encodeURIComponent(stripeAccountId)}`);
        const ready = stripeAccountReady(account);
        const capabilities = typeof account.capabilities === "object" && account.capabilities !== null
          ? account.capabilities as JsonRecord : {};
        requireOwnedRow(await rest(`barber_stripe_accounts?${accountFilter}`, "PATCH", {
          transfers_enabled: capabilities.transfers === "active" || capabilities.legacy_payments === "active",
          payouts_enabled: account.payouts_enabled === true,
          details_submitted: account.details_submitted === true,
          updated_at: new Date().toISOString(),
        }));
        return respond({ connected: true, ready, livemode });
      }
      const link = await stripeRequest(stripeSecret, "account_links", {
        method: "POST",
        body: new URLSearchParams({
          account: stripeAccountId,
          type: "account_onboarding",
          refresh_url: `${origin}/barber/settings.html?connect=refresh`,
          return_url: `${origin}/barber/settings.html?connect=return`,
        }),
      });
      if (typeof link.url !== "string" || new URL(link.url).protocol !== "https:") {
        throw new Error("Stripe returned an invalid onboarding link.");
      }
      return respond({ url: link.url, livemode });
    }

    if (action === "dashboardData") {
      const [appointments, services, promos, settings, dayOffDates, refunds] = await Promise.all([
        rest(`Appointments?${appointmentFilter}&select=BookingId,Name,Phone,Email,Service,Date,Time,ServiceId,ServiceDurationMinutes,PriceCents,OriginalPriceCents,TipCents,DiscountCode,DiscountPercent,PaymentStatus,BookingStatus,BookingCreatedAt&BookingStatus=in.(confirmed,completed,canceled,checkout_pending,failed,cancellation_pending)&order=Date.asc,Time.asc`),
        rest(`services?${barberFilter}&select=*&order=title.asc`),
        rest(`promo_codes?${barberFilter}&select=*&order=code.asc`),
        rest(`booking_settings?${barberFilter}&select=test55_enabled`),
        rest(`barber_days_off?${barberFilter}&select=day&order=day.asc`),
        rest(`booking_refunds?${barberFilter}&select=booking_id,status,amount_cents,last_error`),
      ]);
      const test55Enabled = Array.isArray(settings) && settings[0]?.test55_enabled === true;
      return respond({
        appointments: Array.isArray(appointments) ? appointments : [],
        services: Array.isArray(services) ? services : [],
        promos: Array.isArray(promos) ? promos : [],
        dayOffDates: Array.isArray(dayOffDates) ? dayOffDates : [],
        refunds: Array.isArray(refunds) ? refunds : [],
        test55Enabled,
        barber: {
          id: barberId,
          slug: profile.slug,
          displayName: profile.display_name,
          contactPhone: profile.contact_phone,
          contactEmail: profile.contact_email,
          contactPreference: profile.contact_preference,
          refundPercent: profile.refund_percent,
          isNew: profileCreated,
          isPlatformOwner: user.id === ownerId,
        },
      });
    }

    if (action === "setDayOff") {
      const date = stringValue(payload.date, 10);
      const unavailable = payload.unavailable;
      const parsedDate = new Date(`${date}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date ||
          typeof unavailable !== "boolean") {
        return respond({ error: "Choose a valid date and day-off status." }, 400);
      }
      if (unavailable) {
        await rest(
          "barber_days_off?on_conflict=barber_id,day",
          "POST",
          { day: date, barber_id: barberId },
          "resolution=merge-duplicates,return=representation",
        );
      } else {
        await rest(`barber_days_off?${barberFilter}&day=eq.${encodeURIComponent(date)}`, "DELETE");
      }
      return respond({ success: true, date, unavailable });
    }

    if (action === "platformMetrics") {
      if (user.id !== ownerId) return respond({ error: "This account cannot view platform metrics." }, 403);
      const secret = Deno.env.get("STRIPE_SECRET_KEY");
      if (!secret) return respond({ error: "Stripe is not configured." }, 503);
      const livemode = stripeLivemode(secret);
      const metrics = await rest("rpc/platform_payment_metrics", "POST", { p_livemode: livemode });
      if (typeof metrics !== "object" || metrics === null || Array.isArray(metrics)) {
        throw new Error("Platform metrics could not be loaded.");
      }
      return respond({ livemode, metrics });
    }

    if (action === "updateProfile") {
      const displayName = typeof payload.displayName === "string" ? payload.displayName.trim() : "";
      const contactPhone = typeof payload.contactPhone === "string" ? payload.contactPhone.trim() : "";
      const contactEmail = typeof payload.contactEmail === "string" ? payload.contactEmail.trim() : "";
      const preference = payload.contactPreference;
      const refundPercent = payload.refundPercent;
      const phoneDigits = contactPhone.replace(/\D/g, "");
      if (!displayName || displayName.length > 100 ||
          (contactPhone && (!/^\+?[0-9(). -]{7,30}$/.test(contactPhone) ||
            phoneDigits.length < 7 || phoneDigits.length > 15)) ||
          (contactEmail && (contactEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail))) ||
          !["phone", "email"].includes(String(preference)) ||
          (preference === "phone" && !contactPhone) || (preference === "email" && !contactEmail) ||
          typeof refundPercent !== "number" || !Number.isInteger(refundPercent) ||
          refundPercent < 0 || refundPercent > 100) {
        return respond({ error: "Enter a business name, valid preferred contact, and refund percentage from 0 to 100." }, 400);
      }
      const updated = await rest(`barbers?id=eq.${encodeURIComponent(barberId)}&user_id=eq.${userId}`, "PATCH", {
        display_name: displayName,
        contact_phone: contactPhone || null,
        contact_email: contactEmail || null,
        contact_preference: preference,
        refund_percent: refundPercent,
      });
      requireOwnedRow(updated);
      return respond({ success: true });
    }

    if (action === "createService" || action === "updateService") {
      const record = servicePayload(payload);
      if (action === "createService") {
        return respond({ service: await rest("services", "POST", { ...record, barber_id: barberId }) });
      }
      if (!validId(payload.id)) return respond({ error: "Select a valid service." }, 400);
      return respond({
        service: requireOwnedRow(await rest(`services?${barberFilter}&id=eq.${encodeURIComponent(String(payload.id))}`, "PATCH", record)),
      });
    }

    if (action === "deleteService") {
      if (!validId(payload.id)) return respond({ error: "Select a valid service." }, 400);
      requireOwnedRow(await rest(`services?${barberFilter}&id=eq.${encodeURIComponent(String(payload.id))}`, "DELETE"));
      return respond({ success: true });
    }

    if (action === "createPromo" || action === "updatePromo") {
      const code = stringValue(payload.code, 32).toUpperCase();
      const percentOff = Number(payload.percentOff);
      if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(code) ||
          !Number.isInteger(percentOff) || percentOff < 1 || percentOff > 100 ||
          typeof payload.isActive !== "boolean") {
        return respond({ error: "Use a 2–32 character code and a discount from 1% to 100%." }, 400);
      }
      const record = {
        code,
        percent_off: percentOff,
        is_active: payload.isActive,
        updated_at: new Date().toISOString(),
      };
      if (action === "createPromo") {
        return respond({ promo: await rest("promo_codes", "POST", { ...record, barber_id: barberId }) });
      }
      if (!validId(payload.id)) return respond({ error: "Select a valid promo code." }, 400);
      return respond({
        promo: requireOwnedRow(await rest(`promo_codes?${barberFilter}&id=eq.${encodeURIComponent(String(payload.id))}`, "PATCH", record)),
      });
    }

    if (action === "deletePromo") {
      if (!validId(payload.id)) return respond({ error: "Select a valid promo code." }, 400);
      requireOwnedRow(await rest(`promo_codes?${barberFilter}&id=eq.${encodeURIComponent(String(payload.id))}`, "DELETE"));
      return respond({ success: true });
    }

    if (action === "setTest55Enabled") {
      if (typeof payload.enabled !== "boolean") {
        return respond({ error: "Choose whether the test booking code is enabled." }, 400);
      }
      requireOwnedRow(await rest(`booking_settings?${barberFilter}`, "PATCH", {
        test55_enabled: payload.enabled,
        updated_at: new Date().toISOString(),
      }));
      return respond({ success: true, enabled: payload.enabled });
    }

    if (action === "updateAppointmentStatus") {
      if (!validId(payload.id) || !["completed", "canceled"].includes(String(payload.status))) {
        return respond({ error: "Choose a valid appointment and status." }, 400);
      }
      const bookingId = String(payload.id);
      if (payload.status === "completed") {
        const result = await rest(
          `Appointments?${appointmentFilter}&BookingId=eq.${encodeURIComponent(bookingId)}&BookingStatus=eq.confirmed`,
          "PATCH",
          { BookingStatus: "completed" },
        );
        return respond({ appointment: requireOwnedRow(result) });
      }

      const started = await rest("rpc/begin_booking_cancellation", "POST", {
        p_barber_id: barberId, p_booking_id: bookingId,
      });
      const initial = Array.isArray(started) ? started[0] as JsonRecord | undefined : started as JsonRecord;
      if (!initial) throw new Error("The cancellation could not be started.");
      if (initial.status === "succeeded") return respond({ success: true, refundStatus: "succeeded" });
      if (initial.status === "failed" || initial.status === "needs_review") {
        return respond({ error: "This refund needs support review before it can continue." }, 409);
      }
      const leaseToken = crypto.randomUUID();
      const claimed = await rest("rpc/claim_booking_refund", "POST", {
        p_barber_id: barberId, p_booking_id: bookingId, p_lease_token: leaseToken,
      });
      let refund = Array.isArray(claimed) ? claimed[0] as JsonRecord | undefined : undefined;
      if (!refund) return respond({ error: "This cancellation is already being processed. Try again shortly." }, 409);
      const refundFilter = `${barberFilter}&booking_id=eq.${encodeURIComponent(bookingId)}&lease_token=eq.${leaseToken}`;
      async function updateRefund(changes: JsonRecord) {
        const rows = requireOwnedRow(await rest(`booking_refunds?${refundFilter}`, "PATCH", {
          ...changes, updated_at: new Date().toISOString(),
        }));
        refund = rows[0] as JsonRecord;
      }
      try {
        const stripeSecret = Deno.env.get("STRIPE_SECRET_KEY");
        if (!stripeSecret) throw new Error("Stripe refunds are not configured. Contact support.");
        const livemode = stripeLivemode(stripeSecret);
        const appointmentRows = await rest(
          `Appointments?${appointmentFilter}&BookingId=eq.${encodeURIComponent(bookingId)}&select=StripePaymentIntentId,StripeSessionId,StripeLivemode,StripeConnectedAccountId,BarberTransferCents`,
        );
        const appointment = requireOwnedRow(appointmentRows)[0] as JsonRecord;
        const sessionId = typeof appointment.StripeSessionId === "string" ? appointment.StripeSessionId : "";
        const recordedMode = typeof appointment.StripeLivemode === "boolean" ? appointment.StripeLivemode
          : sessionId.startsWith("cs_live_") ? true : sessionId.startsWith("cs_test_") ? false : null;
        if (recordedMode === null || recordedMode !== livemode) {
          throw new Error("The payment belongs to a different Stripe mode. Contact support.");
        }
        const intentId = typeof appointment.StripePaymentIntentId === "string" ? appointment.StripePaymentIntentId : "";
        if (!/^pi_[A-Za-z0-9]+$/.test(intentId)) throw new Error("The payment reference is missing. Contact support.");
        const amount = refund.amount_cents;
        if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0) {
          throw new Error("The refund amount is invalid. Contact support.");
        }

        const intent = await stripeRequest(stripeSecret, `payment_intents/${encodeURIComponent(intentId)}?expand%5B%5D=latest_charge`);
        if (intent.id !== intentId || intent.status !== "succeeded" || intent.currency !== "usd" ||
            typeof intent.amount_received !== "number" || intent.amount_received < amount) {
          throw new Error("Stripe has not confirmed the original payment. Contact support.");
        }
        const intentMetadata = typeof intent.metadata === "object" && intent.metadata !== null
          ? intent.metadata as JsonRecord : {};
        if (typeof intentMetadata.booking_id === "string" && intentMetadata.booking_id !== bookingId) {
          throw new Error("The payment does not match this appointment. Contact support.");
        }
        const accountId = typeof appointment.StripeConnectedAccountId === "string"
          ? appointment.StripeConnectedAccountId : "";
        if (accountId && !refund.stripe_reversal_id) {
          const transferData = typeof intent.transfer_data === "object" && intent.transfer_data !== null
            ? intent.transfer_data as JsonRecord : {};
          const charge = typeof intent.latest_charge === "object" && intent.latest_charge !== null
            ? intent.latest_charge as JsonRecord : {};
          const transferId = typeof charge.transfer === "string" ? charge.transfer : "";
          if (transferData.destination !== accountId || !/^tr_[A-Za-z0-9]+$/.test(transferId) ||
              typeof charge.id !== "string" || typeof appointment.BarberTransferCents !== "number" ||
              transferData.amount !== appointment.BarberTransferCents) {
            throw new Error("The connected transfer could not be verified. Contact support.");
          }
          const attemptedAt = refund.reversal_attempted_at;
          if (typeof attemptedAt === "string" && Date.now() - Date.parse(attemptedAt) > 23 * 60 * 60 * 1000) {
            await updateRefund({ status: "needs_review", last_error: "Transfer reversal requires support review.",
              lease_token: null, lease_until: null });
            return respond({ error: "This transfer reversal needs support review before retrying." }, 409);
          }
          if (!attemptedAt) {
            const transfer = await stripeRequest(stripeSecret, `transfers/${encodeURIComponent(transferId)}`);
            if (transfer.id !== transferId || transfer.destination !== accountId ||
                transfer.source_transaction !== charge.id || transfer.currency !== "usd" ||
                transfer.amount !== appointment.BarberTransferCents || typeof transfer.amount_reversed !== "number" ||
                transfer.amount_reversed + amount > transfer.amount) {
              throw new Error("The transfer cannot safely be reversed. Contact support.");
            }
            await updateRefund({ stripe_transfer_id: transferId, reversal_attempted_at: new Date().toISOString() });
          }
          const reversal = await stripeRequest(stripeSecret, `transfers/${encodeURIComponent(transferId)}/reversals`, {
            method: "POST",
            idempotencyKey: `booking-reversal-${bookingId}`,
            body: new URLSearchParams({ amount: String(amount), "metadata[booking_id]": bookingId }),
          });
          if (typeof reversal.id !== "string" || !/^trr_[A-Za-z0-9]+$/.test(reversal.id) ||
              reversal.amount !== amount) {
            throw new Error("Stripe returned an invalid transfer reversal. Contact support.");
          }
          await updateRefund({ stripe_reversal_id: reversal.id, status: "reversed", last_error: null });
        }
        let stripeRefund: JsonRecord;
        if (typeof refund.stripe_refund_id === "string") {
          stripeRefund = await stripeRequest(stripeSecret, `refunds/${encodeURIComponent(refund.stripe_refund_id)}`);
        } else {
          const attemptedAt = refund.refund_attempted_at;
          if (typeof attemptedAt === "string" && Date.now() - Date.parse(attemptedAt) > 23 * 60 * 60 * 1000) {
            await updateRefund({ status: "needs_review", last_error: "Refund requires support review.",
              lease_token: null, lease_until: null });
            return respond({ error: "This refund needs support review before retrying." }, 409);
          }
          if (!attemptedAt) await updateRefund({ refund_attempted_at: new Date().toISOString() });
          stripeRefund = await stripeRequest(stripeSecret, "refunds", {
            method: "POST",
            idempotencyKey: `booking-refund-${bookingId}`,
            body: new URLSearchParams({
              payment_intent: intentId, amount: String(amount), "metadata[booking_id]": bookingId,
            }),
          });
          if (typeof stripeRefund.id !== "string" || !/^re_[A-Za-z0-9]+$/.test(stripeRefund.id) ||
              stripeRefund.amount !== amount || stripeRefund.payment_intent !== intentId) {
            throw new Error("Stripe returned an invalid refund. Contact support.");
          }
          await updateRefund({ stripe_refund_id: stripeRefund.id, status: "pending" });
        }
        if (typeof stripeRefund.id !== "string" || stripeRefund.id !== refund.stripe_refund_id ||
            stripeRefund.amount !== amount || stripeRefund.payment_intent !== intentId) {
          throw new Error("The Stripe refund does not match this appointment. Contact support.");
        }
        if (stripeRefund.status === "succeeded") {
          const finished = await rest("rpc/finish_booking_refund", "POST", {
            p_barber_id: barberId, p_booking_id: bookingId, p_lease_token: leaseToken,
          });
          requireOwnedRow(finished);
          return respond({ success: true, refundStatus: "succeeded", refundAmountCents: amount });
        }
        if (stripeRefund.status === "pending" || stripeRefund.status === "requires_action") {
          await updateRefund({ status: "pending", lease_token: null, lease_until: null, last_error: null });
          return respond({ success: true, refundStatus: "pending", refundAmountCents: amount }, 202);
        }
        await updateRefund({ status: "failed", lease_token: null, lease_until: null,
          last_error: "Stripe reported that the refund failed. Contact support." });
        return respond({ error: "Stripe reported that the refund failed. Contact support." }, 409);
      } catch (error) {
        console.error("Could not complete booking cancellation.", error);
        await updateRefund({
          last_error: error instanceof Error ? error.message : "The refund could not be completed.",
          lease_token: null,
          lease_until: null,
        });
        throw error;
      }
    }

    return respond({ error: "Unknown dashboard action." }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Dashboard request failed.";
    return respond({ error: message }, 502);
  }
});
