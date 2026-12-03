import React, { useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { NormalizedProduct } from '../../services/ecommerce';
import { ElectronicsProductGridCard } from './ElectronicsProductGridCard';

interface HomeCategoryShelfProps {
  title: string;
  subtitle: string;
  viewAllText: string;
  categoryHandle: string;
  products: NormalizedProduct[];
  onSelectCategory: (handle: string) => void;
  onSelectProduct: (product: NormalizedProduct) => void;
  onAddToCart?: (product: NormalizedProduct, quantity?: number) => void;
  onToggleWishlist: (product: NormalizedProduct) => void;
  wishlistIds: string[];
  onOpenAgent?: (product: NormalizedProduct) => void;
}

export const HomeCategoryShelf: React.FC<HomeCategoryShelfProps> = ({
  title,
  subtitle,
  viewAllText,
  categoryHandle,
  products,
  onSelectCategory,
  onSelectProduct,
  onAddToCart,
  onToggleWishlist,
  wishlistIds,
  onOpenAgent
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);

  const scroll = (direction: 'left' | 'right') => {
    if (scrollRef.current) {
      const scrollAmount = direction === 'left' ? -460 : 460;
      scrollRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
    }
  };

  if (!products || products.length === 0) return null;

  return (
    <section className="w-full py-3 select-none">
      {/* ── ARC HARDWARE SHELF HEADER ── */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-3 px-1">
        <div>
          <h3 className="text-lg sm:text-xl font-bold text-text-primary tracking-tight leading-tight">
            {title}
          </h3>
          <p className="text-xs sm:text-sm text-text-secondary mt-1">
            {subtitle}
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {viewAllText ? (
            <button
              type="button"
              onClick={() => onSelectCategory(categoryHandle)}
              className="text-xs sm:text-sm font-semibold text-sky-400 hover:text-sky-300 transition-colors flex items-center gap-1 border-none bg-transparent cursor-pointer"
            >
              <span>{viewAllText}</span>
            </button>
          ) : null}

          {/* Optional Arrow Navigation for Horizontal Scroll */}
          <div className="hidden sm:flex items-center gap-1">
            <button
              type="button"
              onClick={() => scroll('left')}
              className="p-1.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary transition-colors border-none cursor-pointer"
              aria-label="Previous"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => scroll('right')}
              className="p-1.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary transition-colors border-none cursor-pointer"
              aria-label="Next"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* ── HORIZONTAL SCROLLING SHELF (Using ElectronicsProductGridCard matching mobile) ── */}
      <div
        ref={scrollRef}
        className="flex gap-3 sm:gap-4 overflow-x-auto no-scrollbar scroll-smooth pb-3 pt-1"
        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
      >
        {products.map((p) => (
          <div key={p.id} className="w-[196px] min-w-[196px] max-w-[216px] shrink-0">
            <ElectronicsProductGridCard
              product={p}
              isWishlisted={wishlistIds.includes(p.id)}
              onSelectProduct={onSelectProduct}
              onAddToCart={onAddToCart}
              onToggleWishlist={onToggleWishlist}
              onOpenAgent={onOpenAgent}
            />
          </div>
        ))}
      </div>
    </section>
  );
};
