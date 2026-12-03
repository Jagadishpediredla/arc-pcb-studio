import React, { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useStorefront } from "../StorefrontContext";
import { motion, AnimatePresence } from "framer-motion";
import { X, ShoppingCart, ExternalLink, FileText, Layout, Plus, Terminal, Heart, Star, Minus, Check, Sparkles } from "lucide-react";

export function ProductInspector() {
  const {
    selectedProduct,
    setSelectedProduct,
    addToCart,
    isAddingToCart,
    handleMentionToAgent,
    handleFindDatasheet,
    handleViewPinout,
    handleAddToBom,
    handleGenerateCode,
    toggleWishlist,
    wishlist,
    showToast
  } = useStorefront();

  const [activeImage, setActiveImage] = useState<string | null>(null);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [qty, setQty] = useState(1);
  const [addedFeedback, setAddedFeedback] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const resolveImgUrl = (val: any): string => {
    if (!val) return '';
    if (typeof val === 'string') return val.replace(/\\\//g, '/').trim();
    if (typeof val === 'object') return String(val.src || val.url || '').replace(/\\\//g, '/').trim();
    return '';
  };

  const galleryList: string[] = Array.isArray(selectedProduct?.gallery) && selectedProduct.gallery.length > 0
    ? selectedProduct.gallery.map(resolveImgUrl).filter(Boolean)
    : (Array.isArray(selectedProduct?.images) ? selectedProduct.images.map(resolveImgUrl).filter(Boolean) : []);

  const imgSrc = resolveImgUrl(
    activeImage ||
    selectedProduct?.image ||
    selectedProduct?.image_url ||
    galleryList[0] ||
    selectedProduct?.thumbnail ||
    selectedProduct?.img
  );

  useEffect(() => {
    setActiveImage(null);
    setQty(1);
    setAddedFeedback(false);
  }, [selectedProduct?.id]);

  useEffect(() => {
    setImageError(false);
    if (!imgSrc) {
      setImageLoaded(false);
      return;
    }
    if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
      setImageLoaded(true);
    } else {
      setImageLoaded(false);
    }
  }, [imgSrc]);

  if (!selectedProduct) return null;

  const productTitle = selectedProduct.title || selectedProduct.name || 'Hardware Component';
  const isInStock = selectedProduct.inStock !== false &&
    selectedProduct.in_stock !== false &&
    selectedProduct.availability !== "Out of stock";

  const rating = selectedProduct.rating ?? selectedProduct.stars ?? null;
  const reviewCount = selectedProduct.review_count ?? selectedProduct.reviews ?? null;
  const description = selectedProduct.description ?? selectedProduct.short_description ?? null;
  const isWishlisted = wishlist.some((p: any) => p.link === selectedProduct.link);

  const handleAddToCart = () => {
    addToCart({ ...selectedProduct, title: productTitle, name: productTitle, image: imgSrc });
    setAddedFeedback(true);
    showToast(`Added ${qty > 1 ? `${qty}× ` : ''}${productTitle} to BOM`, "success");
    setTimeout(() => setAddedFeedback(false), 2200);
  };

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 overflow-hidden select-none">
      {/* Backdrop */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={() => setSelectedProduct(null)}
        className="absolute inset-0 bg-black/80 backdrop-blur-sm"
      />

      {/* Modal */}
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 16 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 16 }}
        transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
        className="relative w-full max-w-[820px] bg-[#0c0918]/95 backdrop-blur-2xl ring-1 ring-white/10 rounded-xl overflow-hidden shadow-[0_32px_90px_rgba(0,0,0,0.85)] flex flex-col max-h-[92vh] font-sans"
      >
        {/* Header bar */}
        <div className="flex items-center justify-between px-6 py-4 bg-white/[0.02]">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="text-[10px] font-semibold text-white/40 uppercase tracking-[0.15em] truncate">
              {selectedProduct.source || 'Component Details'}
            </span>
            {(selectedProduct.sku || selectedProduct.id) && (
              <>
                <span className="text-white/20 shrink-0">·</span>
                <span className="text-[10px] font-sans text-white/30 truncate">
                  {selectedProduct.sku || selectedProduct.id?.slice(0, 12)}
                </span>
              </>
            )}
          </div>
          <button
            onClick={() => setSelectedProduct(null)}
            className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 text-white/60 hover:text-white transition-all flex items-center justify-center shrink-0 border-none"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto min-h-0 p-6 md:p-8" style={{ scrollbarWidth: 'thin', scrollbarColor: 'rgba(255,255,255,0.08) transparent' }}>
          <div className="grid grid-cols-1 md:grid-cols-[264px_1fr] gap-7">

            {/* Left column */}
            <div className="space-y-4">
              {/* Product image */}
              <div className={`relative aspect-square rounded-lg overflow-hidden shadow-inner flex items-center justify-center ${imgSrc && !imageError && imageLoaded ? 'bg-white' : 'bg-[#161B24]'}`}>
                {/* Loading shimmer */}
                {imgSrc && !imageLoaded && !imageError && (
                  <div className="absolute inset-0 bg-white/5 animate-pulse" />
                )}
                {/* Out-of-stock overlay */}
                {!isInStock && imageLoaded && (
                  <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/55 rounded-lg">
                    <span className="text-[10px] font-bold text-white/70 uppercase tracking-widest bg-black/40 px-3 py-1.5 rounded-full backdrop-blur-md">Out of Stock</span>
                  </div>
                )}
                {imgSrc && !imageError ? (
                  <img
                    ref={imgRef}
                    src={imgSrc}
                    alt={productTitle}
                    referrerPolicy="no-referrer"
                    onLoad={() => setImageLoaded(true)}
                    onError={() => { setImageError(true); setImageLoaded(false); }}
                    className={`w-full h-full object-contain p-5 transition-opacity duration-200 ${imageLoaded ? 'opacity-100' : 'opacity-0'}`}
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center gap-2 text-white/35 p-6 text-center">
                    <Layout className="w-8 h-8 opacity-40" />
                    <span className="text-[11px] font-medium">No Preview Image</span>
                  </div>
                )}
              </div>

              {/* Gallery thumbnails */}
              {galleryList.length > 1 && (
                <div className="flex gap-1.5 overflow-x-auto py-0.5">
                  {galleryList.map((cleanUrl: string, idx: number) => {
                    const isActive = activeImage === cleanUrl || (!activeImage && cleanUrl === imgSrc);
                    return (
                      <button
                        key={idx}
                        onClick={() => { setActiveImage(cleanUrl); }}
                        className={`w-10 h-10 shrink-0 rounded-lg overflow-hidden bg-white p-1 transition-all border-none ${isActive ? 'ring-2 ring-blue-500' : 'opacity-60 hover:opacity-100'}`}
                      >
                        <img src={cleanUrl} alt={`View ${idx + 1}`} referrerPolicy="no-referrer" className="max-w-full max-h-full object-contain" />
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Price / Stock tiles */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="px-4 py-3 bg-white/[0.04] rounded-lg">
                  <p className="text-[9px] font-semibold text-white/40 uppercase tracking-wider mb-1">Unit Price</p>
                  <p className="text-lg font-bold text-emerald-400 font-sans leading-none">{selectedProduct.price}</p>
                </div>
                <div className="px-4 py-3 bg-white/[0.04] rounded-lg">
                  <p className="text-[9px] font-semibold text-white/40 uppercase tracking-wider mb-1">Stock</p>
                  <div className={`flex items-center gap-1.5 ${isInStock ? 'text-emerald-400' : 'text-rose-400'}`}>
                    <span className={`w-2 h-2 rounded-full ${isInStock ? 'bg-emerald-400 animate-pulse' : 'bg-rose-400'}`} />
                    <span className="text-[10px] font-semibold">{isInStock ? 'In Stock' : 'Unavailable'}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Right column */}
            <div className="flex flex-col gap-5 min-w-0">

              {/* Title block */}
              <div className="space-y-2.5">
                {selectedProduct.category && (
                  <span className="inline-block text-[9px] font-bold uppercase tracking-widest text-blue-400 bg-blue-500/10 border border-blue-500/15 rounded px-2 py-0.5">
                    {selectedProduct.category}
                  </span>
                )}
                <h2 className="text-[17px] font-bold text-white leading-snug">
                  {productTitle}
                </h2>

                {/* Star rating */}
                {rating !== null && (
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-0.5">
                      {[1, 2, 3, 4, 5].map(i => (
                        <Star key={i} className={`w-3 h-3 ${i <= Math.round(Number(rating)) ? 'text-amber-400 fill-amber-400' : 'text-white/15'}`} />
                      ))}
                    </div>
                    <span className="text-[11px] text-white/40">
                      {Number(rating).toFixed(1)}
                      {reviewCount && <span className="ml-1">({reviewCount})</span>}
                    </span>
                  </div>
                )}

                {/* Description */}
                {description && (
                  <p className="text-[12px] text-white/45 leading-relaxed line-clamp-3">
                    {description}
                  </p>
                )}
              </div>

              <div className="h-px bg-white/[0.05]" />

              {/* Specifications */}
              {selectedProduct.technical_specs && Object.keys(selectedProduct.technical_specs).length > 0 ? (
                <div className="space-y-2">
                  <p className="text-[9px] font-bold text-white/25 uppercase tracking-widest">Specifications</p>
                  <div
                    className="grid grid-cols-2 gap-x-6 gap-y-2 text-[11px] max-h-[130px] overflow-y-auto pr-1"
                    style={{ scrollbarWidth: 'thin', scrollbarColor: 'rgba(255,255,255,0.06) transparent' }}
                  >
                    {Object.entries(selectedProduct.technical_specs).map(([key, val]: any) => (
                      <div key={key} className="flex justify-between border-b border-white/[0.04] pb-1.5">
                        <span className="text-white/35 truncate pr-2 shrink-0">{key}</span>
                        <span className="text-white/75 font-sans truncate text-right">{val}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                /* Fallback metadata when no tech specs */
                <div className="space-y-2">
                  <p className="text-[9px] font-bold text-white/25 uppercase tracking-widest">Details</p>
                  <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-[11px]">
                    {selectedProduct.source && (
                      <div className="flex justify-between border-b border-white/[0.04] pb-1.5">
                        <span className="text-white/35">Source</span>
                        <span className="text-white/75">{selectedProduct.source}</span>
                      </div>
                    )}
                    <div className="flex justify-between border-b border-white/[0.04] pb-1.5">
                      <span className="text-white/35">Verified</span>
                      <span className="text-emerald-400 font-medium">Yes</span>
                    </div>
                  </div>
                </div>
              )}

              {/* Quick Actions */}
              <div className="space-y-2">
                <p className="text-[9px] font-bold text-white/25 uppercase tracking-widest">Developer Tools</p>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    {
                      icon: FileText,
                      label: selectedProduct.datasheet_url ? 'View Datasheet' : 'Find Datasheet',
                      highlight: !!selectedProduct.datasheet_url,
                      action: () => selectedProduct.datasheet_url
                        ? window.open(selectedProduct.datasheet_url, '_blank')
                        : handleFindDatasheet(productTitle)
                    },
                    { icon: Layout, label: 'Pinout Diagram', highlight: false, action: () => handleViewPinout(productTitle) },
                    { icon: Terminal, label: 'Generate Driver', highlight: false, action: () => handleGenerateCode(productTitle) },
                    { icon: Plus, label: 'Add to BOM', highlight: false, action: () => handleAddToBom(selectedProduct) }
                  ].map((item, idx) => (
                    <button
                      key={idx}
                      onClick={item.action}
                      className={`h-9 rounded-lg flex items-center gap-2 px-3.5 transition-all text-[11px] font-medium border ${
                        item.highlight
                          ? 'bg-emerald-500/8 border-emerald-500/20 text-emerald-400 hover:bg-emerald-500/14'
                          : 'bg-white/[0.025] border-white/[0.06] text-white/40 hover:text-white/75 hover:bg-white/[0.05] hover:border-white/10'
                      }`}
                    >
                      <item.icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Action tray */}
        <div className="px-6 py-4 border-t border-white/[0.06] bg-[#07050f] flex items-center gap-3">
          {/* Quantity stepper */}
          <div className="flex items-center rounded-lg border border-white/[0.08] overflow-hidden shrink-0">
            <button
              onClick={() => setQty(q => Math.max(1, q - 1))}
              disabled={qty <= 1}
              className="w-8 h-9 flex items-center justify-center text-white/35 hover:text-white/70 hover:bg-white/5 transition-all disabled:opacity-30"
            >
              <Minus className="w-3 h-3" />
            </button>
            <span className="w-8 h-9 flex items-center justify-center text-white/65 text-[12px] font-semibold bg-white/[0.025] border-x border-white/[0.08]">
              {qty}
            </span>
            <button
              onClick={() => setQty(q => q + 1)}
              className="w-8 h-9 flex items-center justify-center text-white/35 hover:text-white/70 hover:bg-white/5 transition-all"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>

          {/* Primary CTA */}
          <button
            onClick={handleAddToCart}
            disabled={!isInStock || isAddingToCart}
            className={`flex-1 h-9 rounded-lg font-semibold text-[11px] tracking-wide transition-all flex items-center justify-center gap-2 ${
              addedFeedback
                ? 'bg-emerald-500/12 border border-emerald-500/25 text-emerald-400'
                : isInStock
                ? 'bg-blue-600 hover:bg-blue-500 text-white shadow-[0_0_18px_rgba(37,99,235,0.14)] hover:shadow-[0_0_22px_rgba(37,99,235,0.22)]'
                : 'bg-white/[0.03] border border-white/[0.05] text-white/20 cursor-not-allowed'
            }`}
          >
            <AnimatePresence mode="wait" initial={false}>
              {addedFeedback ? (
                <motion.span key="done" initial={{ scale: 0.85, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="flex items-center gap-2">
                  <Check className="w-3.5 h-3.5" /> Added to BOM
                </motion.span>
              ) : (
                <motion.span key="add" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex items-center gap-2">
                  <ShoppingCart className="w-3.5 h-3.5" />
                  {isInStock ? (qty > 1 ? `Add ${qty}× to BOM` : 'Add to BOM') : 'Out of Stock'}
                </motion.span>
              )}
            </AnimatePresence>
          </button>

          {/* Icon actions */}
          {[
            {
              el: <Heart className={`w-4 h-4 transition-all ${isWishlisted ? 'fill-rose-500 text-rose-500' : 'text-white/40 group-hover:text-white/70'}`} />,
              action: (e: any) => toggleWishlist(selectedProduct, e),
              title: isWishlisted ? 'Remove from saved' : 'Save'
            },
            {
              el: <Sparkles className="w-4 h-4 text-primary/70 group-hover:text-primary transition-colors" />,
              action: () => handleMentionToAgent(selectedProduct),
              title: 'Ask AI Agent'
            },
            {
              el: <ExternalLink className="w-4 h-4 text-white/40 group-hover:text-white/70 transition-colors" />,
              action: () => { window.open(selectedProduct.link, '_blank'); showToast("Opening vendor page", "info"); },
              title: 'Open on Vendor'
            }
          ].map((item, idx) => (
            <button
              key={idx}
              onClick={item.action}
              data-tooltip={item.title}
              className="group w-9 h-9 bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.08] hover:border-white/20 rounded-lg flex items-center justify-center transition-all shrink-0"
            >
              {item.el}
            </button>
          ))}
        </div>
      </motion.div>
    </div>,
    document.body
  );
}
