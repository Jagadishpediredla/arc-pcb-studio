import {
  buildPcbAuthHeaders as buildPcbHeaders,
  MAX_PCB_UPLOAD_BYTES,
  type PcbInspectionResult
} from "./pcbInspection";
/**
 * Custom PCB Fabrication & SMT Assembly Service Client (Arc IDE)
 * Zero-dependency ZIP / Gerber / KiCad inspector + Server-authoritative Quote & Order APIs
 * + Direct Circuit/ECAD handoff buffer
 */
import { getActiveCloudBaseUrl } from "./rtdbCommon";
import {
  PcbQuoteBreakdown,
  PcbSpecs,
  PcbTrackResponse,
  PcbUploadedFileMeta,
  ShippingAddress,
  StoredOrder
} from "./types";

export const DEFAULT_PCB_SPECS: PcbSpecs = {
  boardName: "",
  widthMm: 80,
  heightMm: 60,
  layers: 2,
  quantity: 10,
  thicknessMm: 1.6,
  copperWeightOz: 1.0,
  surfaceFinish: "HASL_LF",
  solderMask: "Green",
  silkscreen: "White",
  smtAssembly: "none",
  smtComponentCount: 0,
  leadTime: "standard",
  source: "web_upload"
};

export {
  consumePendingArcPcbHandoff,
  ensureRazorpaySdkLoaded,
  inspectPcbBytes,
  inspectPcbBytesAsync,
  inspectPcbFile,
  MAX_PCB_UPLOAD_BYTES,
  MAX_PCB_DIRECT_UPLOAD_BYTES,
  MAX_PCB_PROXY_UPLOAD_BYTES,
  setPendingArcPcbHandoff,
  type PcbInspectionResult,
  type PcbProductionCheckItem,
  type PendingArcPcbHandoff
} from "./pcbInspection";

export async function fetchPcbQuote(specs: PcbSpecs): Promise<PcbQuoteBreakdown> {
  const res = await fetch(`${getActiveCloudBaseUrl()}/v1/ecommerce/pcb/quote`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(specs)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to calculate PCB quote (${res.status})`);
  return data as PcbQuoteBreakdown;
}

export async function uploadPcbArtifact(params: {
  file?: File;
  fileName?: string;
  bytes?: Uint8Array;
  inspection?: PcbInspectionResult;
  uid: string;
  token?: string;
  email?: string;
}): Promise<PcbUploadedFileMeta> {
  const { file, fileName, bytes, inspection, uid, token, email } = params;
  const headers = buildPcbHeaders(uid, token, email);
  const targetName = file?.name || fileName || "pcb_package.zip";

  let payloadBlob: File | Blob;
  if (file) {
    payloadBlob = file;
  } else if (bytes && fileName) {
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    payloadBlob = new Blob([ab], { type: "application/zip" });
  } else {
    throw new Error("No PCB file selected to upload");
  }

  if (payloadBlob.size <= 0 || payloadBlob.size > MAX_PCB_UPLOAD_BYTES) {
    throw new Error("PCB package must be between 1 byte and 30 MB");
  }

  const form = new FormData();
  form.append("file", payloadBlob, targetName);
  if (inspection?.detectedLayers) {
    form.append("detectedLayers", String(inspection.detectedLayers));
  }
  if (inspection?.widthMm) {
    form.append("widthMm", String(inspection.widthMm));
  }
  if (inspection?.heightMm) {
    form.append("heightMm", String(inspection.heightMm));
  }
  if (inspection?.includedFiles?.length) {
    form.append("detectedFiles", JSON.stringify(inspection.includedFiles.slice(0, 32)));
  }

  const res = await fetch(`${getActiveCloudBaseUrl()}/v1/ecommerce/pcb/upload`, {
    method: "POST",
    headers,
    body: form
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Arc Cloud upload failed (${res.status})`);
  if (inspection && !data.detectedFiles) data.detectedFiles = inspection.includedFiles;
  return data as PcbUploadedFileMeta;
}

export async function createPcbRazorpayOrder(params: {
  specs: PcbSpecs;
  address: ShippingAddress;
  amountPaise: number;
  uid: string;
  email?: string;
  token?: string;
}): Promise<{ order_id: string; amount: number; currency: string; key_id: string; verified_total: number }> {
  const res = await fetch(`${getActiveCloudBaseUrl()}/v1/ecommerce/razorpay/create-order`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...buildPcbHeaders(params.uid, params.token, params.email)
    },
    body: JSON.stringify({
      amount: params.amountPaise,
      currency: "INR",
      receipt: `pcb_${Date.now().toString().slice(-8)}`,
      pcbSpecs: params.specs,
      shippingAddress: params.address,
      notes: { order_type: "pcb_manufacturing", board_name: params.specs.boardName }
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to initiate Razorpay PCB order (${res.status})`);
  return data;
}

export async function verifyPcbRazorpayOrder(params: {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
  specs: PcbSpecs;
  quote: PcbQuoteBreakdown;
  address: ShippingAddress;
  uid: string;
  email?: string;
  token?: string;
}): Promise<StoredOrder> {
  const now = new Date();
  const provisionalOrderId = `PCB-ARC-${now.getTime().toString().slice(-6)}`;
  const orderPayload: Partial<StoredOrder> & Record<string, any> = {
    orderId: provisionalOrderId,
    shopifyOrderNumber: provisionalOrderId,
    quartzOrderNumber: provisionalOrderId,
    userId: params.uid,
    userEmail: params.email || "",
    name: params.address.fullName,
    phone: params.address.phone,
    addr: `${params.address.addressLine1} ${params.address.addressLine2 || ""}`.trim(),
    city: params.address.city,
    state: params.address.state,
    pin: params.address.pincode,
    date: now.toISOString(),
    total: params.quote.totalInr,
    subtotal: params.quote.subtotalInr,
    shippingFee: params.quote.shippingFeeInr,
    baseCostTotal: params.quote.baseCostInr,
    markupProfit: params.quote.markupProfitInr,
    orderType: "pcb_manufacturing",
    pcbSpecs: params.specs,
    pcbQuote: params.quote,
    pcbFileId: params.specs.fileId,
    pcbFileName: params.specs.fileName,
    shippingAddress: params.address,
    items: [
      {
        id: provisionalOrderId,
        variantId: params.specs.fileId || "custom-pcb",
        title: `${params.specs.boardName} (${params.specs.layers}L · ${params.specs.widthMm}×${params.specs.heightMm}mm · Qty ${params.specs.quantity})`,
        price: `₹${params.quote.subtotalInr}`,
        numericPrice: params.quote.subtotalInr,
        qty: 1,
        image: "/categories/pcb_services.jpg"
      }
    ]
  };

  const res = await fetch(`${getActiveCloudBaseUrl()}/v1/ecommerce/razorpay/verify-payment`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...buildPcbHeaders(params.uid, params.token, params.email)
    },
    body: JSON.stringify({
      razorpay_order_id: params.razorpay_order_id,
      razorpay_payment_id: params.razorpay_payment_id,
      razorpay_signature: params.razorpay_signature,
      order: orderPayload
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Payment verification failed (${res.status})`);
  const confirmed = (data.order || orderPayload) as StoredOrder;
  return {
    ...confirmed,
    shopifyOrderNumber: confirmed.shopifyOrderNumber || confirmed.quartzOrderNumber || confirmed.orderId || provisionalOrderId,
    shippingAddress: confirmed.shippingAddress || params.address
  };
}

export async function createPcbUpiOrder(params: {
  specs: PcbSpecs;
  address: ShippingAddress;
  paymentRef: string;
  uid: string;
  email?: string;
  token?: string;
}): Promise<StoredOrder> {
  const res = await fetch(`${getActiveCloudBaseUrl()}/v1/ecommerce/pcb/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...buildPcbHeaders(params.uid, params.token, params.email)
    },
    body: JSON.stringify({
      pcbSpecs: params.specs,
      shippingAddress: params.address,
      paymentMethod: "upi",
      paymentRef: params.paymentRef
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to create PCB order (${res.status})`);
  return {
    ...(data as StoredOrder),
    shopifyOrderNumber: data.shopifyOrderNumber || data.quartzOrderNumber || data.orderId,
    shippingAddress: data.shippingAddress || params.address
  };
}

export async function fetchUserPcbOrders(uid: string, token?: string): Promise<StoredOrder[]> {
  const res = await fetch(`${getActiveCloudBaseUrl()}/v1/ecommerce/pcb/orders`, {
    method: "GET",
    headers: { Accept: "application/json", ...buildPcbHeaders(uid, token) }
  });
  if (!res.ok) return [];
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? (data as StoredOrder[]) : [];
}

export async function trackPcbOrder(orderId: string, uid: string, token?: string): Promise<PcbTrackResponse> {
  const res = await fetch(
    `${getActiveCloudBaseUrl()}/v1/ecommerce/pcb/track?orderId=${encodeURIComponent(orderId)}`,
    {
      method: "GET",
      headers: { Accept: "application/json", ...buildPcbHeaders(uid, token) }
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Could not locate PCB order (${res.status})`);
  return data as PcbTrackResponse;
}
