import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  ArrowLeft,
  ShoppingCart,
  Search,
  SlidersHorizontal,
  Check,
  ChevronDown,
  Package,
  X,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ARC_REAL_CATEGORIES,
  ArcCategoryItem,
  NormalizedProduct,
  searchQuartzCatalog,
  SHOPIFY_SORT_OPTIONS,
} from '../../services/ecommerce';
import { ElectronicsProductGridCard } from './ElectronicsProductGridCard';

interface CategoryFullPageViewProps {
  categoryHandle: string;
  onSelectCategory: (handle: string) => void;
  onBack: () => void;
  allProducts: NormalizedProduct[];
  onSelectProduct: (product: NormalizedProduct) => void;
  onAddToCart: (product: NormalizedProduct, qty?: number) => void;
  onToggleWishlist: (product: NormalizedProduct) => void;
  wishlistIds: string[];
  onOpenCart?: () => void;
  cartCount?: number;
  onOpenAgent?: (product: NormalizedProduct) => void;
}

const PRICE_RANGE_OPTIONS = [
  { id: 'all', label: 'All Prices' },
  { id: 'under_500', label: 'Under ₹500', min: 0, max: 500 },
  { id: '500_2000', label: '₹500 - ₹2,000', min: 500, max: 2000 },
  { id: 'above_2000', label: 'Above ₹2,000', min: 2000, max: 999999 },
];

const EXTRA_CATEGORY_MAP: Record<string, ArcCategoryItem> = {
  all: {
    id: 'all',
    title: 'All Components',
    handle: 'all',
    collectionId: 167006535815,
    query: '',
    image: '/categories/semiconductors_ics.png',
    icon: '/categories/icon_semiconductors_ics.png',
  },
  'top-brands': {
    id: 'top_brands',
    title: 'Top Hardware Brands',
    handle: 'top-brands',
    collectionId: 447896551658,
    query: '',
    image: '/categories/top_brands.png',
    icon: '/categories/icon_top_brands.png',
  },
  'electronic-modules': {
    id: 'electronic_modules',
    title: 'Electronic Modules',
    handle: 'electronic-modules',
    collectionId: 260493770936,
    query: 'module',
    image: '/categories/prototyping.png',
    icon: '/categories/prototyping.png',
  },
  'switches-relays-protection': {
    id: 'switches_relays',
    title: 'Switches & Relays',
    handle: 'switches-relays-protection',
    collectionId: 447920472298,
    query: 'switch relay',
    image: '/categories/power.png',
    icon: '/categories/power.png',
  },
};

const HANDLE_ALIASES: Record<string, string> = {
  'all-products': 'all',
  catalog: 'all',
  'shop-by-brand': 'top-brands',
  wireless: 'wireless-iot',
  'lighting-leds': 'leds',
  'tools-testing': 'hardware-workbench-tools',
  tools: 'hardware-workbench-tools',
  ics: 'semiconductors-prototyping-components-2',
  modules: 'electronic-modules',
  'motor-drivers': 'motors-drivers-pumps',
  'wires-cables': 'wires-cables-connectors',
};

// Boost API returns up to 70 per request; 48 is optimal for fast first paint + smooth infinite scroll
const PAGE_SIZE = 48;

interface CachedCategoryState {
  products: NormalizedProduct[];
  total: number;
  page: number;
  hasMore: boolean;
  ts: number;
}

// Module-level SWR cache (5 min TTL) to eliminate blinking when returning from PDP
const categoryPageCache = new Map<string, CachedCategoryState>();
const CACHE_TTL_MS = 5 * 60 * 1000;

const GridCardSkeleton: React.FC = () => (
  <div className="rounded-2xl bg-card p-3 flex flex-col justify-between shadow-card border-none select-none">
    <div>
      <div className="aspect-square w-full rounded-xl bg-elevated animate-pulse" />
      <div className="mt-3 space-y-2">
        <div className="h-3 w-16 rounded bg-elevated animate-pulse" />
        <div className="h-3.5 w-5/6 rounded bg-elevated animate-pulse" />
      </div>
    </div>
    <div className="mt-4 pt-2.5 border-t border-border-dim flex items-center justify-between">
      <div className="h-4 w-16 rounded bg-elevated animate-pulse" />
      <div className="h-7 w-7 rounded-lg bg-elevated animate-pulse" />
    </div>
  </div>
);

export const CategoryFullPageView: React.FC<CategoryFullPageViewProps> = ({
  categoryHandle,
  onBack,
  allProducts,
  onSelectProduct,
  onAddToCart,
  onToggleWishlist,
  wishlistIds,
  onOpenCart,
  cartCount = 0,
  onOpenAgent,
}) => {
  const [inCategorySearch, setInCategorySearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sortBy, setSortBy] = useState('relevance');
  const [inStockOnly, setInStockOnly] = useState(false);
  const [priceRange, setPriceRange] = useState('all');
  const [isFilterModalOpen, setIsFilterModalOpen] = useState(false);

  // Reset in-category search whenever switching to a different category
  useEffect(() => {
    setInCategorySearch('');
    setDebouncedSearch('');
    setPriceRange('all');
  }, [categoryHandle]);

  // Debounce server-side in-category search so typing feels fluid
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(inCategorySearch.trim());
    }, 240);
    return () => clearTimeout(t);
  }, [inCategorySearch]);

  // Active category definition (resolves primary 14 categories + full store 'all', banners, and aliases)
  const currentCategory: ArcCategoryItem = useMemo(() => {
    const raw = String(categoryHandle || 'all').trim().toLowerCase();
    const normalized = HANDLE_ALIASES[raw] || raw;
    if (EXTRA_CATEGORY_MAP[normalized]) return EXTRA_CATEGORY_MAP[normalized];
    return (
      ARC_REAL_CATEGORIES.find(
        (c) => c.handle.toLowerCase() === normalized || c.id.toLowerCase() === normalized
      ) || EXTRA_CATEGORY_MAP.all
    );
  }, [categoryHandle]);

  const cacheKey = `${currentCategory.handle}__${sortBy}__${inStockOnly}__${priceRange}__${debouncedSearch.toLowerCase()}`;
  const initialCached = categoryPageCache.get(cacheKey);
  const isCacheFresh = Boolean(initialCached && Date.now() - initialCached.ts < CACHE_TTL_MS);

  const [fetchedCategoryProducts, setFetchedCategoryProducts] = useState<NormalizedProduct[]>(
    () => (isCacheFresh && initialCached ? initialCached.products : [])
  );
  const [isLoading, setIsLoading] = useState(!isCacheFresh);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [page, setPage] = useState(() => (isCacheFresh && initialCached ? initialCached.page : 1));
  const [totalCount, setTotalCount] = useState<number>(
    () => (isCacheFresh && initialCached ? initialCached.total : 0)
  );
  const [hasMore, setHasMore] = useState(() =>
    isCacheFresh && initialCached ? initialCached.hasMore : true
  );

  // Refs for race-free infinite scroll and proactive next-page prefetching
  const requestIdRef = useRef(0);
  const isFetchingRef = useRef(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const prefetchedNextRef = useRef<{
    key: string;
    page: number;
    products: NormalizedProduct[];
    total: number;
    hasMore: boolean;
  } | null>(null);

  const buildQueryParams = useCallback(
    (targetPage: number) => {
      const hasCollection = Boolean(currentCategory.collectionId);
      // CRITICAL: Only pass a text `query` when the user actually typed a search term,
      // OR when the category has no Shopify collectionId (e.g., arc-products).
      // Passing both query + collectionId triggers Boost's strict AND-search inside the collection,
      // which previously collapsed 281 Semiconductors into (1) and 661 Batteries into (28).
      const effectiveQuery = debouncedSearch
        ? debouncedSearch
        : hasCollection
          ? ''
          : currentCategory.query || currentCategory.title;

      const rangeObj = PRICE_RANGE_OPTIONS.find((r) => r.id === priceRange) as
        | { id: string; label: string; min?: number; max?: number }
        | undefined;

      return {
        query: effectiveQuery,
        collectionId: currentCategory.collectionId,
        sort: sortBy,
        inStockOnly,
        page: targetPage,
        limit: PAGE_SIZE,
        ...(rangeObj && typeof rangeObj.min === 'number'
          ? { priceMin: rangeObj.min, priceMax: rangeObj.max }
          : {}),
      } as any;
    },
    [currentCategory, debouncedSearch, sortBy, inStockOnly, priceRange]
  );

  // Silently prefetch the next page into memory so scrolling down feels instant (0ms)
  const prefetchNextPage = useCallback(
    async (nextPage: number, forKey: string, reqId: number) => {
      if (
        prefetchedNextRef.current &&
        prefetchedNextRef.current.key === forKey &&
        prefetchedNextRef.current.page === nextPage
      ) {
        return;
      }
      try {
        const res = await searchQuartzCatalog(buildQueryParams(nextPage));
        if (requestIdRef.current !== reqId || !res || !Array.isArray(res.products)) return;
        const rawLen = (res as { rawCount?: number }).rawCount ?? res.products.length;
        const realTotal = res.total || 0;
        const more = rawLen >= PAGE_SIZE && nextPage * PAGE_SIZE < realTotal;
        prefetchedNextRef.current = {
          key: forKey,
          page: nextPage,
          products: res.products,
          total: realTotal,
          hasMore: more,
        };
      } catch {
        // Silent prefetch failure is harmless; live scroll fetch will retry
      }
    },
    [buildQueryParams]
  );

  const fetchCategoryPage = useCallback(
    async (targetPage: number, isNextPage: boolean = false) => {
      if (isNextPage && isFetchingRef.current) return;

      const reqId = isNextPage ? requestIdRef.current : ++requestIdRef.current;
      isFetchingRef.current = true;

      if (isNextPage) {
        setIsLoadingMore(true);
      } else {
        setIsLoading(true);
        prefetchedNextRef.current = null;
      }

      try {
        // Consume prefetched buffer immediately (0ms!) if available for this exact page & key
        let productsBatch: NormalizedProduct[] = [];
        let realTotal = totalCount;
        let more = false;

        if (
          isNextPage &&
          prefetchedNextRef.current &&
          prefetchedNextRef.current.key === cacheKey &&
          prefetchedNextRef.current.page === targetPage
        ) {
          const hit = prefetchedNextRef.current;
          prefetchedNextRef.current = null;
          productsBatch = hit.products;
          realTotal = hit.total || totalCount;
          more = hit.hasMore;
        } else {
          const res = await searchQuartzCatalog(buildQueryParams(targetPage));
          if (requestIdRef.current !== reqId) return;
          if (!res || !Array.isArray(res.products)) return;
          productsBatch = res.products;
          const rawLen = (res as { rawCount?: number }).rawCount ?? res.products.length;
          realTotal = res.total || productsBatch.length;
          more = rawLen >= PAGE_SIZE && targetPage * PAGE_SIZE < realTotal;
        }

        if (requestIdRef.current !== reqId) return;

        if (isNextPage) {
          setFetchedCategoryProducts((prev) => {
            const seen = new Set(prev.map((p) => p.id));
            const fresh = productsBatch.filter((p) => !seen.has(p.id));
            const merged = [...prev, ...fresh];
            categoryPageCache.set(cacheKey, {
              products: merged,
              total: realTotal,
              page: targetPage,
              hasMore: more,
              ts: Date.now(),
            });
            return merged;
          });
        } else {
          setFetchedCategoryProducts(productsBatch);
          categoryPageCache.set(cacheKey, {
            products: productsBatch,
            total: realTotal,
            page: targetPage,
            hasMore: more,
            ts: Date.now(),
          });
        }

        setTotalCount(realTotal);
        setHasMore(more);
        setPage(targetPage);

        // Proactively warm the next 48 components in the background before the user even scrolls
        if (more) {
          prefetchNextPage(targetPage + 1, cacheKey, reqId);
        }
      } catch (err) {
        console.warn('[CategoryFullPageView] Error fetching category page:', err);
      } finally {
        if (requestIdRef.current === reqId) {
          setIsLoading(false);
          setIsLoadingMore(false);
          isFetchingRef.current = false;
        }
      }
    },
    [buildQueryParams, cacheKey, prefetchNextPage, totalCount]
  );

  // Load page 1 (or restore fresh SWR cache) whenever category/sort/stock/search changes
  useEffect(() => {
    const cached = categoryPageCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      requestIdRef.current += 1;
      isFetchingRef.current = false;
      setFetchedCategoryProducts(cached.products);
      setTotalCount(cached.total);
      setPage(cached.page);
      setHasMore(cached.hasMore);
      setIsLoading(false);
      setIsLoadingMore(false);
      if (cached.hasMore) {
        prefetchNextPage(cached.page + 1, cacheKey, requestIdRef.current);
      }
    } else {
      setPage(1);
      setHasMore(true);
      fetchCategoryPage(1, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  // Proactive seamless infinite scroll via IntersectionObserver (1000px lookahead — zero manual button)
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasMore || isLoading || isLoadingMore) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !isFetchingRef.current && hasMore) {
          fetchCategoryPage(page + 1, true);
        }
      },
      {
        rootMargin: '1000px 0px',
        threshold: 0,
      }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, isLoading, isLoadingMore, page, fetchCategoryPage]);

  // Clean authoritative list (pin official Arc Custom Controller on arc-products only)
  const displayProducts = useMemo(() => {
    const list: NormalizedProduct[] = [];
    const seen = new Set<string>();

    const isArcCategory =
      currentCategory.handle === 'arc-products' || currentCategory.id === 'arc_products';
    if (isArcCategory && !debouncedSearch && allProducts.length > 0) {
      for (const p of allProducts) {
        if (!p) continue;
        const isOfficialArc =
          p.id === 'arc-controller-esp32' ||
          p.id === '8535891607786' ||
          p.raw?.isArcCustom;
        if (isOfficialArc && !seen.has(p.id)) {
          seen.add(p.id);
          list.push(p);
        }
      }
    }

    for (const p of fetchedCategoryProducts) {
      if (p && !seen.has(p.id)) {
        seen.add(p.id);
        list.push(p);
      }
    }

    if (priceRange === 'under_500') {
      return list.filter((p) => p.numericPrice < 500);
    }
    if (priceRange === '500_2000') {
      return list.filter((p) => p.numericPrice >= 500 && p.numericPrice <= 2000);
    }
    if (priceRange === 'above_2000') {
      return list.filter((p) => p.numericPrice > 2000);
    }

    return list;
  }, [fetchedCategoryProducts, allProducts, currentCategory, debouncedSearch, priceRange]);

  const activeSortLabel = useMemo(() => {
    return SHOPIFY_SORT_OPTIONS.find((o) => o.id === sortBy)?.label || 'Featured';
  }, [sortBy]);

  const visibleCount = totalCount || displayProducts.length;

  return (
    <div className="w-full px-4 sm:px-6 lg:px-8 pt-6 sm:pt-7 pb-16 space-y-4 select-none">
      {/* ── UNIFIED ALL-IN-ONE TOP HEADER CARD ── */}
      <div className="bg-panel rounded-2xl p-3 sm:p-4 shadow-card flex flex-col md:flex-row md:items-center justify-between gap-3 sm:gap-4 border-none">
        {/* Left Side: Back button + Category Identity Icon and Title */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="p-2.5 rounded-xl bg-elevated hover:bg-elevated-hover text-text-primary transition-all border-none cursor-pointer shadow-sm shrink-0 flex items-center justify-center"
            title="Back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-card p-1 flex items-center justify-center shrink-0 overflow-hidden shadow-inner">
              <img
                src={currentCategory.icon || currentCategory.image}
                alt={currentCategory.title}
                className="w-full h-full object-cover rounded"
              />
            </div>
            <div className="flex items-baseline gap-2 min-w-0">
              <h1 className="text-base sm:text-lg font-extrabold text-text-primary tracking-tight truncate">
                {currentCategory.title}
              </h1>
              {!isLoading && (
                <span className="text-xs font-sans text-text-secondary font-medium tabular-nums shrink-0">
                  {visibleCount.toLocaleString()} items
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right Side: Search In Category Input + Shopping Basket Button */}
        <div className="flex items-center gap-2.5 w-full md:w-auto">
          <div className="relative flex-1 md:w-72 bg-card rounded-xl px-3 py-2 flex items-center shadow-inner border-none">
            <Search className="w-3.5 h-3.5 text-text-secondary mr-2 shrink-0" />
            <input
              type="text"
              placeholder={`Search in ${currentCategory.title}...`}
              value={inCategorySearch}
              onChange={(e) => setInCategorySearch(e.target.value)}
              className="w-full bg-transparent text-xs text-text-primary placeholder:text-text-secondary focus:outline-none border-none font-medium"
            />
            {inCategorySearch && (
              <button
                type="button"
                onClick={() => setInCategorySearch('')}
                className="p-0.5 text-text-secondary hover:text-text-primary bg-transparent border-none cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {onOpenCart && (
            <button
              type="button"
              onClick={onOpenCart}
              className="p-2 sm:px-3.5 sm:py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-black flex items-center gap-2 transition-all border-none cursor-pointer shadow-md shrink-0"
              title="View Shopping Basket"
            >
              <ShoppingCart className="w-4 h-4 text-black" />
              <span className="hidden sm:inline">Basket</span>
              <span className="px-1.5 py-0.5 rounded-md bg-black/20 text-black text-[11px] font-black tabular-nums">
                {cartCount}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* ── SORT & FILTER CONTROL BAR ── */}
      <div className="flex items-center justify-between gap-3 px-1 flex-wrap">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setInStockOnly(!inStockOnly)}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all border-none cursor-pointer ${
              inStockOnly
                ? 'bg-elevated text-accent-emerald shadow-sm'
                : 'bg-panel hover:bg-card text-text-secondary hover:text-text-primary'
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${inStockOnly ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
            <span>In Stock Only</span>
          </button>

          {priceRange !== 'all' && (
            <button
              type="button"
              onClick={() => setPriceRange('all')}
              className="px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-blue-600/20 text-primary-bright flex items-center gap-1.5 transition-all border-none cursor-pointer"
            >
              <span>{PRICE_RANGE_OPTIONS.find((p) => p.id === priceRange)?.label}</span>
              <X className="w-3 h-3 text-primary-bright" />
            </button>
          )}
        </div>

        {/* Sort & Filter Popover Trigger */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setIsFilterModalOpen(!isFilterModalOpen)}
            className="flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-panel hover:bg-card text-xs font-semibold text-text-primary transition-all border-none cursor-pointer shadow-sm"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-primary-bright" />
            <span>Sort: {activeSortLabel}</span>
            <ChevronDown className="w-3.5 h-3.5 text-text-secondary" />
          </button>

          <AnimatePresence>
            {isFilterModalOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setIsFilterModalOpen(false)}
                />
                <motion.div
                  initial={{ opacity: 0, y: 8, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 8, scale: 0.98 }}
                  transition={{ duration: 0.15 }}
                  className="absolute right-0 top-full mt-2 w-72 bg-card rounded-2xl shadow-popup p-3 z-50 border-none space-y-3"
                >
                  <div className="flex items-center justify-between pb-2 border-b border-border-dim">
                    <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider flex items-center gap-1.5">
                      <SlidersHorizontal className="w-3.5 h-3.5 text-primary-bright" /> Sort & Filter
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsFilterModalOpen(false)}
                      className="p-1 text-text-secondary hover:text-text-primary bg-transparent border-none cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div>
                    <div className="text-[10px] font-bold text-text-secondary uppercase tracking-wider mb-1.5">
                      Sort By
                    </div>
                    <div className="space-y-0.5">
                      {SHOPIFY_SORT_OPTIONS.map((opt) => {
                        const isSelected = sortBy === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setSortBy(opt.id);
                              setIsFilterModalOpen(false);
                            }}
                            className={`w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs font-medium transition-colors border-none cursor-pointer ${
                              isSelected
                                ? 'bg-blue-600/20 text-primary-bright font-bold'
                                : 'text-text-secondary hover:bg-bg-hover bg-transparent'
                            }`}
                          >
                            <span>{opt.label}</span>
                            {isSelected && <Check className="w-3.5 h-3.5 text-primary-bright" />}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <div className="text-[10px] font-bold text-text-secondary uppercase tracking-wider mb-1.5">
                      Price Range
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {PRICE_RANGE_OPTIONS.map((rng) => {
                        const isSel = priceRange === rng.id;
                        return (
                          <button
                            key={rng.id}
                            type="button"
                            onClick={() => {
                              setPriceRange(rng.id);
                              setIsFilterModalOpen(false);
                            }}
                            className={`px-2.5 py-1.5 rounded-xl text-[11px] font-semibold transition-all border-none cursor-pointer ${
                              isSel
                                ? 'bg-blue-600 text-white shadow-sm'
                                : 'bg-panel text-text-secondary hover:text-text-primary'
                            }`}
                          >
                            {rng.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </motion.div>
              </>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* ── AUTO-SIZING PRODUCT GRID WITH SEAMLESS PROACTIVE INFINITE SCROLL ── */}
      {isLoading && displayProducts.length === 0 ? (
        <div
          className="grid gap-3.5 sm:gap-4"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))' }}
        >
          {Array.from({ length: 12 }).map((_, idx) => (
            <GridCardSkeleton key={idx} />
          ))}
        </div>
      ) : displayProducts.length === 0 ? (
        <div className="py-20 text-center space-y-4 bg-panel rounded-3xl p-8 shadow-card">
          <div className="w-14 h-14 rounded-2xl bg-card text-text-secondary flex items-center justify-center mx-auto">
            <Package className="w-7 h-7 text-text-secondary" />
          </div>
          <div className="space-y-1">
            <h3 className="text-base font-bold text-text-primary">No components found</h3>
            <p className="text-xs text-text-secondary">
              Try clearing your search or adjusting stock and price filters.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setInCategorySearch('');
              setDebouncedSearch('');
              setInStockOnly(false);
              setPriceRange('all');
            }}
            className="px-4 py-2 rounded-xl bg-primary hover:bg-primary-hover text-on-primary font-bold text-xs border-none cursor-pointer shadow-md transition-all"
          >
            Clear Filters
          </button>
        </div>
      ) : (
        <div>
          <div
            className="grid gap-3.5 sm:gap-4"
            style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))' }}
          >
            {displayProducts.map((p) => (
              <ElectronicsProductGridCard
                key={p.id}
                product={p}
                isWishlisted={wishlistIds.includes(p.id)}
                onSelectProduct={onSelectProduct}
                onAddToCart={onAddToCart}
                onToggleWishlist={onToggleWishlist}
                onOpenAgent={onOpenAgent}
              />
            ))}

            {/* Seamless inline skeleton cards while background page is appending */}
            {isLoadingMore &&
              Array.from({ length: 4 }).map((_, idx) => (
                <GridCardSkeleton key={`more-skel-${idx}`} />
              ))}
          </div>

          {/* Invisible IntersectionObserver sentinel (1000px lookahead) */}
          {hasMore && <div ref={sentinelRef} className="h-8 w-full" aria-hidden="true" />}
        </div>
      )}
    </div>
  );
};
