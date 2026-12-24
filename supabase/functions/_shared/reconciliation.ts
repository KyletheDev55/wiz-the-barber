import { stripeRequest, type StripeObject } from "./stripe.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function checkoutEventPayload(
  secret: string,
  sessionId: string,
  livemode: boolean,
  session: StripeObject,
  eventType = "",
) {
  const metadata = typeof session.metadata === "object" && session.metadata !== null
    ? session.metadata as StripeObject : {};
  const bookingId = typeof metadata.booking_id === "string" ? metadata.booking_id : "";
  const barberId = metadata.barber_id === undefined || metadata.barber_id === null ? null : metadata.barber_id;
  if (!uuid.test(bookingId) || (barberId !== null && (typeof barberId !== "string" || !uuid.test(barberId))) ||
      session.id !== sessionId || session.livemode !== livemode ||
      typeof session.amount_total !== "number" || !Number.isSafeInteger(session.amount_total) ||
      session.amount_total < 0 || session.currency !== "usd" ||
      typeof session.payment_status !== "string" || typeof session.status !== "string") {
    throw new Error("Stripe returned invalid checkout details.");
  }
  const intentId = typeof session.payment_intent === "string" ? session.payment_intent : null;
  let intent: StripeObject = {};
  let transferId: string | null = null;
  let destination: string | null = null;
  let transferAmount: number | null = null;
  let actualFee: number | null = null;
  if (intentId) {
    if (!/^pi_[A-Za-z0-9]+$/.test(intentId)) throw new Error("Invalid payment reference.");
    intent = await stripeRequest(secret,
      `payment_intents/${encodeURIComponent(intentId)}?expand%5B%5D=latest_charge.balance_transaction`);
    const intentMetadata = typeof intent.metadata === "object" && intent.metadata !== null
      ? intent.metadata as StripeObject : {};
    if (intent.id !== intentId || (typeof intentMetadata.booking_id === "string" &&
        intentMetadata.booking_id !== bookingId)) {
      throw new Error("The Stripe payment does not match the booking.");
    }
    const transferData = typeof intent.transfer_data === "object" && intent.transfer_data !== null
      ? intent.transfer_data as StripeObject : {};
    const charge = typeof intent.latest_charge === "object" && intent.latest_charge !== null
      ? intent.latest_charge as StripeObject : {};
    const balance = typeof charge.balance_transaction === "object" && charge.balance_transaction !== null
      ? charge.balance_transaction as StripeObject : {};
    transferId = typeof charge.transfer === "string" ? charge.transfer : null;
    destination = typeof transferData.destination === "string" ? transferData.destination : null;
    transferAmount = typeof transferData.amount === "number" ? transferData.amount : null;
    actualFee = typeof balance.fee === "number" && Number.isSafeInteger(balance.fee) && balance.fee >= 0
      ? balance.fee : null;
  }
  if (session.payment_status === "paid" && (!intentId || intent.status !== "succeeded")) {
    throw new Error("Stripe has not confirmed the payment intent.");
  }
  const sessionStatus = eventType === "checkout.session.async_payment_failed" &&
    ["canceled", "requires_payment_method"].includes(String(intent.status))
    ? "payment_failed" : session.status;
  return {
    p_booking_id: bookingId, p_session_id: sessionId, p_barber_id: barberId,
    p_livemode: livemode, p_payment_status: session.payment_status, p_session_status: sessionStatus,
    p_payment_intent_id: intentId, p_amount_cents: session.amount_total, p_currency: session.currency,
    p_transfer_id: transferId, p_actual_fee_cents: actualFee,
    p_destination: destination, p_transfer_amount: transferAmount,
  };
}
