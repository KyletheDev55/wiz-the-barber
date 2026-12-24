export {};

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type JsonRecord = Record<string, unknown>;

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
  if (!user || user.id !== ownerId) {
    return respond({ error: "This account is not authorized to manage this business." }, 403);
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
    if (action === "dashboardData") {
      const [appointments, services, promos, settings, dayOffDates] = await Promise.all([
        rest('Appointments?select=BookingId,Name,Phone,Email,Service,Date,Time,ServiceId,ServiceDurationMinutes,PriceCents,OriginalPriceCents,DiscountCode,DiscountPercent,PaymentStatus,BookingStatus,BookingCreatedAt&BookingStatus=in.(confirmed,completed,canceled,checkout_pending,failed)&order=Date.asc,Time.asc'),
        rest("services?select=*&order=title.asc"),
        rest("promo_codes?select=*&order=code.asc"),
        rest("booking_settings?select=test55_enabled&id=eq.true"),
        rest("barber_days_off?select=day&order=day.asc"),
      ]);
      const test55Enabled = Array.isArray(settings) && settings[0]?.test55_enabled === true;
      return respond({
        appointments: Array.isArray(appointments) ? appointments : [],
        services: Array.isArray(services) ? services : [],
        promos: Array.isArray(promos) ? promos : [],
        dayOffDates: Array.isArray(dayOffDates) ? dayOffDates : [],
        test55Enabled,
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
          "barber_days_off?on_conflict=day",
          "POST",
          { day: date },
          "resolution=merge-duplicates,return=representation",
        );
      } else {
        await rest(`barber_days_off?day=eq.${encodeURIComponent(date)}`, "DELETE");
      }
      return respond({ success: true, date, unavailable });
    }

    if (action === "createService" || action === "updateService") {
      const record = servicePayload(payload);
      if (action === "createService") {
        return respond({ service: await rest("services", "POST", record) });
      }
      if (!validId(payload.id)) return respond({ error: "Select a valid service." }, 400);
      return respond({
        service: await rest(`services?id=eq.${encodeURIComponent(String(payload.id))}`, "PATCH", record),
      });
    }

    if (action === "deleteService") {
      if (!validId(payload.id)) return respond({ error: "Select a valid service." }, 400);
      await rest(`services?id=eq.${encodeURIComponent(String(payload.id))}`, "DELETE");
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
        return respond({ promo: await rest("promo_codes", "POST", record) });
      }
      if (!validId(payload.id)) return respond({ error: "Select a valid promo code." }, 400);
      return respond({
        promo: await rest(`promo_codes?id=eq.${encodeURIComponent(String(payload.id))}`, "PATCH", record),
      });
    }

    if (action === "deletePromo") {
      if (!validId(payload.id)) return respond({ error: "Select a valid promo code." }, 400);
      await rest(`promo_codes?id=eq.${encodeURIComponent(String(payload.id))}`, "DELETE");
      return respond({ success: true });
    }

    if (action === "setTest55Enabled") {
      if (typeof payload.enabled !== "boolean") {
        return respond({ error: "Choose whether the test booking code is enabled." }, 400);
      }
      await rest("booking_settings?id=eq.true", "PATCH", {
        test55_enabled: payload.enabled,
        updated_at: new Date().toISOString(),
      });
      return respond({ success: true, enabled: payload.enabled });
    }

    if (action === "updateAppointmentStatus") {
      if (!validId(payload.id) || !["completed", "canceled"].includes(String(payload.status))) {
        return respond({ error: "Choose a valid appointment and status." }, 400);
      }
      const result = await rest(
        `Appointments?BookingId=eq.${encodeURIComponent(String(payload.id))}`,
        "PATCH",
        { BookingStatus: payload.status },
      );
      return respond({ appointment: result });
    }

    return respond({ error: "Unknown dashboard action." }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Dashboard request failed.";
    return respond({ error: message }, 502);
  }
});
