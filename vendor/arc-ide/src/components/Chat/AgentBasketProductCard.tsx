import React, { useState, useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { Plus, Check } from "lucide-react";
import { useStorefront } from "../ArcWorld/storefront/StorefrontContext";
import { ProductFullPageView } from "../electronics/ProductFullPageView";
import { NormalizedProduct } from "../../services/ecommerce";

export function BasketProductCard({
  group,
  resolved,
}: {
  group: { id: string; vendor: string; title: string; price?: string; image?: string };
  resolved?: any;
}) {
  const [imageError, setImageError] = useState(false);
  const [isInCart, setIsInCart] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const addLockRef = useRef(false);
  const storefront = useStorefront() as any;
  const { addToCart, wishlist = [], toggleWishlist } = storefront;

  const cleanTitle = (resolved?.name || resolved?.title || group.title || group.id).replace(/[[\]]/g, '').trim();
  const rawVendor = (resolved?.vendor || group.vendor || 'Arc Electronics').trim();
  const brandName = (rawVendor && rawVendor !== 'Default' && rawVendor.length <= 15)
    ? rawVendor.toUpperCase()
    : ((cleanTitle ? cleanTitle.split(' ')[0] : 'ARC') || 'ARC').toUpperCase();
  const displayPrice = resolved?.price || group.price || '₹---';
  const displayImage = resolved?.image || group.image || null;

  useEffect(() => {
    setImageError(false);
  }, [displayImage]);

  useEffect(() => {
    const matchesGroup = (it: any) =>
      it &&
      ((group.id && (it.id === group.id || it.handle === group.id)) ||
        (resolved?.handle && (it.id === resolved.handle || it.handle === resolved.handle)) ||
        (cleanTitle && it.title === cleanTitle));

    const checkCart = () => {
      try {
        const saved = localStorage.getItem('arc_web_cart');
        if (saved) {
          const list: any[] = JSON.parse(saved);
          if (Array.isArray(list) && list.some(matchesGroup)) {
            addLockRef.current = true;
            setIsInCart(true);
            return;
          }
        }
      } catch {}
    };
    checkCart();

    const handleCartUpdate = (e: any) => {
      const list = Array.isArray(e.detail?.cart) ? e.detail.cart : [];
      const present = list.some(matchesGroup);
      addLockRef.current = present;
      setIsInCart(present);
    };

    window.addEventListener('arc-cart-updated', handleCartUpdate);
    return () => window.removeEventListener('arc-cart-updated', handleCartUpdate);
  }, [group.id, resolved?.handle, cleanTitle]);

  const normalizedProduct: NormalizedProduct = useMemo(() => ({
    id: resolved?.id || group.id,
    title: cleanTitle,
    name: cleanTitle,
    price: displayPrice,
    vendor: rawVendor,
    image: displayImage || '',
    images: resolved?.images || (displayImage ? [displayImage] : []),
    handle: resolved?.handle || group.id,
    description: resolved?.description || resolved?.summary || '',
    inStock: resolved?.inStock !== false,
    variants: resolved?.variants || [],
    variantId: resolved?.variantId || resolved?.variant_id || group.id,
    sku: resolved?.sku || group.id,
    tags: resolved?.tags || [],
    specs: resolved?.specs || {},
    productType: resolved?.productType || 'Electronic Component',
  } as any), [resolved, group.id, cleanTitle, displayPrice, rawVendor, displayImage]);

  const isWishlisted = useMemo(() => {
    if (!Array.isArray(wishlist)) return false;
    return wishlist.some(
      (it: any) =>
        it &&
        (it.id === normalizedProduct.id ||
          (normalizedProduct.handle && it.handle === normalizedProduct.handle) ||
          (cleanTitle && it.title === cleanTitle))
    );
  }, [wishlist, normalizedProduct.id, normalizedProduct.handle, cleanTitle]);

  const handleSingleAddToCart = (e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (isInCart || addLockRef.current) return;
    addLockRef.current = true;
    setIsInCart(true);

    try {
      let currentWebCart: any[] = [];
      try {
        const saved = localStorage.getItem('arc_web_cart');
        const parsed = saved ? JSON.parse(saved) : [];
        if (Array.isArray(parsed)) currentWebCart = parsed;
      } catch {}

      const numPrice = typeof resolved?.numericPrice === 'number'
        ? resolved.numericPrice
        : parseFloat(String(displayPrice).replace(/[^\d.]/g, '')) || 0;
      const itemId = group.id || resolved?.handle || cleanTitle;

      const alreadyPresent = currentWebCart.some(
        (it) =>
          it &&
          (it.id === itemId ||
            it.handle === itemId ||
            (resolved?.handle && (it.id === resolved.handle || it.handle === resolved.handle)) ||
            (cleanTitle && it.title === cleanTitle))
      );
      if (alreadyPresent) return;

      const itemToAdd = {
        id: itemId,
        handle: resolved?.handle || itemId,
        variantId: resolved?.variant_id || resolved?.variantId || itemId,
        title: cleanTitle,
        name: cleanTitle,
        price: String(displayPrice),
        numericPrice: numPrice,
        image: displayImage || '',
        link: resolved?.link || '',
        inStock: true,
        quiet: true,
        idempotent: true,
        skipEvent: true,
      };

      currentWebCart.push({ ...itemToAdd, qty: 1 });

      try { localStorage.setItem('arc_web_cart', JSON.stringify(currentWebCart)); } catch {}
      try { window.dispatchEvent(new CustomEvent('arc-cart-updated', { detail: { cart: currentWebCart } })); } catch {}
      try {
        window.dispatchEvent(new CustomEvent('arc-add-to-cart', {
          detail: { product: itemToAdd, quantity: 1, notifyOnly: true },
        }));
      } catch {}
      try { void addToCart(itemToAdd); } catch {}
    } catch {}
  };

  const handleRealOpenInArcElectronics = () => {
    setIsModalOpen(false);
    const prodToOpen = {
      ...normalizedProduct,
      ...(resolved || {}),
      id: resolved?.id || normalizedProduct.id || group.id,
      handle: resolved?.handle || normalizedProduct.handle || group.id,
      title: normalizedProduct.title || cleanTitle,
      name: normalizedProduct.name || cleanTitle,
      price: resolved?.price || normalizedProduct.price || displayPrice,
      image: resolved?.image || normalizedProduct.image || displayImage || '',
      link: resolved?.link || normalizedProduct.link || '',
    };

    try {
      localStorage.setItem(
        'arc_open_product_pending',
        JSON.stringify({ product: prodToOpen, productId: prodToOpen.id })
      );
    } catch {}

    window.dispatchEvent(new CustomEvent('arc-open-tile', { detail: { tileId: 'extensions' } }));
    window.dispatchEvent(new CustomEvent('arc-open-product', {
      detail: { product: prodToOpen, productId: prodToOpen.id },
    }));

    // Retry once after lazy mount in case ArcWorld/ArcElectronicsWeb was mounting on first open
    window.setTimeout(() => {
      try {
        if (localStorage.getItem('arc_open_product_pending')) {
          window.dispatchEvent(new CustomEvent('arc-open-product', {
            detail: { product: prodToOpen, productId: prodToOpen.id },
          }));
        }
      } catch {}
    }, 120);
  };

  return (
    <>
      <div
        onClick={() => handleRealOpenInArcElectronics()}
        className="w-40 sm:w-44 shrink-0 flex flex-col justify-between bg-card hover:bg-card-hover rounded-2xl p-2.5 transition-all duration-200 border-0 select-none cursor-pointer group shadow-card"
      >
        <div>
          <div className="relative aspect-square w-full rounded-xl bg-white overflow-hidden flex items-center justify-center p-2 mb-2 shadow-card">
            {displayImage && !imageError ? (
              <img
                src={displayImage.replace(/\\\//g, '/')}
                alt={cleanTitle}
                className="w-full h-full object-contain group-hover:scale-105 transition-transform duration-300"
                loading="lazy"
                onError={() => setImageError(true)}
              />
            ) : (
              <span className="material-symbols-outlined text-icon-muted text-3xl">memory</span>
            )}
          </div>

          <div className="px-0.5 min-h-[36px]">
            <h4 className="text-xs font-semibold text-text-primary group-hover:text-primary-bright transition-colors line-clamp-2 leading-snug">
              <span className="text-[10px] font-extrabold text-primary-bright mr-1 tracking-wide">
                {brandName}
              </span>
              <span>{cleanTitle}</span>
            </h4>
          </div>
        </div>

        <div className="pt-2 border-t border-border-dim mt-2 flex items-center justify-between gap-1.5 px-0.5">
          <span className="text-xs sm:text-[13px] font-extrabold text-text-primary font-mono tracking-tight">
            {displayPrice}
          </span>

          <motion.button
            type="button"
            onClick={handleSingleAddToCart}
            disabled={isInCart}
            aria-disabled={isInCart}
            whileTap={isInCart ? undefined : { scale: 0.92 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className={`h-7 rounded-lg flex items-center justify-center border-0 shrink-0 transition-all duration-200 ${
              isInCart
                ? 'px-2 bg-emerald-500 text-white shadow-[0_2px_10px_rgba(16,185,129,0.35)] cursor-default'
                : 'w-7 bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary cursor-pointer'
            }`}
            title={isInCart ? 'Added to Cart' : 'Add to Cart'}
          >
            <AnimatePresence mode="wait" initial={false}>
              {isInCart ? (
                <motion.span
                  key="card-added"
                  initial={{ opacity: 0, scale: 0.75 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.75 }}
                  transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                  className="inline-flex items-center gap-1 text-[10.5px] font-semibold leading-none"
                >
                  <Check size={12} strokeWidth={2.8} />
                  <span>Added</span>
                </motion.span>
              ) : (
                <motion.span
                  key="card-add"
                  initial={{ opacity: 0, scale: 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.8 }}
                  transition={{ duration: 0.14 }}
                  className="inline-flex items-center justify-center"
                >
                  <Plus size={14} strokeWidth={2.5} />
                </motion.span>
              )}
            </AnimatePresence>
          </motion.button>
        </div>
      </div>

      {isModalOpen && createPortal(
        <div className="fixed inset-0 z-[99999] bg-app/95 backdrop-blur-2xl flex flex-col w-screen h-screen overflow-y-auto animate-in fade-in duration-200 p-4 sm:p-6 lg:p-8 custom-scrollbar">
          <div className="w-full max-w-6xl mx-auto">
            <ProductFullPageView
              product={normalizedProduct}
              hideBackButton={true}
              onBack={() => setIsModalOpen(false)}
              onClose={() => setIsModalOpen(false)}
              onOpenInArcElectronics={handleRealOpenInArcElectronics}
              onAddToCart={() => handleSingleAddToCart()}
              onToggleWishlist={(p: any, ev?: React.MouseEvent) => {
                if (isWishlisted) return;
                toggleWishlist?.(p || normalizedProduct, ev);
              }}
              isWishlisted={isWishlisted}
              onBuyNow={() => {
                handleSingleAddToCart();
                setIsModalOpen(false);
                try { localStorage.setItem('arc_open_cart_pending', '1'); } catch {}
                window.dispatchEvent(new CustomEvent('arc-open-tile', { detail: { tileId: 'extensions' } }));
                window.dispatchEvent(new CustomEvent('arc-add-to-cart', { detail: { notifyOnly: true, openCart: true } }));
              }}
            />
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
