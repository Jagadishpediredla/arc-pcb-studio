import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  searchQuartzCatalog,
  NormalizedProduct,
  createArcControllerProduct,
  fetchShopifySuggestions,
  resolveArcCategory,
} from '../../../services/ecommerce';

const SHELF_TTL_MS = 30 * 60 * 1000;

interface CachedShelfEnvelope {
  ts: number;
  items: NormalizedProduct[];
}

function getCachedShelf(key: string): NormalizedProduct[] {
  try {
    const raw = sessionStorage.getItem(key) || localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.items)) {
      return parsed.items;
    }
    return [];
  } catch {
    return [];
  }
}

function isShelfCacheFresh(key: string): boolean {
  try {
    const raw = sessionStorage.getItem(key) || localStorage.getItem(key);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as CachedShelfEnvelope;
    return Boolean(parsed && typeof parsed.ts === 'number' && Date.now() - parsed.ts < SHELF_TTL_MS);
  } catch {
    return false;
  }
}

function setCachedShelf(key: string, items: NormalizedProduct[]): void {
  try {
    const serialized = JSON.stringify({ ts: Date.now(), items });
    sessionStorage.setItem(key, serialized);
    localStorage.setItem(key, serialized);
  } catch {}
}

/**
 * Unified single-source shelf loader via Boost catalog engine (SWR cached, exact stock & pricing).
 */
async function loadShelfFast(
  categoryHandle: string,
  limit: number = 12
): Promise<NormalizedProduct[]> {
  const cat = resolveArcCategory(categoryHandle);
  const res = await searchQuartzCatalog({
    query: cat.collectionId ? '' : cat.query,
    collectionId: cat.collectionId,
    limit,
  });
  return res.products || [];
}

export function useStorefrontCatalog() {
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState('all');
  const [sortBy, setSortBy] = useState('relevance');
  const [inStockOnly, setInStockOnly] = useState(false);
  const [products, setProducts] = useState<NormalizedProduct[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isCatalogLoading, setIsCatalogLoading] = useState(() => {
    return getCachedShelf('arc_shelf_devboards_v4').length === 0;
  });
  const [isSortOpen, setIsSortOpen] = useState(false);
  const [isSearchFocused, setIsSearchFocused] = useState(false);

  const productCacheRef = useRef<Map<string, NormalizedProduct>>(new Map());
  const cacheProduct = useCallback((p: NormalizedProduct) => {
    if (!p) return;
    if (p.id) productCacheRef.current.set(p.id.toLowerCase(), p);
    if (p.handle) productCacheRef.current.set(p.handle.toLowerCase(), p);
  }, []);

  const [recentSearches, setRecentSearches] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('arc_web_recent_searches');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [shelfArcCustom, setShelfArcCustom] = useState<NormalizedProduct[]>(() =>
    getCachedShelf('arc_shelf_custom_v4')
  );
  const [shelfDevBoards, setShelfDevBoards] = useState<NormalizedProduct[]>(() =>
    getCachedShelf('arc_shelf_devboards_v4')
  );
  const [shelfSensors, setShelfSensors] = useState<NormalizedProduct[]>(() =>
    getCachedShelf('arc_shelf_sensors_v4')
  );
  const [shelfDisplays, setShelfDisplays] = useState<NormalizedProduct[]>(() =>
    getCachedShelf('arc_shelf_displays_v4')
  );
  const [shelfRobotics, setShelfRobotics] = useState<NormalizedProduct[]>(() =>
    getCachedShelf('arc_shelf_robotics_v4')
  );
  const [shelfWireless, setShelfWireless] = useState<NormalizedProduct[]>(() =>
    getCachedShelf('arc_shelf_wireless_v4')
  );

  // Parallel 130ms Shopify CDN shelf hydration with SWR refresh
  useEffect(() => {
    let cancelled = false;

    // Cached shelves provide 0ms initial UI paint only; always revalidate live stock & price from Boost catalog on mount.
    if (isShelfCacheFresh('arc_shelf_devboards_v4') && isShelfCacheFresh('arc_shelf_sensors_v4')) {
      setIsCatalogLoading(false);
    }

    const pCustom = searchQuartzCatalog({ query: 'esp32', limit: 12 })
      .then((r) => r.products || [])
      .catch(() => [] as NormalizedProduct[]);
    const pDev = loadShelfFast('development-boards', 12).catch(() => [] as NormalizedProduct[]);
    const pSens = loadShelfFast('sensors', 12).catch(() => [] as NormalizedProduct[]);
    const pDisp = loadShelfFast('displays', 12).catch(() => [] as NormalizedProduct[]);
    const pRob = loadShelfFast('robotics', 12).catch(() => [] as NormalizedProduct[]);
    const pWire = loadShelfFast('wireless-iot', 12).catch(() => [] as NormalizedProduct[]);

    Promise.allSettled([pCustom, pDev, pSens, pDisp, pRob, pWire]).then(
      ([customRes, devRes, sensRes, dispRes, robRes, wireRes]) => {
        if (cancelled) return;

        if (customRes.status === 'fulfilled' && customRes.value.length > 0) {
          const arcController = createArcControllerProduct();
          const others = customRes.value.filter(
            (p) => p.id !== arcController.id && p.variantId !== arcController.variantId
          );
          const combined = [arcController, ...others];
          setShelfArcCustom(combined);
          setCachedShelf('arc_shelf_custom_v4', combined);
        }
        if (devRes.status === 'fulfilled' && devRes.value.length > 0) {
          setShelfDevBoards(devRes.value);
          setCachedShelf('arc_shelf_devboards_v4', devRes.value);
        }
        if (sensRes.status === 'fulfilled' && sensRes.value.length > 0) {
          setShelfSensors(sensRes.value);
          setCachedShelf('arc_shelf_sensors_v4', sensRes.value);
        }
        if (dispRes.status === 'fulfilled' && dispRes.value.length > 0) {
          setShelfDisplays(dispRes.value);
          setCachedShelf('arc_shelf_displays_v4', dispRes.value);
        }
        if (robRes.status === 'fulfilled' && robRes.value.length > 0) {
          setShelfRobotics(robRes.value);
          setCachedShelf('arc_shelf_robotics_v4', robRes.value);
        }
        if (wireRes.status === 'fulfilled' && wireRes.value.length > 0) {
          setShelfWireless(wireRes.value);
          setCachedShelf('arc_shelf_wireless_v4', wireRes.value);
        }
        setIsCatalogLoading(false);
      }
    );

    // Warm general product pool via unified Boost catalog engine
    searchQuartzCatalog({ limit: 36, sort: 'best-selling' })
      .then((res) => {
        const items = res.products || [];
        if (!cancelled && items.length > 0) {
          setProducts((prev) => (prev.length === 0 ? items : prev));
        }
      })
      .catch(() => {});

    // Gentle idle prefetch of top Boost categories so first click into a category feels instant
    const idleTimer = setTimeout(() => {
      if (cancelled) return;
      const devCat = resolveArcCategory('development-boards');
      const sensCat = resolveArcCategory('sensors');
      searchQuartzCatalog({ collectionId: devCat.collectionId, page: 1, limit: 48 }).catch(() => {});
      searchQuartzCatalog({ collectionId: sensCat.collectionId, page: 1, limit: 48 }).catch(() => {});
    }, 1500);

    return () => {
      cancelled = true;
      clearTimeout(idleTimer);
    };
  }, []);

  const addRecentSearch = (term: string) => {
    const clean = term.trim();
    if (!clean) return;
    setRecentSearches((prev) => {
      const filtered = prev.filter((t) => t.toLowerCase() !== clean.toLowerCase());
      const updated = [clean, ...filtered].slice(0, 8);
      try {
        localStorage.setItem('arc_web_recent_searches', JSON.stringify(updated));
      } catch {}
      return updated;
    });
  };

  const removeRecentSearch = (term: string) => {
    setRecentSearches((prev) => {
      const updated = prev.filter((t) => t !== term);
      try {
        localStorage.setItem('arc_web_recent_searches', JSON.stringify(updated));
      } catch {}
      return updated;
    });
  };

  const clearRecentSearches = () => {
    setRecentSearches([]);
    try {
      localStorage.removeItem('arc_web_recent_searches');
    } catch {}
  };

  // Predictive search suggestions (lightweight Boost Suggest endpoint)
  const [suggestedProducts, setSuggestedProducts] = useState<NormalizedProduct[]>([]);
  const [isSuggestLoading, setIsSuggestLoading] = useState(false);

  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setSuggestedProducts([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setIsSuggestLoading(true);
      try {
        const results = await fetchShopifySuggestions(q, 6);
        if (!cancelled) setSuggestedProducts(results);
      } catch {
        if (!cancelled) setSuggestedProducts([]);
      } finally {
        if (!cancelled) setIsSuggestLoading(false);
      }
    }, 140);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery]);

  const matchingComponents = useMemo(() => {
    if (suggestedProducts.length > 0) return suggestedProducts;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return products
      .filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          p.handle.toLowerCase().includes(q) ||
          (p.sku && p.sku.toLowerCase().includes(q))
      )
      .slice(0, 6);
  }, [searchQuery, suggestedProducts, products]);

  // Only execute heavy Boost query when an explicit non-Home inline category is selected
  const fetchProducts = useCallback(async (categoryId: string, sortKey: string) => {
    if (!categoryId || categoryId === 'all') return;
    setIsLoading(true);
    try {
      const matchedCat = resolveArcCategory(categoryId);
      const collectionId = matchedCat.collectionId;
      const finalQuery = collectionId ? '' : matchedCat.query || categoryId.replace(/-/g, ' ');

      const response = await searchQuartzCatalog({
        query: finalQuery,
        collectionId,
        sort: sortKey,
        inStockOnly: false,
        limit: 48,
      });

      if (categoryId === 'arc-products' || categoryId === 'arc_products') {
        const arcController = createArcControllerProduct();
        const others = response.products.filter(
          (p) => p.id !== arcController.id && p.variantId !== arcController.variantId
        );
        setProducts([arcController, ...others]);
      } else {
        setProducts(response.products);
      }
    } catch (error) {
      console.error('Catalog query error:', error);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!activeCategory || activeCategory === 'all') return;
    const timer = setTimeout(() => {
      fetchProducts(activeCategory, sortBy);
    }, 200);
    return () => clearTimeout(timer);
  }, [activeCategory, sortBy, fetchProducts]);

  const arcControllerProduct = useMemo(() => {
    const espBase = products.find(
      (p) =>
        p.id === '8535891607786' ||
        p.variantId === '45080070455530' ||
        p.handle === 'esp32-30-pin-development-board-with-wi-fi-and-bluetooth'
    );
    return createArcControllerProduct(espBase);
  }, [products]);

  const processedProducts = useMemo(() => {
    let list = [...products];
    if (inStockOnly) list = list.filter((p) => p.inStock);

    if (sortBy === 'price-asc') list.sort((a, b) => a.numericPrice - b.numericPrice);
    else if (sortBy === 'price-desc') list.sort((a, b) => b.numericPrice - a.numericPrice);
    else if (sortBy === 'title-asc') list.sort((a, b) => a.title.localeCompare(b.title));
    else if (sortBy === 'title-desc') list.sort((a, b) => b.title.localeCompare(a.title));
    else if (sortBy === 'created-desc') list.sort((a, b) => b.id.localeCompare(a.id));
    else if (sortBy === 'best-selling') list.sort((a, b) => (b.inStock ? 1 : 0) - (a.inStock ? 1 : 0));
    return list;
  }, [products, inStockOnly, sortBy]);

  const isHomeView = activeCategory === 'all' || activeCategory === '';
  const activeCategoryItem = useMemo(() => {
    if (!activeCategory || activeCategory === 'all') return undefined;
    return resolveArcCategory(activeCategory);
  }, [activeCategory]);

  return {
    searchQuery,
    setSearchQuery,
    activeCategory,
    setActiveCategory,
    sortBy,
    setSortBy,
    inStockOnly,
    setInStockOnly,
    products,
    setProducts,
    isLoading,
    isCatalogLoading,
    isSortOpen,
    setIsSortOpen,
    isSearchFocused,
    setIsSearchFocused,
    productCacheRef,
    cacheProduct,
    recentSearches,
    addRecentSearch,
    removeRecentSearch,
    clearRecentSearches,
    shelfArcCustom,
    shelfDevBoards,
    shelfSensors,
    shelfDisplays,
    shelfRobotics,
    shelfWireless,
    suggestedProducts,
    isSuggestLoading,
    matchingComponents,
    arcControllerProduct,
    processedProducts,
    isHomeView,
    activeCategoryItem,
  };
}
