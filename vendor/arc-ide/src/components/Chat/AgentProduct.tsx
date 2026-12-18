import React, { useState, useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import { Plus, ShoppingCart, Check, ExternalLink } from "lucide-react";
import { useStorefront } from "../ArcWorld/storefront/StorefrontContext";
import { executeUcpAction, isProductInCart } from "../ArcWorld/storefront/services/api";
import { ProductFullPageView } from "../electronics/ProductFullPageView";
import { NormalizedProduct } from "../../services/ecommerce";

/**
 * HIGH-DENSITY AGENT PRODUCT COMPONENT
 * Solid opaque dark surface (#161B24), borderless, floating with elevation.
 * Displays component name, price, open-in-store button, and one-click cloud cart sync.
 */
export function AgentProduct({ 
  dataString, 
  vendorHint, 
  titleHint, 
  priceHint, 
  imageHint, 
  linkHint, 
  compact 
}: { 
  dataString: string; 
  vendorHint?: string;
  titleHint?: string;
  priceHint?: string;
  imageHint?: string;
  linkHint?: string;
  compact?: boolean;
}) {
  const [product, setProduct] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [localInCart, setLocalInCart] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const { cartItems, addToCart, wishlist, toggleWishlist } = useStorefront();
  const addLockRef = useRef(false);
  const wishlistLockRef = useRef(false);

  const resolveProduct = async () => {
    if (!dataString) return;
    setLoading(true);
    try {
      const res = await executeUcpAction("shoppee_get_product_details", { 
        product_id: dataString.trim() 
      });
      if (res.status === "success" && res.output) {
        setProduct(res.output);
      }
    } catch (e) {
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setImageError(false);
    resolveProduct();
  }, [dataString, imageHint]);

  // Check initial cart state and listen to real-time cart updates
  useEffect(() => {
    const checkCart = () => {
      try {
        const saved = localStorage.getItem('arc_web_cart');
        if (saved) {
          const list: any[] = JSON.parse(saved);
          const found = list.some(it => it.id === dataString || it.id === product?.id || (product?.handle && it.id === product.handle));
          if (found) setLocalInCart(true);
        }
      } catch {}
    };
    checkCart();

    const handleCartUpdate = (e: any) => {
      const list = e.detail?.cart || [];
      const found = list.some((it: any) => it.id === dataString || it.id === product?.id || (product?.handle && it.id === product.handle));
      setLocalInCart(found);
    };

    window.addEventListener('arc-cart-updated', handleCartUpdate);
    return () => window.removeEventListener('arc-cart-updated', handleCartUpdate);
  }, [dataString, product?.id, product?.handle]);

  const resolveTitle = () => {
    if (product?.title && product.title.trim()) return product.title;
    if (product?.name && product.name.trim()) return product.name;
    if (titleHint && titleHint.trim()) return titleHint;
    if ((product as any)?.handle && (product as any).handle.trim()) {
      return (product as any).handle.replace(/[-_]/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase());
    }
    if (dataString && dataString.trim()) {
      const clean = dataString.trim();
      if (clean.startsWith('gid://shopify/Product/')) {
        return 'Electronic Hardware Component';
      }
      return clean.replace(/[-_]/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase());
    }
    return "Electronic Component";
  };

  const cleanTitle = resolveTitle().replace(/[[\]]/g, '').trim();

  const displayData = { 
    id: dataString,
    title: cleanTitle,
    name: cleanTitle,
    price: product?.price || priceHint || "₹---", 
    vendor: product?.vendor || vendorHint || "Arc Electronics", 
    image: product?.image || imageHint || null,
    link: product?.link || linkHint || null,
    handle: product?.handle || dataString
  };

  const isInCart = localInCart || isProductInCart(product || { product_id: dataString, vendor: vendorHint, title: cleanTitle }, cartItems);
  const isWishlisted = useMemo(() => {
    const ids = [dataString, product?.id, product?.handle].filter(Boolean).map((v) => String(v));
    return (wishlist || []).some((w: any) =>
      ids.includes(String(w?.id || "")) ||
      ids.includes(String(w?.product_id || "")) ||
      ids.includes(String(w?.handle || ""))
    );
  }, [wishlist, dataString, product?.id, product?.handle]);

  useEffect(() => {
    if (!isInCart) addLockRef.current = false;
  }, [isInCart]);

  useEffect(() => {
    if (!isWishlisted) wishlistLockRef.current = false;
  }, [isWishlisted]);

  // Normalized product representation for FullPageView SSOT
  const normalizedProduct: NormalizedProduct = useMemo(() => {
    return {
      id: product?.id || dataString,
      title: cleanTitle,
      name: cleanTitle,
      price: displayData.price,
      vendor: displayData.vendor,
      image: displayData.image || '',
      images: product?.images || (displayData.image ? [displayData.image] : []),
      handle: product?.handle || displayData.handle || dataString,
      description: product?.description || product?.summary || '',
      inStock: product?.inStock !== false,
      variants: product?.variants || [],
      variantId: product?.variantId || product?.variant_id || dataString,
      sku: product?.sku || dataString,
      tags: product?.tags || [],
      specs: product?.specs || {},
      productType: product?.productType || 'Electronic Component'
    } as any;
  }, [product, dataString, cleanTitle, displayData]);

  // Open product directly in Arc Electronics Storefront (when specifically requested from full page modal)
  const handleRealOpenInArcElectronics = () => {
    setIsModalOpen(false);
    const prodToOpen = {
      ...(product || {}),
      id: product?.id || dataString,
      title: product?.title || cleanTitle,
      name: product?.name || product?.title || cleanTitle,
      price: product?.price || displayData.price,
      image: product?.image || displayData.image,
      link: product?.link || displayData.link,
      handle: product?.handle || displayData.handle || dataString
    };

    try {
      localStorage.setItem('arc_open_product_pending', JSON.stringify({ product: prodToOpen, productId: dataString }));
    } catch {}

    // 1. Switch to Arc Electronics view / Command Panel
    window.dispatchEvent(new CustomEvent('arc-open-tile', { detail: { tileId: 'extensions' } }));

    // 2. Open this specific product in ProductFullPageView inside Arc Electronics
    window.dispatchEvent(new CustomEvent('arc-open-product', {
      detail: { product: prodToOpen, productId: dataString }
    }));

    window.setTimeout(() => {
      try {
        if (localStorage.getItem('arc_open_product_pending')) {
          window.dispatchEvent(new CustomEvent('arc-open-product', {
            detail: { product: prodToOpen, productId: dataString }
          }));
        }
      } catch {}
    }, 120);
  };

  // Add item to cart idempotently (no duplicate increments) and sync to cloud RTDB
  const handleAddToCart = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (isInCart || addLockRef.current) return;
    addLockRef.current = true;

    const baseItem = product || {
      id: dataString,
      product_id: dataString,
      variantId: product?.variant_id || product?.variantId || dataString,
      title: cleanTitle,
      name: cleanTitle,
      price: displayData.price,
      numericPrice: parseFloat(String(displayData.price || '0').replace(/[^\d.]/g, '')) || 0,
      image: displayData.image,
      link: displayData.link,
      inStock: true
    };
    const itemToAdd = { ...baseItem, quiet: true, idempotent: true, skipEvent: true };

    // 1. Check persisted cart before dispatching or mutating (strictly once)
    let alreadyPresent = false;
    try {
      const saved = localStorage.getItem('arc_web_cart');
      const currentList: any[] = saved ? JSON.parse(saved) : [];
      const normTitle = cleanTitle.toLowerCase();
      alreadyPresent = currentList.some(
        it => it && (
          it.id === dataString ||
          it.handle === dataString ||
          (product?.id && (it.id === product.id || it.product_id === product.id)) ||
          (product?.handle && (it.id === product.handle || it.handle === product.handle)) ||
          (normTitle && String(it.title || it.name || "").trim().toLowerCase() === normTitle)
        )
      );
      if (alreadyPresent) {
        setLocalInCart(true);
        return;
      }

      const updated = [...currentList, {
        id: dataString,
        variantId: itemToAdd.variantId || dataString,
        title: cleanTitle,
        name: cleanTitle,
        price: displayData.price,
        numericPrice: parseFloat(String(displayData.price || '0').replace(/[^\d.]/g, '')) || 0,
        qty: 1,
        image: displayData.image,
        link: displayData.link,
        inStock: true
      }];
      localStorage.setItem('arc_web_cart', JSON.stringify(updated));
      window.dispatchEvent(new CustomEvent('arc-cart-updated', { detail: { cart: updated } }));

      // Synchronize directly with Firebase RTDB user cart
      const savedUser = localStorage.getItem('arcAuthUserJson');
      if (savedUser) {
        const parsedUser = JSON.parse(savedUser);
        if (parsedUser?.uid) {
          const compact = updated.map(it => ({
            id: it.id,
            vId: it.variantId,
            qty: it.qty,
            price: it.numericPrice
          }));
          import('../../services/ecommerce').then(({ saveUserCart }) => {
            saveUserCart(null, parsedUser.uid, compact).catch(() => {});
          }).catch(() => {});
        }
      }
    } catch {}

    // 2. Notify Header/Sidebar Arc Electronics icon & StorefrontContext once
    window.dispatchEvent(new CustomEvent('arc-add-to-cart', {
      detail: { product: itemToAdd, quantity: 1, notifyOnly: true }
    }));

    try {
      addToCart(itemToAdd);
    } catch {}

    setLocalInCart(true);
  };

  if (loading) {
    return (
      <div className={`bg-card rounded-xl flex items-center px-3.5 gap-3 my-1.5 ${compact ? 'h-[46px]' : 'h-[58px]'} w-full shadow-[0_4px_16px_rgba(0,0,0,0.4)]`}>
        <div className="w-8 h-8 bg-panel rounded-lg shrink-0 animate-pulse" />
        <div className="flex-1 space-y-1.5">
          <div className="w-3/5 h-2.5 bg-white/10 rounded-full animate-pulse" />
          <div className="w-1/4 h-2 bg-white/5 rounded-full animate-pulse" />
        </div>
      </div>
    );
  }

  return (
    <>
      <motion.div 
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        onClick={() => handleRealOpenInArcElectronics()}
        className={`flex items-center gap-3 rounded-xl bg-card hover:bg-elevated transition-all font-sans group shadow-[0_4px_18px_rgba(0,0,0,0.45)] cursor-pointer select-none border-0 ${
          compact ? 'p-2 my-1 w-full h-[50px]' : 'p-2.5 my-1.5 w-full h-[62px]'
        }`}
      >
        {/* Product Image */}
        <div 
          className={`${compact ? 'w-8 h-8' : 'w-11 h-11'} bg-panel rounded-lg flex items-center justify-center shrink-0 overflow-hidden shadow-inner p-0.5 border-0`}
        >
          {displayData.image && !imageError ? (
            <img 
              src={displayData.image.replace(/\\\//g, '/')} 
              alt={cleanTitle} 
              className="w-full h-full object-contain p-0.5 transition-transform group-hover:scale-105" 
              referrerPolicy="no-referrer"
              onError={() => setImageError(true)}
            />
          ) : (
            <span className="material-symbols-outlined text-zinc-500 text-lg">memory</span>
          )}
        </div>

        {/* Component Title & Price */}
        <div className="flex-1 min-w-0 pr-1">
          <p className={`${compact ? 'text-xs' : 'text-xs font-semibold'} text-zinc-100 truncate tracking-tight leading-snug group-hover:text-white transition-colors`}>
            {cleanTitle}
          </p>
          <div className="flex items-center gap-2.5 mt-0.5">
            <span className="text-xs font-bold text-sky-400 font-mono">
              {displayData.price}
            </span>
            <span className="text-[10px] text-zinc-400 font-mono uppercase tracking-wider truncate max-w-[120px]">
              {displayData.vendor || 'Arc Electronics'}
            </span>
          </div>
        </div>

        {/* Action Buttons: View Details Full Page + Add to Cart */}
        <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
          {/* View Component Details Button */}
          <button
            type="button"
            onClick={() => handleRealOpenInArcElectronics()}
            className="p-1.5 rounded-lg bg-elevated hover:bg-elevated-hover text-zinc-400 hover:text-sky-400 transition-all border-none cursor-pointer flex items-center justify-center"
            title="View Component Details"
          >
            <ExternalLink size={compact ? 13 : 14} strokeWidth={2.2} />
          </button>

          {/* Add to Cart Button (idempotent once added) */}
          <button
            type="button"
            disabled={isInCart}
            aria-disabled={isInCart}
            onClick={(e) => {
              if (isInCart) {
                e.stopPropagation();
                return;
              }
              handleAddToCart(e);
            }}
            className={`p-1.5 rounded-lg transition-all border-none flex items-center justify-center ${
              isInCart
                ? 'bg-emerald-500/20 text-emerald-400 cursor-default'
                : 'bg-elevated hover:bg-elevated-hover text-zinc-300 hover:text-white cursor-pointer'
            }`}
            title={isInCart ? "Added to Arc Electronics Cart" : "Add to Arc Electronics Cart"}
          >
            {isInCart ? (
              <Check size={compact ? 13 : 15} strokeWidth={2.8} />
            ) : (
              <Plus size={compact ? 14 : 16} strokeWidth={2.5} />
            )}
          </button>
        </div>
      </motion.div>

      {/* Full Page View Modal (Direct Component Details without switching tabs) */}
      {isModalOpen && createPortal(
        <div className="fixed inset-0 z-[99999] bg-app/98 backdrop-blur-2xl flex flex-col w-screen h-screen overflow-y-auto animate-in fade-in duration-200 p-4 sm:p-6 lg:p-8 custom-scrollbar">
          <div className="w-full max-w-6xl mx-auto">
            <ProductFullPageView
              product={normalizedProduct}
              hideBackButton={true}
              onBack={() => setIsModalOpen(false)}
              onClose={() => setIsModalOpen(false)}
              onOpenInArcElectronics={handleRealOpenInArcElectronics}
              onAddToCart={() => handleAddToCart()}
              onToggleWishlist={(p: any, ev?: React.MouseEvent) => {
                if (isWishlisted || wishlistLockRef.current) return;
                wishlistLockRef.current = true;
                toggleWishlist?.(p || normalizedProduct, ev);
              }}
              isWishlisted={isWishlisted}
              onBuyNow={() => {
                handleAddToCart();
                setIsModalOpen(false);
                try { localStorage.setItem('arc_open_cart_pending', '1'); } catch {}
                window.dispatchEvent(new CustomEvent('arc-open-tile', { detail: { tileId: 'extensions' } }));
                window.dispatchEvent(new CustomEvent('arc-add-to-cart', { detail: { notifyOnly: true, openCart: true } }));
              }}
              cartCount={cartItems?.length || 0}
            />
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
