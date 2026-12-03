import React, { useState } from 'react';
import { Copy, MapPin, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  PcbQuoteBreakdown,
  PcbSpecs,
  ShippingAddress,
  buildUPIPaymentUri,
  getUpiQrCodeImageUrl
} from '../../../services/ecommerce';
import type { PcbCloudUploadState } from './PcbConfiguratorCard';

const MERCHANT_VPA = 'arc.electronics@upi';
const QTY_PRESETS = [5, 10, 20, 50, 100];

interface PcbCheckoutCardProps {
  user: any;
  specs: PcbSpecs;
  productionReady: boolean;
  uploadState: PcbCloudUploadState;
  quote: PcbQuoteBreakdown | null;
  quoteLoading: boolean;
  quoteError: string | null;
  onRetryQuote: () => void;
  onQuantityChange: (qty: number) => void;
  savedAddresses: ShippingAddress[];
  selectedAddrId: string;
  onSelectAddrId: (id: string) => void;
  showAddrForm: boolean;
  onToggleAddrForm: () => void;
  addrForm: Partial<ShippingAddress>;
  onAddrFormChange: React.Dispatch<React.SetStateAction<Partial<ShippingAddress>>>;
  paymentMethod: 'razorpay' | 'upi';
  onPaymentMethodChange: (method: 'razorpay' | 'upi') => void;
  upiRef: string;
  onUpiRefChange: (ref: string) => void;
  submitting: boolean;
  submitStatus: string | null;
  submitError: string | null;
  onSubmitOrder: () => void;
}

export const PcbCheckoutCard: React.FC<PcbCheckoutCardProps> = ({
  user,
  specs,
  productionReady,
  uploadState,
  quote,
  quoteLoading,
  quoteError,
  onRetryQuote,
  onQuantityChange,
  savedAddresses,
  selectedAddrId,
  onSelectAddrId,
  showAddrForm,
  onToggleAddrForm,
  addrForm,
  onAddrFormChange,
  paymentMethod,
  onPaymentMethodChange,
  upiRef,
  onUpiRefChange,
  submitting,
  submitStatus,
  submitError,
  onSubmitOrder
}) => {
  const [copiedVpa, setCopiedVpa] = useState(false);

  const upiUri = quote
    ? buildUPIPaymentUri({
        merchantVPA: MERCHANT_VPA,
        merchantName: 'Arc Electronics',
        amount: quote.totalInr,
        orderId: `PCB-${Date.now().toString().slice(-6)}`,
        note: `PCB ${specs.boardName || 'Order'}`
      })
    : '';

  const isUploading = uploadState === 'uploading';
  const canPlaceOrder =
    !submitting &&
    !isUploading &&
    productionReady &&
    (user ? Boolean(quote) : true);

  return (
    <div className="bg-card rounded-2xl p-5 sm:p-6 space-y-5 shadow-card">
      {/* Quantity & Price Row */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-text-primary">Quantity (pcs)</span>
          {quoteLoading && <RefreshCw className="w-3.5 h-3.5 animate-spin text-sky-400" />}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {QTY_PRESETS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => onQuantityChange(q)}
              className={`px-4 py-2 rounded-lg text-xs font-bold border-0 cursor-pointer tabular-nums transition-colors ${
                specs.quantity === q
                  ? 'bg-[#2563EB] text-white'
                  : 'bg-elevated text-text-secondary hover:bg-elevated-hover hover:text-text-primary'
              }`}
            >
              {q}
            </button>
          ))}
          <input
            type="number"
            min={5}
            max={1000}
            value={specs.quantity}
            onChange={(e) => {
              const v = Math.max(5, Math.min(1000, Number(e.target.value) || 5));
              onQuantityChange(v);
            }}
            className="w-24 bg-elevated text-text-primary px-3 py-2 rounded-lg border-0 text-xs tabular-nums focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>

        {quoteError ? (
          <div className="bg-elevated rounded-xl p-3.5 flex items-center justify-between gap-3 text-xs">
            <span className="text-red-400">{quoteError}</span>
            <button
              type="button"
              onClick={onRetryQuote}
              className="px-3 py-1.5 rounded-lg bg-card hover:bg-card-hover text-text-primary font-semibold border-0 cursor-pointer whitespace-nowrap shrink-0"
            >
              Retry
            </button>
          </div>
        ) : quote ? (
          <div className="space-y-2 text-xs bg-elevated rounded-xl p-4 tabular-nums">
            <div className="flex justify-between text-text-secondary">
              <span>Engineering & CAM</span>
              <span className="text-text-primary font-mono">₹{quote.engineeringFeeInr}</span>
            </div>
            <div className="flex justify-between text-text-secondary">
              <span>
                Fabrication ({quote.areaSqCm} cm² × {specs.quantity} pcs)
              </span>
              <span className="text-text-primary font-mono">₹{quote.fabricationInr}</span>
            </div>
            <div className="flex justify-between text-text-secondary">
              <span>Shipping</span>
              <span className="text-emerald-400 font-mono">
                {quote.shippingFeeInr === 0 ? 'FREE' : `₹${quote.shippingFeeInr}`}
              </span>
            </div>
            <div className="flex justify-between items-baseline pt-2.5 border-t border-white/[0.08] font-bold">
              <span className="text-text-primary">
                Total ({quote.estimatedDispatchDays}-day dispatch)
              </span>
              <span className="text-lg font-mono text-text-primary">₹{quote.totalInr}</span>
            </div>
          </div>
        ) : null}
      </div>

      {/* Delivery Address */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-bold text-text-primary flex items-center gap-1.5">
            <MapPin className="w-3.5 h-3.5 text-sky-400" />
            Delivery Address
          </span>
          {savedAddresses.length > 0 && (
            <button
              type="button"
              onClick={onToggleAddrForm}
              className="text-[11px] text-sky-400 bg-transparent border-0 cursor-pointer"
            >
              {showAddrForm ? 'Use Saved' : 'New Address'}
            </button>
          )}
        </div>

        {!showAddrForm && savedAddresses.length > 0 ? (
          <div className="space-y-1.5 max-h-32 overflow-y-auto custom-scrollbar">
            {savedAddresses.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => onSelectAddrId(a.id)}
                className={`w-full text-left p-3 rounded-xl text-xs border-0 cursor-pointer ${
                  selectedAddrId === a.id
                    ? 'bg-[#222834] text-text-primary'
                    : 'bg-elevated text-text-secondary'
                }`}
              >
                <div className="font-bold text-text-primary">
                  {a.fullName} · {a.phone}
                </div>
                <div className="text-[11px] text-text-secondary truncate">
                  {a.addressLine1}, {a.city} - {a.pincode}
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <input
              placeholder="Full Name"
              value={addrForm.fullName || ''}
              onChange={(e) => onAddrFormChange((p) => ({ ...p, fullName: e.target.value }))}
              className="bg-elevated text-text-primary px-3 py-2.5 rounded-xl border-0 focus:outline-none"
            />
            <input
              placeholder="Phone"
              value={addrForm.phone || ''}
              onChange={(e) => onAddrFormChange((p) => ({ ...p, phone: e.target.value }))}
              className="bg-elevated text-text-primary px-3 py-2.5 rounded-xl border-0 focus:outline-none"
            />
            <input
              placeholder="Street Address"
              value={addrForm.addressLine1 || ''}
              onChange={(e) => onAddrFormChange((p) => ({ ...p, addressLine1: e.target.value }))}
              className="col-span-2 bg-elevated text-text-primary px-3 py-2.5 rounded-xl border-0 focus:outline-none"
            />
            <input
              placeholder="City"
              value={addrForm.city || ''}
              onChange={(e) => onAddrFormChange((p) => ({ ...p, city: e.target.value }))}
              className="bg-elevated text-text-primary px-3 py-2.5 rounded-xl border-0 focus:outline-none"
            />
            <input
              placeholder="Pincode"
              value={addrForm.pincode || ''}
              onChange={(e) => onAddrFormChange((p) => ({ ...p, pincode: e.target.value }))}
              className="bg-elevated text-text-primary px-3 py-2.5 rounded-xl border-0 focus:outline-none"
            />
          </div>
        )}
      </div>

      {/* Payment Method */}
      <div className="grid grid-cols-2 gap-2.5 text-xs">
        <button
          type="button"
          onClick={() => onPaymentMethodChange('razorpay')}
          className={`py-2.5 rounded-xl font-bold border-0 cursor-pointer transition-colors ${
            paymentMethod === 'razorpay'
              ? 'bg-[#2563EB] text-white'
              : 'bg-elevated text-text-secondary hover:text-text-primary'
          }`}
        >
          Razorpay Checkout
        </button>
        <button
          type="button"
          onClick={() => onPaymentMethodChange('upi')}
          className={`py-2.5 rounded-xl font-bold border-0 cursor-pointer transition-colors ${
            paymentMethod === 'upi'
              ? 'bg-[#2563EB] text-white'
              : 'bg-elevated text-text-secondary hover:text-text-primary'
          }`}
        >
          UPI QR Direct
        </button>
      </div>

      {paymentMethod === 'upi' && quote && (
        <div className="bg-elevated rounded-xl p-3 flex items-center gap-3 text-xs">
          <img
            src={getUpiQrCodeImageUrl(upiUri, 120)}
            alt="UPI QR"
            className="w-20 h-20 rounded-lg bg-white p-1 shrink-0"
          />
          <div className="flex-1 space-y-1.5 min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-text-primary truncate">{MERCHANT_VPA}</span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(MERCHANT_VPA);
                  setCopiedVpa(true);
                  setTimeout(() => setCopiedVpa(false), 1800);
                }}
                className="text-sky-400 bg-transparent border-0 cursor-pointer p-0.5"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
              {copiedVpa && <span className="text-[10px] text-emerald-400">Copied</span>}
            </div>
            <input
              placeholder="UTR / UPI Reference ID"
              value={upiRef}
              onChange={(e) => onUpiRefChange(e.target.value)}
              className="w-full bg-card text-text-primary px-2.5 py-1.5 rounded-lg border-0 text-xs focus:outline-none"
            />
          </div>
        </div>
      )}

      {submitError && <p className="text-xs text-red-400">{submitError}</p>}
      {submitStatus && <p className="text-xs text-sky-400">{submitStatus}</p>}

      {/* Primary Bottom Place Order CTA */}
      <button
        type="button"
        onClick={onSubmitOrder}
        disabled={!canPlaceOrder}
        className="w-full py-3.5 rounded-xl bg-[#2563EB] hover:bg-blue-500 text-white text-sm font-bold border-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-2 transition-colors"
      >
        <ShieldCheck className="w-4 h-4" />
        <span>
          {!user
            ? 'Sign In & Place Order'
            : !productionReady
              ? 'Complete Production Files Required'
              : isUploading
                ? 'Uploading to Arc Cloud...'
                : submitting
                  ? 'Processing Order...'
                  : quote
                    ? `Place Order · ₹${quote.totalInr}`
                    : 'Calculating Quote...'}
        </span>
      </button>
    </div>
  );
};
