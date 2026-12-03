import React, { useState } from 'react';
import { Heart } from 'lucide-react';
import { NormalizedProduct } from '../../services/ecommerce';
import { ShoppeeTagIcon } from './ShoppeeTagIcon';

interface ElectronicsProductGridCardProps {
  product: NormalizedProduct;
  isWishlisted?: boolean;
  onAddToCart?: (p: NormalizedProduct, qty?: number) => void;
  onToggleWishlist?: (p: NormalizedProduct) => void;
  onSelectProduct: (p: NormalizedProduct) => void;
  onOpenAgent?: (p: NormalizedProduct) => void;
}

export const ElectronicsProductGridCard: React.FC<ElectronicsProductGridCardProps> = ({
  product,
  isWishlisted = false,
  onAddToCart,
  onToggleWishlist,
  onSelectProduct,
  onOpenAgent,
}) => {
  const [heartAnim, setHeartAnim] = useState(false);

  // Real Discount calculation matching arc-mobile
  const discountPct =
    product.discountPercent ||
    (product.compareAtNumericPrice && product.compareAtNumericPrice > product.numericPrice
      ? Math.round(((product.compareAtNumericPrice - product.numericPrice) / product.compareAtNumericPrice) * 100)
      : (product.baseNumericPrice > product.numericPrice
          ? Math.round(((product.baseNumericPrice - product.numericPrice) / product.baseNumericPrice) * 100)
          : 0));

  const displayBasePrice =
    product.compareAtPrice ||
    (product.compareAtNumericPrice && product.compareAtNumericPrice > product.numericPrice
      ? `₹${product.compareAtNumericPrice.toLocaleString('en-IN')}`
      : (product.baseNumericPrice > product.numericPrice
          ? `₹${product.baseNumericPrice.toLocaleString('en-IN')}`
          : null));

  if (!product) return null;

  const safeTitle = String(product.title || (product as any)?.name || 'Component').trim();
  const rawVendor = product.vendor?.trim();
  const brandName = (rawVendor && rawVendor !== 'Default' && rawVendor.length <= 15)
    ? rawVendor.toUpperCase()
    : ((safeTitle ? safeTitle.split(' ')[0] : 'ARC') || 'ARC').toUpperCase();

  const handleWishlistPress = (e: React.MouseEvent) => {
    e.stopPropagation();
    setHeartAnim(true);
    setTimeout(() => setHeartAnim(false), 300);
    onToggleWishlist?.(product);
  };

  const isArc = (
    product.id === '8535891607786' ||
    product.id === 'arc-controller-esp32' ||
    product.variantId === '45080070455530' ||
    product.handle === 'esp32-30-pin-development-board-with-wi-fi-and-bluetooth' ||
    product.raw?.isArcCustom
  );

  return (
    <div
      onClick={() => onSelectProduct(product)}
      className="group flex flex-col justify-between bg-card hover:bg-card-hover rounded-2xl p-2.5 sm:p-3 transition-all duration-200 border-none shadow-card hover:shadow-card-hover cursor-pointer hover:scale-[1.015] select-none"
    >
      {/* 1. DOMINANT IMAGE STAGE (Full aspect square container matching mobile layout) */}
      <div>
        <div className="relative aspect-square w-full rounded-xl bg-white overflow-hidden flex items-center justify-center p-1.5 mb-2 sm:mb-2.5 shadow-sm">
          <img
            src={product.image}
            alt={safeTitle}
            className="w-full h-full object-contain group-hover:scale-105 transition-transform duration-300"
            loading="lazy"
            onError={(e) => {
              (e.target as any).src = 'https://placehold.co/400x400/18181b/52525b?text=Component';
            }}
          />

          {/* Arc Controller or In-Stock Status Badge */}
          {isArc ? (
            <span className="absolute top-2 left-2 px-2 py-0.5 rounded text-[9px] font-black uppercase tracking-wider bg-[#06b6d4] text-black border-none shadow-md z-10 whitespace-nowrap">
              ARC CONTROLLER
            </span>
          ) : !product.inStock ? (
            <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-elevated text-rose-400 border-none shadow-sm z-10 whitespace-nowrap">
              Out of Stock
            </span>
          ) : null}

          {/* Wishlist Button in Top-Right Corner */}
          {onToggleWishlist && (
            <button
              type="button"
              onClick={handleWishlistPress}
              className="absolute top-2 right-2 w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-white/90 hover:bg-white text-text-tertiary hover:text-rose-500 flex items-center justify-center shadow-md transition-all border-none cursor-pointer z-10"
              title={isWishlisted ? "Remove from wishlist" : "Add to wishlist"}
            >
              <Heart
                className={`w-3.5 h-3.5 sm:w-4 sm:h-4 transition-transform duration-150 ${
                  heartAnim ? 'scale-125' : 'scale-100'
                } ${isWishlisted ? 'fill-rose-500 text-rose-500' : 'text-text-secondary'}`}
              />
            </button>
          )}
        </div>

        {/* 2. MINIMAL DETAILS: Title with Brand Prefix */}
        <div className="px-0.5 min-h-[34px] sm:min-h-[38px]">
          <h3 className="text-xs sm:text-[13px] font-semibold text-text-primary group-hover:text-sky-400 transition-colors line-clamp-2 leading-snug">
            <span className="text-[11px] font-extrabold text-sky-400 mr-1 tracking-wide">
              {brandName}
            </span>
            <span>{safeTitle}</span>
          </h3>
        </div>
      </div>

      {/* 3. BOTTOM ROW: Offer Price on Left + Agent Option Icon on Right */}
      <div className="pt-2 border-t border-border-dim mt-2 flex items-center justify-between gap-1.5 px-0.5">
        <div className="flex flex-col min-w-0">
          {Boolean(discountPct > 0 || displayBasePrice) && (
            <div className="flex items-center gap-1.5 mb-0.5">
              {discountPct > 0 && (
                <span className="text-[9px] font-black text-amber-400 bg-amber-500/15 px-1.5 py-0.2 rounded border-none">
                  {discountPct}% OFF
                </span>
              )}
              {displayBasePrice && (
                <span className="text-[10px] text-text-secondary line-through font-sans">
                  {displayBasePrice}
                </span>
              )}
            </div>
          )}
          <span className="text-sm sm:text-base font-extrabold text-text-primary font-sans tracking-tight leading-none">
            {product.price}
          </span>
        </div>

        {/* Special Shoppee Agent Mascot Icon Button */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (onOpenAgent) {
              onOpenAgent(product);
            } else {
              onSelectProduct(product);
            }
          }}
          className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-elevated hover:bg-elevated-hover flex items-center justify-center transition-all border-none cursor-pointer shadow-sm shrink-0"
          title="Ask Shoppee Hardware Agent"
        >
          <ShoppeeTagIcon size={19} />
        </button>
      </div>
    </div>
  );
};
