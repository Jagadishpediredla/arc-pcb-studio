import React, { useState } from 'react';
import {
  ArrowLeft,
  Check,
  MapPin,
  Pencil,
  Trash2,
  Plus,
  CreditCard,
  QrCode,
  AlertCircle,
} from 'lucide-react';
import {
  ShippingAddress,
  StoredOrder,
  buildUPIPaymentUri,
  getUpiQrCodeImageUrl,
  lookupPincode,
} from '../../../services/ecommerce';
import { CartItem } from './storefrontTypes';

interface StorefrontCheckoutModalProps {
  isCheckoutOpen: boolean;
  onClose: () => void;
  onBackToCart?: () => void;
  cart?: CartItem[];
  cartSubtotal?: number;
  shippingFee?: number;
  orderPlacedSuccess: StoredOrder | null;
  setOrderPlacedSuccess: (val: StoredOrder | null) => void;
  setIsOrdersOpen: (val: boolean) => void;
  savedAddresses: ShippingAddress[];
  selectedAddressId: string;
  setSelectedAddressId: (val: string) => void;
  isAddressFormOpen: boolean;
  setIsAddressFormOpen: (val: boolean) => void;
  editingAddressId: string | null;
  setEditingAddressId: (val: string | null) => void;
  addressForm: Partial<ShippingAddress>;
  setAddressForm: React.Dispatch<React.SetStateAction<Partial<ShippingAddress>>>;
  handleGpsAutofill: () => void;
  isLocatingGps: boolean;
  gpsStatusText: string;
  handleEditAddress: (addr: ShippingAddress) => void;
  handleDeleteAddress: (id: string) => void;
  handleSaveAddress: () => Promise<boolean> | void;
  paymentError: string | null;
  setPaymentError?: (val: string | null) => void;
  checkoutPaymentMethod: 'razorpay' | 'upi';
  setCheckoutPaymentMethod: (val: 'razorpay' | 'upi') => void;
  cartTotal: number;
  MERCHANT_VPA: string;
  copyVpaToClipboard: () => void;
  copiedVpa: boolean;
  isPlacingOrder: boolean;
  shortPaymentId?: string;
  paymentTimeRemaining?: number;
  isPaymentCancelled?: boolean;
  handleCancelPayment?: () => void;
  handleRazorpayCheckout: () => Promise<void>;
  handlePlaceOrder: () => Promise<void>;
}

export const StorefrontCheckoutModal: React.FC<StorefrontCheckoutModalProps> = ({
  isCheckoutOpen,
  onClose,
  onBackToCart,
  cart = [],
  cartSubtotal,
  shippingFee = 0,
  orderPlacedSuccess,
  setOrderPlacedSuccess,
  setIsOrdersOpen,
  savedAddresses,
  selectedAddressId,
  setSelectedAddressId,
  isAddressFormOpen,
  setIsAddressFormOpen,
  editingAddressId,
  setEditingAddressId,
  addressForm,
  setAddressForm,
  handleGpsAutofill,
  isLocatingGps,
  gpsStatusText,
  handleEditAddress,
  handleDeleteAddress,
  handleSaveAddress,
  paymentError,
  checkoutPaymentMethod,
  setCheckoutPaymentMethod,
  cartTotal,
  MERCHANT_VPA,
  isPlacingOrder,
  isPaymentCancelled = false,
  handleCancelPayment,
  handleRazorpayCheckout,
  handlePlaceOrder,
}) => {
  const [isLookingUpPin, setIsLookingUpPin] = useState(false);

  if (!isCheckoutOpen) return null;

  const effectiveSubtotal = typeof cartSubtotal === 'number' ? cartSubtotal : cartTotal;

  const handlePincodeChange = async (rawPin: string) => {
    const clean = rawPin.replace(/\D/g, '').slice(0, 6);
    setAddressForm((prev) => ({ ...prev, pincode: clean }));
    if (clean.length === 6) {
      setIsLookingUpPin(true);
      try {
        const info = await lookupPincode(clean);
        if (info) {
          setAddressForm((prev) => ({
            ...prev,
            pincode: clean,
            city: info.city || info.district || prev.city || '',
            state: info.state || prev.state || '',
          }));
        }
      } catch {
        // Non-fatal lookup failure
      } finally {
        setIsLookingUpPin(false);
      }
    }
  };

  return (
    <div className="w-full min-h-screen bg-app text-text-primary flex flex-col font-sans select-none">
      {/* Full-Screen Top Navigation Bar with Back to Cart Button */}
      <div className="sticky top-0 z-30 bg-app px-4 sm:px-8 py-3.5 flex items-center justify-between shadow-card">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBackToCart || onClose}
            className="w-9 h-9 rounded-lg bg-card hover:bg-elevated text-text-secondary hover:text-text-primary flex items-center justify-center transition-colors border-0 cursor-pointer shadow-card"
            title="Back to Cart"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <h1 className="text-sm sm:text-base font-bold text-text-primary tracking-tight leading-none">
              Checkout
            </h1>
            <span className="text-[11px] text-text-secondary font-medium">
              Delivery & Payment
            </span>
          </div>
        </div>

        {/* Step Indicator: 1. Cart -> 2. Checkout */}
        <div className="hidden sm:flex items-center gap-2 text-xs font-semibold">
          <button
            type="button"
            onClick={onBackToCart || onClose}
            className="px-2.5 py-1 rounded-lg bg-card hover:bg-elevated text-text-secondary hover:text-text-primary border-0 cursor-pointer transition-colors"
          >
            1. Cart
          </button>
          <span className="text-text-tertiary">→</span>
          <span className="px-2.5 py-1 rounded-lg bg-elevated text-text-primary">
            2. Checkout
          </span>
        </div>
      </div>

      {/* Main Content Container */}
      <div className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-8 py-6">
        {orderPlacedSuccess ? (
          <div className="max-w-lg mx-auto p-6 rounded-[12px] bg-card shadow-card text-center space-y-4 my-6">
            <div className="w-12 h-12 rounded-xl bg-emerald-500/20 text-accent-emerald flex items-center justify-center mx-auto">
              <Check className="w-6 h-6" />
            </div>
            <h4 className="text-base font-bold text-text-primary">Order Confirmed</h4>
            <p className="text-xs text-text-secondary">
              Order <strong className="text-text-primary font-mono">{orderPlacedSuccess.shopifyOrderNumber}</strong> has been placed.
            </p>
            <div className="p-3.5 rounded-lg bg-panel text-left text-xs space-y-1.5">
              <div className="flex justify-between">
                <span className="text-text-secondary">Amount Paid</span>
                <span className="text-accent-emerald font-bold font-mono">₹{orderPlacedSuccess.total}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-text-secondary">Mobile</span>
                <span className="text-text-primary font-mono">{orderPlacedSuccess.shippingAddress.phone}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-text-secondary">PIN Code</span>
                <span className="text-text-primary font-mono">{orderPlacedSuccess.shippingAddress.pincode}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setOrderPlacedSuccess(null);
                onClose();
                setIsOrdersOpen(true);
              }}
              className="h-9 px-5 rounded-lg bg-primary hover:bg-primary-hover text-on-primary font-bold text-xs border-0 cursor-pointer transition-colors shadow-card"
            >
              View Orders
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
            {/* Left Column: Delivery Address & Payment Selection */}
            <div className="lg:col-span-2 space-y-5">
              {/* 1. Delivery Address Box */}
              <div className="p-5 rounded-[12px] bg-card shadow-card space-y-4 border-0">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-text-primary">
                    Delivery Address
                  </span>
                  <button
                    type="button"
                    onClick={handleGpsAutofill}
                    disabled={isLocatingGps}
                    className="h-8 px-3 rounded-lg bg-elevated hover:bg-elevated-hover text-xs text-text-primary flex items-center gap-1.5 font-semibold border-0 cursor-pointer transition-colors"
                  >
                    <MapPin className="w-3.5 h-3.5 text-primary-bright" />
                    <span>{gpsStatusText || (isLocatingGps ? 'Locating...' : 'Select Location')}</span>
                  </button>
                </div>

                {/* Saved Addresses List */}
                {savedAddresses.length > 0 && !isAddressFormOpen && (
                  <div className="space-y-2.5">
                    {savedAddresses.map((addr) => {
                      const isSelected = selectedAddressId === addr.id;
                      return (
                        <div
                          key={addr.id}
                          onClick={() => setSelectedAddressId(addr.id)}
                          className={`p-3.5 rounded-lg transition-colors cursor-pointer border-0 flex items-start justify-between gap-3 ${
                            isSelected ? 'bg-elevated' : 'bg-panel hover:bg-elevated'
                          }`}
                        >
                          <div className="text-xs space-y-1 flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold text-text-primary">
                                {addr.phone}
                              </span>
                              {isSelected && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-card text-accent-emerald font-semibold">
                                  Selected
                                </span>
                              )}
                            </div>
                            <p className="text-text-secondary line-clamp-2">
                              {addr.addressLine1}
                              {addr.addressLine2 ? `, ${addr.addressLine2}` : ''}, {addr.city}, {addr.state} - {addr.pincode}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleEditAddress(addr);
                              }}
                              className="p-1.5 text-text-secondary hover:text-text-primary rounded-md hover:bg-card border-0 bg-transparent cursor-pointer transition-colors"
                              title="Edit Address"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteAddress(addr.id);
                              }}
                              className="p-1.5 text-text-secondary hover:text-accent-rose rounded-md hover:bg-card border-0 bg-transparent cursor-pointer transition-colors"
                              title="Delete Address"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                    <button
                      type="button"
                      onClick={() => {
                        setAddressForm((prev) => ({
                          ...prev,
                          addressLine1: '',
                          addressLine2: '',
                          city: '',
                          state: '',
                          pincode: '',
                        }));
                        setEditingAddressId(null);
                        setIsAddressFormOpen(true);
                      }}
                      className="h-8 px-3 rounded-lg bg-elevated hover:bg-elevated-hover text-xs text-text-primary font-semibold inline-flex items-center gap-1.5 border-0 cursor-pointer transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Address</span>
                    </button>
                  </div>
                )}

                {/* Streamlined Address Form (Only Mobile Number + Location Selection + Auto-fill PIN/City/State) */}
                {(isAddressFormOpen || savedAddresses.length === 0) && (
                  <div className="p-4 rounded-[10px] bg-panel space-y-3 border-0">
                    {savedAddresses.length > 0 && (
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-text-secondary">
                          {editingAddressId ? 'Edit Address' : 'New Address'}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setIsAddressFormOpen(false);
                            setEditingAddressId(null);
                          }}
                          className="text-[11px] text-text-secondary hover:text-text-primary border-0 bg-transparent cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    )}

                    <div className="space-y-3">
                      {/* 1. Mobile Number */}
                      <div>
                        <label className="text-[11px] text-text-secondary font-medium block mb-1">
                          Mobile Number
                        </label>
                        <input
                          type="tel"
                          placeholder="10-digit mobile number"
                          value={addressForm.phone || ''}
                          onChange={(e) => {
                            const phoneVal = e.target.value;
                            setAddressForm((prev) => ({ ...prev, phone: phoneVal }));
                          }}
                          className="w-full h-9 bg-input rounded-lg px-3 text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none border-0 box-border font-mono"
                        />
                      </div>

                      {/* 2. Delivery Street / Area */}
                      <div>
                        <label className="text-[11px] text-text-secondary font-medium block mb-1">
                          Street Address / Area
                        </label>
                        <input
                          type="text"
                          placeholder="House/Flat No., Building, Street, Area"
                          value={addressForm.addressLine1 || ''}
                          onChange={(e) =>
                            setAddressForm((prev) => ({ ...prev, addressLine1: e.target.value }))
                          }
                          className="w-full h-9 bg-input rounded-lg px-3 text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none border-0 box-border"
                        />
                      </div>

                      {/* 3. PIN Code (auto-fills City & State) + City + State */}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <div>
                          <label className="text-[11px] text-text-secondary font-medium block mb-1">
                            PIN Code {isLookingUpPin ? '(Auto-filling...)' : ''}
                          </label>
                          <input
                            type="text"
                            maxLength={6}
                            placeholder="6-digit PIN"
                            value={addressForm.pincode || ''}
                            onChange={(e) => handlePincodeChange(e.target.value)}
                            className="w-full h-9 bg-input rounded-lg px-3 text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none border-0 box-border font-mono"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] text-text-secondary font-medium block mb-1">
                            City
                          </label>
                          <input
                            type="text"
                            placeholder="Auto-filled from PIN"
                            value={addressForm.city || ''}
                            onChange={(e) =>
                              setAddressForm((prev) => ({ ...prev, city: e.target.value }))
                            }
                            className="w-full h-9 bg-input rounded-lg px-3 text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none border-0 box-border"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] text-text-secondary font-medium block mb-1">
                            State
                          </label>
                          <input
                            type="text"
                            placeholder="Auto-filled from PIN"
                            value={addressForm.state || ''}
                            onChange={(e) =>
                              setAddressForm((prev) => ({ ...prev, state: e.target.value }))
                            }
                            className="w-full h-9 bg-input rounded-lg px-3 text-xs text-text-primary placeholder:text-text-tertiary focus:outline-none border-0 box-border"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="pt-1 flex justify-end">
                      <button
                        type="button"
                        onClick={async () => {
                          await handleSaveAddress();
                        }}
                        className="h-8 px-4 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary font-semibold text-xs border-0 cursor-pointer transition-colors"
                      >
                        Save Address
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* 2. Clean Payment Method Selection */}
              <div className="p-5 rounded-[12px] bg-card shadow-card space-y-3.5 border-0">
                <span className="text-xs font-bold uppercase tracking-wider text-text-primary block">
                  Payment Method
                </span>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setCheckoutPaymentMethod('razorpay')}
                    className={`p-3 rounded-lg text-left border-0 cursor-pointer transition-colors flex items-center justify-between ${
                      checkoutPaymentMethod === 'razorpay'
                        ? 'bg-elevated text-text-primary'
                        : 'bg-panel hover:bg-elevated text-text-secondary'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <CreditCard className="w-4 h-4 text-primary-bright shrink-0" />
                      <span className="text-xs font-semibold text-text-primary">Online Payment</span>
                    </div>
                    {checkoutPaymentMethod === 'razorpay' && (
                      <Check className="w-3.5 h-3.5 text-primary-bright shrink-0" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => setCheckoutPaymentMethod('upi')}
                    className={`p-3 rounded-lg text-left border-0 cursor-pointer transition-colors flex items-center justify-between ${
                      checkoutPaymentMethod === 'upi'
                        ? 'bg-elevated text-text-primary'
                        : 'bg-panel hover:bg-elevated text-text-secondary'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <QrCode className="w-4 h-4 text-accent-emerald shrink-0" />
                      <span className="text-xs font-semibold text-text-primary">QR Scan</span>
                    </div>
                    {checkoutPaymentMethod === 'upi' && (
                      <Check className="w-3.5 h-3.5 text-accent-emerald shrink-0" />
                    )}
                  </button>
                </div>

                {checkoutPaymentMethod === 'upi' && (
                  <div className="p-4 rounded-lg bg-panel flex items-center justify-center">
                    <div className="bg-white p-2 rounded-lg">
                      <img
                        src={getUpiQrCodeImageUrl(
                          buildUPIPaymentUri(MERCHANT_VPA, 'Arc Electronics', cartTotal, 'WEB101'),
                          148
                        )}
                        alt="Payment QR"
                        className="w-32 h-32"
                      />
                    </div>
                  </div>
                )}

                {paymentError && (
                  <div className="p-3 rounded-lg bg-status-error-bg text-accent-rose text-xs flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{paymentError}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Right Column: Order Summary & Final Action */}
            <div className="lg:col-span-1 p-5 rounded-[12px] bg-card shadow-card space-y-4 border-0 sticky top-20">
              <h3 className="text-xs font-bold uppercase tracking-wider text-text-secondary">
                Order Summary
              </h3>

              {cart.length > 0 && (
                <div className="space-y-2 max-h-48 overflow-y-auto custom-scrollbar pr-1">
                  {cart.map((item) => (
                    <div key={item.id} className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-text-secondary truncate flex-1">
                        {item.qty}× {item.title}
                      </span>
                      <span className="text-text-primary font-mono shrink-0">
                        ₹{((item.numericPrice || 0) * (item.qty || 1)).toLocaleString('en-IN')}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-2 text-xs pt-2 border-t border-border-dim">
                <div className="flex items-center justify-between text-text-secondary">
                  <span>Subtotal</span>
                  <span className="text-text-primary font-mono">₹{effectiveSubtotal.toFixed(2)}</span>
                </div>
                <div className="flex items-center justify-between text-text-secondary">
                  <span>Delivery</span>
                  <span className="text-accent-emerald font-mono">
                    {shippingFee === 0 ? 'FREE' : `₹${shippingFee}`}
                  </span>
                </div>
                <div className="pt-2 border-t border-border-dim flex items-center justify-between text-sm font-bold text-text-primary">
                  <span>Total</span>
                  <span className="font-mono text-base">₹{cartTotal.toFixed(2)}</span>
                </div>
              </div>

              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  onClick={
                    checkoutPaymentMethod === 'razorpay' ? handleRazorpayCheckout : handlePlaceOrder
                  }
                  disabled={isPlacingOrder && !isPaymentCancelled}
                  className="w-full h-10 px-4 rounded-lg bg-primary hover:bg-primary-hover text-on-primary font-bold text-xs transition-colors border-0 cursor-pointer shadow-card disabled:opacity-50"
                >
                  {isPlacingOrder
                    ? 'Processing...'
                    : paymentError
                      ? `Retry · ₹${cartTotal.toFixed(2)}`
                      : `Complete Order · ₹${cartTotal.toFixed(2)}`}
                </button>

                {isPlacingOrder && handleCancelPayment && (
                  <button
                    type="button"
                    onClick={handleCancelPayment}
                    className="w-full h-8 px-3 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary text-xs font-semibold border-0 cursor-pointer transition-colors"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
