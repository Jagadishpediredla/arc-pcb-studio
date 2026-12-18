/**
 * Arc Electronics Core Types
 * 100% Platform-agnostic TypeScript definitions reusable across:
 * - Arc IDE (Desktop / Tauri)
 * - Arc Landing Page (Web / Next.js / Vite)
 * - Arc Mobile (React Native / Expo)
 * - Arc Master (Admin Console)
 */

export interface ShippingAddress {
  id: string;
  country?: string;       // Country/region (e.g. 'India')
  firstName?: string;     // First name
  lastName?: string;      // Last name
  fullName: string;       // Combined or single Name
  phone: string;          // Phone number
  addressLine1: string;   // Address (Street / Flat / House)
  addressLine2?: string;  // Apartment, suite, unit, etc (optional)
  landmark?: string;
  city: string;           // City
  state: string;          // State
  pincode: string;        // PIN code
  isDefault?: boolean;
}

export interface UserEcommerceProfile {
  uid: string;
  displayName: string | null;
  email: string | null;
  photoURL: string | null;
  phone?: string;
  gstin?: string;
  deliveryNotes?: string;
  updatedAt?: string;
}

export interface CompactCartItem {
  id: string;        // Product ID or handle
  vId?: string;      // Variant ID
  qty: number;       // Quantity
  price?: number;    // Optional cached price in ₹
}

export interface CompactOrderItem {
  id: string;        // Product ID or handle
  vId?: string;      // Variant ID
  qty: number;       // Quantity
  price: number;     // Numeric price in ₹
  title?: string;    // Hydrated on demand via Shopify
  image?: string;    // Hydrated on demand via Shopify
  handle?: string;   // SEO handle
}

export interface CompactOrder {
  orderId: string;
  userId: string;
  userEmail?: string;
  userDisplayName?: string;
  name: string;
  phone: string;
  pin: string;
  city: string;
  state?: string;
  addr: string;
  date: string;
  dateStr?: string;
  total: number;
  subtotal?: number;
  shippingFee?: number;
  baseCostTotal?: number;
  markupProfit?: number;
  paymentStatus: 'PAID_AWAITING_FULFILLMENT' | 'FULFILLED' | 'CANCELLED';
  status?: string;
  quartzOrderNumber?: string;
  shopifyOrderNumber?: string;
  awb?: string;
  courier?: string;
  items: CompactOrderItem[];
  fulfilledAt?: string;
  completedAt?: string;
}

export interface StoredOrderItem {
  id: string;
  variantId?: string;
  sku?: string;
  title: string;
  price: string;
  numericPrice: number;
  baseNumericPrice?: number;
  qty: number;
  image: string;
  link?: string;
}

export interface StoredOrder {
  orderId: string;
  shopifyOrderNumber: string;
  quartzOrderNumber?: string;
  date: string;
  dateStr?: string;
  total: number;
  subtotal: number;
  shippingFee: number;
  baseCostTotal?: number;
  markupProfit?: number;
  status: 'Order Placed' | 'In Transit' | 'Out for Delivery' | 'Delivered' | 'Cancelled';
  courier?: string;
  awb?: string;
  shippingAddress: ShippingAddress;
  items: StoredOrderItem[];
  fulfilledAt?: string;
  completedAt?: string;
  trackingHistory?: {
    timestamp: string;
    location: string;
    status: string;
  }[];
  orderType?: 'components' | 'pcb_manufacturing' | string;
  pcbSpecs?: PcbSpecs;
  pcbQuote?: PcbQuoteBreakdown;
  pcbStages?: PcbManufacturingStage[];
  pcbFileId?: string;
  pcbFileName?: string;
}

export interface FulfillmentOrder extends StoredOrder {
  userId: string;
  userEmail?: string;
  userDisplayName?: string;
  phone?: string;
  paymentStatus: 'PAID_AWAITING_FULFILLMENT' | 'FULFILLED' | 'CANCELLED';
  paymentMethod?: string;
  paymentRef?: string;
  quartzPlacedAt?: string;
}

export interface UserOrderStats {
  userId: string;
  name: string;
  email: string;
  phone: string;
  city: string;
  orderCount: number;
  totalSpent: number;
  lastOrderDate: string;
}

export interface ComponentOrderStats {
  id: string;
  variantId?: string;
  title: string;
  image: string;
  totalQuantity: number;
  totalRevenue: number;
  unitPrice: number;
  orderOccurrences: number;
}

export interface TrackingScan {
  timestamp: string;
  location: string;
  details: string;
}

export interface LiveTrackingResult {
  success: boolean;
  orderNumber?: string;
  courier?: string;
  awb?: string;
  currentStatus?: string;
  scans?: TrackingScan[];
  raw?: any;
  error?: string;
}

export interface PriceBreakdown {
  raw: string | number;
  numeric: number;
  baseNumeric: number;
  profitNumeric: number;
  formatted: string;
  baseFormatted: string;
}

export interface GeolocationResult {
  country?: string;
  addressLine1: string;
  addressLine2?: string;
  landmark?: string;
  city: string;
  district?: string;
  state: string;
  pincode: string;
  accuracyMeters?: number;
  source?: string;
}

export interface PcbSpecs {
  boardName: string;
  widthMm: number;
  heightMm: number;
  layers: number;
  quantity: number;
  thicknessMm: number;
  copperWeightOz: number;
  surfaceFinish: 'HASL_LF' | 'ENIG' | 'OSP' | string;
  solderMask: string;
  silkscreen: 'White' | 'Black' | string;
  smtAssembly: 'none' | 'top' | 'both' | string;
  smtComponentCount: number;
  leadTime: 'standard' | 'express' | string;
  fileId?: string;
  fileName?: string;
  fileSizeBytes?: number;
  fileSha256?: string;
  r2Bucket?: string;
  r2ObjectKey?: string;
  storageLocation?: string;
  detectedFiles?: string[];
  source?: 'ecad_direct' | 'web_upload' | string;
  notes?: string;
}

export interface PcbQuoteBreakdown {
  quoteId: string;
  currency: string;
  areaSqCm: number;
  engineeringFeeInr: number;
  fabricationInr: number;
  smtAssemblyInr: number;
  expressFeeInr: number;
  subtotalInr: number;
  shippingFeeInr: number;
  totalInr: number;
  unitPriceInr: number;
  baseCostInr: number;
  markupProfitInr: number;
  estimatedDispatchDays: number;
}

export interface PcbManufacturingStage {
  key: string;
  label: string;
  status: 'completed' | 'active' | 'pending' | string;
  timestamp?: string;
  location?: string;
  details?: string;
}

export interface PcbUploadedFileMeta {
  fileId: string;
  userId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  storageBackend?: string;
  r2Bucket?: string;
  r2ObjectKey?: string;
  storageLocation?: string;
  uploadMode?: string;
  status?: string;
  downloadUrl?: string;
  detectedFiles?: string[];
  detectedLayers?: number;
  widthMm?: number;
  heightMm?: number;
  uploadedAt: string;
}

export interface PcbTrackResponse {
  orderId: string;
  status: string;
  paymentStatus: string;
  fulfillmentStage: string;
  courier?: string;
  awb?: string;
  pcbSpecs?: PcbSpecs;
  pcbQuote?: PcbQuoteBreakdown;
  pcbStages?: PcbManufacturingStage[];
  date: string;
}
