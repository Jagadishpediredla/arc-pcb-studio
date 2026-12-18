import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  ReactNode,
} from "react";
import { executeUcpAction } from "./services/api";
import { StorefrontContextType } from "./context/storefrontTypes";
import { useStorefrontOrders } from "./context/useStorefrontOrders";
import { useStorefrontCartWishlist } from "./context/useStorefrontCartWishlist";
import { useStorefrontSearch } from "./context/useStorefrontSearch";
import { useStorefrontAgentBom } from "./context/useStorefrontAgentBom";

export type { StorefrontContextType };

const STOREFRONT_CONTEXT_KEY = Symbol.for('arc.storefront.context');
type StorefrontGlobal = typeof globalThis & {
  [STOREFRONT_CONTEXT_KEY]?: React.Context<StorefrontContextType | undefined>;
};

// Reuse one React Context identity across Vite HMR (?t=...) reloads so mounted root
// <StorefrontProvider> matches dynamically updated or lazy-loaded consumers.
const StorefrontContext: React.Context<StorefrontContextType | undefined> =
  ((globalThis as StorefrontGlobal)[STOREFRONT_CONTEXT_KEY] ??=
    createContext<StorefrontContextType | undefined>(undefined));

export const useStorefront = () => {
  const context = useContext(StorefrontContext);
  if (!context) {
    throw new Error("useStorefront must be used within a StorefrontProvider");
  }
  return context;
};

export const StorefrontProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const scrollRootRef = useRef<HTMLElement>(null);
  const [selectedProduct, setSelectedProduct] = useState<any | null>(null);
  const [relatedProducts, setRelatedProducts] = useState<any[]>([]);
  const [isRelatedLoading, setIsRelatedLoading] = useState(false);

  // Toast State
  const [toasts, setToasts] = useState<
    { id: string; message: string; type: "success" | "info" }[]
  >([]);

  const showToast = useCallback(
    (message: string, type: "success" | "info" = "success") => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      setToasts((prev) => [...prev, { id, message, type }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3000);
    },
    [],
  );

  // Secondary UI / Modal States
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    if (typeof window !== "undefined") {
      return (localStorage.getItem("theme") as "dark" | "light") || "dark";
    }
    return "dark";
  });

  const [recentlyViewed, setRecentlyViewed] = useState<any[]>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("ucp_recently_viewed");
      return saved ? JSON.parse(saved) : [];
    }
    return [];
  });

  const [recentSearches, setRecentSearches] = useState<string[]>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("ucp_recent_searches");
      return saved ? JSON.parse(saved) : [];
    }
    return [];
  });

  const [isSearchFocused, setIsSearchFocused] = useState(false);

  const [compareList, setCompareList] = useState<any[]>(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("ucp_compare_list");
      return saved ? JSON.parse(saved) : [];
    }
    return [];
  });
  const [isCompareOpen, setIsCompareOpen] = useState(false);

  const [isImageModalOpen, setIsImageModalOpen] = useState(false);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [imagePosition, setImagePosition] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [sourcingMode, setSourcingMode] = useState<"manual" | "agentic">("manual");

  // Helper to ensure only one modal overlay is open at a time
  const closeAllModals = useCallback(() => {
    setIsCompareOpen(false);
    setIsSettingsOpen(false);
  }, []);

  // 1. Search Hook
  const search = useStorefrontSearch({ scrollRootRef });

  // 2. Cart & Wishlist Hook
  const cartWishlist = useStorefrontCartWishlist({
    showToast,
    closeAllModals,
    setSelectedProduct,
  });

  // 3. Orders & Account Hook
  const orders = useStorefrontOrders({
    setCartItems: cartWishlist.setCartItems,
    setWishlist: cartWishlist.setWishlist,
    setWishlistIds: cartWishlist.setWishlistIds,
    setIsCartOpen: cartWishlist.setIsCartOpen,
    closeAllModals,
  });

  // 4. Agent & BOM Hook
  const agentBom = useStorefrontAgentBom({
    cartId: cartWishlist.cartId,
    cartItems: cartWishlist.cartItems,
    wishlist: cartWishlist.wishlist,
    searchQuery: search.searchQuery,
    fetchCart: cartWishlist.fetchCart,
    showToast,
    closeAllModals,
    VENDORS: search.VENDORS,
    setSearchResults: search.setSearchResults,
    setCurrentQuery: search.setCurrentQuery,
    setIsLoading: () => {},
  });

  const toggleCompare = useCallback((product: any, e: React.MouseEvent) => {
    e.stopPropagation();
    const exists = compareList.some((p) => p.link === product.link);
    if (exists) {
      showToast("Removed from compare", "info");
      setCompareList((prev) => prev.filter((p) => p.link !== product.link));
    } else {
      if (compareList.length >= 4) {
        showToast("You can compare up to 4 items at once", "info");
        return;
      }
      showToast("Added to compare", "success");
      setCompareList((prev) => [...prev, product]);
    }
  }, [compareList, showToast]);

  const filteredSuggestions = useMemo(() => {
    if (!search.searchQuery) return [];
    return recentSearches.filter((term) =>
      term.toLowerCase().includes(search.searchQuery.toLowerCase()) && term.toLowerCase() !== search.searchQuery.toLowerCase()
    );
  }, [search.searchQuery, recentSearches]);

  // Sync state to local storage
  useEffect(() => {
    localStorage.setItem("ucp_recently_viewed", JSON.stringify(recentlyViewed));
  }, [recentlyViewed]);

  useEffect(() => {
    localStorage.setItem("ucp_recent_searches", JSON.stringify(recentSearches));
  }, [recentSearches]);

  useEffect(() => {
    localStorage.setItem("ucp_compare_list", JSON.stringify(compareList));
  }, [compareList]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("theme", theme);
    let meta = document.querySelector('meta[name="color-scheme"]') as HTMLMetaElement;
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'color-scheme';
      document.head.appendChild(meta);
    }
    meta.content = theme === 'dark' ? 'dark' : (theme === 'light' ? 'light' : 'light dark');
  }, [theme]);

  // ── Lazy Init: only load products when ArcWorld tab is actually opened ──────
  const isArcWorldActive = useRef(false);
  const hasLoadedRef = useRef(false);
  const hasLoadedInitialProductsRef = useRef(false);

  useEffect(() => {
    const handleTabOpen = () => {
      if (!isArcWorldActive.current) {
        isArcWorldActive.current = true;
        
        if (cartWishlist.cartId && !hasLoadedRef.current) {
          cartWishlist.fetchCart();
          hasLoadedRef.current = true;
        }

        if (!search.debouncedSearchQuery && search.activeCategory === 'all' && !hasLoadedInitialProductsRef.current) {
          hasLoadedInitialProductsRef.current = true;
          search.loadInitialProducts();
        }
      }
    };
    window.addEventListener('arcworld-tab-opened', handleTabOpen);
    return () => window.removeEventListener('arcworld-tab-opened', handleTabOpen);
  }, [search.debouncedSearchQuery, search.activeCategory, cartWishlist.cartId, cartWishlist.fetchCart, search.loadInitialProducts]);

  // --- AGENTIC INSPECTION & BASKET API ---
  useEffect(() => {
    const handleInspect = (e: any) => {
      if (e.detail) {
        const d = e.detail;
        const imgs = Array.isArray(d.gallery) && d.gallery.length > 0
          ? d.gallery
          : (Array.isArray(d.images) && d.images.length > 0 ? d.images : (d.image ? [d.image] : []));
        setSelectedProduct({
          ...d,
          title: d.title || d.name || '',
          name: d.name || d.title || '',
          image: d.image || d.image_url || imgs[0] || '',
          images: imgs,
          gallery: imgs,
        });
      }
    };

    const handleBasketView = (e: any) => {
      if (e.detail && e.detail.name) {
        cartWishlist.setActiveBasket(e.detail.name);
        cartWishlist.setIsCartOpen(true);
        cartWishlist.fetchCart(e.detail.name);
      }
    };

    window.addEventListener('open-product-inspect', handleInspect);
    window.addEventListener('open-basket-view', handleBasketView);
    return () => {
      window.removeEventListener('open-product-inspect', handleInspect);
      window.removeEventListener('open-basket-view', handleBasketView);
    };
  }, [cartWishlist.fetchCart, cartWishlist.setActiveBasket, cartWishlist.setIsCartOpen]);

  // Synchronize/auto-fetch detail information (price, description) when a product is inspected/selected
  useEffect(() => {
    if (selectedProduct && selectedProduct.id && (!selectedProduct.price_verified || !selectedProduct.description || selectedProduct.description.length <= 100)) {
      let isCurrent = true;
      const fetchDetails = async () => {
        try {
          const res = await executeUcpAction("get_product_details", { product_id: selectedProduct.id });
          if (res.status === "success" && res.output && isCurrent) {
            setSelectedProduct((prev: any) => {
              const out = res.output;
              const imgs = (Array.isArray(out.gallery) && out.gallery.length > 0 && out.gallery) ||
                (Array.isArray(out.images) && out.images.length > 0 && out.images) ||
                (Array.isArray(prev?.gallery) && prev.gallery.length > 0 && prev.gallery) ||
                (Array.isArray(prev?.images) && prev.images.length > 0 && prev.images) ||
                [];
              const resolvedImg = out.image || out.image_url || imgs[0] || prev?.image || prev?.image_url || '';
              return {
                ...(prev || {}),
                ...out,
                title: out.title || out.name || prev?.title || prev?.name || '',
                name: out.name || out.title || prev?.name || prev?.title || '',
                image: resolvedImg,
                images: imgs.length > 0 ? imgs : (resolvedImg ? [resolvedImg] : []),
                gallery: imgs.length > 0 ? imgs : (resolvedImg ? [resolvedImg] : []),
                price_verified: true,
              };
            });
            search.setSearchResults(prev => prev.map(p => p.id === selectedProduct.id ? { ...p, ...res.output, title: res.output.title || res.output.name || p.title } : p));
          }
        } catch (err) {
          console.error("Failed to auto-fetch details for selected product", err);
        }
      };
      void fetchDetails();
      return () => { isCurrent = false; };
    }
  }, [selectedProduct?.id, search.setSearchResults]);

  const providerValue: StorefrontContextType = {
    wishlistIds: cartWishlist.wishlistIds,
    searchQuery: search.searchQuery,
    setSearchQuery: search.setSearchQuery,
    debouncedSearchQuery: search.debouncedSearchQuery,
    currentQuery: search.currentQuery,
    searchResults: search.searchResults,
    isLoading: search.isLoading,
    normalizedQuery: search.normalizedQuery,
    selectedVendors: search.selectedVendors,
    setSelectedVendors: search.setSelectedVendors,
    
    // E-Commerce Lifecycle States
    isProfileOpen: orders.isProfileOpen,
    setIsProfileOpen: orders.setIsProfileOpen,
    isCheckoutOpen: orders.isCheckoutOpen,
    setIsCheckoutOpen: orders.setIsCheckoutOpen,
    isTrackingOpen: orders.isTrackingOpen,
    setIsTrackingOpen: orders.setIsTrackingOpen,
    activeTrackingOrder: orders.activeTrackingOrder,
    setActiveTrackingOrder: orders.setActiveTrackingOrder,
    userAddresses: orders.userAddresses,
    userOrders: orders.userOrders,
    inTransitOrders: orders.inTransitOrders,
    historyOrders: orders.historyOrders,
    isOrdersSyncing: orders.isOrdersSyncing,
    syncOrdersDelta: orders.syncOrdersDelta,
    refreshUserEcommerceData: orders.refreshUserEcommerceData,
    openCheckout: orders.openCheckout,
    openTrackingForOrder: orders.openTrackingForOrder,

    selectedProduct,
    setSelectedProduct,
    relatedProducts,
    isRelatedLoading,
    cartId: cartWishlist.cartId,
    isCartOpen: cartWishlist.isCartOpen,
    setIsCartOpen: cartWishlist.setIsCartOpen,
    cartItems: cartWishlist.cartItems,
    activeBasket: cartWishlist.activeBasket,
    setActiveBasket: cartWishlist.setActiveBasket,
    isAddingToCart: cartWishlist.isAddingToCart,
    totalCartItems: cartWishlist.totalCartItems,
    totalWishlistItems: cartWishlist.totalWishlistItems,
    isBomOpen: agentBom.isBomOpen,
    setIsBomOpen: agentBom.setIsBomOpen,
    bomText: agentBom.bomText,
    handleUpdateBomText: agentBom.handleUpdateBomText,
    isProcessingBom: agentBom.isProcessingBom,
    bomResult: agentBom.bomResult,
    setBomResult: agentBom.setBomResult,
    selectedBomItems: agentBom.selectedBomItems,
    setSelectedBomItems: agentBom.setSelectedBomItems,
    sortBy: search.sortBy,
    setSortBy: search.setSortBy,
    priceRange: search.priceRange,
    setPriceRange: search.setPriceRange,
    inStockOnly: search.inStockOnly,
    setInStockOnly: search.setInStockOnly,
    currentPage: search.currentPage,
    hasMore: search.hasMore,
    isFetchingMore: search.isFetchingMore,
    isBackgroundFetching: search.isBackgroundFetching,
    activeCategory: search.activeCategory,
    setActiveCategory: search.setActiveCategory,
    theme,
    setTheme,
    isImageModalOpen,
    setIsImageModalOpen,
    zoomLevel,
    setZoomLevel,
    imagePosition,
    setImagePosition,
    isDragging,
    setIsDragging,
    wishlist: cartWishlist.wishlist,
    isWishlistOpen: cartWishlist.isWishlistOpen,
    setIsWishlistOpen: cartWishlist.setIsWishlistOpen,
    recentlyViewed,
    recentSearches,
    setRecentSearches,
    isSearchFocused,
    setIsSearchFocused,
    compareList,
    isCompareOpen,
    setIsCompareOpen: (val: boolean) => { if (val) closeAllModals(); setIsCompareOpen(val); },
    isAgentOpen: agentBom.isAgentOpen,
    setIsAgentOpen: agentBom.setIsAgentOpen,
    agentInput: agentBom.agentInput,
    setAgentInput: agentBom.setAgentInput,
    agentMessages: agentBom.agentMessages,
    isAgentLoading: agentBom.isAgentLoading,
    toasts,
    showToast,
    handleSearch: search.handleSearch,
    loadMore: search.loadMore,
    fetchCart: cartWishlist.fetchCart,
    addToCart: cartWishlist.handleAddToCart,
    handleAddToCart: cartWishlist.handleAddToCart,
    handleRemoveFromCart: cartWishlist.handleRemoveFromCart,
    handleUpdateQty: cartWishlist.handleUpdateQty,
    handleProcessBom: agentBom.handleProcessBom,
    handleAgentChat: agentBom.handleAgentChat,
    handleAgentParseBom: agentBom.handleAgentParseBom,
    handleClearBom: agentBom.handleClearBom,
    handleMentionToAgent: agentBom.handleMentionToAgent,
    handleFindDatasheet: agentBom.handleFindDatasheet,
    handleViewPinout: agentBom.handleViewPinout,
    handleAddToBom: agentBom.handleAddToBom,
    handleGenerateCode: agentBom.handleGenerateCode,
    handleCompareAcrossVendors: agentBom.handleCompareAcrossVendors,
    toggleWishlist: cartWishlist.toggleWishlist,
    toggleCompare,
    handleCategorySelect: search.handleCategorySelect,
    loadInitialProducts: search.loadInitialProducts,
    handleExportCSV: cartWishlist.handleExportCSV,
    handleExportWishlistCSV: cartWishlist.handleExportWishlistCSV,
    handleOpenAllLinks: cartWishlist.handleOpenAllLinks,
    handleOpenExternal: (link: string) => {
      window.open(link, '_blank');
      showToast("Opening vendor link", "info");
    },
    VENDORS: search.VENDORS,
    CATEGORIES: search.CATEGORIES,
    deferredProcessedResults: search.deferredProcessedResults,
    filteredSuggestions,
    isSettingsOpen,
    setIsSettingsOpen: (val: boolean) => { if (val) closeAllModals(); setIsSettingsOpen(val); },
    sourcingMode,
    setSourcingMode,
    scrollRootRef,
  };

  return (
    <StorefrontContext.Provider value={providerValue}>
      {children}
    </StorefrontContext.Provider>
  );
};
