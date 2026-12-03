import React from "react";
import { MapPin, Pencil, Trash2, RefreshCw, Navigation, Plus } from "lucide-react";
import { ShippingAddress, lookupPincode } from "../../services/ecommerce";
import { User } from "./web/storefrontTypes";

interface ProfileAddressesSectionProps {
  user: User | null;
  isProfileAddressEditing: boolean;
  setIsProfileAddressEditing: (val: boolean) => void;
  editingAddressId: string | null;
  setEditingAddressId: (val: string | null) => void;
  addressForm: Partial<ShippingAddress>;
  setAddressForm: React.Dispatch<React.SetStateAction<Partial<ShippingAddress>>>;
  handleGpsAutofill: () => Promise<void>;
  isLocatingGps: boolean;
  gpsStatusText: string;
  handleSaveAddress: () => Promise<boolean | void>;
  handleEditAddress: (addr: ShippingAddress) => void;
  handleDeleteAddress: (addrId: string) => Promise<void>;
  savedAddresses: ShippingAddress[];
}

export const ProfileAddressesSection: React.FC<ProfileAddressesSectionProps> = ({
  user,
  isProfileAddressEditing,
  setIsProfileAddressEditing,
  editingAddressId,
  setEditingAddressId,
  addressForm,
  setAddressForm,
  handleGpsAutofill,
  isLocatingGps,
  gpsStatusText,
  handleSaveAddress,
  handleEditAddress,
  handleDeleteAddress,
  savedAddresses,
}) => {
  const [autofilledFields, setAutofilledFields] = React.useState<Record<string, boolean>>({});
  const [validationErrors, setValidationErrors] = React.useState<Record<string, string>>({});

  const clearFieldError = (fieldName: string) => {
    setValidationErrors((prev) => {
      if (!prev[fieldName]) return prev;
      const next = { ...prev };
      delete next[fieldName];
      return next;
    });
  };

  const clearFieldAutofill = (fieldName: string) => {
    clearFieldError(fieldName);
    setAutofilledFields((prev) => {
      if (!prev[fieldName]) return prev;
      const next = { ...prev };
      delete next[fieldName];
      return next;
    });
  };

  const validateAddressForm = (): boolean => {
    const errors: Record<string, string> = {};
    const name = (addressForm.fullName || "").trim();
    const phone = (addressForm.phone || "").trim();
    const pincode = (addressForm.pincode || "").trim();
    const city = (addressForm.city || "").trim();
    const state = (addressForm.state || "").trim();
    const line1 = (addressForm.addressLine1 || "").trim();

    if (!name) errors.fullName = "Full Name is required";
    if (!phone) errors.phone = "10-digit Phone is required";
    else if (phone.replace(/\D/g, "").length < 10) errors.phone = "Enter valid 10-digit number";
    if (!pincode) errors.pincode = "6-digit PIN is required";
    else if (pincode.length !== 6) errors.pincode = "PIN must be 6 digits";
    if (!city) errors.city = "City is required";
    if (!state) errors.state = "State is required";
    if (!line1) errors.addressLine1 = "Street Address is required";

    setValidationErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleGpsAutofillWithTint = async () => {
    const googleName = (user?.displayName || "").trim();
    if (googleName && !addressForm.fullName) {
      setAddressForm((prev) => ({ ...prev, fullName: googleName }));
    }
    await handleGpsAutofill();
    setAutofilledFields((prev) => ({
      ...prev,
      ...(googleName ? { fullName: true } : {}),
      pincode: true,
      city: true,
      state: true,
      ...(addressForm.addressLine1?.trim() ? { addressLine1: true } : {}),
      ...(addressForm.addressLine2?.trim() ? { addressLine2: true } : {}),
    }));
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h3 className="text-sm sm:text-base font-bold text-text-primary tracking-tight">
            Delivery Addresses
          </h3>
          <span className="px-2 py-0.5 rounded-md bg-card text-text-secondary text-xs font-mono">
            {savedAddresses.length}
          </span>
        </div>
        {!isProfileAddressEditing && (
          <button
            type="button"
            onClick={() => {
              setEditingAddressId(null);
              const googleName = (user?.displayName || "").trim();
              setAddressForm({
                country: "India",
                fullName: googleName,
                phone: "",
                addressLine1: "",
                addressLine2: "",
                city: "",
                state: "",
                pincode: "",
              });
              setAutofilledFields(googleName ? { fullName: true } : {});
              setIsProfileAddressEditing(true);
            }}
            className="px-3.5 py-2 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold flex items-center gap-1.5 border-none cursor-pointer transition-all shadow-md"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Address</span>
          </button>
        )}
      </div>

      {isProfileAddressEditing ? (
        <div className="p-5 sm:p-6 rounded-2xl bg-panel shadow-card border-none space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-border-dim">
            <span className="text-xs font-bold text-primary-bright uppercase tracking-wider">
              {editingAddressId ? "Edit Address" : "New Address Details"}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleGpsAutofillWithTint}
                disabled={isLocatingGps}
                className="h-8 px-3 rounded-lg bg-card hover:bg-elevated text-[11px] font-semibold text-primary-bright flex items-center gap-1.5 border-none cursor-pointer transition-all shadow-sm"
              >
                {isLocatingGps ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-primary-bright" />
                    <span>{gpsStatusText || "Locating..."}</span>
                  </>
                ) : (
                  <>
                    <Navigation className="w-3.5 h-3.5 text-primary-bright" />
                    <span>GPS Auto-Fill</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsProfileAddressEditing(false);
                  setEditingAddressId(null);
                }}
                className="text-xs text-text-secondary hover:text-text-primary border-none bg-transparent cursor-pointer font-medium ml-1"
              >
                Cancel
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-text-secondary">Recipient Name</label>
                {validationErrors.fullName && (
                  <span className="text-[10px] font-semibold text-accent-rose">{validationErrors.fullName}</span>
                )}
              </div>
              <input
                type="text"
                placeholder="Full Name"
                value={addressForm.fullName || ""}
                onInput={() => clearFieldAutofill("fullName")}
                onChange={(e) => {
                  clearFieldAutofill("fullName");
                  setAddressForm((prev) => ({ ...prev, fullName: e.target.value }));
                }}
                className={`w-full h-11 text-text-primary text-xs px-3.5 rounded-lg border-none focus:outline-none shadow-sm transition-colors ${
                  validationErrors.fullName
                    ? "bg-rose-950/40 ring-1 ring-rose-500/80"
                    : autofilledFields.fullName
                      ? "bg-[#142333] ring-1 ring-sky-500/40"
                      : "bg-card focus:ring-1 focus:ring-sky-500"
                }`}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-text-secondary">Mobile Phone</label>
                {validationErrors.phone && (
                  <span className="text-[10px] font-semibold text-accent-rose">{validationErrors.phone}</span>
                )}
              </div>
              <input
                type="tel"
                placeholder="10-digit mobile number"
                value={addressForm.phone || ""}
                onInput={() => clearFieldAutofill("phone")}
                onChange={(e) => {
                  clearFieldAutofill("phone");
                  setAddressForm((prev) => ({ ...prev, phone: e.target.value }));
                }}
                className={`w-full h-11 text-text-primary text-xs px-3.5 rounded-lg border-none focus:outline-none shadow-sm transition-colors ${
                  validationErrors.phone
                    ? "bg-rose-950/40 ring-1 ring-rose-500/80"
                    : autofilledFields.phone
                      ? "bg-[#142333] ring-1 ring-sky-500/40"
                      : "bg-card focus:ring-1 focus:ring-sky-500"
                }`}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-text-secondary">PIN Code</label>
                {validationErrors.pincode && (
                  <span className="text-[10px] font-semibold text-accent-rose">{validationErrors.pincode}</span>
                )}
              </div>
              <input
                type="text"
                maxLength={6}
                placeholder="6-digit PIN"
                value={addressForm.pincode || ""}
                onInput={() => clearFieldAutofill("pincode")}
                onChange={async (e) => {
                  clearFieldAutofill("pincode");
                  const clean = e.target.value.replace(/\D/g, "").slice(0, 6);
                  setAddressForm((prev) => ({ ...prev, pincode: clean }));
                  if (clean.length === 6) {
                    const info = await lookupPincode(clean);
                    if (info) {
                      setAddressForm((prev) => ({ ...prev, city: info.city, state: info.state }));
                      setAutofilledFields((prev) => ({ ...prev, city: true, state: true }));
                      clearFieldError("city");
                      clearFieldError("state");
                    }
                  }
                }}
                className={`w-full h-11 text-text-primary text-xs px-3.5 rounded-lg border-none focus:outline-none font-mono shadow-sm transition-colors ${
                  validationErrors.pincode
                    ? "bg-rose-950/40 ring-1 ring-rose-500/80"
                    : autofilledFields.pincode
                      ? "bg-[#142333] ring-1 ring-sky-500/40"
                      : "bg-card focus:ring-1 focus:ring-sky-500"
                }`}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-text-secondary">City</label>
                {validationErrors.city && (
                  <span className="text-[10px] font-semibold text-accent-rose">{validationErrors.city}</span>
                )}
              </div>
              <input
                type="text"
                placeholder="City"
                value={addressForm.city || ""}
                onInput={() => clearFieldAutofill("city")}
                onChange={(e) => {
                  clearFieldAutofill("city");
                  setAddressForm((prev) => ({ ...prev, city: e.target.value }));
                }}
                className={`w-full h-11 text-text-primary text-xs px-3.5 rounded-lg border-none focus:outline-none shadow-sm transition-colors ${
                  validationErrors.city
                    ? "bg-rose-950/40 ring-1 ring-rose-500/80"
                    : autofilledFields.city
                      ? "bg-[#142333] ring-1 ring-sky-500/40"
                      : "bg-card focus:ring-1 focus:ring-sky-500"
                }`}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-text-secondary">State</label>
                {validationErrors.state && (
                  <span className="text-[10px] font-semibold text-accent-rose">{validationErrors.state}</span>
                )}
              </div>
              <input
                type="text"
                placeholder="State"
                value={addressForm.state || ""}
                onInput={() => clearFieldAutofill("state")}
                onChange={(e) => {
                  clearFieldAutofill("state");
                  setAddressForm((prev) => ({ ...prev, state: e.target.value }));
                }}
                className={`w-full h-11 text-text-primary text-xs px-3.5 rounded-lg border-none focus:outline-none shadow-sm transition-colors ${
                  validationErrors.state
                    ? "bg-rose-950/40 ring-1 ring-rose-500/80"
                    : autofilledFields.state
                      ? "bg-[#142333] ring-1 ring-sky-500/40"
                      : "bg-card focus:ring-1 focus:ring-sky-500"
                }`}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-text-secondary">Street Address</label>
              {validationErrors.addressLine1 && (
                <span className="text-[10px] font-semibold text-accent-rose">{validationErrors.addressLine1}</span>
              )}
            </div>
            <input
              type="text"
              placeholder="House/Flat No., Building name, Street"
              value={addressForm.addressLine1 || ""}
              onInput={() => clearFieldAutofill("addressLine1")}
              onChange={(e) => {
                clearFieldAutofill("addressLine1");
                setAddressForm((prev) => ({ ...prev, addressLine1: e.target.value }));
              }}
              className={`w-full h-11 text-text-primary text-xs px-3.5 rounded-lg border-none focus:outline-none shadow-sm transition-colors ${
                validationErrors.addressLine1
                  ? "bg-rose-950/40 ring-1 ring-rose-500/80"
                  : autofilledFields.addressLine1
                    ? "bg-[#142333] ring-1 ring-sky-500/40"
                    : "bg-card focus:ring-1 focus:ring-sky-500"
              }`}
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-text-secondary">Landmark / Area (Optional)</label>
            <input
              type="text"
              placeholder="Near Landmark, Colony or Area"
              value={addressForm.addressLine2 || ""}
              onInput={() => clearFieldAutofill("addressLine2")}
              onChange={(e) => {
                clearFieldAutofill("addressLine2");
                setAddressForm((prev) => ({ ...prev, addressLine2: e.target.value }));
              }}
              className={`w-full h-11 text-text-primary text-xs px-3.5 rounded-lg border-none focus:outline-none focus:ring-1 focus:ring-sky-500 shadow-sm transition-colors ${
                autofilledFields.addressLine2 ? "bg-[#142333] ring-1 ring-sky-500/40" : "bg-card"
              }`}
            />
          </div>

          <div className="flex gap-3 pt-3">
            <button
              type="button"
              onClick={async () => {
                if (!validateAddressForm()) return;
                const ok = await handleSaveAddress();
                if (ok !== false) {
                  setIsProfileAddressEditing(false);
                  setValidationErrors({});
                }
              }}
              className="h-11 px-6 rounded-lg bg-primary hover:bg-primary-hover text-on-primary font-bold text-xs border-none cursor-pointer transition-colors shadow-md"
            >
              Save Delivery Address
            </button>
            <button
              type="button"
              onClick={() => {
                setIsProfileAddressEditing(false);
                setEditingAddressId(null);
                setValidationErrors({});
              }}
              className="h-11 px-5 rounded-lg bg-card hover:bg-elevated text-text-secondary font-semibold text-xs border-none cursor-pointer transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : savedAddresses.length === 0 ? (
        <div className="p-8 rounded-2xl bg-panel text-center shadow-sm border-none">
          <MapPin className="w-8 h-8 text-text-secondary mx-auto mb-2" />
          <h4 className="text-sm font-semibold text-text-secondary">No Saved Addresses</h4>
          <p className="text-xs text-text-secondary mt-1 max-w-sm mx-auto">
            Add a shipping address for rapid 1-click checkout.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {savedAddresses.map((addr) => (
            <div key={addr.id} className="p-5 rounded-xl bg-panel shadow-card border-none flex flex-col justify-between space-y-3">
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-text-primary">{addr.fullName}</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        handleEditAddress(addr);
                        setIsProfileAddressEditing(true);
                      }}
                      className="w-7 h-7 rounded-lg bg-card hover:bg-elevated text-text-secondary hover:text-text-primary flex items-center justify-center border-none cursor-pointer transition-colors"
                      title="Edit"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteAddress(addr.id)}
                      className="w-7 h-7 rounded-lg bg-card hover:bg-elevated text-text-secondary hover:text-accent-rose flex items-center justify-center border-none cursor-pointer transition-colors"
                      title="Delete"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <p className="text-xs text-text-secondary font-mono mt-1">{addr.phone}</p>
                <p className="text-xs text-text-secondary mt-2 leading-relaxed">
                  {addr.addressLine1}
                  {addr.addressLine2 ? `, ${addr.addressLine2}` : ""}
                  <br />
                  {addr.city}, {addr.state} - {addr.pincode}
                </p>
              </div>
              <div className="pt-2 border-t border-border-dim flex items-center justify-between">
                <span className="text-[10px] text-text-secondary font-medium">Standard Dispatch Destination</span>
                <span className="text-[10px] text-accent-emerald font-bold uppercase tracking-wider">Ready</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
