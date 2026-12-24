export function customerServicePriceCents(basePriceCents) {
  if (basePriceCents === 0) return 0;
  return Math.ceil((basePriceCents + 130) * 1000 / 971);
}

export function checkoutAmounts(basePriceCents, percentOff, tipCents) {
  const priceCents = customerServicePriceCents(basePriceCents);
  const discountedBaseCents = Math.round(basePriceCents * (100 - percentOff) / 100);
  const subtotalCents = discountedBaseCents + tipCents;
  const totalCents = customerServicePriceCents(subtotalCents);
  const platformFeeCents = subtotalCents ? 100 : 0;
  return {
    priceCents,
    discountCents: priceCents - customerServicePriceCents(discountedBaseCents),
    discountedBaseCents,
    platformFeeCents,
    processingFeeCents: totalCents - subtotalCents - platformFeeCents,
    finalPriceCents: totalCents - tipCents,
    totalCents,
  };
}
