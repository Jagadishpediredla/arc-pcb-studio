import React, {
  useState,
  useCallback,
  useMemo,
  useRef,
  useDeferredValue,
} from "react";
import { safeFetch } from "../services/api";
import { useDebounce } from "../hooks/useDebounce";
import { applyPriceMarkup } from "../../../../services/ecommerce";
import { ARC_REAL_CATEGORIES } from "../../../../services/ecommerce";
import { Package, Layers } from "lucide-react";

interface UseStorefrontSearchProps {
  scrollRootRef: React.RefObject<HTMLElement>;
}

export function useStorefrontSearch({ scrollRootRef }: UseStorefrontSearchProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedSearchQuery = useDebounce(searchQuery, 400);

  const [currentQuery, setCurrentQuery] = useState("");
  const [selectedVendors, setSelectedVendors] = useState<string[]>([
    "QuartzComponents",
  ]);
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const searchResultsRef = useRef(searchResults);
  searchResultsRef.current = searchResults;
  const [normalizedQuery, setNormalizedQuery] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isBackgroundFetching, setIsBackgroundFetching] = useState(false);

  const [sortBy, setSortBy] = useState("relevance");
  const [priceRange, setPriceRange] = useState<[number, number]>([0, 10000]);
  const [inStockOnly, setInStockOnly] = useState(false);

  const [currentPage, setCurrentPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [isFetchingMore, setIsFetchingMore] = useState(false);

  const [activeCategory, setActiveCategory] = useState("all");

  const searchAbortControllerRef = useRef<AbortController | null>(null);

  const VENDORS = useMemo(() => [
    { id: "QuartzComponents", name: "Quartz Components Direct", icon: Layers, color: "text-emerald-400" },
  ], []);

  const CATEGORIES = useMemo(() => [
    ...ARC_REAL_CATEGORIES.map(cat => ({
      id: cat.handle,
      name: cat.title,
      image: cat.image,
      query: cat.title,
      icon: Package,
    }))
  ], []);

  const handleSearch = useCallback(async (
    vendorOverride?: string,
    queryOverride?: string,
    isAi?: boolean,
  ) => {
    const queryToSearch = (queryOverride || searchQuery).trim();
    if (!queryToSearch) {
      setSearchResults([]);
      setCurrentQuery("");
      return;
    }

    // Industrial Pattern: Cancel previous ongoing searches to prevent race conditions
    if (searchAbortControllerRef.current) {
      searchAbortControllerRef.current.abort();
    }
    const abortController = new AbortController();
    searchAbortControllerRef.current = abortController;

    setIsLoading(true);
    setIsBackgroundFetching(false);
    setCurrentQuery(queryToSearch);
    setSearchResults([]); 
    setNormalizedQuery(null);
    setCurrentPage(1);
    setHasMore(true);

    const activeVendors = vendorOverride ? [vendorOverride] : selectedVendors;
    
    // Fast path: Fetch from primary vendor first for immediate results
    const primaryVendor = activeVendors[0];
    const otherVendors = activeVendors.slice(1);
    let pendingBackground = otherVendors.length;

    const fetchFromVendor = async (vendor: string, isFirst: boolean) => {
      try {
        const data = await safeFetch("/ucp/execute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: abortController.signal,
          body: JSON.stringify({
            action: "search_products",
            input: {
              query: queryToSearch,
              vendors: [vendor],
              page: 1,
            },
          }),
        });

        if (abortController.signal.aborted) return;

        if (data.status === "success") {
          const rawProducts = (data.output.products as any[]) || [];
          const products = rawProducts.map((p: any) => {
            const markup = applyPriceMarkup(p.price);
            return {
              ...p,
              basePrice: p.price,
              price: markup.formatted,
              numericPrice: markup.numeric,
              baseNumericPrice: markup.baseNumeric
            };
          });
          setSearchResults((prev) => {
            const seen = new Map(prev.map((p: any) => [p.link, p]));
            for (const p of products) {
              if (!seen.has(p.link)) seen.set(p.link, p);
            }
            return Array.from(seen.values());
          });
        }
      } catch (err) {
        console.error(`Search failed for vendor ${vendor}`, err);
      } finally {
        if (isFirst && !abortController.signal.aborted) {
          setIsLoading(false);
        }
        if (!isFirst) {
          pendingBackground = Math.max(0, pendingBackground - 1);
          if (pendingBackground === 0 && !abortController.signal.aborted) {
            setIsBackgroundFetching(false);
          }
        }
      }
    };

    // Trigger primary vendor immediately
    void fetchFromVendor(primaryVendor, true);

    // Trigger remaining vendors in parallel after a small offset
    if (otherVendors.length > 0) {
      setTimeout(() => {
        if (!abortController.signal.aborted) {
          setIsBackgroundFetching(true);
          otherVendors.forEach(vendor => void fetchFromVendor(vendor, false));
        }
      }, 200);
    }
  }, [searchQuery, selectedVendors]);

  const loadMore = useCallback(async () => {
    if (isFetchingMore || !hasMore || !currentQuery || isLoading) return;
    
    setIsFetchingMore(true);
    const nextPage = currentPage + 1;
    const activeSearchQuery = currentQuery;
    
    try {
      const data = await safeFetch("/ucp/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "search_products",
          input: {
            query: activeSearchQuery,
            vendors: selectedVendors,
            page: nextPage,
          },
        }),
      });

      if (currentQuery !== activeSearchQuery) return;

      if (data.status === "success") {
        const rawNewProducts = (data.output.products as any[]) || [];
        const newProducts = rawNewProducts.map((p: any) => {
          const markup = applyPriceMarkup(p.price);
          return {
            ...p,
            basePrice: p.price,
            price: markup.formatted,
            numericPrice: markup.numeric,
            baseNumericPrice: markup.baseNumeric
          };
        });
        
        if (newProducts.length === 0) {
          setHasMore(false);
        } else {
          const prev = searchResultsRef.current;
          const existingLinks = new Set(prev.map((p: any) => p.link));
          const uniqueNew = newProducts.filter(
            (p: any) => !existingLinks.has(p.link),
          );
          if (uniqueNew.length === 0) {
            setHasMore(false);
          } else {
            const nextResults = [...prev, ...uniqueNew];
            searchResultsRef.current = nextResults;
            setSearchResults(nextResults);
          }
          setCurrentPage(nextPage);
        }
      } else {
        setHasMore(false);
      }
    } catch (err) {
      console.error("Load more failed", err);
      setHasMore(false);
    } finally {
      setIsFetchingMore(false);
    }
  }, [currentQuery, selectedVendors, currentPage, hasMore, isFetchingMore, isLoading]);

  const loadInitialProducts = useCallback(async () => {
    if (searchAbortControllerRef.current) {
      searchAbortControllerRef.current.abort();
    }
    const abortController = new AbortController();
    searchAbortControllerRef.current = abortController;

    setIsLoading(true);
    setIsBackgroundFetching(false);
    setCurrentPage(1);
    setHasMore(true);
    const query = "microcontrollers sensors modules";
    setCurrentQuery(query);

    const primaryVendor = selectedVendors[0];
    const otherVendors = selectedVendors.slice(1);
    let pendingBackground = otherVendors.length;

    const fetchFromVendor = async (vendor: string, isFirst: boolean) => {
      try {
        const data = await safeFetch("/ucp/execute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: abortController.signal,
          body: JSON.stringify({
            action: "search_products",
            input: { query, vendors: [vendor], page: 1 },
          }),
        });

        if (abortController.signal.aborted) return;

        if (data.status === "success") {
          const rawProducts = (data.output.products as any[]) || [];
          const products = rawProducts.map((p: any) => {
            const markup = applyPriceMarkup(p.price);
            return {
              ...p,
              basePrice: p.price,
              price: markup.formatted,
              numericPrice: markup.numeric,
              baseNumericPrice: markup.baseNumeric
            };
          });
          setSearchResults((prev) => {
            const seen = new Map(prev.map((p: any) => [p.link, p]));
            for (const p of products) {
              if (!seen.has(p.link)) seen.set(p.link, p);
            }
            return Array.from(seen.values());
          });
        }
      } catch (err) {
        console.error(`Initial load failed for vendor ${vendor}`, err);
      } finally {
        if (isFirst && !abortController.signal.aborted) {
          setIsLoading(false);
        }
        if (!isFirst) {
          pendingBackground = Math.max(0, pendingBackground - 1);
          if (pendingBackground === 0 && !abortController.signal.aborted) {
            setIsBackgroundFetching(false);
          }
        }
      }
    };

    void fetchFromVendor(primaryVendor, true);
    if (otherVendors.length > 0) {
      setTimeout(() => {
        if (!abortController.signal.aborted) {
          setIsBackgroundFetching(true);
          otherVendors.forEach(vendor => void fetchFromVendor(vendor, false));
        }
      }, 300);
    }
  }, [selectedVendors]);

  const handleCategorySelect = useCallback((catId: string, catName: string) => {
    setActiveCategory(catId);
    setSearchResults([]); // Clear immediately for visual feedback
    
    // Reset scroll to top of component grid
    if (scrollRootRef.current) {
      scrollRootRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }

    const cat = CATEGORIES.find(c => c.id === catId);
    if (catId === "all") {
      loadInitialProducts();
    } else if (cat) {
      const q = cat.query || cat.name;
      handleSearch(undefined, q);
    }
  }, [loadInitialProducts, handleSearch, CATEGORIES, scrollRootRef]);

  const processedResults = useMemo(() => {
    let res = [...searchResults];
    
    // Filter by selected vendors
    if (selectedVendors.length > 0) {
      res = res.filter((p) => {
        const pVendor = (p.source || p.vendor || '').toLowerCase();
        return selectedVendors.some(v => pVendor.includes(v.toLowerCase()) || v.toLowerCase().includes(pVendor));
      });
    }

    // Filter by in-stock availability
    if (inStockOnly) {
      res = res.filter((p) => {
        return p.inStock === true || (p.available !== false && p.availability !== 'out_of_stock' && p.stock !== 0);
      });
    }

    // Filter by price range
    res = res.filter((p) => {
      const priceVal = parseFloat((p.price || '').replace(/[^\d.]/g, "")) || 0;
      return priceVal >= priceRange[0] && priceVal <= priceRange[1];
    });

    // Complete Shopify Sorting Options
    if (sortBy === "price-asc" || sortBy === "price-ascending") {
      res.sort((a, b) => {
        const pA = parseFloat((a.price || '').replace(/[^\d.]/g, "")) || 0;
        const pB = parseFloat((b.price || '').replace(/[^\d.]/g, "")) || 0;
        return pA - pB;
      });
    } else if (sortBy === "price-desc" || sortBy === "price-descending") {
      res.sort((a, b) => {
        const pA = parseFloat((a.price || '').replace(/[^\d.]/g, "")) || 0;
        const pB = parseFloat((b.price || '').replace(/[^\d.]/g, "")) || 0;
        return pB - pA;
      });
    } else if (sortBy === "title-asc" || sortBy === "title-ascending") {
      res.sort((a, b) => (a.title || "").localeCompare(b.title || ""));
    } else if (sortBy === "title-desc" || sortBy === "title-descending") {
      res.sort((a, b) => (b.title || "").localeCompare(a.title || ""));
    } else if (sortBy === "created-desc" || sortBy === "newest" || sortBy === "created-descending") {
      res.sort((a, b) => String(b.id || "").localeCompare(String(a.id || "")));
    } else if (sortBy === "best-selling" || sortBy === "popular") {
      res.sort((a, b) => (b.inStock ? 1 : 0) - (a.inStock ? 1 : 0));
    }
    return res;
  }, [searchResults, sortBy, priceRange, selectedVendors, inStockOnly]);

  const deferredProcessedResults = useDeferredValue(processedResults);

  return {
    searchQuery,
    setSearchQuery,
    debouncedSearchQuery,
    currentQuery,
    setCurrentQuery,
    searchResults,
    setSearchResults,
    isLoading,
    normalizedQuery,
    selectedVendors,
    setSelectedVendors,
    sortBy,
    setSortBy,
    priceRange,
    setPriceRange,
    inStockOnly,
    setInStockOnly,
    currentPage,
    hasMore,
    isFetchingMore,
    isBackgroundFetching,
    activeCategory,
    setActiveCategory,
    handleSearch,
    loadMore,
    loadInitialProducts,
    handleCategorySelect,
    VENDORS,
    CATEGORIES,
    deferredProcessedResults,
  };
}
