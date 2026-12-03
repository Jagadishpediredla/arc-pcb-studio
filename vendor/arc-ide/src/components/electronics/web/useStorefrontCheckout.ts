import { useState, useEffect } from 'react';
import { serverConfig } from '../../../services/serverConfig';
import { arcCloudSync } from '../../../services/ecommerce/arcCloudSync';
import { 
  ShippingAddress, 
  StoredOrder, 
  saveCustomerOrder, 
  saveAddress, 
  deleteAddress, 
  saveUserCart,
  calibrateAndGetCoordinates,
  reverseGeocodeCoordinates,
  lookupPincode,
  fetchLiveCourierTracking,
  trackPcbOrder,
  LiveTrackingResult,
} from '../../../services/ecommerce';
import { CartItem, User } from './storefrontTypes';

interface UseStorefrontCheckoutProps {
  user: User | null;
  cart: CartItem[];
  setCart: React.Dispatch<React.SetStateAction<CartItem[]>>;
  removeCheckedOutItems?: (checkedOutIds: string[]) => void;
  cartSubtotal: number;
  shippingFee: number;
  cartTotal: number;
  handleGoogleSignIn: () => Promise<void>;
}

export function useStorefrontCheckout({
  user,
  cart,
  setCart,
  removeCheckedOutItems,
  cartSubtotal,
  shippingFee,
  cartTotal,
  handleGoogleSignIn,
}: UseStorefrontCheckoutProps) {
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [isOrdersOpen, setIsOrdersOpen] = useState(false);
  const [userOrders, setUserOrders] = useState<StoredOrder[]>([]);

  const [savedAddresses, setSavedAddresses] = useState<ShippingAddress[]>([]);
  const [activeTracking, setActiveTracking] = useState<LiveTrackingResult | null>(null);
  const [isTrackingLoading, setIsTrackingLoading] = useState(false);

  const [selectedAddressId, setSelectedAddressId] = useState<string>('');
  const [isAddressFormOpen, setIsAddressFormOpen] = useState(false);
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null);
  const [isLocatingGps, setIsLocatingGps] = useState(false);
  const [gpsStatusText, setGpsStatusText] = useState<string>('');

  const [addressForm, setAddressForm] = useState<Partial<ShippingAddress>>({
    country: 'India',
    firstName: '',
    lastName: '',
    fullName: '',
    phone: '',
    addressLine1: '',
    addressLine2: '',
    city: '',
    state: '',
    pincode: ''
  });

  const [orderPlacedSuccess, setOrderPlacedSuccess] = useState<StoredOrder | null>(null);
  const [isPlacingOrder, setIsPlacingOrder] = useState(false);
  const [copiedVpa, setCopiedVpa] = useState(false);
  const [checkoutPaymentMethod, setCheckoutPaymentMethod] = useState<'razorpay' | 'upi'>('razorpay');
  const [paymentError, setPaymentError] = useState<string | null>(null);

  // Pre-fill mobile number and name from user profile / saved address (leave location for user selection)
  useEffect(() => {
    const defaultName = (user?.displayName || user?.email?.split("@")[0] || "Arc Customer").trim();
    let savedPhone = "";
    try {
      savedPhone = localStorage.getItem("arc_user_phone") || "";
    } catch {}
    if (!savedPhone && savedAddresses.length > 0 && savedAddresses[0].phone) {
      savedPhone = savedAddresses[0].phone;
    }
    setAddressForm(prev => ({
      ...prev,
      country: prev.country || "India",
      fullName: prev.fullName || defaultName,
      phone: prev.phone || savedPhone,
    }));
  }, [user?.displayName, user?.email, savedAddresses]);

  // Listen for cloud synced addresses across Web, IDE, and Mobile
  useEffect(() => {
    const handleAddrSync = (e: any) => {
      if (Array.isArray(e.detail)) {
        setSavedAddresses(e.detail);
      }
    };
    window.addEventListener('arc-addresses-synced', handleAddrSync);
    return () => window.removeEventListener('arc-addresses-synced', handleAddrSync);
  }, []);
  const [shortPaymentId, setShortPaymentId] = useState<string>('');
  const [paymentTimeRemaining, setPaymentTimeRemaining] = useState<number>(600); // 10 minutes in seconds
  const [isPaymentCancelled, setIsPaymentCancelled] = useState(false);
  const paymentTimerRef = useState<{ current: any }>({ current: null })[0];

  const MERCHANT_VPA = '9059674614@ybl';

  const startPaymentTimer = () => {
    if (paymentTimerRef.current) clearInterval(paymentTimerRef.current);
    setPaymentTimeRemaining(600);
    setIsPaymentCancelled(false);
    paymentTimerRef.current = setInterval(() => {
      setPaymentTimeRemaining((prev: number) => {
        if (prev <= 1) {
          if (paymentTimerRef.current) clearInterval(paymentTimerRef.current);
          setPaymentError('Payment window expired. Please retry payment.');
          setIsPlacingOrder(false);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  };

  const handleCancelPayment = () => {
    if (paymentTimerRef.current) clearInterval(paymentTimerRef.current);
    setIsPlacingOrder(false);
    setIsPaymentCancelled(true);
    setPaymentError('Payment was cancelled. You can retry with the same items.');
  };

  const handleGpsAutofill = async () => {
    setIsLocatingGps(true);
    setGpsStatusText('Calibrating GPS...');
    try {
      const coord = await calibrateAndGetCoordinates({
        maxWaitMs: 2800,
        desiredAccuracyMeters: 25,
        onProgress: (acc) => setGpsStatusText(`Calibrating (±${acc}m)...`)
      });

      setGpsStatusText('Resolving postal address...');
      const geo = await reverseGeocodeCoordinates(coord.latitude, coord.longitude, coord.accuracy);
      if (geo) {
        setAddressForm(prev => {
          // Keep street address and landmark empty if not specifically detected so user fills them
          const hasSpecificStreet = Boolean(geo.addressLine1 && geo.addressLine1.trim() && !geo.addressLine1.toLowerCase().includes('unnamed'));
          const hasSpecificLandmark = Boolean(geo.addressLine2 && geo.addressLine2.trim());

          return {
            ...prev,
            country: geo.country || prev.country || 'India',
            fullName: prev.fullName || (user?.displayName || '').trim(),
            city: geo.city || prev.city || '',
            state: geo.state || prev.state || '',
            pincode: geo.pincode || prev.pincode || '',
            addressLine1: hasSpecificStreet ? geo.addressLine1 : (prev.addressLine1 || ''),
            addressLine2: hasSpecificLandmark ? geo.addressLine2 : (prev.addressLine2 || '')
          };
        });
        setIsAddressFormOpen(true);
      }
    } catch (e: any) {
      console.warn('GPS Geocode error:', e);
    } finally {
      setIsLocatingGps(false);
      setGpsStatusText('');
    }
  };

  const handleSaveAddress = async (): Promise<boolean> => {
    console.log('[handleSaveAddress] Started. user:', user?.uid, 'addressForm:', addressForm);
    if (!user) {
      handleGoogleSignIn();
      return false;
    }
    const defaultName = (user?.displayName || user?.email?.split("@")[0] || "Arc Customer").trim();
    const fName = (addressForm.firstName || "").trim();
    const lName = (addressForm.lastName || "").trim();
    const combinedName = (addressForm.fullName || `${fName} ${lName}`.trim() || defaultName).trim();

    let resolvedCity = (addressForm.city || "").trim();
    let resolvedState = (addressForm.state || "").trim();
    const cleanPin = (addressForm.pincode || "").replace(/\D/g, "").slice(0, 6);
    if (cleanPin.length === 6 && (!resolvedCity || !resolvedState)) {
      try {
        const pinInfo = await lookupPincode(cleanPin);
        if (pinInfo) {
          resolvedCity = resolvedCity || pinInfo.city || pinInfo.district || "City";
          resolvedState = resolvedState || pinInfo.state || "India";
        }
      } catch {}
    }
    resolvedCity = resolvedCity || "City";
    resolvedState = resolvedState || "India";

    if (!addressForm.phone || !addressForm.addressLine1 || !cleanPin) {
      console.warn("[handleSaveAddress] Missing required fields:", { phone: addressForm.phone, addressLine1: addressForm.addressLine1, pincode: cleanPin });
      return false;
    }
    try {
      localStorage.setItem("arc_user_phone", addressForm.phone.trim());
    } catch {}

    const addrId = editingAddressId || `addr_${Date.now()}`;
    const targetAddress: ShippingAddress = {
      id: addrId,
      country: addressForm.country || 'India',
      firstName: fName || combinedName.split(' ')[0] || '',
      lastName: lName || combinedName.split(' ').slice(1).join(' ') || '',
      fullName: combinedName,
      phone: addressForm.phone,
      addressLine1: addressForm.addressLine1,
      addressLine2: addressForm.addressLine2 || '',
      city: resolvedCity,
      state: resolvedState,
      pincode: cleanPin,
      isDefault: savedAddresses.length === 0
    };

    // Optimistic UI update (0ms latency)
    setSavedAddresses(prev => {
      const filtered = prev.filter(a => a.id !== addrId);
      const updated = [targetAddress, ...filtered];
      // Discrete push to Go cloud server on address save (infrequent, state-based only)
      arcCloudSync.pushPatch({ addresses: updated });
      return updated;
    });
    setSelectedAddressId(addrId);
    setIsAddressFormOpen(false);
    setEditingAddressId(null);

    try {
      await saveAddress(null, user.uid, targetAddress);
    } catch (err) {
      console.error("[useStorefrontCheckout] Failed to save address:", err);
    }

    return true;
  };

  const handleEditAddress = (addr: ShippingAddress) => {
    const nameParts = (addr.fullName || '').split(' ');
    setAddressForm({
      country: addr.country || 'India',
      firstName: addr.firstName || nameParts[0] || '',
      lastName: addr.lastName || (nameParts.length > 1 ? nameParts.slice(1).join(' ') : ''),
      fullName: addr.fullName,
      phone: addr.phone,
      addressLine1: addr.addressLine1,
      addressLine2: addr.addressLine2 || '',
      city: addr.city,
      state: addr.state,
      pincode: addr.pincode
    });
    setEditingAddressId(addr.id);
    setIsAddressFormOpen(true);
  };

  const handleDeleteAddress = async (addrId: string) => {
    if (!user) return;
    try {
      await deleteAddress(null, user.uid, addrId);
      setSavedAddresses(prev => {
        const remaining = prev.filter(a => a.id !== addrId);
        arcCloudSync.pushPatch({ addresses: remaining });
        return remaining;
      });
      if (selectedAddressId === addrId) setSelectedAddressId('');
    } catch (err) {
      console.error("Failed to delete address:", err);
    }
  };

  const resolveTargetShippingAddress = async (): Promise<ShippingAddress | null> => {
    if (isAddressFormOpen || savedAddresses.length === 0) {
      const defaultName = (user?.displayName || user?.email?.split("@")[0] || "Arc Customer").trim();
      const fName = (addressForm.firstName || "").trim();
      const lName = (addressForm.lastName || "").trim();
      const combinedName = (addressForm.fullName || `${fName} ${lName}`.trim() || defaultName).trim();
      if (!addressForm.phone || !addressForm.addressLine1 || !addressForm.pincode) {
        setPaymentError('Please complete all required shipping address fields (Name, Phone, Address, Pincode).');
        return null;
      }
      const addrId = editingAddressId || `addr_${Date.now()}`;
      const targetAddress: ShippingAddress = {
        id: addrId,
        country: addressForm.country || 'India',
        firstName: fName,
        lastName: lName,
        fullName: combinedName,
        phone: addressForm.phone,
        addressLine1: addressForm.addressLine1,
        addressLine2: addressForm.addressLine2 || '',
        city: addressForm.city || 'City',
        state: addressForm.state || 'State',
        pincode: addressForm.pincode,
        isDefault: true
      };
      if (user) {
        await saveAddress(null, user.uid, targetAddress);
        setSavedAddresses(prev => [targetAddress, ...prev.filter(a => a.id !== addrId)]);
      }
      setSelectedAddressId(addrId);
      setIsAddressFormOpen(false);
      setEditingAddressId(null);
      return targetAddress;
    }

    const found = savedAddresses.find(a => a.id === selectedAddressId) || savedAddresses[0];
    if (!found) {
      setPaymentError('Please select or add a delivery address.');
      return null;
    }
    return found;
  };

  const ensureRazorpayLoaded = (): Promise<boolean> => {
    return new Promise((resolve) => {
      if (typeof (window as any).Razorpay !== 'undefined') {
        return resolve(true);
      }
      const existing = document.querySelector('script[src*="checkout.razorpay.com"]');
      if (existing) {
        existing.addEventListener('load', () => resolve(true), { once: true });
        existing.addEventListener('error', () => resolve(false), { once: true });
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.head.appendChild(script);
    });
  };

  const handleRazorpayCheckout = async () => {
    setPaymentError(null);
    setIsPaymentCancelled(false);
    if (cart.length === 0) {
      setPaymentError('Your cart is empty.');
      return;
    }

    const targetAddress = await resolveTargetShippingAddress();
    if (!targetAddress) return;

    const customerUid = user?.uid || (typeof localStorage !== 'undefined' ? (localStorage.getItem('arc_customer_uid') || `guest_${Date.now()}`) : `guest_${Date.now()}`);
    if (typeof localStorage !== 'undefined' && !localStorage.getItem('arc_customer_uid')) {
      localStorage.setItem('arc_customer_uid', customerUid);
    }
    const customerEmail = user?.email || (addressForm as any)?.email || 'orders@arcelectronics.com';

    setIsPlacingOrder(true);
    try {
      await ensureRazorpayLoaded();
      const amountPaise = Math.round(cartTotal * 100);
      if (amountPaise < 100) throw new Error('Minimum order amount is ₹1.00 (100 paise)');

      const receipt = `rcpt_${Date.now().toString().slice(-8)}`;
      const apiBase = (typeof window !== 'undefined' && ((window as any).__TAURI_INTERNALS__ || window.location.protocol === 'tauri:')) ? serverConfig.getActiveBaseUrl() : '';

      // Non-spoofable request: Send cart items and shipping address for server-side 5% markup verification
      const res = await fetch(`${apiBase}/api/create-order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Tenant-UserId': customerUid,
          'X-User-Email': customerEmail
        },
        body: JSON.stringify({ 
          amount: amountPaise, 
          currency: 'INR', 
          receipt,
          items: cart.map(it => ({
            id: String(it.id),
            vId: it.variantId || '',
            title: it.title || 'Component',
            basePrice: it.baseNumericPrice || 0,
            retailPrice: it.numericPrice || 0,
            price: it.numericPrice || 0,
            qty: it.qty || 1,
          })),
          shippingAddress: targetAddress,
        })
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Failed to create Razorpay order (${res.status})`);
      }

      const { order_id, amount, currency, key_id, short_id } = await res.json();
      if (typeof (window as any).Razorpay === 'undefined') {
        throw new Error('Razorpay SDK is not loaded. Please verify your connection.');
      }

      setShortPaymentId(short_id || `PAY-${receipt.slice(-6).toUpperCase()}`);
      startPaymentTimer();

      const razorpayKey = key_id || (import.meta as any).env.VITE_RAZORPAY_KEY_ID || 'rzp_test_TvDYNhDuwZfqhj';
      const orderNumber = `ARC-${Date.now().toString().slice(-6)}`;
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10);
      const baseCostTotal = cart.reduce((acc, it) => {
        const base = it.baseNumericPrice || Math.round((it.numericPrice || 0) / 1.05);
        return acc + (base * (it.qty || 1));
      }, 0);
      const markupProfit = Math.max(0, cartTotal - baseCostTotal);

      // Clean, minimal instruments: UPI and Cards only
      const options = {
        key: razorpayKey,
        amount,
        currency: currency || 'INR',
        name: 'Arc Electronics',
        description: `Payment for ${cart.length} item(s)`,
        image: '/shoppee_app_icon.png',
        order_id,
        prefill: {
          name: targetAddress.fullName,
          email: user?.email || '',
          contact: targetAddress.phone || ''
        },
        config: {
          display: {
            blocks: {
              preferred: {
                name: 'UPI & Cards (Instant)',
                instruments: [
                  { method: 'upi' },
                  { method: 'card' }
                ]
              }
            },
            sequence: ['block.preferred'],
            preferences: {
              show_default_blocks: false
            }
          }
        },
        theme: { color: '#2563EB' },
        modal: {
          confirm_close: true,
          ondismiss: () => {
            setIsPlacingOrder(false);
            if (paymentTimerRef.current) clearInterval(paymentTimerRef.current);
            setIsPaymentCancelled(true);
            setPaymentError('Payment window closed. You can retry anytime.');
          }
        },
        handler: async (response: {
          razorpay_payment_id: string;
          razorpay_order_id: string;
          razorpay_signature: string;
        }) => {
          try {
            if (paymentTimerRef.current) clearInterval(paymentTimerRef.current);

            const verifyRes = await fetch(`${apiBase}/api/verify-payment`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Tenant-UserId': customerUid,
                'X-User-Email': customerEmail
              },
              body: JSON.stringify({
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
                order: {
                  orderId: `ord_${Date.now()}`,
                  shopifyOrderNumber: orderNumber,
                  date: now.toISOString(),
                  dateStr,
                  total: cartTotal,
                  subtotal: cartSubtotal,
                  shippingFee,
                  baseCostTotal,
                  markupProfit,
                  status: 'Order Placed',
                  shippingAddress: targetAddress,
                  items: cart,
                  trackingHistory: [{
                    timestamp: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                    location: `${targetAddress.city || 'Hub'} Warehouse`,
                    status: `Paid via Razorpay (ID: ${response.razorpay_payment_id})`
                  }]
                }
              })
            });

            if (!verifyRes.ok) {
              const verifyErr = await verifyRes.json().catch(() => ({}));
              throw new Error(verifyErr.error || 'Payment signature verification failed');
            }

            const verifiedData = await verifyRes.json();
            const orderData: StoredOrder = verifiedData.order || {
              orderId: `ord_${Date.now()}`,
              shopifyOrderNumber: orderNumber,
              date: now.toISOString(),
              dateStr,
              total: cartTotal,
              subtotal: cartSubtotal,
              shippingFee,
              baseCostTotal,
              markupProfit,
              status: 'Order Placed',
              shippingAddress: targetAddress,
              items: cart,
              trackingHistory: [{
                timestamp: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                location: `${targetAddress.city || 'Hub'} Warehouse`,
                status: `Paid via Razorpay (ID: ${response.razorpay_payment_id})`
              }]
            };

            await saveCustomerOrder(null, customerUid, orderData);
            if (user) await saveUserCart(null, user.uid, []);
            setUserOrders(prev => [orderData, ...prev]);
            setOrderPlacedSuccess(orderData);
            setCart([]);
            localStorage.removeItem('arc_web_cart');
          } catch (vErr: any) {
            console.error('Payment verification error:', vErr);
            setPaymentError(vErr.message || 'Payment signature verification failed.');
          } finally {
            setIsPlacingOrder(false);
          }
        }
      };

      const rzpInstance = new (window as any).Razorpay(options);
      rzpInstance.on('payment.failed', (resp: any) => {
        setIsPlacingOrder(false);
        if (paymentTimerRef.current) clearInterval(paymentTimerRef.current);
        const desc = resp.error?.description || 'Payment was declined or failed.';
        setPaymentError(`Payment failed: ${desc}. Click Retry to try again.`);
      });
      rzpInstance.open();
    } catch (err: any) {
      console.error('Razorpay checkout initialization error:', err);
      setPaymentError(err.message || 'Failed to start payment');
      setIsPlacingOrder(false);
      if (paymentTimerRef.current) clearInterval(paymentTimerRef.current);
    }
  };

  const handlePlaceOrder = async () => {
    if (!user) {
      handleGoogleSignIn();
      return;
    }
    if (cart.length === 0) return;

    let targetAddress: ShippingAddress | undefined;
    if (isAddressFormOpen || savedAddresses.length === 0) {
      const defaultName = (user?.displayName || user?.email?.split("@")[0] || "Arc Customer").trim();
      const fName = (addressForm.firstName || "").trim();
      const lName = (addressForm.lastName || "").trim();
      const combinedName = (addressForm.fullName || `${fName} ${lName}`.trim() || defaultName).trim();
      if (!addressForm.phone || !addressForm.addressLine1 || !addressForm.pincode) {
        alert('Please complete all required shipping address fields.');
        return;
      }
      const addrId = editingAddressId || `addr_${Date.now()}`;
      targetAddress = {
        id: addrId,
        country: addressForm.country || 'India',
        firstName: fName,
        lastName: lName,
        fullName: combinedName,
        phone: addressForm.phone,
        addressLine1: addressForm.addressLine1,
        addressLine2: addressForm.addressLine2 || '',
        city: addressForm.city || 'City',
        state: addressForm.state || 'State',
        pincode: addressForm.pincode,
        isDefault: true
      };
      await saveAddress(null, user.uid, targetAddress);
      setSavedAddresses(prev => {
        const filtered = prev.filter(a => a.id !== addrId);
        return [targetAddress!, ...filtered];
      });
      setSelectedAddressId(addrId);
      setIsAddressFormOpen(false);
      setEditingAddressId(null);
    } else {
      targetAddress = savedAddresses.find(a => a.id === selectedAddressId) || savedAddresses[0];
    }

    if (!targetAddress) {
      alert('Please select or add a delivery address');
      return;
    }

    setIsPlacingOrder(true);
    try {
      const orderNumber = `ARC-${Date.now().toString().slice(-6)}`;
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10);
      const baseCostTotal = cart.reduce((acc, it) => {
        const base = it.baseNumericPrice || Math.round((it.numericPrice || 0) / 1.05);
        return acc + (base * (it.qty || 1));
      }, 0);
      const markupProfit = Math.max(0, cartTotal - baseCostTotal);

      const orderData: StoredOrder = {
        orderId: `ord_${Date.now()}`,
        shopifyOrderNumber: orderNumber,
        date: now.toISOString(),
        dateStr,
        total: cartTotal,
        subtotal: cartSubtotal,
        shippingFee,
        baseCostTotal,
        markupProfit,
        status: 'Order Placed',
        shippingAddress: targetAddress,
        items: cart,
        trackingHistory: [{
          timestamp: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          location: `${targetAddress.city || 'Hub'} Warehouse`,
          status: 'Payment Approved - Order Placed'
        }]
      };

      await saveCustomerOrder(null, user.uid, orderData);
      await saveUserCart(null, user.uid, []);
      setUserOrders(prev => [orderData, ...prev]);
      setOrderPlacedSuccess(orderData);
      setCart([]);
      localStorage.removeItem('arc_web_cart');
    } catch (e: any) {
      console.error('Failed to place order', e);
      alert('Order placement failed: ' + (e.message || e));
    } finally {
      setIsPlacingOrder(false);
    }
  };

  const handleTrackOrder = async (order: StoredOrder) => {
    setIsTrackingLoading(true);
    setActiveTracking(null);
    try {
      if (order.orderType === 'pcb_manufacturing' || order.orderId?.startsWith('PCB-')) {
        const pcbRes = await trackPcbOrder(order.orderId, user?.uid || '');
        setActiveTracking({
          success: true,
          orderNumber: pcbRes.orderId,
          courier: pcbRes.courier || 'Arc Fab Pipeline',
          awb: pcbRes.awb || pcbRes.orderId,
          currentStatus: pcbRes.status,
          scans: (pcbRes.pcbStages || [])
            .filter(st => st.status !== 'pending')
            .map(st => ({
              timestamp: st.timestamp ? new Date(st.timestamp).toLocaleString() : st.status.toUpperCase(),
              location: st.location || 'Fab Line',
              details: `${st.label}${st.details ? ` — ${st.details}` : ''}`
            }))
        });
        return;
      }
      const identifier = order.shippingAddress?.phone || user?.email || 'customer';
      const res = await fetchLiveCourierTracking(identifier, order.awb || order.shopifyOrderNumber);
      setActiveTracking(res);
    } catch (e) {
      console.error('Tracking fetch failed', e);
    } finally {
      setIsTrackingLoading(false);
    }
  };

  const copyVpaToClipboard = () => {
    navigator.clipboard.writeText(MERCHANT_VPA);
    setCopiedVpa(true);
    setTimeout(() => setCopiedVpa(false), 2000);
  };

  return {
    isCheckoutOpen,
    setIsCheckoutOpen,
    isOrdersOpen,
    setIsOrdersOpen,
    userOrders,
    setUserOrders,
    savedAddresses,
    setSavedAddresses,
    activeTracking,
    setActiveTracking,
    isTrackingLoading,
    selectedAddressId,
    setSelectedAddressId,
    isAddressFormOpen,
    setIsAddressFormOpen,
    editingAddressId,
    setEditingAddressId,
    isLocatingGps,
    gpsStatusText,
    addressForm,
    setAddressForm,
    orderPlacedSuccess,
    setOrderPlacedSuccess,
    isPlacingOrder,
    copiedVpa,
    checkoutPaymentMethod,
    setCheckoutPaymentMethod,
    paymentError,
    setPaymentError,
    shortPaymentId,
    paymentTimeRemaining,
    isPaymentCancelled,
    handleCancelPayment,
    MERCHANT_VPA,
    handleGpsAutofill,
    handleSaveAddress,
    handleEditAddress,
    handleDeleteAddress,
    handleRazorpayCheckout,
    handlePlaceOrder,
    handleTrackOrder,
    copyVpaToClipboard,
  };
}
