import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  NormalizedProduct,
  CompactCartItem,
  saveUserCart,
  saveUserWishlist,
} from '../../../services/ecommerce';
import { arcCloudSync } from '../../../services/ecommerce/arcCloudSync';
import { CartItem, User } from './storefrontTypes';

function normalizeProductTitle(t: any): string {
  return String(t || '').replace(/[\[\]]/g, '').trim().toLowerCase();
}

function matchesCartProduct(item: CartItem, prod: any): boolean {
  if (!item || !prod) return false;
  const targetIds = [
    prod.id,
    prod.product_id,
    prod.variantId,
    prod.variant_id,
    prod.handle,
    prod.sku,
  ]
    .filter(Boolean)
    .map((x) => String(x).trim());

  const itemIds = [
    item.id,
    item.variantId,
    (item as any).handle,
    item.sku,
  ]
    .filter(Boolean)
    .map((x) => String(x).trim());

  if (targetIds.some((id) => itemIds.includes(id))) {
    return true;
  }

  const targetTitle = normalizeProductTitle(prod.title || prod.name);
  const itemTitle = normalizeProductTitle(item.title);
  return Boolean(targetTitle && itemTitle && targetTitle === itemTitle);
}

function cartItemToNormalizedProduct(item: CartItem): NormalizedProduct {
  return {
    id: item.id,
    variantId: item.variantId || item.id,
    sku: item.sku || item.id,
    title: item.title,
    handle: (item as any).handle || item.id,
    price: item.price || `₹${item.numericPrice}`,
    numericPrice: item.numericPrice,
    baseNumericPrice: item.baseNumericPrice || item.numericPrice,
    image: item.image || '',
    images: item.image ? [item.image] : [],
    vendor: 'Arc Electronics',
    productType: 'Hardware Component',
    inStock: item.inStock !== false,
    description: '',
    tags: [],
    link: item.link || '',
  };
}

export function useStorefrontCart(user: User | null) {
  const [cart, setCart] = useState<CartItem[]>(() => {
    try {
      const saved = localStorage.getItem('arc_web_cart');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const cartRef = useRef<CartItem[]>(cart);
  cartRef.current = cart;
  const selfBroadcastRef = useRef(false);

  // Selected Cart Item IDs for selective checkout
  const [selectedCartIds, setSelectedCartIds] = useState<string[]>(() => {
    try {
      const savedSel = localStorage.getItem('arc_web_cart_selected');
      if (savedSel) {
        const parsed = JSON.parse(savedSel);
        if (Array.isArray(parsed)) return parsed;
      }
      const savedCart = localStorage.getItem('arc_web_cart');
      const items: CartItem[] = savedCart ? JSON.parse(savedCart) : [];
      return items.map((it) => it.id);
    } catch {
      return [];
    }
  });

  // Keep selectedCartIds in sync when cart items change externally
  const knownCartIdsRef = useRef<Set<string>>(new Set(cart.map((it) => it.id)));
  useEffect(() => {
    setSelectedCartIds((prev) => {
      const currentIds = cart.map((it) => it.id);
      const currentSet = new Set(currentIds);
      // Retain existing selections that are still in cart
      const kept = prev.filter((id) => currentSet.has(id));
      // Auto-select newly added cart items that weren't known before
      const newlyAdded = currentIds.filter((id) => !knownCartIdsRef.current.has(id));
      knownCartIdsRef.current = currentSet;
      const merged = Array.from(new Set([...kept, ...newlyAdded]));
      // If prev was empty and all items are new on initial hydration, select all
      const finalIds = merged.length === 0 && prev.length === 0 && currentIds.length > 0 ? currentIds : merged;
      try {
        localStorage.setItem('arc_web_cart_selected', JSON.stringify(finalIds));
      } catch {}
      return finalIds;
    });
  }, [cart]);

  const [wishlistIds, setWishlistIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('arc_web_wishlist_ids');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [wishlistProducts, setWishlistProducts] = useState<NormalizedProduct[]>(() => {
    try {
      const saved = localStorage.getItem('arc_web_wishlist_products');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('arc_web_wishlist_ids', JSON.stringify(wishlistIds));
    } catch {}
  }, [wishlistIds]);

  useEffect(() => {
    try {
      localStorage.setItem('arc_web_wishlist_products', JSON.stringify(wishlistProducts));
    } catch {}
  }, [wishlistProducts]);

  const [isWishlistOpen, setIsWishlistOpen] = useState(false);
  const [isCartOpen, setIsCartOpen] = useState(false);

  const handleOpenCart = useCallback(() => setIsCartOpen(true), []);
  const handleCloseCart = useCallback(() => setIsCartOpen(false), []);

  const syncCartToStorage = useCallback(
    (updatedCart: CartItem[]) => {
      try {
        localStorage.setItem('arc_web_cart', JSON.stringify(updatedCart));
      } catch {}
      selfBroadcastRef.current = true;
      try {
        window.dispatchEvent(new CustomEvent('arc-cart-updated', { detail: { cart: updatedCart } }));
      } finally {
        selfBroadcastRef.current = false;
      }

      const compact: CompactCartItem[] = updatedCart.map((it) => ({
        id: it.id,
        vId: it.variantId,
        qty: it.qty,
        price: it.numericPrice,
        title: it.title,
        image: it.image,
      }));
      arcCloudSync.pushPatch({ cart: compact });

      if (user?.uid) {
        saveUserCart(null, user.uid, compact).catch((err) =>
          console.error('Failed to sync cart to Cloud:', err)
        );
      }
    },
    [user]
  );

  const syncWishlistToCloud = useCallback(
    (nextIds: string[]) => {
      try {
        localStorage.setItem('arc_web_wishlist_ids', JSON.stringify(nextIds));
      } catch {}
      arcCloudSync.pushPatch({ wishlist: nextIds });
      if (user?.uid) {
        saveUserWishlist(null, user.uid, nextIds).catch((err) =>
          console.error('Failed to sync wishlist to Cloud:', err)
        );
      }
    },
    [user]
  );

  useEffect(() => {
    const handleExternalCartSync = (e: any) => {
      if (selfBroadcastRef.current) return;
      try {
        const list = Array.isArray(e?.detail?.cart)
          ? e.detail.cart
          : Array.isArray(e?.detail)
            ? e.detail
            : JSON.parse(localStorage.getItem('arc_web_cart') || '[]');
        if (Array.isArray(list)) {
          cartRef.current = list;
          setCart(list);
        }
      } catch {}
    };
    window.addEventListener('arc-cart-updated', handleExternalCartSync);
    return () => window.removeEventListener('arc-cart-updated', handleExternalCartSync);
  }, []);

  useEffect(() => {
    const handleWishlistSync = (e: any) => {
      if (Array.isArray(e.detail)) {
        setWishlistIds(e.detail);
      }
    };
    window.addEventListener('arc-wishlist-synced', handleWishlistSync);
    return () => window.removeEventListener('arc-wishlist-synced', handleWishlistSync);
  }, []);

  const addToCart = useCallback(
    (product: NormalizedProduct | any, quantity = 1) => {
      const prodId = String(
        product.id || product.product_id || product.variant_id || product.handle || ''
      );
      if (!prodId) return;

      const prev = cartRef.current;
      const existingIdx = prev.findIndex((item) => matchesCartProduct(item, product));
      if (product?.idempotent && existingIdx >= 0) {
        return;
      }

      let targetItemId = prodId;
      let nextCart: CartItem[];
      if (existingIdx >= 0) {
        targetItemId = prev[existingIdx].id;
        nextCart = prev.map((item, idx) =>
          idx === existingIdx ? { ...item, qty: item.qty + quantity } : item
        );
      } else {
        const numPrice =
          typeof product.numericPrice === 'number'
            ? product.numericPrice
            : typeof product.numeric_price === 'number'
              ? product.numeric_price
              : parseFloat(String(product.price || '0').replace(/[^\d.]/g, '')) || 0;

        nextCart = [
          ...prev,
          {
            id: prodId,
            variantId: product.variantId || product.variant_id || prodId,
            sku: product.sku || '',
            title: product.title || product.name || 'Component',
            price: product.price ? String(product.price) : `₹${numPrice}`,
            numericPrice: numPrice,
            baseNumericPrice: product.baseNumericPrice || numPrice,
            qty: quantity,
            image:
              product.image ||
              (Array.isArray(product.images) ? product.images[0] : '') ||
              '',
            link: product.link || '',
            inStock:
              product.inStock !== undefined
                ? product.inStock
                : product.in_stock !== undefined
                  ? product.in_stock
                  : true,
          },
        ];
      }

      cartRef.current = nextCart;
      setCart(nextCart);
      setSelectedCartIds((prevSel) => {
        const nextSel = prevSel.includes(targetItemId) ? prevSel : [...prevSel, targetItemId];
        try {
          localStorage.setItem('arc_web_cart_selected', JSON.stringify(nextSel));
        } catch {}
        return nextSel;
      });
      syncCartToStorage(nextCart);
    },
    [syncCartToStorage]
  );

  useEffect(() => {
    const handleAddEvent = (e: any) => {
      if (e.detail?.notifyOnly) {
        if (e.detail?.openCart) setIsCartOpen(true);
        return;
      }
      const prod = e.detail?.product;
      const qty = e.detail?.quantity || 1;
      if (prod) {
        addToCart(prod, qty);
        if (e.detail?.openCart) {
          setIsCartOpen(true);
        }
      }
    };
    try {
      if (localStorage.getItem('arc_open_cart_pending') === '1') {
        localStorage.removeItem('arc_open_cart_pending');
        setIsCartOpen(true);
      }
    } catch {}
    window.addEventListener('arc-add-to-cart', handleAddEvent);
    return () => window.removeEventListener('arc-add-to-cart', handleAddEvent);
  }, [addToCart]);

  const updateCartQty = useCallback(
    (id: string, qty: number) => {
      const prev = cartRef.current;
      const nextCart =
        qty <= 0
          ? prev.filter((item) => item.id !== id)
          : prev.map((item) => (item.id === id ? { ...item, qty } : item));
      cartRef.current = nextCart;
      setCart(nextCart);
      if (qty <= 0) {
        setSelectedCartIds((prevSel) => {
          const nextSel = prevSel.filter((itemId) => itemId !== id);
          try {
            localStorage.setItem('arc_web_cart_selected', JSON.stringify(nextSel));
          } catch {}
          return nextSel;
        });
      }
      syncCartToStorage(nextCart);
    },
    [syncCartToStorage]
  );

  const toggleCartItemSelection = useCallback((id: string) => {
    setSelectedCartIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      try {
        localStorage.setItem('arc_web_cart_selected', JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const selectAllCartItems = useCallback((selectAll: boolean) => {
    const next = selectAll ? cartRef.current.map((it) => it.id) : [];
    setSelectedCartIds(next);
    try {
      localStorage.setItem('arc_web_cart_selected', JSON.stringify(next));
    } catch {}
  }, []);

  const selectOnlyCartItem = useCallback((id: string) => {
    const next = [id];
    setSelectedCartIds(next);
    try {
      localStorage.setItem('arc_web_cart_selected', JSON.stringify(next));
    } catch {}
  }, []);

  // Remove only the checked-out items after order placement, keeping unselected items in cart
  const removeCheckedOutItems = useCallback(
    (checkedOutIds: string[]) => {
      const removeSet = new Set(checkedOutIds);
      const remaining = cartRef.current.filter((item) => !removeSet.has(item.id));
      cartRef.current = remaining;
      setCart(remaining);
      const remainingIds = remaining.map((it) => it.id);
      setSelectedCartIds(remainingIds);
      try {
        localStorage.setItem('arc_web_cart_selected', JSON.stringify(remainingIds));
      } catch {}
      syncCartToStorage(remaining);
    },
    [syncCartToStorage]
  );

  const toggleWishlist = useCallback(
    (product: NormalizedProduct) => {
      setWishlistIds((prev) => {
        const isFav = prev.includes(product.id);
        const nextIds = isFav ? prev.filter((id) => id !== product.id) : [...prev, product.id];
        syncWishlistToCloud(nextIds);
        return nextIds;
      });
      setWishlistProducts((prev) => {
        const exists = prev.some((p) => p.id === product.id);
        const nextProds = exists ? prev.filter((p) => p.id !== product.id) : [...prev, product];
        try {
          localStorage.setItem('arc_web_wishlist_products', JSON.stringify(nextProds));
        } catch {}
        return nextProds;
      });
    },
    [syncWishlistToCloud]
  );

  // Move a specific item from active Cart -> Favorites / Saved for Later
  const moveToFavorites = useCallback(
    (item: CartItem) => {
      const normalized = cartItemToNormalizedProduct(item);
      setWishlistIds((prev) => {
        const nextIds = prev.includes(item.id) ? prev : [...prev, item.id];
        syncWishlistToCloud(nextIds);
        return nextIds;
      });
      setWishlistProducts((prev) => {
        const nextProds = prev.some((p) => p.id === item.id) ? prev : [...prev, normalized];
        try {
          localStorage.setItem('arc_web_wishlist_products', JSON.stringify(nextProds));
        } catch {}
        return nextProds;
      });
      updateCartQty(item.id, 0);
    },
    [syncWishlistToCloud, updateCartQty]
  );

  // Move all currently selected cart items to Favorites / Saved for Later
  const moveSelectedToFavorites = useCallback(() => {
    const itemsToMove = cartRef.current.filter((it) => selectedCartIds.includes(it.id));
    if (itemsToMove.length === 0) return;
    const normalizedList = itemsToMove.map(cartItemToNormalizedProduct);
    const moveIds = new Set(itemsToMove.map((it) => it.id));

    setWishlistIds((prev) => {
      const nextIds = Array.from(new Set([...prev, ...itemsToMove.map((it) => it.id)]));
      syncWishlistToCloud(nextIds);
      return nextIds;
    });
    setWishlistProducts((prev) => {
      const existingIds = new Set(prev.map((p) => p.id));
      const nextProds = [...prev, ...normalizedList.filter((p) => !existingIds.has(p.id))];
      try {
        localStorage.setItem('arc_web_wishlist_products', JSON.stringify(nextProds));
      } catch {}
      return nextProds;
    });

    const remainingCart = cartRef.current.filter((it) => !moveIds.has(it.id));
    cartRef.current = remainingCart;
    setCart(remainingCart);
    const remainingIds = remainingCart.map((it) => it.id);
    setSelectedCartIds(remainingIds);
    try {
      localStorage.setItem('arc_web_cart_selected', JSON.stringify(remainingIds));
    } catch {}
    syncCartToStorage(remainingCart);
  }, [selectedCartIds, syncWishlistToCloud, syncCartToStorage]);

  // Move an item from Favorites / Saved for Later -> active Cart (and select it for checkout)
  const moveFavoriteToCart = useCallback(
    (product: NormalizedProduct) => {
      addToCart(product, 1);
      setWishlistIds((prev) => {
        const nextIds = prev.filter((id) => id !== product.id);
        syncWishlistToCloud(nextIds);
        return nextIds;
      });
      setWishlistProducts((prev) => {
        const nextProds = prev.filter((p) => p.id !== product.id);
        try {
          localStorage.setItem('arc_web_wishlist_products', JSON.stringify(nextProds));
        } catch {}
        return nextProds;
      });
    },
    [addToCart, syncWishlistToCloud]
  );

  // Selected Cart subset for checkout & order summary
  const selectedCart = useMemo(() => {
    const selSet = new Set(selectedCartIds);
    return cart.filter((item) => selSet.has(item.id));
  }, [cart, selectedCartIds]);

  const cartSubtotal = useMemo(() => {
    return selectedCart.reduce((acc, item) => acc + item.numericPrice * item.qty, 0);
  }, [selectedCart]);

  const shippingFee = cartSubtotal >= 499 || cartSubtotal === 0 ? 0 : 49;
  const cartTotal = cartSubtotal + shippingFee;

  return {
    cart,
    setCart,
    selectedCartIds,
    selectedCart,
    toggleCartItemSelection,
    selectAllCartItems,
    selectOnlyCartItem,
    removeCheckedOutItems,
    wishlistIds,
    setWishlistIds,
    wishlistProducts,
    setWishlistProducts,
    isWishlistOpen,
    setIsWishlistOpen,
    isCartOpen,
    setIsCartOpen,
    handleOpenCart,
    handleCloseCart,
    addToCart,
    updateCartQty,
    toggleWishlist,
    moveToFavorites,
    moveSelectedToFavorites,
    moveFavoriteToCart,
    cartSubtotal,
    shippingFee,
    cartTotal,
  };
}
