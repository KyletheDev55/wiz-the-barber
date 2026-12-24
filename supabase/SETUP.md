# Supabase and Stripe setup

## 1. Configure the customer site

Copy `.env.example` to `.env.local` and set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from Supabase, plus `VITE_STRIPE_PUBLISHABLE_KEY` from Stripe. The publishable key is safe to expose in browser code. Restart `npm run dev` after changing local environment values. Keep `STRIPE_SECRET_KEY` in Supabase only.

## 2. Apply the database changes

Install the Supabase CLI, log in, link the project shown in `supabase/config.toml`, then apply migrations:

```powershell
supabase login
supabase link --project-ref hwgibdllpiqofgsuzldc
supabase db push
```

The migrations add the published services catalog, promo codes, test-code setting, barber day-off dates, and payment/booking fields (including tip, processing fee, and checkout total) to the existing `Appointments` table. They seed the current service menu if those service titles do not already exist. In the monthly barber calendar, double-click a date (or focus it and press Enter) to mark or reopen a day off; closed dates are excluded from customer booking and are also rejected by the database reservation guard.

## 3. Configure server-only secrets

In Supabase Authentication, copy the barber account's user ID. Set that ID and the server-side Stripe values as Supabase function secrets. Do not put these values in `.env.local`, browser code, or source control.

```powershell
supabase secrets set BARBER_USER_ID=your-barber-user-uuid STRIPE_SECRET_KEY=your-stripe-secret-key STRIPE_WEBHOOK_SECRET=your-webhook-signing-secret STRIPE_CHECKOUT_INTEGRATION_IDENTIFIER=your-active-embedded-form-id APP_BASE_URL=https://your-site-host
```

`APP_BASE_URL` is the site's origin without a trailing slash. For local testing, use the Vite origin, such as `http://127.0.0.1:5173`.
Set `STRIPE_CHECKOUT_INTEGRATION_IDENTIFIER` to the active embedded form's integration identifier from Stripe Checkout settings. This selects the configured embedded form for Checkout Sessions.

## 4. Deploy the Edge Functions

```powershell
supabase functions deploy create-checkout
supabase functions deploy manage-dashboard
supabase functions deploy stripe-webhook
supabase functions deploy create-appointment
```

The old `create-appointment` endpoint is retained only to return a retired-endpoint response; new bookings go through `create-checkout`.

The checkout mounts Stripe's Checkout Form beside the receipt. It creates the Checkout Session after validating the displayed service, discount, processing fee, and optional tip. The embedded payment form stays on the checkout page while Stripe initializes; no hosted-page redirect is used. Unpaid appointments are held as `checkout_pending` while payment is in progress; failed or expired Checkout Sessions release the hold and remove the pending appointment. The processing fee grosses up the discounted service price plus the customer's tip using `(amount + $0.30) / 0.971`; the displayed fee is the grossed-up amount less the service amount and tip. Confirm card-surcharge rules for the business location, Stripe account, and card networks before enabling this in live mode.

## 5. Configure Stripe webhooks

In Stripe's Developers → Webhooks, add this endpoint:

```text
https://hwgibdllpiqofgsuzldc.supabase.co/functions/v1/stripe-webhook
```

Creating a Checkout Session is handled by `create-checkout`; it does not invoke this webhook. The webhook is intended to run after payment or when a session fails or expires.

Subscribe to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired`. Save the endpoint's signing secret as `STRIPE_WEBHOOK_SECRET`. Use test-mode Stripe keys and a test-mode webhook while testing.

For a Stripe test-mode card payment, use card number `4242 4242 4242 4242`, any future expiry date, and any three-digit CVC. Never use this test number with live-mode keys.

After deployment, the barber can sign in to the dashboard. The `test55%` code is initially enabled for the requested demo; turn it off from Barber Dashboard → Settings as soon as the demo is finished. While enabled, anyone who knows the code can book for free.
