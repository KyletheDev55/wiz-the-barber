export type StripeObject = Record<string, unknown>;

export function stripeLivemode(secret: string) {
  const match = /^(?:sk|rk)_(test|live)_/.exec(secret);
  if (!match) throw new Error("Stripe is not configured with a valid test or live secret key.");
  return match[1] === "live";
}

export function stripeAppOrigin(value: string, livemode: boolean) {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    const loopback = hostname === "localhost" || hostname.endsWith(".localhost") ||
      hostname === "[::1]" || /^127\./.test(hostname);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
        (livemode && loopback) ||
        (url.protocol !== "https:" &&
          !(url.protocol === "http:" && !livemode && ["localhost", "127.0.0.1"].includes(hostname)))) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export async function stripeRequest(
  secret: string,
  path: string,
  options: { method?: "GET" | "POST"; body?: URLSearchParams; idempotencyKey?: string } = {},
): Promise<StripeObject> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${secret}`,
    "Stripe-Version": "2026-12-16.endive",
  };
  if (options.body) headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body,
  });
  let result: unknown;
  try {
    result = await response.json();
  } catch (error) {
    console.error("Could not read the Stripe response.", error);
    throw new Error("Stripe returned an invalid response.");
  }
  if (!response.ok) {
    console.error("Stripe request failed.", path.split("?")[0], response.status);
    throw new Error("Stripe could not complete this request. Please try again or contact support.");
  }
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    throw new Error("Stripe returned invalid account data.");
  }
  return result as StripeObject;
}

export function stripeAccountReady(account: StripeObject) {
  const capabilities = typeof account.capabilities === "object" && account.capabilities !== null
    ? account.capabilities as StripeObject : {};
  return account.country === "US" && account.details_submitted === true &&
    account.payouts_enabled === true &&
    (capabilities.transfers === "active" || capabilities.legacy_payments === "active");
}

export async function exchangeStripeAuthorizationCode(secret: string, code: string): Promise<StripeObject> {
  const response = await fetch("https://connect.stripe.com/oauth/token", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ grant_type: "authorization_code", code }),
  });
  let result: unknown;
  try {
    result = await response.json();
  } catch (error) {
    console.error("Could not read the Stripe authorization response.", error);
    throw new Error("Stripe returned an invalid authorization response.");
  }
  if (!response.ok || typeof result !== "object" || result === null || Array.isArray(result)) {
    console.error("Stripe authorization failed.", response.status);
    throw new Error("Could not connect the Stripe account. Please start again.");
  }
  return result as StripeObject;
}
