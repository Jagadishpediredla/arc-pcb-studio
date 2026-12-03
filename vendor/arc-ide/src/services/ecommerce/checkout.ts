/**
 * Arc Electronics Checkout & Shopify Permalink Engine
 * 100% Platform-agnostic (Web, Mobile Expo, Desktop).
 */

import { ShippingAddress, StoredOrderItem } from "./types";

export interface QuartzPermalinkOptions {
  masterEmail?: string;
  defaultCountry?: string;
}

/**
 * Builds the exact Quartz Components Shopify Cart Permalink
 * Pre-populating:
 * - Line items & variant IDs
 * - Recipient name, street, city, state, pin, phone
 * - Master reseller email
 */
export function buildQuartzPermalink(
  items: StoredOrderItem[],
  shippingAddress: ShippingAddress,
  options: QuartzPermalinkOptions = {}
): string {
  const masterEmail = options.masterEmail || "orders@arcelectronics.com";
  const country = options.defaultCountry || "India";

  // Build variant line items: {variantId}:{qty},{variantId}:{qty}
  const lineParts = items
    .filter(it => it.variantId || it.id)
    .map(it => {
      const cleanId = it.variantId && /^\d+$/.test(it.variantId) ? it.variantId : it.id;
      return `${cleanId}:${it.qty || 1}`;
    })
    .join(",");

  const nameParts = (shippingAddress.fullName || "Valued Customer").trim().split(/\s+/);
  const firstName = nameParts[0] || "Customer";
  const lastName = nameParts.length > 1 ? nameParts.slice(1).join(" ") : ".";

  const params = new URLSearchParams();
  params.set("checkout[email]", masterEmail);
  params.set("checkout[shipping_address][first_name]", firstName);
  params.set("checkout[shipping_address][last_name]", lastName);
  params.set("checkout[shipping_address][phone]", shippingAddress.phone || "");
  params.set("checkout[shipping_address][address1]", shippingAddress.addressLine1 || "");
  if (shippingAddress.addressLine2) {
    params.set("checkout[shipping_address][address2]", shippingAddress.addressLine2);
  }
  params.set("checkout[shipping_address][city]", shippingAddress.city || "");
  params.set("checkout[shipping_address][province]", shippingAddress.state || "");
  params.set("checkout[shipping_address][zip]", shippingAddress.pincode || "");
  params.set("checkout[shipping_address][country]", country);

  return `https://quartzcomponents.com/cart/${lineParts}?${params.toString()}`;
}

/**
 * Builds a universal UPI Payment URI for mobile apps and QR code generation.
 * Format: upi://pay?pa={vpa}&pn={name}&am={amount}&cu=INR&tn={transactionNote}
 */
export function buildUPIPaymentUri(
  vpa: string,
  payeeName: string,
  amount: number,
  orderId: string
): string {
  const cleanVpa = encodeURIComponent(vpa.trim());
  const cleanName = encodeURIComponent(payeeName.trim());
  const cleanNote = encodeURIComponent(`ArcOrder-${orderId}`);
  return `upi://pay?pa=${cleanVpa}&pn=${cleanName}&am=${amount}&cu=INR&tn=${cleanNote}`;
}

/**
 * Dynamic QR Code Generator URL for UPI payments
 */
export function getUpiQrCodeImageUrl(upiUri: string, size: number = 200): string {
  return `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&data=${encodeURIComponent(upiUri)}`;
}
