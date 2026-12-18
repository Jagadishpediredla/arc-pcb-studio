import React, { useState, useCallback, useMemo, useEffect, useRef } from "react";
import { safeFetch } from "../services/api";
import { useAuth } from "../../../../contexts/AuthContext";
import {
  saveUserCart,
  saveUserWishlist,
  CompactCartItem,
} from "../../../../services/ecommerce";

interface UseStorefrontCartWishlistProps {
  showToast: (message: string, type?: "success" | "info") => void;
  closeAllModals: () => void;
  setSelectedProduct: (p: any | null) => void;
}

export function useStorefrontCartWishlist({
  showToast,
  closeAllModals,
  setSelectedProduct,
}: UseStorefrontCartWishlistProps) {
  const { user } = useAuth();

  const [cartId, setCartId] = useState<string | null>(
    typeof window !== "undefined" ? localStorage.getItem("ucp_cart_id") : null,
  );
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [cartItems, setCartItems] = useState<any[]>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("ucp_cart_items");
      return saved ? JSON.parse(saved) : [];
    }
    return [];
  });
  const [activeBasket, setActiveBasket] = useState<string>("Main");
  const [isAddingToCart, setIsAddingToCart] = useState(false);

  const [wishlist, setWishlist] = useState<any[]>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("ucp_wishlist");
      return saved ? JSON.parse(saved) : [];
    }
    return [];
  });
  const [wishlistIds, setWishlistIds] = useState<string[]>([]);
  const [isWishlistOpen, setIsWishlistOpen] = useState(false);
  const cartItemsRef = useRef(cartItems);
  cartItemsRef.current = cartItems;
  const wishlistRef = useRef(wishlist);
  wishlistRef.current = wishlist;

  const fetchCart = useCallback(async (basketName?: string) => {
    const targetBasket = basketName || activeBasket;
    try {
      const data = await safeFetch("/ucp/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "get_cart",
          input: { basket_name: targetBasket },
        }),
      });
      if (data.status === "success") {
        if (data.items) {
          setCartItems(data.items);
        }
      }
    } catch (err) {
      console.error("Failed to fetch cart", err);
    }
  }, [activeBasket]);

  const handleAddToCart = useCallback(async (product: any) => {
    setIsAddingToCart(true);
    try {
      const prodId = product.id?.toString() || product.product_id?.toString() || "";
      const vId = product.variantId?.toString() || product.variant_id?.toString() || product.variants?.[0]?.id?.toString() || prodId;
      const prodHandle = product.handle?.toString() || "";
      const prodTitle = String(product.title || product.name || "").trim().toLowerCase();
      const cleanNum = product.numericPrice || parseFloat(String(product.price || '0').replace(/[^\d.]/g, '')) || 0;
      const addQty = product.qty || 1;

      const prev = cartItemsRef.current;
      const existingIdx = prev.findIndex(it => {
        const itIds = [it.id, it.product?.id, it.product?.handle, it.product?.variantId].filter(Boolean).map(String);
        const matchId = [prodId, vId, prodHandle].filter(Boolean).some(id => itIds.includes(id));
        if (matchId) return true;
        const itTitle = String(it.product?.title || it.title || "").trim().toLowerCase();
        return Boolean(prodTitle && itTitle && prodTitle === itTitle);
      });

      if (product?.idempotent && existingIdx >= 0) {
        return;
      }

      let nextCart: any[];
      if (existingIdx >= 0) {
        nextCart = prev.map((it, idx) => idx === existingIdx ? { ...it, qty: (it.qty || 1) + addQty, quantity: (it.qty || 1) + addQty } : it);
      } else {
        nextCart = [...prev, {
          id: prodId,
          qty: addQty,
          quantity: addQty,
          product: {
            id: prodId,
            handle: prodHandle || prodId,
            variantId: vId,
            title: product.title || product.name || "Electronic Component",
            price: product.price || `₹${cleanNum}`,
            numericPrice: cleanNum,
            image: product.image || product.images_info?.[0]?.src || "",
            link: product.link || ""
          }
        }];
      }

      cartItemsRef.current = nextCart;
      setCartItems(nextCart);

      if (user?.uid) {
        const compact: CompactCartItem[] = nextCart.map(it => ({
          id: it.id || it.product?.id,
          vId: it.product?.variantId || it.id || it.product?.id,
          qty: it.qty || it.quantity || 1,
          price: it.product?.numericPrice || parseFloat(String(it.product?.price || '0').replace(/[^\d.]/g, '')) || 0
        }));
        saveUserCart(null, user.uid, compact).catch(err => console.error("IDE Cart Sync failed:", err));
      }

      // Background UCP sync; skip re-broadcasting arc-add-to-cart when caller already handled UI cart update
      safeFetch("/ucp/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add_to_cart",
          input: {
            basket_name: activeBasket,
            product_id: product.id,
            qty: product.qty || 1,
            idempotent: Boolean(product?.idempotent),
            skip_event: Boolean(product?.skipEvent || product?.idempotent),
          },
        }),
      }).catch(() => {});

      if (!product?.quiet) {
        // Do not auto-shift UI on add-to-cart; only explicit user click or show_ui_modal shifts UI
        showToast("Added to basket", "success");
      }
    } catch (err) {
      console.error("Failed to add to basket", err);
      showToast("Failed to add to basket", "info");
    } finally {
      setIsAddingToCart(false);
    }
  }, [user?.uid, activeBasket, showToast, setSelectedProduct]);

  const handleRemoveFromCart = useCallback(async (productId: string) => {
    setCartItems(prev => {
      const nextCart = prev.filter(it => it.id !== productId && it.product?.id !== productId);
      if (user?.uid) {
        const compact: CompactCartItem[] = nextCart.map(it => ({
          id: it.id || it.product?.id,
          vId: it.product?.variantId || it.id || it.product?.id,
          qty: it.qty || it.quantity || 1,
          price: it.product?.numericPrice || parseFloat(String(it.product?.price || '0').replace(/[^\d.]/g, '')) || 0
        }));
        saveUserCart(null, user.uid, compact).catch(err => console.error("IDE Remove Cart Sync failed:", err));
      }
      return nextCart;
    });

    safeFetch("/ucp/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "remove_from_cart",
        input: { basket_name: activeBasket, product_id: productId },
      }),
    }).catch(() => {});

    showToast("Removed from basket", "info");
  }, [user?.uid, activeBasket, showToast]);

  const handleUpdateQty = useCallback(async (productId: string, newQty: number) => {
    setCartItems(prev => {
      const nextCart = newQty < 1 
        ? prev.filter(it => it.id !== productId && it.product?.id !== productId)
        : prev.map(it => (it.id === productId || it.product?.id === productId) ? { ...it, qty: newQty, quantity: newQty } : it);

      if (user?.uid) {
        const compact: CompactCartItem[] = nextCart.map(it => ({
          id: it.id || it.product?.id,
          vId: it.product?.variantId || it.id || it.product?.id,
          qty: it.qty || it.quantity || 1,
          price: it.product?.numericPrice || parseFloat(String(it.product?.price || '0').replace(/[^\d.]/g, '')) || 0
        }));
        saveUserCart(null, user.uid, compact).catch(err => console.error("IDE Update Cart Qty Sync failed:", err));
      }
      return nextCart;
    });

    safeFetch("/ucp/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "update_cart_qty",
        input: { basket_name: activeBasket, product_id: productId, qty: newQty },
      }),
    }).catch(() => {});
  }, [user?.uid, activeBasket]);

  const toggleWishlist = useCallback((product: any, e?: React.MouseEvent) => {
    if (!product) return;
    e?.stopPropagation?.();
    const prodId = product.id?.toString() || product.link;
    const prev = wishlistRef.current;
    const exists = prev.some((p) => p && (p.id?.toString() === prodId || p.link === product.link));
    let nextWishlist: any[];
    if (exists) {
      showToast("Removed from wishlist", "info");
      nextWishlist = prev.filter((p) => p && (p.id?.toString() !== prodId && p.link !== product.link));
    } else {
      showToast("Added to wishlist", "success");
      nextWishlist = [...prev, product];
    }
    const nextIds = nextWishlist.map(p => p.id?.toString() || p.link).filter(Boolean);
    wishlistRef.current = nextWishlist;
    setWishlist(nextWishlist);
    setWishlistIds(nextIds);
    localStorage.setItem("ucp_wishlist", JSON.stringify(nextWishlist));
    if (user?.uid) {
      saveUserWishlist(null, user.uid, nextIds).catch(err => console.error("IDE Wishlist Sync failed:", err));
    }
  }, [user?.uid, showToast]);

  const totalCartItems = useMemo(() => {
    return cartItems.reduce((acc, item) => acc + (item.qty || item.quantity || 0), 0);
  }, [cartItems]);

  const totalWishlistItems = useMemo(() => {
    return wishlist.length;
  }, [wishlist]);

  const handleOpenAllLinks = useCallback(() => {
    if (cartItems.length === 0) return;
    cartItems.forEach((item) => {
      if (item.product?.link) {
        window.open(item.product.link, "_blank", "noopener,noreferrer");
      }
    });
    showToast("Opening vendor links in new tabs", "info");
  }, [cartItems, showToast]);

  const handleExportCSV = useCallback(() => {
    if (cartItems.length === 0) return;
    const headers = ["Title", "Vendor", "SKU", "Price", "Quantity", "Link"];
    const rows = cartItems.map((item) => [
      `"${(item.product?.title || "").replace(/"/g, '""')}"`,
      `"${item.product?.source || ""}"`,
      `"${item.product?.sku || ""}"`,
      `"${item.product?.price || ""}"`,
      item.quantity || item.qty,
      `"${item.product?.link || ""}"`,
    ]);
    const csvContent = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", "sourcing_basket.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast("Basket exported to CSV", "success");
  }, [cartItems, showToast]);

  const handleExportWishlistCSV = useCallback(() => {
    if (wishlist.length === 0) return;
    const headers = ["Title", "Vendor", "SKU", "Price", "Link"];
    const rows = wishlist.map((item) => [
      `"${(item.title || "").replace(/"/g, '""')}"`,
      `"${item.source || ""}"`,
      `"${item.sku || ""}"`,
      `"${item.price || ""}"`,
      `"${item.link || ""}"`,
    ]);
    const csvContent = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", "wishlist.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast("Wishlist exported to CSV", "success");
  }, [wishlist, showToast]);

  useEffect(() => {
    try {
      localStorage.setItem("ucp_wishlist", JSON.stringify(wishlist));
    } catch (e) {
      console.warn("Failed to persist ucp_wishlist to localStorage:", e);
    }
  }, [wishlist]);

  useEffect(() => {
    try {
      localStorage.setItem("ucp_cart_items", JSON.stringify(cartItems));
    } catch (e) {
      console.warn("Failed to persist ucp_cart_items to localStorage:", e);
    }
  }, [cartItems]);

  return {
    cartId,
    setCartId,
    isCartOpen,
    setIsCartOpen: (val: boolean) => { if (val) closeAllModals(); setIsCartOpen(val); },
    cartItems,
    setCartItems,
    activeBasket,
    setActiveBasket,
    isAddingToCart,
    wishlist,
    setWishlist,
    wishlistIds,
    setWishlistIds,
    isWishlistOpen,
    setIsWishlistOpen: (val: boolean) => { if (val) closeAllModals(); setIsWishlistOpen(val); },
    fetchCart,
    handleAddToCart,
    handleRemoveFromCart,
    handleUpdateQty,
    toggleWishlist,
    totalCartItems,
    totalWishlistItems,
    handleOpenAllLinks,
    handleExportCSV,
    handleExportWishlistCSV,
  };
}
