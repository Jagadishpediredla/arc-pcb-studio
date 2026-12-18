import { useState, useCallback, useEffect } from "react";
import { useAuth } from "../../../../contexts/AuthContext";
import {
  ShippingAddress,
  StoredOrder,
  getSavedAddresses,
  getUserOrders,
  cloudGetCustomerOrdersDelta,
  getLocalOrdersIndex,
  getLocalUserCart,
  getUserCart,
  getUserWishlist,
  hydrateCartWithShopify,
  hydrateWishlistWithShopify,
} from "../../../../services/ecommerce";

interface UseStorefrontOrdersProps {
  setCartItems: React.Dispatch<React.SetStateAction<any[]>>;
  setWishlist: React.Dispatch<React.SetStateAction<any[]>>;
  setWishlistIds: React.Dispatch<React.SetStateAction<string[]>>;
  setIsCartOpen: (open: boolean) => void;
  closeAllModals: () => void;
}

export function useStorefrontOrders({
  setCartItems,
  setWishlist,
  setWishlistIds,
  setIsCartOpen,
  closeAllModals,
}: UseStorefrontOrdersProps) {
  const { user } = useAuth();

  // E-Commerce Lifecycle States
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [isTrackingOpen, setIsTrackingOpen] = useState(false);
  const [activeTrackingOrder, setActiveTrackingOrder] = useState<any | null>(null);
  const [userAddresses, setUserAddresses] = useState<ShippingAddress[]>([]);
  const [userOrders, setUserOrders] = useState<StoredOrder[]>([]);
  const [inTransitOrders, setInTransitOrders] = useState<StoredOrder[]>([]);
  const [historyOrders, setHistoryOrders] = useState<StoredOrder[]>([]);
  const [isOrdersSyncing, setIsOrdersSyncing] = useState(false);

  // ── ONE-SHOT E-COMMERCE CHECKUP ON LOGIN (ZERO CONTINUOUS CONNECTIONS / ZERO POLLING) ──
  const refreshUserEcommerceData = useCallback(async () => {
    if (!user?.uid) {
      setUserAddresses([]);
      setUserOrders([]);
      setInTransitOrders([]);
      setHistoryOrders([]);
      setCartItems([]);
      setWishlist([]);
      setWishlistIds([]);
      return;
    }

    setIsOrdersSyncing(true);
    try {
      // Finite, discrete one-shot HTTP fetch (Request -> Finish -> Scale to Zero)
      const [addrs, delta, cartRaw, wishRaw] = await Promise.all([
        getSavedAddresses(user.uid).catch(() => []),
        cloudGetCustomerOrdersDelta(user.uid).catch(() => getLocalOrdersIndex(user.uid) as any),
        getUserCart(null, user.uid).catch(() => []),
        getUserWishlist(null, user.uid).catch(() => [])
      ]);

      setUserAddresses(addrs);
      setUserOrders(delta.all);
      setInTransitOrders(delta.inTransit);
      setHistoryOrders(delta.history);

      // Hydrate cart if items present
      if (cartRaw && cartRaw.length > 0) {
        hydrateCartWithShopify(cartRaw).then(hydrated => {
          const formatted = hydrated.map(it => ({
            id: it.id,
            qty: it.qty,
            quantity: it.qty,
            product: {
              id: it.id,
              variantId: it.variantId,
              title: it.title,
              price: it.price,
              numericPrice: it.numericPrice,
              baseNumericPrice: it.baseNumericPrice,
              image: it.image,
              link: it.link,
              images_info: [{ src: it.image }]
            }
          }));
          setCartItems(formatted);
          localStorage.setItem("ucp_cart_items", JSON.stringify(formatted));
        }).catch(() => {});
      }

      // Hydrate wishlist if present
      setWishlistIds(wishRaw || []);
      if (wishRaw && wishRaw.length > 0) {
        hydrateWishlistWithShopify(wishRaw).then(hydrated => {
          setWishlist(hydrated);
          localStorage.setItem("ucp_wishlist", JSON.stringify(hydrated));
        }).catch(() => {});
      }
    } catch (e) {
      console.warn('[StorefrontContext] One-shot checkup error:', e);
    } finally {
      setIsOrdersSyncing(false);
    }
  }, [user?.uid, setCartItems, setWishlist, setWishlistIds]);

  // Initial Checkup on Login / Mount
  useEffect(() => {
    if (!user?.uid) {
      setUserAddresses([]);
      setUserOrders([]);
      setInTransitOrders([]);
      setHistoryOrders([]);
      setCartItems([]);
      setWishlist([]);
      setWishlistIds([]);
      return;
    }

    // 1. Instant 0ms local storage hydration
    const local = getLocalOrdersIndex(user.uid);
    if (local.all.length > 0) {
      setUserOrders(local.all);
      setInTransitOrders(local.inTransit);
      setHistoryOrders(local.history);
    }
    const localCart = getLocalUserCart(user.uid);
    if (localCart.length > 0) {
      hydrateCartWithShopify(localCart).then(hydrated => {
        const formatted = hydrated.map(it => ({
          id: it.id,
          qty: it.qty,
          quantity: it.qty,
          product: {
            id: it.id,
            variantId: it.variantId,
            title: it.title,
            price: it.price,
            numericPrice: it.numericPrice,
            baseNumericPrice: it.baseNumericPrice,
            image: it.image,
            link: it.link,
            images_info: [{ src: it.image }]
          }
        }));
        setCartItems(formatted);
      }).catch(() => {});
    }

    // 2. Perform discrete finite checkup on login
    refreshUserEcommerceData();
  }, [user?.uid, refreshUserEcommerceData, setCartItems, setWishlist, setWishlistIds]);

  const syncOrdersDelta = useCallback(async () => {
    if (!user?.uid) return;
    setIsOrdersSyncing(true);
    try {
      const delta = await cloudGetCustomerOrdersDelta(user.uid);
      setUserOrders(delta.all);
      setInTransitOrders(delta.inTransit);
      setHistoryOrders(delta.history);
    } catch (e) {
      console.warn("Delta sync failed:", e);
    } finally {
      setIsOrdersSyncing(false);
    }
  }, [user?.uid]);

  const openCheckout = useCallback(() => {
    setIsCartOpen(false);
    setIsCheckoutOpen(true);
  }, [setIsCartOpen]);

  const openTrackingForOrder = useCallback((orderNumber?: string) => {
    if (orderNumber) {
      setActiveTrackingOrder(orderNumber);
    }
    setIsTrackingOpen(true);
  }, []);

  return {
    isProfileOpen,
    setIsProfileOpen: (val: boolean) => { if (val) closeAllModals(); setIsProfileOpen(val); },
    isCheckoutOpen,
    setIsCheckoutOpen: (val: boolean) => { if (val) closeAllModals(); setIsCheckoutOpen(val); },
    isTrackingOpen,
    setIsTrackingOpen: (val: boolean) => { if (val) closeAllModals(); setIsTrackingOpen(val); },
    activeTrackingOrder,
    setActiveTrackingOrder,
    userAddresses,
    userOrders,
    inTransitOrders,
    historyOrders,
    isOrdersSyncing,
    refreshUserEcommerceData,
    syncOrdersDelta,
    openCheckout,
    openTrackingForOrder,
  };
}
