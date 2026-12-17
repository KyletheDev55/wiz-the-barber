const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const allowedServices = new Set([
  "Men's Cut",
  "Men's Cut and Beard Trim",
  "Line Up",
  "Taper Edge",
  "Kid's Cut (17 & Younger)",
  "Women's Cut",
  "Wash and Retwist",
  "Loc Repair",
  "Bleach and Tone",
  "At Home Haircut",
]);

const allowedDates = new Set([
  "2026-12-17",
  "2026-12-18",
  "2026-12-19",
  "2026-12-20",
  "2026-12-21",
  "2026-12-22",
]);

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

function jsonResponse(body: Record<string, unknown>, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  });
}

function toPostgresTime(value: string) {
  const match = /^(\d{1,2}):([0-5]\d)\s(AM|PM)$/i.exec(value);
  if (!match) return null;

  const hour = Number(match[1]);
  if (hour < 1 || hour > 12) return null;

  const hour24 = (hour % 12) + (match[3].toUpperCase() === "PM" ? 12 : 0);
  return `${String(hour24).padStart(2, "0")}:${match[2]}:00`;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Request body must be valid JSON." }, 400);
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return jsonResponse({ error: "Invalid appointment details." }, 400);
  }

  const input = body as Record<string, unknown>;
  const name = typeof input.Name === "string" ? input.Name.trim() : "";
  const phone = typeof input.Phone === "string" ? input.Phone.trim() : "";
  const email = typeof input.Email === "string" ? input.Email.trim() : "";
  const service = typeof input.Service === "string" ? input.Service : "";
  const date = typeof input.Date === "string" ? input.Date : "";
  const time = typeof input.Time === "string" ? input.Time : "";
  const postgresTime = toPostgresTime(time);

  if (name.length < 1 || name.length > 120 || phone.length < 1 || phone.length > 40) {
    return jsonResponse({ error: "Enter a valid name and phone number." }, 400);
  }

  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    return jsonResponse({ error: "Enter a valid email address." }, 400);
  }

  if (!allowedServices.has(service) || !allowedDates.has(date) || !allowedTimes.has(time) || !postgresTime) {
    return jsonResponse({ error: "Select a valid service, date, and time." }, 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Appointment function is missing Supabase server configuration.");
    return jsonResponse({ error: "Booking service is not configured." }, 503);
  }

  let insertResponse: Response;
  try {
    insertResponse = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/rest/v1/Appointments`, {
      method: "POST",
      headers: {
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
        "Prefer": "return=minimal",
      },
      body: JSON.stringify({
        Name: name,
        Phone: phone,
        Email: email || null,
        Service: service,
        Date: date,
        Time: postgresTime,
      }),
    });
  } catch (error) {
    console.error("Appointment insert request failed:", error);
    return jsonResponse({ error: "Booking service is temporarily unavailable." }, 502);
  }

  if (!insertResponse.ok) {
    const databaseError = await insertResponse.json().catch((error: unknown) => {
      console.error("Could not read the appointment insert error response:", error);
      return null;
    });
    const errorPayload =
      typeof databaseError === "object" && databaseError !== null
        ? (databaseError as Record<string, unknown>)
        : null;
    const errorCode =
      errorPayload && typeof errorPayload.code === "string" ? errorPayload.code : "unknown";
    const errorMessage =
      errorPayload && typeof errorPayload.message === "string"
        ? errorPayload.message
        : "No structured database error message was returned.";

    console.error("Appointment insert failed.", {
      status: insertResponse.status,
      code: errorCode,
      message: errorMessage,
    });
    return jsonResponse({ error: "Unable to save the appointment." }, 502);
  }

  return jsonResponse({ success: true }, 201);
});
