import React, { useState, useEffect, useMemo } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Heart,
  ShoppingCart,
  Search,
  X,
  QrCode,
} from 'lucide-react';
import {
  ARC_REAL_CATEGORIES,
  ARC_SERVICES,
  ArcCategoryItem,
  ArcServiceItem,
  NormalizedProduct,
  StoreBanner,
  subscribeStoreBanners,
  DEFAULT_ARC_BANNERS,
} from '../../../services/ecommerce';
import { MobileElectronicsShelf, MobileLightProductGridCard } from './MobileElectronicsShelf';

interface MobileElectronicsHomeTabProps {
  onBack: () => void;
  wishlistCount: number;
  wishlistIds: string[];
  cartCount: number;
  onOpenWishlist: () => void;
  onOpenCart: () => void;
  searchQuery: string;
  setSearchQuery: (q: string) => void;
  onExecuteSearch: (q: string) => void;
  activeCategory: string;
  onSelectCategory: (catHandle: string) => void;
  arcControllerProduct: NormalizedProduct;
  shelfArcCustom: NormalizedProduct[];
  shelfDevBoards: NormalizedProduct[];
  shelfSensors: NormalizedProduct[];
  shelfDisplays: NormalizedProduct[];
  shelfRobotics: NormalizedProduct[];
  recentlyViewedProducts: NormalizedProduct[];
  allProducts: NormalizedProduct[];
  isLoading: boolean;
  userName?: string;
  onSelectProduct: (p: NormalizedProduct) => void;
  onAddToCart: (p: NormalizedProduct, qty?: number) => void;
  onToggleWishlist: (p: NormalizedProduct) => void;
  onOpenAgent: (p?: NormalizedProduct) => void;
}

export const MobileElectronicsHomeTab: React.FC<MobileElectronicsHomeTabProps> = ({
  onBack,
  wishlistCount,
  wishlistIds,
  cartCount,
  onOpenWishlist,
  onOpenCart,
  searchQuery,
  setSearchQuery,
  onExecuteSearch,
  activeCategory,
  onSelectCategory,
  arcControllerProduct,
  shelfArcCustom,
  shelfDevBoards,
  shelfSensors,
  shelfDisplays,
  shelfRobotics,
  recentlyViewedProducts,
  allProducts,
  isLoading,
  userName = 'Maker',
  onSelectProduct,
  onAddToCart,
  onToggleWishlist,
  onOpenAgent,
}) => {
  const [banners, setBanners] = useState<StoreBanner[]>(DEFAULT_ARC_BANNERS);
  const [bannerIndex, setBannerIndex] = useState(0);

  useEffect(() => {
    const unsub = subscribeStoreBanners(null, (loaded) => {
      if (loaded && loaded.length > 0) setBanners(loaded);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (banners.length <= 1) return;
    const timer = setInterval(() => {
      setBannerIndex((prev) => (prev + 1) % banners.length);
    }, 5000);
    return () => clearInterval(timer);
  }, [banners.length]);

  const currentBanner = banners[bannerIndex] || DEFAULT_ARC_BANNERS[0];

  const handleBannerTap = () => {
    if (
      currentBanner.id === 'banner_arc_controller' ||
      currentBanner.categoryHandle === 'arc-products' ||
      currentBanner.categoryHandle === 'arc_products'
    ) {
      onSelectProduct(arcControllerProduct);
      return;
    }
    if (currentBanner.categoryHandle) {
      onSelectCategory(currentBanner.categoryHandle);
    }
  };

  // Curated shelves matching arc-mobile ElectronicsScreen
  const hotDeals = useMemo(() => {
    const combined = [...shelfDevBoards, ...shelfSensors, ...shelfDisplays];
    const discounted = combined.filter(
      (p) =>
        (p.discountPercent && p.discountPercent > 0) ||
        (p.compareAtNumericPrice && p.compareAtNumericPrice > p.numericPrice) ||
        p.baseNumericPrice > p.numericPrice
    );
    return (discounted.length >= 4 ? discounted : combined).slice(0, 10);
  }, [shelfDevBoards, shelfSensors, shelfDisplays]);

  const latestReleases = useMemo(() => {
    const merged = [...shelfSensors, ...shelfRobotics, ...shelfDisplays];
    return merged.length > 0 ? merged.slice(0, 10) : allProducts.slice(0, 10);
  }, [shelfSensors, shelfRobotics, shelfDisplays, allProducts]);

  const featuredProducts = useMemo(() => {
    if (allProducts.length > 0) return allProducts.slice(0, 16);
    return [...shelfArcCustom, ...shelfDevBoards, ...shelfSensors, ...shelfRobotics].slice(0, 16);
  }, [allProducts, shelfArcCustom, shelfDevBoards, shelfSensors, shelfRobotics]);

  const allCategoryImg = ARC_REAL_CATEGORIES[0]?.icon || ARC_REAL_CATEGORIES[0]?.image;

  return (
    <div className="min-h-screen w-full bg-[#F8FAFC] text-[#0F172A] pb-28 select-none">
      {/* 1. EXACT ARC-MOBILE TOP HEADER */}
      <header className="sticky top-0 z-30 bg-[#F8FAFC] px-4 py-2.5 flex items-center justify-between">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to ARC Platform"
          className="w-10 h-10 rounded-full bg-white flex items-center justify-center shadow-[0_2px_8px_rgba(0,0,0,0.08)] border-none cursor-pointer active:scale-95 transition-transform"
        >
          <ChevronLeft size={22} className="text-[#0F172A]" />
        </button>

        <div className="flex-1 flex items-center justify-center px-2">
          <img
            src="/brand/arc_electronics_logo_light.png"
            alt="Arc Electronics"
            className="h-[30px] object-contain"
          />
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenWishlist}
            aria-label="Wishlist"
            className="relative w-10 h-10 rounded-full bg-white flex items-center justify-center shadow-[0_2px_8px_rgba(0,0,0,0.08)] border-none cursor-pointer active:scale-95 transition-transform"
          >
            <Heart
              size={20}
              className={wishlistCount > 0 ? 'text-[#EF4444] fill-[#EF4444]' : 'text-[#64748B]'}
            />
            {wishlistCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-[#EF4444] text-white text-[10px] font-bold flex items-center justify-center">
                {wishlistCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenCart}
            aria-label="Shopping Cart"
            className="relative w-10 h-10 rounded-full bg-white flex items-center justify-center shadow-[0_2px_8px_rgba(0,0,0,0.08)] border-none cursor-pointer active:scale-95 transition-transform"
          >
            <ShoppingCart size={20} className="text-[#0F172A]" />
            {cartCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-[#2563EB] text-white text-[10px] font-bold flex items-center justify-center">
                {cartCount}
              </span>
            )}
          </button>
        </div>
      </header>

      {/* 2. EXACT ARC-MOBILE SEARCH BAR CARD */}
      <div className="px-3 pt-1 pb-2">
        <div className="h-[46px] rounded-[14px] bg-white px-3.5 flex items-center gap-2.5 shadow-[0_2px_8px_rgba(0,0,0,0.06)]">
          <Search size={18} className="text-[#94A3B8] shrink-0" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                onExecuteSearch(searchQuery);
              }
            }}
            placeholder="Search microcontrollers, sensors, ICs..."
            className="flex-1 bg-transparent text-[13px] text-[#0F172A] placeholder:text-[#64748B] focus:outline-none border-none"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="p-1 bg-transparent border-none text-[#94A3B8] cursor-pointer"
              aria-label="Clear search"
            >
              <X size={16} />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onExecuteSearch('')}
              className="p-1 bg-transparent border-none text-[#94A3B8] cursor-pointer"
              aria-label="Open Catalog Search"
            >
              <QrCode size={18} />
            </button>
          )}
        </div>
      </div>

      {/* 3. CIRCULAR CATEGORY ICONS RIBBON (66x66 CIRCLES + BLUE ACTIVE BAR) */}
      <div className="my-2">
        <div className="flex items-start gap-4 overflow-x-auto no-scrollbar px-4 py-1">
          <button
            type="button"
            onClick={() => onSelectCategory('all')}
            className="relative flex flex-col items-center w-[74px] shrink-0 pb-2 bg-transparent border-none cursor-pointer"
          >
            <div
              className={`w-[64px] h-[64px] rounded-full bg-white overflow-hidden flex items-center justify-center transition-shadow ${
                activeCategory === 'all' || !activeCategory
                  ? 'shadow-[0_3px_10px_rgba(37,99,235,0.28)]'
                  : 'shadow-[0_2px_6px_rgba(0,0,0,0.08)]'
              }`}
            >
              {allCategoryImg && (
                <img src={allCategoryImg} alt="All Products" className="w-full h-full object-cover" />
              )}
            </div>
            <span
              className={`mt-1.5 text-[11px] truncate w-full text-center ${
                activeCategory === 'all' || !activeCategory
                  ? 'font-extrabold text-[#0F172A]'
                  : 'font-semibold text-[#64748B]'
              }`}
            >
              All Products
            </span>
            {(activeCategory === 'all' || !activeCategory) && (
              <span className="absolute bottom-0 w-7 h-[3px] rounded-full bg-[#2563EB]" />
            )}
          </button>

          {ARC_REAL_CATEGORIES.map((cat: ArcCategoryItem) => {
            const isSelected = activeCategory === cat.handle || activeCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => onSelectCategory(cat.handle)}
                className="relative flex flex-col items-center w-[74px] shrink-0 pb-2 bg-transparent border-none cursor-pointer"
              >
                <div
                  className={`w-[64px] h-[64px] rounded-full bg-white overflow-hidden flex items-center justify-center transition-shadow ${
                    isSelected
                      ? 'shadow-[0_3px_10px_rgba(37,99,235,0.28)]'
                      : 'shadow-[0_2px_6px_rgba(0,0,0,0.08)]'
                  }`}
                >
                  <img
                    src={cat.icon || cat.image}
                    alt={cat.title}
                    className="w-full h-full object-cover"
                    loading="lazy"
                  />
                </div>
                <span
                  className={`mt-1.5 text-[11px] truncate w-full text-center ${
                    isSelected ? 'font-extrabold text-[#0F172A]' : 'font-semibold text-[#64748B]'
                  }`}
                >
                  {cat.title}
                </span>
                {isSelected && (
                  <span className="absolute bottom-0 w-7 h-[3px] rounded-full bg-[#2563EB]" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 3B. DEDICATED HORIZONTAL ARC SERVICES STRIP */}
      {ARC_SERVICES.length > 0 && (
        <div className="px-3 pt-1 pb-2">
          <div className="flex items-center justify-between mb-1.5 px-1">
            <span className="text-[12px] font-extrabold text-[#0F172A] tracking-tight">
              Arc Services
            </span>
          </div>
          <div
            className="flex items-center gap-2.5 overflow-x-auto no-scrollbar pb-1"
            style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
          >
            {ARC_SERVICES.map((svc: ArcServiceItem) => (
              <button
                key={svc.id}
                type="button"
                onClick={() => onSelectCategory(svc.handle)}
                className="shrink-0 flex items-center gap-2.5 px-3 py-2 rounded-[14px] bg-white border-none cursor-pointer shadow-[0_2px_8px_rgba(0,0,0,0.07)]"
              >
                <div className="w-9 h-9 rounded-[10px] overflow-hidden bg-[#F1F5F9] shrink-0">
                  <img
                    src={svc.icon || svc.image}
                    alt={svc.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                    loading="lazy"
                  />
                </div>
                <div className="text-left">
                  <span className="block text-[12px] font-bold text-[#0F172A] whitespace-nowrap">
                    {svc.title}
                  </span>
                  <span className="block text-[10px] font-medium text-[#64748B] whitespace-nowrap">
                    {svc.subtitle}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 4. MOBILE HERO BANNER CAROUSEL (168PX HEIGHT + PILL DOTS) */}
      <div className="px-3 my-2">
        <div
          onClick={handleBannerTap}
          className="relative w-full h-[168px] rounded-[18px] overflow-hidden bg-white shadow-[0_3px_12px_rgba(0,0,0,0.09)] cursor-pointer"
        >
          <img
            src={currentBanner.imageUrl}
            alt={currentBanner.title || 'Arc Electronics Promotion'}
            className="w-full h-full object-cover"
          />

          {banners.length > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setBannerIndex((prev) => (prev === 0 ? banners.length - 1 : prev - 1));
                }}
                aria-label="Previous Banner"
                className="absolute left-2.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-white/90 flex items-center justify-center shadow border-none cursor-pointer"
              >
                <ChevronLeft size={16} className="text-[#0F172A]" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setBannerIndex((prev) => (prev + 1) % banners.length);
                }}
                aria-label="Next Banner"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-white/90 flex items-center justify-center shadow border-none cursor-pointer"
              >
                <ChevronRight size={16} className="text-[#0F172A]" />
              </button>
            </>
          )}
        </div>

        {/* Pill Pagination Dots */}
        {banners.length > 1 && (
          <div className="flex items-center justify-center gap-1.5 mt-2">
            {banners.map((b, i) => (
              <button
                key={b.id || i}
                type="button"
                onClick={() => setBannerIndex(i)}
                aria-label={`Banner ${i + 1}`}
                className={`h-1 rounded-full border-none transition-all cursor-pointer ${
                  bannerIndex === i ? 'w-[18px] bg-[#2563EB]' : 'w-1.5 bg-[#CBD5E1]'
                }`}
              />
            ))}
          </div>
        )}
      </div>

      {/* 5. HORIZONTAL SHELVES MATCHING ARC-MOBILE */}
      <MobileElectronicsShelf
        title={`Deals ending soon, ${userName.split(' ')[0]}!`}
        products={hotDeals}
        onSelectProduct={onSelectProduct}
        onAddToCart={onAddToCart}
        onOpenAgent={onOpenAgent}
        isDealsSection
      />

      <MobileElectronicsShelf
        title="OFFICIAL ARC HARDWARE"
        products={shelfArcCustom}
        onSelectProduct={onSelectProduct}
        onAddToCart={onAddToCart}
        onOpenAgent={onOpenAgent}
        onViewAll={() => onSelectCategory('arc-products')}
      />

      <MobileElectronicsShelf
        title="LATEST RELEASES"
        products={latestReleases}
        onSelectProduct={onSelectProduct}
        onAddToCart={onAddToCart}
        onOpenAgent={onOpenAgent}
        onViewAll={() => onSelectCategory('sensors')}
      />

      {recentlyViewedProducts.length > 0 && (
        <MobileElectronicsShelf
          title="LAST VISITED"
          products={recentlyViewedProducts}
          onSelectProduct={onSelectProduct}
          onAddToCart={onAddToCart}
          onOpenAgent={onOpenAgent}
        />
      )}

      {/* 6. 2-COLUMN FEATURED COMPONENTS GRID FEED */}
      <section className="mt-6 px-3">
        <div className="flex items-center justify-between px-1 mb-3">
          <h3 className="text-[14px] font-extrabold text-[#0F172A] tracking-tight">
            FEATURED COMPONENTS
          </h3>
          <button
            type="button"
            onClick={() => onSelectCategory('all')}
            className="text-[12px] font-bold text-[#2563EB] bg-transparent border-none cursor-pointer"
          >
            View all ›
          </button>
        </div>

        {isLoading && featuredProducts.length === 0 ? (
          <div className="grid grid-cols-2 gap-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-52 rounded-[14px] bg-white p-3 animate-pulse shadow-sm">
                <div className="w-full h-28 rounded-lg bg-[#E2E8F0] mb-3" />
                <div className="h-3 w-4/5 rounded bg-[#E2E8F0] mb-2" />
                <div className="h-4 w-1/2 rounded bg-[#E2E8F0]" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {featuredProducts.map((p) => (
              <MobileLightProductGridCard
                key={p.id}
                product={p}
                isWishlisted={wishlistIds.includes(p.id)}
                onSelectProduct={onSelectProduct}
                onToggleWishlist={onToggleWishlist}
                onOpenAgent={onOpenAgent}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
