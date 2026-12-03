import React from 'react';
import { Heart, Zap, Plus } from 'lucide-react';
import { NormalizedProduct } from '../../../services/ecommerce';
import { ShoppeeTagIcon } from '../ShoppeeTagIcon';

const getDiscountInfo = (p: NormalizedProduct) => {
  const discountPct =
    p.discountPercent ||
    (p.compareAtNumericPrice && p.compareAtNumericPrice > p.numericPrice
      ? Math.round(((p.compareAtNumericPrice - p.numericPrice) / p.compareAtNumericPrice) * 100)
      : p.baseNumericPrice > p.numericPrice
      ? Math.round(((p.baseNumericPrice - p.numericPrice) / p.baseNumericPrice) * 100)
      : 0);

  const displayBasePrice =
    p.compareAtPrice ||
    (p.compareAtNumericPrice && p.compareAtNumericPrice > p.numericPrice
      ? `₹${p.compareAtNumericPrice.toLocaleString('en-IN')}`
      : p.baseNumericPrice > p.numericPrice
      ? `₹${p.baseNumericPrice.toLocaleString('en-IN')}`
      : null);

  return { discountPct, displayBasePrice };
};

interface MobileShelfProps {
  title: string;
  products: NormalizedProduct[];
  onSelectProduct: (p: NormalizedProduct) => void;
  onAddToCart: (p: NormalizedProduct, qty?: number) => void;
  onOpenAgent?: (p: NormalizedProduct) => void;
  onViewAll?: () => void;
  isDealsSection?: boolean;
}

export const MobileElectronicsShelf: React.FC<MobileShelfProps> = ({
  title,
  products,
  onSelectProduct,
  onAddToCart,
  onOpenAgent,
  onViewAll,
  isDealsSection = false,
}) => {
  if (!products || products.length === 0) return null;

  if (isDealsSection) {
    return (
      <section className="mx-3 mt-3.5 rounded-2xl bg-[#EEF2FF] p-3.5 shadow-[0_3px_10px_rgba(0,0,0,0.06)]">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-[14px] font-extrabold text-[#0F172A] tracking-tight">{title}</h3>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FFEDD5] text-[#EA580C] text-[10px] font-extrabold tracking-wide">
            <Zap size={10} className="fill-[#EA580C]" />
            MEGA DEALS
          </span>
        </div>

        <div className="flex gap-2.5 overflow-x-auto no-scrollbar pb-0.5">
          {products.slice(0, 10).map((p) => {
            const { discountPct, displayBasePrice } = getDiscountInfo(p);
            return (
              <div
                key={p.id}
                onClick={() => onSelectProduct(p)}
                className="w-[126px] shrink-0 rounded-[14px] bg-white overflow-hidden shadow-[0_2px_8px_rgba(0,0,0,0.06)] cursor-pointer active:scale-[0.98] transition-transform"
              >
                <div className="relative w-full h-[96px] bg-[#F8FAFC] flex items-center justify-center p-1.5">
                  <img
                    src={p.image}
                    alt={p.title}
                    className="w-full h-full object-contain"
                    loading="lazy"
                  />
                  {discountPct > 0 && (
                    <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-[#EA580C] text-white text-[9px] font-extrabold">
                      {discountPct}% OFF
                    </span>
                  )}
                </div>
                <div className="p-2 text-left">
                  <div className="text-[11px] font-semibold text-[#1E293B] truncate">{p.title}</div>
                  <div className="flex items-center gap-1.5 mt-1">
                    {displayBasePrice && (
                      <span className="text-[10px] text-[#94A3B8] line-through">{displayBasePrice}</span>
                    )}
                    <span className="text-[12px] font-extrabold text-[#0F172A]">{p.price}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  return (
    <section className="mt-5">
      <div className="flex items-center justify-between px-4 mb-2.5">
        <h3 className="text-[14px] font-extrabold text-[#0F172A] tracking-tight">{title}</h3>
        {onViewAll && (
          <button
            type="button"
            onClick={onViewAll}
            className="text-[12px] font-bold text-[#2563EB] bg-transparent border-none cursor-pointer"
          >
            View all ›
          </button>
        )}
      </div>

      <div className="flex gap-3 overflow-x-auto no-scrollbar px-3.5 pb-1">
        {products.slice(0, 12).map((p) => {
          const { displayBasePrice } = getDiscountInfo(p);
          const isArc = p.id === '8535891607786' || p.raw?.isArcCustom;
          return (
            <div
              key={p.id}
              onClick={() => onSelectProduct(p)}
              className="w-[142px] shrink-0 rounded-[14px] bg-white p-2.5 shadow-[0_3px_10px_rgba(0,0,0,0.06)] flex flex-col justify-between cursor-pointer active:scale-[0.98] transition-transform"
            >
              <div>
                <div className="relative w-full h-[100px] rounded-[10px] bg-[#F8FAFC] flex items-center justify-center p-1.5 mb-2">
                  {isArc && (
                    <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-[#0284C7] text-white text-[8px] font-extrabold tracking-wide">
                      ARC
                    </span>
                  )}
                  <img
                    src={p.image}
                    alt={p.title}
                    className="w-[88%] h-[88%] object-contain"
                    loading="lazy"
                  />
                </div>
                <div className="text-[11px] font-semibold text-[#334155] leading-[15px] h-[30px] line-clamp-2 text-left">
                  {p.title}
                </div>
              </div>

              <div className="mt-2">
                <div className="flex items-center gap-1.5 mb-2">
                  <span className="text-[13px] font-extrabold text-[#0F172A]">{p.price}</span>
                  {displayBasePrice && (
                    <span className="text-[10px] text-[#94A3B8] line-through">{displayBasePrice}</span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onAddToCart(p, 1);
                    }}
                    className="flex-1 py-1.5 rounded-lg bg-[#F1F5F9] active:bg-[#E2E8F0] text-[#0F172A] text-[10px] font-bold flex items-center justify-center gap-1 border-none cursor-pointer"
                  >
                    <Plus size={11} />
                    <span>ADD</span>
                  </button>
                  {onOpenAgent && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenAgent(p);
                      }}
                      className="w-7 h-7 rounded-lg bg-[#F1F5F9] flex items-center justify-center border-none cursor-pointer shrink-0"
                      aria-label="Ask Shoppee"
                    >
                      <ShoppeeTagIcon size={17} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};

interface MobileProductGridCardProps {
  product: NormalizedProduct;
  isWishlisted: boolean;
  onSelectProduct: (p: NormalizedProduct) => void;
  onToggleWishlist: (p: NormalizedProduct) => void;
  onOpenAgent?: (p: NormalizedProduct) => void;
}

export const MobileLightProductGridCard: React.FC<MobileProductGridCardProps> = ({
  product,
  isWishlisted,
  onSelectProduct,
  onToggleWishlist,
  onOpenAgent,
}) => {
  const { discountPct, displayBasePrice } = getDiscountInfo(product);
  const isArc = product.id === '8535891607786' || product.raw?.isArcCustom;

  return (
    <div
      onClick={() => onSelectProduct(product)}
      className="rounded-[14px] bg-white p-2.5 shadow-[0_3px_10px_rgba(0,0,0,0.06)] flex flex-col justify-between cursor-pointer active:scale-[0.98] transition-transform"
    >
      <div>
        <div className="relative w-full aspect-square rounded-[10px] bg-[#F8FAFC] flex items-center justify-center p-2 mb-2">
          <img
            src={product.image}
            alt={product.title}
            className="w-full h-full object-contain"
            loading="lazy"
          />
          {isArc ? (
            <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-[#0284C7] text-white text-[8px] font-extrabold">
              ARC
            </span>
          ) : discountPct > 0 ? (
            <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-[#DCFCE7] text-[#15803D] text-[9px] font-extrabold">
              {discountPct}% OFF
            </span>
          ) : null}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleWishlist(product);
            }}
            className="absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-white shadow flex items-center justify-center border-none cursor-pointer"
            aria-label="Wishlist"
          >
            <Heart
              size={14}
              className={isWishlisted ? 'text-[#EF4444] fill-[#EF4444]' : 'text-[#94A3B8]'}
            />
          </button>
        </div>
        <h4 className="text-[12px] font-semibold text-[#1E293B] leading-snug line-clamp-2 min-h-[32px] text-left">
          {product.title}
        </h4>
      </div>

      <div className="mt-2 pt-1.5 flex items-center justify-between gap-1">
        <div className="flex flex-col text-left">
          {displayBasePrice && (
            <span className="text-[10px] text-[#94A3B8] line-through leading-none mb-0.5">
              {displayBasePrice}
            </span>
          )}
          <span className="text-[14px] font-extrabold text-[#0F172A] leading-none">
            {product.price}
          </span>
        </div>
        {onOpenAgent && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenAgent(product);
            }}
            className="w-8 h-8 rounded-lg bg-[#F1F5F9] flex items-center justify-center border-none cursor-pointer shrink-0"
            aria-label="Ask Shoppee"
          >
            <ShoppeeTagIcon size={18} />
          </button>
        )}
      </div>
    </div>
  );
};
