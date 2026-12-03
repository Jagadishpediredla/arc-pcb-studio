import React, { useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { ARC_REAL_CATEGORIES, ArcCategoryItem } from '../../services/ecommerce';

interface CategoryRibbonProps {
  selectedCategory: string;
  onSelectCategory: (categoryHandle: string) => void;
}

export const CategoryRibbon: React.FC<CategoryRibbonProps> = ({
  selectedCategory,
  onSelectCategory,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);

  const scroll = (direction: 'left' | 'right') => {
    if (scrollRef.current) {
      const scrollAmount = direction === 'left' ? -560 : 560;
      scrollRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
    }
  };

  return (
    <div className="relative w-full py-3 select-none group/ribbon">
      {/* Header Label */}
      <div className="flex items-center justify-between gap-3 mb-4 px-1 flex-wrap">
        <div className="flex items-baseline gap-2.5">
          <h2 className="text-xl sm:text-2xl font-bold text-text-primary tracking-tight">
            Explore Categories
          </h2>
          <span className="text-xs font-medium text-text-secondary">
            {ARC_REAL_CATEGORIES.length} departments
          </span>
        </div>

        {/* Browse All Catalog CTA + Scroll Arrows */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onSelectCategory('all')}
            className="text-xs font-semibold text-sky-400 hover:text-sky-300 hover:underline bg-transparent border-none cursor-pointer px-2 py-1 transition-colors"
          >
            Browse all 6,000+ components →
          </button>
          <button
            type="button"
            onClick={() => scroll('left')}
            className="p-1.5 sm:p-2 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary transition-all border-none cursor-pointer shadow-md"
            aria-label="Scroll Categories Left"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => scroll('right')}
            className="p-1.5 sm:p-2 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary transition-all border-none cursor-pointer shadow-md"
            aria-label="Scroll Categories Right"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Horizontal Carousel with Compact Modern Cards */}
      <div
        ref={scrollRef}
        className="flex items-center gap-3 sm:gap-4 overflow-x-auto no-scrollbar scroll-smooth py-2 px-1"
        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
      >
        {/* Real Sovereign Category Cards (Compact, Sleek, High Visibility) */}
        {ARC_REAL_CATEGORIES.map((cat: ArcCategoryItem) => {
          const isSelected = selectedCategory === cat.handle;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => onSelectCategory(cat.handle)}
              className={`shrink-0 flex flex-col items-center w-32 sm:w-36 md:w-40 rounded-xl sm:rounded-2xl overflow-hidden p-2.5 sm:p-3 transition-all cursor-pointer border-none shadow-card group ${
                isSelected
                  ? 'bg-elevated text-sky-400 scale-[1.02]'
                  : 'bg-card hover:bg-card-hover text-text-primary hover:text-text-primary hover:scale-[1.02]'
              }`}
            >
              <div className="w-full h-24 sm:h-28 md:h-30 rounded-lg sm:rounded-xl overflow-hidden bg-app flex items-center justify-center mb-2 shadow-inner">
                <img
                  src={cat.icon || cat.image}
                  alt={cat.title}
                  className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                  loading="lazy"
                />
              </div>
              <div className="flex flex-col items-center justify-center px-1 py-0.5 w-full text-center">
                <span className="text-xs sm:text-[13px] font-bold text-text-primary group-hover:text-sky-400 tracking-tight leading-snug line-clamp-1 transition-colors">
                  {cat.title}
                </span>
                <span className="text-[10px] sm:text-[11px] text-text-secondary group-hover:text-sky-400 font-medium mt-0.5 transition-colors">
                  Explore →
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};
