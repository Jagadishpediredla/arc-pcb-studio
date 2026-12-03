import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  ArrowLeft,
  Search,
  X,
  Clock,
  SlidersHorizontal,
  Check,
  ChevronDown,
  ShoppingCart,
  Package,
  ChevronRight,
  TrendingUp,
  RotateCcw,
} from 'lucide-react';
import {
  NormalizedProduct,
  searchQuartzCatalog,
  fetchShopifySuggestions,
  SHOPIFY_SORT_OPTIONS,
} from '../../services/ecommerce';
import { ElectronicsProductGridCard } from './ElectronicsProductGridCard';

interface SearchFullPageViewProps {
  initialQuery?: string;
  initialCategory?: string;
  onBack: () => void;
  onSelectProduct: (p: NormalizedProduct) => void;
  onAddToCart: (p: NormalizedProduct, qty?: number) => void;
  onToggleWishlist: (p: NormalizedProduct) => void;
  wishlistIds: string[];
  onOpenAgent?: (p: NormalizedProduct) => void;
  cartCount?: number;
  onOpenCart?: () => void;
  recentSearches?: string[];
  onAddRecentSearch?: (term: string) => void;
  onRemoveRecentSearch?: (term: string) => void;
  onClearRecentSearches?: () => void;
}

const PRICE_RANGE_OPTIONS = [
  { id: 'all', label: 'All Prices' },
  { id: 'under_500', label: 'Under ₹500', min: 0, max: 500 },
  { id: '500_2000', label: '₹500 - ₹2,000', min: 500, max: 2000 },
  { id: 'above_2000', label: 'Above ₹2,000', min: 2000, max: 999999 },
];

const POPULAR_SEARCHES = [
  'ESP32-S3',
  'BME280 Sensor',
  'Raspberry Pi Pico',
  '0.96 OLED Display',
  'L298N Motor Driver',
  '18650 Battery BMS',
  'HC-SR04 Ultrasonic',
  'Arduino Uno R3',
];

const PAGE_SIZE = 48;
const CACHE_TTL_MS = 5 * 60 * 1000;

interface CachedSearchState {
  products: NormalizedProduct[];
  total: number;
  page: number;
  hasMore: boolean;
  ts: number;
}

const searchPageCache = new Map<string, CachedSearchState>();

const SearchCardSkeleton: React.FC = () => (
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

export const SearchFullPageView: React.FC<SearchFullPageViewProps> = ({
  initialQuery = '',
  onBack,
  onSelectProduct,
  onAddToCart,
  onToggleWishlist,
  wishlistIds,
  onOpenAgent,
  cartCount = 0,
  onOpenCart,
  recentSearches = [],
  onAddRecentSearch,
  onRemoveRecentSearch,
  onClearRecentSearches,
}) => {
  const [searchQuery, setSearchQuery] = useState(initialQuery);
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery.trim());
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [sortBy, setSortBy] = useState('relevance');
  const [inStockOnly, setInStockOnly] = useState(false);
  const [priceRange, setPriceRange] = useState('all');
  const [isFilterOpen, setIsFilterOpen] = useState(false);

  // Sync external initialQuery updates (e.g., browser back/forward or URL search param change)
  useEffect(() => {
    setSearchQuery(initialQuery);
    setDebouncedQuery(initialQuery.trim());
  }, [initialQuery]);

  // Debounce catalog query updates while typing
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, 200);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const cacheKey = `${debouncedQuery.toLowerCase()}__${sortBy}__${inStockOnly}__${priceRange}`;
  const initialCached = searchPageCache.get(cacheKey);
  const isInitialFresh = Boolean(initialCached && Date.now() - initialCached.ts < CACHE_TTL_MS);

  const [products, setProducts] = useState<NormalizedProduct[]>(
    () => (isInitialFresh && initialCached ? initialCached.products : [])
  );
  const [totalCount, setTotalCount] = useState<number>(
    () => (isInitialFresh && initialCached ? initialCached.total : 0)
  );
  const [isLoading, setIsLoading] = useState(!isInitialFresh);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [page, setPage] = useState(() => (isInitialFresh && initialCached ? initialCached.page : 1));
  const [hasMore, setHasMore] = useState(() =>
    isInitialFresh && initialCached ? initialCached.hasMore : true
  );

  // Real-time Shopify predictive suggestions (/search/suggest.json)
  const [shopifySuggestions, setShopifySuggestions] = useState<NormalizedProduct[]>([]);
  const [isSuggestLoading, setIsSuggestLoading] = useState(false);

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

  // Debounced predictive dropdown query
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setShopifySuggestions([]);
      return;
    }

    let isCancelled = false;
    setIsSuggestLoading(true);

    const timer = setTimeout(async () => {
      try {
        const results = await fetchShopifySuggestions(q, 6);
        if (!isCancelled) {
          setShopifySuggestions(results);
        }
      } catch {
        if (!isCancelled) setShopifySuggestions([]);
      } finally {
        if (!isCancelled) setIsSuggestLoading(false);
      }
    }, 140);

    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery]);

  // Background prefetch of next 48 results for 0ms perceived infinite scroll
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
        const rangeObj = PRICE_RANGE_OPTIONS.find((r) => r.id === priceRange) as
          | { id: string; label: string; min?: number; max?: number }
          | undefined;
        const res = await searchQuartzCatalog({
          query: debouncedQuery,
          sort: sortBy,
          inStockOnly,
          page: nextPage,
          limit: PAGE_SIZE,
          ...(rangeObj && typeof rangeObj.min === 'number'
            ? { priceMin: rangeObj.min, priceMax: rangeObj.max }
            : {}),
        } as any);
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
        // Silent background prefetch error
      }
    },
    [debouncedQuery, sortBy, inStockOnly, priceRange]
  );

  // Execute catalog fetch for current query
  const executeCatalogFetch = useCallback(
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
          const rangeObj = PRICE_RANGE_OPTIONS.find((r) => r.id === priceRange) as
            | { id: string; label: string; min?: number; max?: number }
            | undefined;
          const res = await searchQuartzCatalog({
            query: debouncedQuery,
            sort: sortBy,
            inStockOnly,
            page: targetPage,
            limit: PAGE_SIZE,
            ...(rangeObj && typeof rangeObj.min === 'number'
              ? { priceMin: rangeObj.min, priceMax: rangeObj.max }
              : {}),
          } as any);
          if (requestIdRef.current !== reqId) return;
          if (!res || !Array.isArray(res.products)) return;
          productsBatch = res.products;
          const rawLen = (res as { rawCount?: number }).rawCount ?? res.products.length;
          realTotal = res.total || productsBatch.length;
          more = rawLen >= PAGE_SIZE && targetPage * PAGE_SIZE < realTotal;
        }

        if (requestIdRef.current !== reqId) return;

        if (isNextPage) {
          setProducts((prev) => {
            const seen = new Set(prev.map((p) => p.id));
            const fresh = productsBatch.filter((p) => !seen.has(p.id));
            const merged = [...prev, ...fresh];
            searchPageCache.set(cacheKey, {
              products: merged,
              total: realTotal,
              page: targetPage,
              hasMore: more,
              ts: Date.now(),
            });
            return merged;
          });
        } else {
          setProducts(productsBatch);
          searchPageCache.set(cacheKey, {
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

        if (more) {
          prefetchNextPage(targetPage + 1, cacheKey, reqId);
        }
      } catch (err) {
        console.warn('[SearchFullPageView] Catalog search error:', err);
      } finally {
        if (requestIdRef.current === reqId) {
          setIsLoading(false);
          setIsLoadingMore(false);
          isFetchingRef.current = false;
        }
      }
    },
    [cacheKey, debouncedQuery, sortBy, inStockOnly, priceRange, prefetchNextPage, totalCount]
  );

  // Trigger search (or restore SWR cache) when search key changes
  useEffect(() => {
    const cached = searchPageCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      requestIdRef.current += 1;
      isFetchingRef.current = false;
      setProducts(cached.products);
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
      executeCatalogFetch(1, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  // Proactive seamless infinite scroll (1000px lookahead — zero manual Load More button)
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasMore || isLoading || isLoadingMore) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !isFetchingRef.current && hasMore) {
          executeCatalogFetch(page + 1, true);
        }
      },
      {
        rootMargin: '1000px 0px',
        threshold: 0,
      }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, isLoading, isLoadingMore, page, executeCatalogFetch]);

  const handleExecuteSearch = (q: string) => {
    const clean = q.trim();
    setSearchQuery(clean);
    setDebouncedQuery(clean);
    setIsSearchFocused(false);
    if (clean && onAddRecentSearch) {
      onAddRecentSearch(clean);
    }
  };

  // Client-side price range filter
  const processedProducts = useMemo(() => {
    if (!priceRange || priceRange === 'all') return products;

    return products.filter((p) => {
      const price = p.numericPrice || 0;
      if (priceRange === 'under_500') return price < 500;
      if (priceRange === '500_2000') return price >= 500 && price <= 2000;
      if (priceRange === 'above_2000') return price > 2000;
      return true;
    });
  }, [products, priceRange]);

  const activeFiltersCount =
    (sortBy !== 'relevance' ? 1 : 0) +
    (inStockOnly ? 1 : 0) +
    (priceRange !== 'all' ? 1 : 0);

  const resetAllFilters = () => {
    setSortBy('relevance');
    setInStockOnly(false);
    setPriceRange('all');
  };

  const displayTotal = totalCount || processedProducts.length;

  return (
    <div className="w-full min-h-screen bg-app text-text-primary flex flex-col select-none">
      {/* ── 1. CLEAN DEDICATED SEARCH HEADER (NO CATEGORY CHIP STRIP) ── */}
      <header className="sticky top-0 z-40 bg-panel shadow-card border-none">
        <div className="w-full px-4 sm:px-6 lg:px-8 py-3 flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="p-2.5 rounded-xl bg-elevated hover:bg-elevated-hover text-text-primary transition-all flex items-center justify-center border-none cursor-pointer shrink-0 shadow-sm"
            title="Back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>

          {/* Search Input Box */}
          <div className="relative flex-1">
            <div className="flex items-center gap-2 bg-card rounded-2xl px-3.5 py-2.5 transition-all focus-within:ring-1 focus-within:ring-sky-500 shadow-inner">
              <Search className="w-4 h-4 text-text-secondary shrink-0" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onFocus={() => setIsSearchFocused(true)}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    if (e.nativeEvent?.isComposing || e.keyCode === 229) return;
                    handleExecuteSearch(searchQuery);
                  } else if (e.key === 'Escape') {
                    setIsSearchFocused(false);
                  }
                }}
                placeholder="Search chips, ESP32, sensors, displays, modules..."
                className="w-full bg-transparent text-sm text-text-primary placeholder:text-text-secondary focus:outline-none border-none font-medium"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setDebouncedQuery('');
                    searchInputRef.current?.focus();
                  }}
                  className="p-1 text-text-secondary hover:text-text-primary bg-transparent border-none cursor-pointer transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Interactive Predictive Search Dropdown */}
            <AnimatePresence>
              {isSearchFocused && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setIsSearchFocused(false)}
                  />
                  <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 8 }}
                    transition={{ duration: 0.14 }}
                    className="absolute top-full left-0 right-0 mt-2 bg-panel rounded-2xl shadow-popup overflow-hidden z-50 border-none p-4 space-y-4 max-h-[70vh] overflow-y-auto no-scrollbar"
                  >
                    {!searchQuery.trim() ? (
                      <>
                        {recentSearches.length > 0 && (
                          <div>
                            <div className="flex items-center justify-between pb-2 border-b border-border-dim">
                              <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider flex items-center gap-1.5">
                                <Clock className="w-3.5 h-3.5 text-text-secondary" /> Recent Searches
                              </span>
                              {onClearRecentSearches && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onClearRecentSearches();
                                  }}
                                  className="text-[10px] font-semibold text-text-secondary hover:text-accent-rose border-none bg-transparent cursor-pointer transition-colors"
                                >
                                  Clear
                                </button>
                              )}
                            </div>
                            <div className="py-1">
                              {recentSearches.map((term, idx) => (
                                <div
                                  key={idx}
                                  onClick={() => handleExecuteSearch(term)}
                                  className="w-full px-3 py-2 text-xs font-medium text-text-secondary hover:bg-card hover:text-text-primary rounded-xl transition-all flex items-center justify-between group cursor-pointer"
                                >
                                  <span className="flex items-center gap-2.5 truncate">
                                    <Clock className="w-3.5 h-3.5 text-text-secondary shrink-0" />
                                    <span className="truncate">{term}</span>
                                  </span>
                                  {onRemoveRecentSearch && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onRemoveRecentSearch(term);
                                      }}
                                      className="p-1 text-text-secondary hover:text-accent-rose border-none bg-transparent cursor-pointer rounded transition-colors"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        <div>
                          <div className="pb-2 border-b border-border-dim">
                            <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider flex items-center gap-1.5">
                              <TrendingUp className="w-3.5 h-3.5 text-primary-bright" /> Popular Hardware
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-2 pt-2">
                            {POPULAR_SEARCHES.map((tag, idx) => (
                              <button
                                key={idx}
                                type="button"
                                onClick={() => handleExecuteSearch(tag)}
                                className="px-3.5 py-1.5 rounded-xl bg-card hover:bg-elevated-hover text-xs font-medium text-text-secondary hover:text-text-primary transition-all border-none cursor-pointer shadow-sm"
                              >
                                {tag}
                              </button>
                            ))}
                          </div>
                        </div>
                      </>
                    ) : (
                      <div>
                        <div className="flex items-center justify-between px-1 pb-2 border-b border-border-dim">
                          <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider flex items-center gap-2">
                            Live Matches
                            {isSuggestLoading && (
                              <span className="text-[10px] font-medium normal-case tracking-normal text-primary-bright">
                                Searching...
                              </span>
                            )}
                          </span>
                          <span className="text-[10px] text-text-secondary font-sans tabular-nums">
                            {shopifySuggestions.length} items
                          </span>
                        </div>

                        {shopifySuggestions.length > 0 ? (
                          <div className="py-1 space-y-1">
                            {shopifySuggestions.map((item) => (
                              <div
                                key={item.id}
                                onClick={() => {
                                  if (onAddRecentSearch) onAddRecentSearch(item.title.slice(0, 30));
                                  setIsSearchFocused(false);
                                  onSelectProduct(item);
                                }}
                                className="w-full text-left p-2 rounded-xl hover:bg-card transition-all flex items-center gap-3 group border-none bg-transparent cursor-pointer"
                              >
                                <img
                                  src={item.image}
                                  alt={item.title}
                                  className="w-10 h-10 object-contain rounded-lg bg-white p-1 shrink-0"
                                />
                                <div className="flex-1 min-w-0">
                                  <p className="text-xs font-semibold text-text-primary truncate">
                                    {item.title}
                                  </p>
                                  <div className="flex items-center gap-2 mt-0.5">
                                    <span className="text-xs font-bold text-primary-bright tabular-nums">
                                      {item.price}
                                    </span>
                                    <span
                                      className={`text-[10px] font-semibold ${
                                        item.inStock ? 'text-accent-emerald' : 'text-accent-rose'
                                      }`}
                                    >
                                      {item.inStock ? 'In Stock' : 'Out of Stock'}
                                    </span>
                                  </div>
                                </div>
                                <ChevronRight className="w-4 h-4 text-text-secondary shrink-0" />
                              </div>
                            ))}

                            <button
                              type="button"
                              onClick={() => handleExecuteSearch(searchQuery)}
                              className="w-full text-center py-2.5 mt-2 rounded-xl bg-card hover:bg-elevated-hover text-xs font-semibold text-primary-bright transition-all border-none cursor-pointer flex items-center justify-center gap-2"
                            >
                              <Search className="w-3.5 h-3.5" />
                              <span>Show all results for &ldquo;{searchQuery}&rdquo;</span>
                            </button>
                          </div>
                        ) : (
                          <div className="py-6 text-center space-y-2">
                            <p className="text-xs text-text-secondary">
                              No quick match for &ldquo;{searchQuery}&rdquo;
                            </p>
                            <button
                              type="button"
                              onClick={() => handleExecuteSearch(searchQuery)}
                              className="px-4 py-2 rounded-xl bg-card hover:bg-elevated-hover text-xs font-semibold text-primary-bright border-none cursor-pointer"
                            >
                              Search full catalog
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>

          {/* Cart Icon Shortcut */}
          {onOpenCart && (
            <button
              type="button"
              onClick={onOpenCart}
              className="relative p-2.5 rounded-xl bg-card hover:bg-elevated-hover text-text-secondary hover:text-text-primary transition-all border-none cursor-pointer shrink-0"
              title="Open Cart"
            >
              <ShoppingCart className="w-5 h-5" />
              {cartCount > 0 && (
                <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-primary text-on-primary text-[10px] font-black flex items-center justify-center shadow-md tabular-nums">
                  {cartCount}
                </span>
              )}
            </button>
          )}
        </div>
      </header>

      {/* ── 2. CLEAN RESULTS COUNT & FILTER / SORT SUB-BAR ── */}
      <div className="bg-panel border-b border-border-dim">
        <div className="w-full px-4 sm:px-6 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-semibold text-text-secondary tabular-nums">
              {isLoading ? (
                'Searching catalog...'
              ) : debouncedQuery ? (
                <>
                  <strong className="text-text-primary">{displayTotal.toLocaleString()}</strong> results for{' '}
                  <span className="text-text-primary">&ldquo;{debouncedQuery}&rdquo;</span>
                </>
              ) : (
                <>
                  <strong className="text-text-primary">{displayTotal.toLocaleString()}</strong> components in catalog
                </>
              )}
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setInStockOnly(!inStockOnly)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all border-none cursor-pointer shadow-sm ${
                inStockOnly
                  ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/30'
                  : 'bg-card text-text-secondary hover:text-text-primary'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${inStockOnly ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
              <span>In Stock</span>
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setIsFilterOpen(!isFilterOpen)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all border-none cursor-pointer shadow-sm ${
                  activeFiltersCount > 0
                    ? 'bg-primary text-on-primary'
                    : 'bg-card text-text-secondary hover:text-text-primary'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>
                  {sortBy !== 'relevance'
                    ? SHOPIFY_SORT_OPTIONS.find((s) => s.id === sortBy)?.label || 'Sorted'
                    : 'Sort & Filter'}
                </span>
                {activeFiltersCount > 0 && (
                  <span className="w-4 h-4 rounded-full bg-white text-black text-[10px] font-black flex items-center justify-center">
                    {activeFiltersCount}
                  </span>
                )}
                <ChevronDown className="w-3 h-3 opacity-80" />
              </button>

              <AnimatePresence>
                {isFilterOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-40"
                      onClick={() => setIsFilterOpen(false)}
                    />
                    <motion.div
                      initial={{ opacity: 0, y: 6, scale: 0.95 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: 6, scale: 0.95 }}
                      className="absolute right-0 mt-2 w-64 bg-card rounded-2xl shadow-popup p-4 z-50 border-none space-y-4"
                    >
                      <div>
                        <span className="text-[10px] font-bold text-text-secondary uppercase tracking-wider block mb-2">
                          Sort By
                        </span>
                        <div className="space-y-1">
                          {SHOPIFY_SORT_OPTIONS.map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => {
                                setSortBy(opt.id);
                                setIsFilterOpen(false);
                              }}
                              className={`w-full text-left px-3 py-1.5 rounded-xl text-xs font-medium flex items-center justify-between transition-all border-none cursor-pointer ${
                                sortBy === opt.id
                                  ? 'bg-primary text-on-primary font-bold'
                                  : 'bg-transparent text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                              }`}
                            >
                              <span>{opt.label}</span>
                              {sortBy === opt.id && <Check className="w-3.5 h-3.5" />}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="pt-2 border-t border-border-dim">
                        <span className="text-[10px] font-bold text-text-secondary uppercase tracking-wider block mb-2">
                          Price Range
                        </span>
                        <div className="grid grid-cols-2 gap-1.5">
                          {PRICE_RANGE_OPTIONS.map((rng) => (
                            <button
                              key={rng.id}
                              type="button"
                              onClick={() => {
                                setPriceRange(rng.id);
                                setIsFilterOpen(false);
                              }}
                              className={`px-2.5 py-1.5 rounded-xl text-[11px] font-semibold text-center transition-all border-none cursor-pointer ${
                                priceRange === rng.id
                                  ? 'bg-primary text-on-primary font-bold'
                                  : 'bg-panel text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                              }`}
                            >
                              {rng.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {activeFiltersCount > 0 && (
                        <div className="pt-2 border-t border-border-dim">
                          <button
                            type="button"
                            onClick={() => {
                              resetAllFilters();
                              setIsFilterOpen(false);
                            }}
                            className="w-full py-1.5 rounded-xl text-xs text-accent-rose font-bold flex items-center justify-center gap-1.5 bg-rose-500/10 hover:bg-rose-500/20 border-none cursor-pointer transition-colors"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Reset Filters</span>
                          </button>
                        </div>
                      )}
                    </motion.div>
                  </>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>
      </div>

      {/* ── 3. AUTO-SIZING PRODUCT GRID WITH SEAMLESS INFINITE SCROLL ── */}
      <main className="w-full px-4 sm:px-6 lg:px-8 py-6 flex-1">
        {isLoading && processedProducts.length === 0 ? (
          <div
            className="grid gap-3.5 sm:gap-4"
            style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))' }}
          >
            {Array.from({ length: 12 }).map((_, idx) => (
              <SearchCardSkeleton key={idx} />
            ))}
          </div>
        ) : processedProducts.length === 0 ? (
          <div className="h-96 flex flex-col items-center justify-center text-center space-y-4 max-w-md mx-auto">
            <div className="w-16 h-16 rounded-3xl bg-card flex items-center justify-center text-text-secondary shadow-md">
              <Package className="w-8 h-8" />
            </div>
            <div>
              <h3 className="text-base font-bold text-text-primary">No components found</h3>
              <p className="text-xs text-text-secondary mt-1">
                Try searching with a broader keyword like &ldquo;ESP32&rdquo;, &ldquo;Sensor&rdquo;, or &ldquo;OLED&rdquo;, or reset your filters.
              </p>
            </div>
            {activeFiltersCount > 0 && (
              <button
                type="button"
                onClick={resetAllFilters}
                className="px-4 py-2 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-bold border-none cursor-pointer transition-colors"
              >
                Reset Filters
              </button>
            )}
          </div>
        ) : (
          <div>
            <div
              className="grid gap-3.5 sm:gap-4"
              style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))' }}
            >
              {processedProducts.map((p) => (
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

              {isLoadingMore &&
                Array.from({ length: 4 }).map((_, idx) => (
                  <SearchCardSkeleton key={`search-more-${idx}`} />
                ))}
            </div>

            {/* Invisible IntersectionObserver sentinel (1000px lookahead) */}
            {hasMore && <div ref={sentinelRef} className="h-8 w-full" aria-hidden="true" />}
          </div>
        )}
      </main>
    </div>
  );
};
