/**
 * Arc Electronics Markup & Pricing Engine
 * Reusable across Web, Mobile (Expo), and Desktop.
 */

import { PriceBreakdown } from "./types";

export const DEFAULT_MARKUP_RATE = 0.05; // 5% gross margin
export const MARKUP_RATE = DEFAULT_MARKUP_RATE;

/**
 * Applies the standard price markup to a raw price and returns the PriceBreakdown.
 */
export function applyPriceMarkup(rawPrice: string | number): PriceBreakdown {
  return calculateMarkup(rawPrice, DEFAULT_MARKUP_RATE);
}

/**
 * Parses any price string or number into a clean number.
 * Examples: "₹ 249.00" -> 249, "1,299" -> 1299, 500 -> 500
 */
export function parsePriceNumber(rawPrice: string | number): number {
  if (typeof rawPrice === "number") return isNaN(rawPrice) ? 0 : rawPrice;
  if (!rawPrice) return 0;
  const cleaned = String(rawPrice).replace(/[^\d.]/g, "");
  return parseFloat(cleaned) || 0;
}

/**
 * Formats a number to Indian Rupee standard format.
 * Example: 2490 -> "₹2,490"
 */
export function formatINR(amount: number): string {
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

/**
 * Calculates the 5% marked up price, profit, and formatted string.
 */
export function calculateMarkup(
  rawPrice: string | number, 
  markupRate: number = DEFAULT_MARKUP_RATE
): PriceBreakdown {
  const baseNumeric = parsePriceNumber(rawPrice);
  const numeric = Math.ceil(baseNumeric * (1 + markupRate));
  const profitNumeric = Math.max(0, numeric - baseNumeric);

  return {
    raw: rawPrice,
    numeric,
    baseNumeric,
    profitNumeric,
    formatted: formatINR(numeric),
    baseFormatted: formatINR(baseNumeric)
  };
}

/**
 * Calculates cart financial summary:
 * - Subtotal
 * - Free shipping threshold (> ₹999)
 * - Grand Total
 * - Estimated Gross Margin
 */
export function calculateCartTotals(
  items: Array<{ price: string | number; qty?: number; basePrice?: string | number }>,
  freeShippingThreshold: number = 999,
  standardShippingFee: number = 50
) {
  let subtotal = 0;
  let baseCost = 0;

  items.forEach(it => {
    const q = it.qty || 1;
    const itemRetail = parsePriceNumber(it.price);
    const itemBase = it.basePrice 
      ? parsePriceNumber(it.basePrice) 
      : Math.round(itemRetail / (1 + DEFAULT_MARKUP_RATE));

    subtotal += itemRetail * q;
    baseCost += itemBase * q;
  });

  const shippingFee = subtotal > freeShippingThreshold ? 0 : (subtotal > 0 ? standardShippingFee : 0);
  const grandTotal = subtotal + shippingFee;
  const estimatedProfit = Math.max(0, subtotal - baseCost);

  return {
    subtotal: Math.round(subtotal),
    shippingFee,
    grandTotal: Math.round(grandTotal),
    estimatedProfit: Math.round(estimatedProfit),
    formattedSubtotal: formatINR(subtotal),
    formattedShipping: shippingFee === 0 ? "FREE" : formatINR(shippingFee),
    formattedGrandTotal: formatINR(grandTotal),
    formattedProfit: formatINR(estimatedProfit)
  };
}
