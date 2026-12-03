import { useState, useMemo, useEffect, useCallback } from 'react';
import { useNavigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { NormalizedProduct, fetchProductByHandle, fetchProductsBatch } from '../../../services/ecommerce';
import { ArcMobileNavTab } from '../FloatingArcMobileBottomBar';
import { arcCloudSync } from '../../../services/ecommerce/arcCloudSync';

interface UseStorefrontNavigationProps {
  onBackToHome?: () => void;
  products: NormalizedProduct[];
  cacheProduct: (p: NormalizedProduct) => void;
  productCacheRef: React.MutableRefObject<Map<string, NormalizedProduct>>;
  shelfArcCustom: NormalizedProduct[];
  shelfDevBoards: NormalizedProduct[];
  shelfSensors: NormalizedProduct[];
  shelfDisplays: NormalizedProduct[];
  shelfRobotics: NormalizedProduct[];
  shelfWireless: NormalizedProduct[];
  searchQuery: string;
  setSearchQuery: (val: string) => void;
  setActiveCategory: (cat: string) => void;
  setIsCartOpen: (val: boolean) => void;
}

export function useStorefrontNavigation({
  onBackToHome,
  products,
  cacheProduct,
  productCacheRef,
  shelfArcCustom,
  shelfDevBoards,
  shelfSensors,
  shelfDisplays,
  shelfRobotics,
  shelfWireless,
  searchQuery,
  setSearchQuery,
  setActiveCategory,
  setIsCartOpen,
}: UseStorefrontNavigationProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { handle: routeHandle, categoryHandle: routeCategoryHandle } = useParams<{ handle?: string; categoryHandle?: string }>();
  const [searchParams] = useSearchParams();

  const [recentlyViewedProducts, setRecentlyViewedProducts] = useState<NormalizedProduct[]>(() => {
    try {
      const saved = localStorage.getItem('arc_recent_viewed_products') || localStorage.getItem('arc_web_recently_viewed') || localStorage.getItem('ucp_recently_viewed');
      return saved ? JSON.parse(saved) : [];
    } catch { return []; }
  });

  // Listen for cloud synced recently viewed products across Web, IDE, and Mobile
  useEffect(() => {
    const handleRecentsSync = (e: any) => {
      const rawList = e.detail;
      if (Array.isArray(rawList) && rawList.length > 0) {
        if (typeof rawList[0] === 'string') {
          const hydrated = rawList
            .map((id: string) => products.find(p => p.id === id || p.handle === id) || productCacheRef.current[id])
            .filter(Boolean);
          if (hydrated.length > 0) setRecentlyViewedProducts(hydrated);
        } else {
          setRecentlyViewedProducts(rawList);
        }
      }
    };
    window.addEventListener('arc-recent-viewed-synced', handleRecentsSync);
    return () => window.removeEventListener('arc-recent-viewed-synced', handleRecentsSync);
  }, [products, productCacheRef]);

  const [selectedProduct, setSelectedProduct] = useState<NormalizedProduct | null>(null);
  const [selectedCategoryScreen, setSelectedCategoryScreen] = useState<string | null>(null);
  const [isSearchPageView, setIsSearchPageView] = useState(false);
  const [mobileNavTab, setMobileNavTab] = useState<ArcMobileNavTab>('home');

  const isProductRoute = Boolean(
    routeHandle || 
    location.pathname.startsWith('/electronics/p/') || 
    location.pathname.startsWith('/electronics/product/') || 
    location.pathname.startsWith('/product/')
  );
  const rawProductSegment = (
    routeHandle ||
    (location.pathname.startsWith('/electronics/p/') ? location.pathname.slice('/electronics/p/'.length) :
     location.pathname.startsWith('/electronics/product/') ? location.pathname.slice('/electronics/product/'.length) :
     location.pathname.startsWith('/product/') ? location.pathname.slice('/product/'.length) : null)
  );
  const currentProductHandle = rawProductSegment
    ? (() => {
        try { return decodeURIComponent(rawProductSegment).replace(/\/+$/, ''); }
        catch { return rawProductSegment.replace(/\/+$/, ''); }
      })()
    : null;

  const isCategoryRoute = Boolean(
    routeCategoryHandle || 
    location.pathname.startsWith('/electronics/category/') || 
    location.pathname.startsWith('/electronics/c/')
  );
  const currentCategoryHandle = (
    routeCategoryHandle || 
    (location.pathname.startsWith('/electronics/category/') ? location.pathname.replace('/electronics/category/', '').split('/')[0] : 
     location.pathname.startsWith('/electronics/c/') ? location.pathname.replace('/electronics/c/', '').split('/')[0] : null)
  );

  const isSearchRoute = location.pathname === '/electronics/search';
  const urlSearchQuery = searchParams.get('q') || searchParams.get('query') || '';
  const isPcbServicesRoute =
    location.pathname === '/electronics/pcb-services' ||
    selectedCategoryScreen === 'pcb-services' ||
    currentCategoryHandle === 'pcb-services';
  const isCartRoute = location.pathname === '/electronics/cart';
  const isProfileRoute = location.pathname === '/electronics/profile' || location.pathname === '/profile';

  const activeViewMode: 'product' | 'category' | 'search' | 'profile' | 'pcb-services' | 'home' = useMemo(() => {
    if (isProfileRoute || mobileNavTab === 'profile') return 'profile';
    if (isPcbServicesRoute && !selectedProduct && !isProductRoute) return 'pcb-services';
    if (selectedProduct) return 'product';
    if (isProductRoute && currentProductHandle) return 'product';
    if (isCategoryRoute && currentCategoryHandle) return 'category';
    if (isSearchRoute || isSearchPageView) return 'search';
    return 'home';
  }, [isProfileRoute, mobileNavTab, isPcbServicesRoute, selectedProduct, isProductRoute, currentProductHandle, isCategoryRoute, currentCategoryHandle, isSearchRoute, isSearchPageView]);

  const handleAppBack = useCallback(() => {
    // 1. If currently viewing a product: ALWAYS exit product view immediately
    if (selectedProduct || isProductRoute || activeViewMode === 'product') {
      setSelectedProduct(null);
      if (isSearchPageView || isSearchRoute) {
        setIsSearchPageView(true);
        const searchPath = searchQuery.trim()
          ? `/electronics/search?q=${encodeURIComponent(searchQuery.trim())}`
          : '/electronics/search';
        navigate(searchPath);
      } else if (selectedCategoryScreen || isCategoryRoute) {
        const cat = selectedCategoryScreen || currentCategoryHandle || 'all';
        navigate(`/electronics/category/${encodeURIComponent(cat)}`);
      } else {
        setActiveCategory('all');
        navigate('/electronics');
      }
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }

    // 2. If currently in search view: exit search cleanly back to store home
    if (isSearchPageView || isSearchRoute || activeViewMode === 'search') {
      setIsSearchPageView(false);
      setSelectedCategoryScreen(null);
      setSearchQuery('');
      setActiveCategory('all');
      setMobileNavTab('home');
      navigate('/electronics');
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }

    // 3. If currently in PCB services or category view: exit cleanly back to store home
    if (selectedCategoryScreen || isCategoryRoute || activeViewMode === 'category' || activeViewMode === 'pcb-services') {
      setSelectedCategoryScreen(null);
      setActiveCategory('all');
      setSearchQuery('');
      setMobileNavTab('home');
      navigate('/electronics');
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }

    // 4. If in profile view: return to home
    if (isProfileRoute || mobileNavTab === 'profile' || activeViewMode === 'profile') {
      setMobileNavTab('home');
      setSelectedCategoryScreen(null);
      setActiveCategory('all');
      navigate('/electronics');
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }

    // 5. Already on store home: delegate to parent onBackToHome if provided
    setSelectedCategoryScreen(null);
    setActiveCategory('all');
    navigate('/electronics');
    if (onBackToHome) onBackToHome();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [
    selectedProduct,
    isProductRoute,
    activeViewMode,
    isSearchPageView,
    searchQuery,
    isSearchRoute,
    selectedCategoryScreen,
    isCategoryRoute,
    currentCategoryHandle,
    isProfileRoute,
    mobileNavTab,
    navigate,
    onBackToHome,
    setActiveCategory,
    setSearchQuery,
    setSelectedProduct,
    setIsSearchPageView,
    setSelectedCategoryScreen,
    setMobileNavTab
  ]);

  const activeProduct = useMemo(() => {
    if (selectedProduct) return selectedProduct;
    if (!currentProductHandle) return null;
    const clean = String(currentProductHandle).trim().toLowerCase();
    const matchesProduct = (p: any): boolean => {
      if (!p) return false;
      const h = typeof p.handle === 'string' ? p.handle.toLowerCase() : '';
      const id = typeof p.id === 'string' ? p.id.toLowerCase() : '';
      return (Boolean(h) && h === clean) || (Boolean(id) && id === clean);
    };

    if (productCacheRef.current.has(clean)) {
      return productCacheRef.current.get(clean)!;
    }
    const fromList = products.find(matchesProduct);
    if (fromList) return fromList;
    const fromRecent = recentlyViewedProducts.find(matchesProduct);
    if (fromRecent) return fromRecent;
    return null;
  }, [selectedProduct, currentProductHandle, products, recentlyViewedProducts, productCacheRef]);

  useEffect(() => {
    // Seed older recently-viewed entries first so fresh live shelf/search data always wins on stock & price
    recentlyViewedProducts.forEach(cacheProduct);
    products.forEach(cacheProduct);
    shelfArcCustom.forEach(cacheProduct);
    shelfDevBoards.forEach(cacheProduct);
    shelfSensors.forEach(cacheProduct);
    shelfDisplays.forEach(cacheProduct);
    shelfRobotics.forEach(cacheProduct);
    shelfWireless.forEach(cacheProduct);
  }, [products, shelfArcCustom, shelfDevBoards, shelfSensors, shelfDisplays, shelfRobotics, shelfWireless, recentlyViewedProducts, cacheProduct]);

  // Revalidate dynamic stock & price for Last Visited items once on mount so Home & Product Details always agree
  useEffect(() => {
    if (recentlyViewedProducts.length === 0) return;
    let cancelled = false;
    const handles = recentlyViewedProducts.map((p) => p?.handle || p?.id).filter(Boolean).slice(0, 10);
    if (handles.length === 0) return;
    fetchProductsBatch(handles, { revalidateDynamic: true }).then((batchMap) => {
      if (cancelled) return;
      const freshByHandle = new Map<string, NormalizedProduct>();
      batchMap.forEach((prod) => {
        if (prod?.handle) {
          freshByHandle.set(prod.handle.toLowerCase(), prod);
          cacheProduct(prod);
        }
      });
      if (freshByHandle.size === 0) return;
      setRecentlyViewedProducts((prev) => {
        let changed = false;
        const next = prev.map((item) => {
          const fresh = item?.handle ? freshByHandle.get(item.handle.toLowerCase()) : undefined;
          if (!fresh) return item;
          if (fresh.inStock !== item.inStock || fresh.price !== item.price || fresh.numericPrice !== item.numericPrice) {
            changed = true;
            return { ...item, inStock: fresh.inStock, price: fresh.price, numericPrice: fresh.numericPrice, compareAtPrice: fresh.compareAtPrice, discountPercent: fresh.discountPercent };
          }
          return item;
        });
        if (!changed) return prev;
        try {
          localStorage.setItem('arc_web_recently_viewed', JSON.stringify(next));
          localStorage.setItem('ucp_recently_viewed', JSON.stringify(next));
        } catch {}
        return next;
      });
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (isProductRoute && currentProductHandle && !activeProduct) {
      const clean = String(currentProductHandle || '').trim().toLowerCase();
      if (!clean) return;
      fetchProductByHandle(clean).then(prod => {
        if (prod) {
          cacheProduct(prod);
          setSelectedProduct(prod);
          setRecentlyViewedProducts(prev => {
            const filtered = prev.filter(p => (prod.id ? String(p.id) !== String(prod.id) : true) && (prod.handle ? p.handle !== prod.handle : true));
            const updated = [prod, ...filtered].slice(0, 10);
            try {
              localStorage.setItem('arc_web_recently_viewed', JSON.stringify(updated));
              localStorage.setItem('ucp_recently_viewed', JSON.stringify(updated));
            } catch {}
            return updated;
          });
        }
      });
    }
  }, [isProductRoute, currentProductHandle, activeProduct, cacheProduct]);

  // Single authoritative route -> state synchronizer.
  // Depends strictly on URL route signals (never on local state like selectedCategoryScreen)
  // so navigating Back to Home never races and re-activates the previous category.
  useEffect(() => {
    if (isProfileRoute) {
      setMobileNavTab('profile');
      setSelectedProduct(null);
      setSelectedCategoryScreen(null);
      setIsSearchPageView(false);
      return;
    }

    if (isProductRoute && currentProductHandle) {
      const clean = decodeURIComponent(String(currentProductHandle || '')).trim().toLowerCase();
      setSelectedProduct(prev => {
        if (!prev) return null;
        const h = String(prev.handle || '').trim().toLowerCase();
        const id = String(prev.id || '').trim().toLowerCase();
        return h === clean || id === clean ? prev : null;
      });
      return;
    }

    if (isCategoryRoute && currentCategoryHandle) {
      const cleanCat = decodeURIComponent(String(currentCategoryHandle || '')).trim().toLowerCase();
      setSelectedProduct(null);
      setIsSearchPageView(false);
      setMobileNavTab('home');
      if (cleanCat) {
        setSelectedCategoryScreen(cleanCat);
        setActiveCategory(cleanCat);
      }
      return;
    }

    if (isSearchRoute) {
      setSelectedProduct(null);
      setSelectedCategoryScreen(null);
      setIsSearchPageView(true);
      setMobileNavTab('search');
      if (urlSearchQuery) {
        setSearchQuery(urlSearchQuery);
      }
      return;
    }

    // Storefront Home ('/' or '/electronics'): ensure all sub-view state is cleanly reset
    setSelectedProduct(null);
    setSelectedCategoryScreen(null);
    setIsSearchPageView(false);
    setActiveCategory('all');
    setMobileNavTab('home');
  }, [
    isProfileRoute,
    isProductRoute,
    currentProductHandle,
    isCategoryRoute,
    currentCategoryHandle,
    isSearchRoute,
    urlSearchQuery,
    setActiveCategory,
    setSearchQuery,
  ]);

  useEffect(() => {
    if (isCartRoute) setIsCartOpen(true);
  }, [isCartRoute, setIsCartOpen]);

  const handleSelectProduct = useCallback((product: NormalizedProduct) => {
    cacheProduct(product);
    setSelectedProduct(product);
    setSelectedCategoryScreen(null);
    setIsSearchPageView(false);
    setMobileNavTab('home');
    setRecentlyViewedProducts(prev => {
      const filtered = prev.filter(p => (product.id ? p.id !== product.id : true) && (product.handle ? p.handle !== product.handle : true));
      const updated = [product, ...filtered].slice(0, 10);
      try { 
        localStorage.setItem('arc_web_recently_viewed', JSON.stringify(updated));
        localStorage.setItem('arc_recent_viewed_products', JSON.stringify(updated));
        localStorage.setItem('ucp_recently_viewed', JSON.stringify(updated));
      } catch {}
      // Discrete push to Go cloud server with ONLY simple Shopify IDs/handles (infrequent, ultra-lightweight)
      const idsOnly = updated.map(p => p.id || p.handle).filter(Boolean);
      arcCloudSync.pushPatch({ recent_viewed: idsOnly });
      return updated;
    });
    const slug = encodeURIComponent(String(product.handle || product.id || 'item'));
    const targetPath = `/electronics/p/${slug}`;
    if (location.pathname !== targetPath) {
      navigate(targetPath);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arc-storefront-scroll-top'));
    }
  }, [cacheProduct, location.pathname, navigate, setSearchQuery]);

  // Listen for direct product open requests from Chat and Agents
  useEffect(() => {
    const handleOpenProductEvent = (e: any) => {
      try { localStorage.removeItem('arc_open_product_pending'); } catch {}
      const { product: prod, productId } = e.detail || {};
      const targetId = prod?.handle || prod?.id || productId;
      if (prod && (prod.title || prod.name)) {
        const normalized = {
          ...prod,
          title: prod.title || prod.name,
          handle: prod.handle || prod.id || 'item'
        };
        handleSelectProduct(normalized as NormalizedProduct);
      } else if (targetId) {
        const cleanId = String(targetId || '').trim().toLowerCase();
        if (!cleanId) return;
        const found = products.find(p => (p.id && String(p.id).toLowerCase() === cleanId) || (p.handle && String(p.handle).toLowerCase() === cleanId));
        if (found) {
          handleSelectProduct(found);
        } else {
          fetchProductByHandle(cleanId).then(p => {
            if (p) handleSelectProduct(p);
          });
        }
      }
    };

    try {
      const pending = localStorage.getItem('arc_open_product_pending');
      if (pending) {
        localStorage.removeItem('arc_open_product_pending');
        const parsed = JSON.parse(pending);
        if (parsed.product) {
          handleSelectProduct(parsed.product);
        }
      }
    } catch {}

    window.addEventListener('arc-open-product', handleOpenProductEvent);

    const handleNavigateProfile = (e: any) => {
      const targetTab = e?.detail?.tab;
      if (targetTab === 'bom') {
        window.dispatchEvent(new CustomEvent('arc-open-bom'));
        return;
      }
      if (targetTab === 'favorites' || targetTab === 'wishlist') {
        window.dispatchEvent(new CustomEvent('arc-open-favorites'));
        return;
      }
      setMobileNavTab('profile');
      setSelectedProduct(null);
      setSelectedCategoryScreen(null);
      setIsSearchPageView(false);
      navigate('/electronics/profile');
    };
    window.addEventListener('arc-navigate-profile', handleNavigateProfile);

    return () => {
      window.removeEventListener('arc-open-product', handleOpenProductEvent);
      window.removeEventListener('arc-navigate-profile', handleNavigateProfile);
    };
  }, [handleSelectProduct, products]);

  const handleSelectCategory = useCallback((catHandle: string) => {
    const normalized = String(catHandle || 'all').trim();
    const cleanHandle = normalized === 'pcb_services' ? 'pcb-services' : normalized;
    setSelectedCategoryScreen(cleanHandle);
    setActiveCategory(cleanHandle);
    setSelectedProduct(null);
    setIsSearchPageView(false);
    setSearchQuery('');
    setMobileNavTab('home');
    const targetPath =
      cleanHandle === 'pcb-services'
        ? '/electronics/pcb-services'
        : `/electronics/category/${encodeURIComponent(cleanHandle)}`;
    if (location.pathname !== targetPath) {
      navigate(targetPath);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arc-storefront-scroll-top'));
    }
  }, [location.pathname, navigate, setActiveCategory, setSearchQuery]);

  return {
    navigate,
    location,
    currentProductHandle,
    currentCategoryHandle,
    activeViewMode,
    handleAppBack,
    activeProduct,
    selectedProduct,
    setSelectedProduct,
    selectedCategoryScreen,
    setSelectedCategoryScreen,
    isSearchPageView,
    setIsSearchPageView,
    recentlyViewedProducts,
    mobileNavTab,
    setMobileNavTab,
    handleSelectProduct,
    handleSelectCategory,
  };
}
