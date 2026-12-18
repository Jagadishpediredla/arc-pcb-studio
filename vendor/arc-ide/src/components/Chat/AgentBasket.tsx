import React, { useState, useEffect, useMemo, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { ShoppingBag, Plus, Check, ChevronDown, ExternalLink } from "lucide-react";
import { useStorefront } from "../ArcWorld/storefront/StorefrontContext";
import { executeUcpAction, isProductInCart } from "../ArcWorld/storefront/services/api";
import { BasketProductCard } from "./AgentBasketProductCard";

/**
 * BORDERLESS INDUSTRIAL BASKET (100% Solid Opaque Dark Surface, Elevated)
 */
export function AgentBasket({ 
  name, 
  idsString, 
  itemsData 
}: { 
  name: string; 
  idsString?: string; 
  itemsData?: any[];
}) {
  const [isExpanded, setIsExpanded] = useState(true);
  const [resolvedProducts, setResolvedProducts] = useState<Record<string, any>>({});
  const [basketItems, setBasketItems] = useState<any[]>([]);
  const [isAddingAll, setIsAddingAll] = useState(false);
  const [bundleInCart, setBundleInCart] = useState(false);
  const [cartSyncTick, setCartSyncTick] = useState(0);
  const bundleLockRef = useRef(false);
  const { addToCart, cartItems } = useStorefront();

  useEffect(() => {
    const handleCartUpdated = () => {
      setCartSyncTick((t) => t + 1);
    };
    window.addEventListener('arc-cart-updated', handleCartUpdated);
    return () => window.removeEventListener('arc-cart-updated', handleCartUpdated);
  }, []);

  const itemGroups = useMemo(() => {
    if (Array.isArray(itemsData) && itemsData.length > 0) {
      return itemsData.map(item => {
        if (typeof item === 'string') {
          const parts = item.trim().split('|');
          const cleanId = parts[0];
          const fallbackTitle = cleanId ? cleanId.replace(/[-_]/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase()) : 'Component';
          return {
            id: cleanId,
            vendor: parts[1] || 'Arc Electronics',
            title: parts[2] || fallbackTitle,
            price: parts[3],
            image: parts[4]
          };
        }
        const cleanId = item.id || item.product_id || item.handle || '';
        const fallbackTitle = cleanId ? cleanId.replace(/[-_]/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase()) : 'Component';
        return {
          id: cleanId,
          vendor: item.vendor || item.source || 'Arc Electronics',
          title: item.title || item.name || item.part_name || fallbackTitle,
          price: item.price,
          image: item.image || item.image_url
        };
      });
    }
    if (idsString) {
      return idsString.split(',').map(g => {
        const parts = g.trim().split('|');
        const cleanId = parts[0];
        const fallbackTitle = cleanId ? cleanId.replace(/[-_]/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase()) : 'Component';
        return { 
          id: cleanId, 
          vendor: parts[1] || 'Arc Electronics', 
          title: parts[2] || fallbackTitle,
          price: parts[3],
          image: parts[4]
        };
      });
    }
    return basketItems.map(item => {
      const cleanId = item.product_id || item.id || '';
      const fallbackTitle = cleanId ? cleanId.replace(/[-_]/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase()) : 'Component';
      return {
        id: cleanId,
        vendor: item.vendor || 'Arc Electronics',
        title: item.title || item.name || fallbackTitle,
        price: item.price,
        image: item.image
      };
    });
  }, [idsString, itemsData, basketItems]);

  useEffect(() => {
    const fetchBasket = async () => {
      if (idsString) return;
      try {
        const res = await executeUcpAction("manage_cart", { action: "get", basket_name: name });
        if (res.status === "success" && res.items) {
          setBasketItems(res.items);
        }
      } catch (e) {}
    };
    fetchBasket();
  }, [name, idsString]);

  useEffect(() => {
    itemGroups.forEach(async (group) => {
      if (!group.id) return;
      try {
        const res = await executeUcpAction("shoppee_get_product_details", { product_id: group.id });
        if (res.status === "success" && res.output) {
          setResolvedProducts(prev => ({ ...prev, [group.id]: res.output }));
        }
      } catch (e) {}
    });
  }, [itemGroups]);

  // Robust Price Parser
  const totalPrice = useMemo(() => {
    let sum = 0;
    itemGroups.forEach(group => {
      const p = resolvedProducts[group.id] || group;
      const priceStr = String(p.price || "0");
      const cleanPrice = priceStr.replace(/,/g, '').match(/\d+(\.\d+)?/);
      if (cleanPrice) sum += parseFloat(cleanPrice[0]);
    });
    return Math.round(sum);
  }, [resolvedProducts, itemGroups]);

  // Check if all items in bundle are in cart
  const allInCart = useMemo(() => {
    if (bundleInCart) return true;
    if (itemGroups.length === 0) return false;
    try {
      const saved = localStorage.getItem('arc_web_cart');
      const webCart: any[] = saved ? JSON.parse(saved) : [];
      const allInWeb = itemGroups.every(group => {
        const handle = resolvedProducts[group.id]?.handle;
        return webCart.some(it =>
          it &&
          ((group.id && (it.id === group.id || it.handle === group.id)) ||
            (handle && (it.id === handle || it.handle === handle)) ||
            (group.title && it.title === group.title))
        );
      });
      if (allInWeb) return true;
    } catch {}

    return itemGroups.every(group => {
      const product = resolvedProducts[group.id] || group;
      return isProductInCart(product, cartItems);
    });
  }, [itemGroups, resolvedProducts, cartItems, bundleInCart, cartSyncTick]);

  useEffect(() => {
    if (!allInCart && !isAddingAll) {
      bundleLockRef.current = false;
    }
  }, [allInCart, isAddingAll]);

  const handleBundleAddToCart = async (e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (allInCart || isAddingAll || bundleLockRef.current) return;

    // Commit visual Added state immediately on single click so UI feedback is instant
    bundleLockRef.current = true;
    setIsAddingAll(true);
    setBundleInCart(true);

    try {
      let currentWebCart: any[] = [];
      try {
        const saved = localStorage.getItem('arc_web_cart');
        const parsed = saved ? JSON.parse(saved) : [];
        if (Array.isArray(parsed)) currentWebCart = parsed;
      } catch {}

      let addedAnyNewItem = false;

      for (const group of itemGroups) {
        const product = resolvedProducts[group.id] || group;
        const cleanTitle = (product.name || product.title || group.title || group.id || 'Component').replace(/[[\]]/g, '').trim();
        const numPrice = typeof product.numericPrice === 'number'
          ? product.numericPrice
          : parseFloat(String(product.price || group.price || '0').replace(/[^\d.]/g, '')) || 0;
        const itemId = group.id || product.handle || product.id || cleanTitle;

        const alreadyExists = currentWebCart.some(
          (it) =>
            it &&
            (it.id === itemId ||
              it.handle === itemId ||
              (product.handle && (it.id === product.handle || it.handle === product.handle)) ||
              (cleanTitle && it.title === cleanTitle))
        );
        if (alreadyExists) {
          continue;
        }

        addedAnyNewItem = true;
        const itemToAdd = {
          id: itemId,
          handle: product.handle || itemId,
          variantId: product.variant_id || product.variantId || itemId,
          title: cleanTitle,
          name: cleanTitle,
          price: product.price ? String(product.price) : `₹${numPrice}`,
          numericPrice: numPrice,
          image: product.image || group.image || '',
          link: product.link || '',
          inStock: true,
          quiet: true,
          idempotent: true,
          skipEvent: true,
        };

        currentWebCart.push({ ...itemToAdd, qty: 1 });

        try {
          void addToCart(itemToAdd);
        } catch {}
      }

      if (addedAnyNewItem) {
        try {
          localStorage.setItem('arc_web_cart', JSON.stringify(currentWebCart));
        } catch {}
        try {
          window.dispatchEvent(new CustomEvent('arc-cart-updated', { detail: { cart: currentWebCart } }));
        } catch {}
        try {
          window.dispatchEvent(new CustomEvent('arc-add-to-cart', {
            detail: { product: currentWebCart[currentWebCart.length - 1], quantity: 1, notifyOnly: true },
          }));
        } catch {}

        try {
          const savedUser = localStorage.getItem('arcAuthUserJson');
          if (savedUser) {
            const parsedUser = JSON.parse(savedUser);
            if (parsedUser?.uid) {
              const compact = currentWebCart.map(it => ({
                id: it.id,
                vId: it.variantId,
                qty: it.qty,
                price: it.numericPrice,
              }));
              import('../../services/ecommerce').then(({ saveUserCart }) => {
                saveUserCart(null, parsedUser.uid, compact).catch(() => {});
              }).catch(() => {});
            }
          }
        } catch {}
      }
    } catch (err) {
      console.error('Bundle add failed', err);
    } finally {
      setIsAddingAll(false);
    }
  };

  const handleOpenStore = (e: React.MouseEvent) => {
    e.stopPropagation();
    window.dispatchEvent(new CustomEvent('arc-open-tile', { detail: { tileId: 'extensions' } }));
  };

  const scrollRef = useRef<HTMLDivElement>(null);

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className={`w-full rounded-[14px] overflow-hidden my-3 shadow-[0_8px_24px_rgba(0,0,0,0.45)] border-0 transition-colors flex flex-col ${
        isExpanded ? 'bg-card' : 'bg-card hover:bg-card-hover'
      }`}
    >
      {/* Header */}
      <div 
        className="w-full px-4 py-3.5 flex items-center justify-between cursor-pointer select-none"
        onClick={() => setIsExpanded(!isExpanded)}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-elevated flex items-center justify-center shrink-0">
            <ShoppingBag className="w-4 h-4 text-primary-bright" />
          </div>

          <div className="min-w-0">
            <p className="text-xs font-bold text-text-primary uppercase tracking-wider truncate leading-tight">
              {name || 'Hardware Bundle'}
            </p>
            <span className="text-[10px] font-semibold text-text-tertiary tracking-tight">
              {itemGroups.length} COMPONENTS
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="text-right">
            <p className="text-[9px] text-text-tertiary font-bold uppercase tracking-wider leading-none mb-1">TOTAL</p>
            <p className="text-sm font-bold text-primary-bright font-mono">
              {totalPrice > 0 ? `₹${totalPrice.toLocaleString()}` : '₹---'}
            </p>
          </div>
          <div className={`w-7 h-7 rounded-lg bg-elevated flex items-center justify-center transition-all duration-300 ${isExpanded ? 'rotate-180' : ''}`}>
             <ChevronDown className="w-3.5 h-3.5 text-icon-muted" />
          </div>
        </div>
      </div>

      <AnimatePresence initial={false}>
        {isExpanded && (
          <motion.div 
            key="content"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: "spring", stiffness: 350, damping: 35 }}
            className="w-full bg-panel overflow-hidden"
          >
            {/* Horizontal Component Shelf */}
            <div
              ref={scrollRef}
              className="px-3 pt-2 pb-3.5 flex gap-3 overflow-x-auto overscroll-x-contain basket-scroll-x select-none"
            >
              {itemGroups.map((group, idx) => (
                <BasketProductCard
                  key={group.id || idx}
                  group={group}
                  resolved={resolvedProducts[group.id]}
                />
              ))}
            </div>

            <div className="px-4 py-3 flex items-center justify-between bg-card">
              <button
                type="button"
                onClick={handleOpenStore}
                className="flex items-center gap-1.5 text-[11px] font-semibold text-text-secondary hover:text-primary-bright transition-colors border-0 bg-transparent cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" />
                <span>Open in Arc Electronics</span>
              </button>

              <motion.button
                type="button"
                onClick={handleBundleAddToCart}
                disabled={allInCart || isAddingAll}
                aria-disabled={allInCart || isAddingAll}
                whileTap={allInCart ? undefined : { scale: 0.96 }}
                transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                className={`px-3.5 py-1.5 rounded-[10px] font-semibold text-xs flex items-center justify-center gap-1.5 border-0 transition-all duration-300 ${
                  allInCart
                    ? 'bg-emerald-500 text-white shadow-[0_4px_16px_rgba(16,185,129,0.35)] cursor-default'
                    : 'bg-elevated hover:bg-elevated-hover text-text-primary shadow-card cursor-pointer'
                }`}
              >
                <AnimatePresence mode="wait" initial={false}>
                  {allInCart ? (
                    <motion.span
                      key="added"
                      initial={{ opacity: 0, scale: 0.8, y: 2 }}
                      animate={{ opacity: 1, scale: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.8, y: -2 }}
                      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                      className="inline-flex items-center gap-1.5"
                    >
                      <Check size={13} strokeWidth={2.8} />
                      <span>Added</span>
                    </motion.span>
                  ) : (
                    <motion.span
                      key="add"
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.9 }}
                      transition={{ duration: 0.16 }}
                      className="inline-flex items-center gap-1.5"
                    >
                      <Plus size={13} strokeWidth={2.5} />
                      <span>Add Bundle</span>
                    </motion.span>
                  )}
                </AnimatePresence>
              </motion.button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
