# Supabase and Stripe setup

## 1. Configure the customer site

Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from Supabase, plus `VITE_STRIPE_PUBLISHABLE_KEY` from Stripe. The publishable key is safe to expose in browser code. Restart `npm run dev` after changing local environment values. Keep `STRIPE_SECRET_KEY` in Supabase only.

## 2. Apply the database changes

The linked project in `supabase/config.toml` is production. Do not apply the tenant migration there until the complete rollout has been tested in an isolated Supabase project and Stripe sandbox. Back up the database, review the migrations and backfill, and plan restoration before changing production. The availability migration must precede the tenant migration; deploy the tenant migration, functions, and customer site together during a coordinated rollout.

On the appropriate **test** project, log in with the project-local Supabase CLI and link that project's reference, then inspect and apply the migrations:

```powershell
npx supabase login
npx supabase link --project-ref YOUR_TEST_PROJECT_REF
npx supabase migration list --linked
npx supabase db push --remote
```

The tenant migration backfills existing data to the legacy Wiz profile; `BARBER_USER_ID` identifies the authenticated owner who can claim it. Other barbers receive separate profiles and booking links. Customer availability and reservation locks are scoped to each barber. Existing historical records should be checked after migration, before accepting payments.

## 3. Configure server-only secrets

In Supabase Authentication, copy the existing Wiz barber's user ID. Set it and the server-side Stripe values as function secrets on the appropriate project. Do not put secret keys or webhook secrets in `.env.local`, browser code, source control, or chat. Prefer the Supabase dashboard's secret manager instead of commands that expose secrets in shell history.

```powershell
npx supabase secrets set BARBER_USER_ID=your-barber-user-uuid APP_BASE_URL=https://your-site-host
```

`APP_BASE_URL` is the site's origin without a path, query, or fragment. Live mode requires HTTPS and rejects loopback addresses; local HTTP origins such as `http://127.0.0.1:5173` are permitted only with test keys.
Optionally set `STRIPE_CHECKOUT_INTEGRATION_IDENTIFIER` to a recognizable integration label for Checkout reporting. It does not select or activate a form.

Set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` for the chosen mode. For the connected-account event endpoint described below, also set `STRIPE_CONNECT_WEBHOOK_SECRET`. For eligible existing-account OAuth, configure `STRIPE_CONNECT_CLIENT_ID` and register `https://your-site-host/barber/settings.html` as a Connect OAuth redirect URI in Stripe. The client ID and redirect must match the active Stripe mode and configuration; confirm that the connected-account type supports the flow.

Use separate Supabase projects, sites, Stripe keys, Checkout Form configurations, connected accounts, and webhook endpoints for sandbox and live. Each function deployment has one active Stripe mode, selected by its secret key; changing that key does not enable both modes concurrently. `ALLOW_LEGACY_SANDBOX_CHECKOUT=true` permits only the legacy Wiz barber to take a test payment without a connected account; never use it as live payment routing. Remove the flag after the sandbox barber is connected.

## 4. Deploy the Edge Functions

```powershell
npx supabase functions deploy create-checkout
npx supabase functions deploy manage-dashboard
npx supabase functions deploy stripe-webhook
npx supabase functions deploy create-appointment
```

The old `create-appointment` endpoint is retained only to return a retired-endpoint response; new bookings go through `create-checkout`.

The checkout mounts Stripe's Checkout Form beside the receipt. It creates the Checkout Session after validating the displayed service, discount, and optional tip. Adaptive Pricing is disabled on each Session so the USD amount and barber transfer cannot be changed by currency conversion. The embedded payment form stays on the checkout page while Stripe initializes; no hosted-page redirect is used. Unpaid appointments are held as `checkout_pending` while payment is in progress; failed or expired Checkout Sessions release the hold and remove the pending appointment. Promo discounts apply to the barber's service price. For paid bookings, the total is `(discounted service price + tip + $1.30) / 0.971`, rounded up to the next cent. A free service or 100% discount with no tip requires an explicit free-booking confirmation. Confirm applicable pricing rules for the business location, Stripe account, and card networks before enabling this in live mode.

The local Connect implementation uses destination charges to transfer the discounted service price and tip to the barber; the platform retains the remainder and pays Stripe's actual processing fees. Its net targets, but is not guaranteed to equal, $1. Fees vary by payment and are not refunded when a barber cancels. The configured refund percentage applies to service and tip only. Free bookings incur no platform charge. Refund failures and paid bookings needing review require follow-up.

**Status:** this Connect implementation has not been deployed or verified with an actual sandbox payment. Live Connect account creation also requires Stripe account activation and integration confirmation. Do not enable live payments until sandbox onboarding, embedded Checkout Form compatibility, connected-account transfers, refunds, webhooks, and pricing compliance are verified end to end.

Deploy `create-checkout` alongside the updated site. Checkout blocks new bookings when its quoted service price differs from the price shown during booking.

## 5. Configure Stripe webhooks

In Stripe's Developers → Webhooks, add the endpoint for the project being configured:

```text
https://YOUR_PROJECT_REF.supabase.co/functions/v1/stripe-webhook
```

Creating a Checkout Session is handled by `create-checkout`; it does not invoke this webhook. The webhook is intended to run after payment or when a session fails or expires.

For platform-account events, subscribe to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.updated`, `refund.created`, `refund.updated`, and `refund.failed`. Save that endpoint's signing secret as `STRIPE_WEBHOOK_SECRET`. Add a connected-account event destination at the same URL for `account.updated` and save its separate signing secret as `STRIPE_CONNECT_WEBHOOK_SECRET`. Configure both destinations for the same mode as the deployment and verify delivery in Stripe. Checkout and refund events are reconciled against Stripe before database updates.

For a Stripe test-mode card payment, use card number `4242 4242 4242 4242`, any future expiry date, and any three-digit CVC. Never use this test number with live-mode keys.

After deployment, the barber can sign in to the dashboard. The `test55%` code is initially enabled for the requested demo; turn it off from Barber Dashboard → Settings as soon as the demo is finished. While enabled, anyone who knows the code can book for free.
