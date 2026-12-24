# Stripe Checkout Integration

## Values to Replace

The Checkout Session uses the selected published service's live price, so it does not contain a placeholder Stripe Price ID. The Stripe secret key and webhook signing secret are configured as Supabase server secrets.

**Files containing values to configure:**
- [.env.example](./.env.example)
- [supabase/SETUP.md](./supabase/SETUP.md)

| Field | Current Value | What to Set |
|-------|--------------|-------------|
| `VITE_STRIPE_PUBLISHABLE_KEY` | Empty in `.env.example` | Set the matching test or live publishable key in `.env.local` and the site's build environment. This is a browser-safe key. |
| `STRIPE_SECRET_KEY` | Supabase function secret | Set the matching Stripe secret key with `supabase secrets set`; keep it server-only. |
| `STRIPE_WEBHOOK_SECRET` | Supabase function secret | Set the signing secret for the deployed Stripe webhook endpoint. |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | Supabase function secret | Set the separate signing secret for connected-account events. |
| `STRIPE_CONNECT_CLIENT_ID` | Supabase function secret | Set the mode-specific Connect client ID for existing-account OAuth. |
| `APP_BASE_URL` | Supabase function secret | Set the public site origin used to return from Stripe after payment. |

## Configured Parameters

**Files containing these parameters:**
- [supabase/functions/create-checkout/index.ts](./supabase/functions/create-checkout/index.ts)

| Parameter | Value |
|-----------|-------|
| `mode` | `payment` |
| `ui_mode` | `form` |
| `billing_address_collection` | `auto` |
| `phone_number_collection[enabled]` | `false` |
| `automatic_tax[enabled]` | `false` |
| `return_url` | `${APP_BASE_URL}/customer/checkout.html?payment=success&session_id={CHECKOUT_SESSION_ID}` |
| `line_items` | Server-generated from the discounted, processing-inclusive service price and tip |

## Setup and Next Steps

1. Copy `.env.example` to `.env.local` and fill in the Supabase browser settings and Stripe publishable key.
2. Follow [the setup and rollout instructions](./supabase/SETUP.md) for separate test/live projects, secrets, connected-account onboarding, webhooks, and coordinated deployment. Never add server secrets to Vite variables or browser code.
3. Verify onboarding, the embedded form, destination transfers, refunds, and webhook delivery using a Stripe sandbox before considering live deployment. This integration has not yet been verified with a sandbox payment.
4. Confirm pricing and disclosure rules for the business location, Stripe account, and card networks before accepting live payments.

## Project Structure

- [customer/checkout.html](./customer/checkout.html) collects promo and tip details and provides the embedded Checkout Form mount point.
- [src/checkout-page.js](./src/checkout-page.js) requests the quote and Checkout Session, mounts Stripe's Checkout Form, and confirms payment without redirecting away from the checkout page.
- [supabase/functions/create-checkout/index.ts](./supabase/functions/create-checkout/index.ts) validates the booking, reserves its time, and creates an embedded-form Session.
- [supabase/functions/stripe-webhook/index.ts](./supabase/functions/stripe-webhook/index.ts) confirms successful payments and updates appointment status.

## How It Works

The customer selects a service, date, and time, then enters the optional promo code and tip. The server recalculates the quote, holds the appointment time, and creates a Stripe Checkout Session with the discounted, processing-inclusive service price and tip as separate line items. The browser mounts Stripe's Checkout Form in the payment panel and refreshes the Session when promo or tip values change. The embedded form remains mounted while Stripe loads; if Stripe rejects the session, the unpaid hold is released and an error is shown without redirecting. Stripe sends the confirmed payment event to the webhook, which updates the appointment in Supabase. If a Session fails or expires, the unpaid hold is removed.

## Test Mode

Use Stripe test-mode keys and a test-mode webhook secret together. A standard successful test card is `4242 4242 4242 4242`; use any future expiration date and any three-digit CVC. Do not use test card numbers with live-mode keys.

## Resources

- [Stripe support](https://support.stripe.com)
- [Stripe documentation](https://docs.stripe.com/mcp)
