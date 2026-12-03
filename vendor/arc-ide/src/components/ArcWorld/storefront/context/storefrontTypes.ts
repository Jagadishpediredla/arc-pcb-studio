import React from "react";
import { ShippingAddress, StoredOrder } from "../../../../services/ecommerce";

export interface StorefrontContextType {
  wishlistIds: string[];
  // Search State
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  debouncedSearchQuery: string;
  currentQuery: string;
  searchResults: any[];
  isLoading: boolean;
  normalizedQuery: string | null;
  selectedVendors: string[];
  setSelectedVendors: (vendors: string[]) => void;
  
  // E-Commerce Lifecycle States (Profile, Checkout, Tracking)
  isProfileOpen: boolean;
  setIsProfileOpen: (open: boolean) => void;
  isCheckoutOpen: boolean;
  setIsCheckoutOpen: (open: boolean) => void;
  isTrackingOpen: boolean;
  setIsTrackingOpen: (open: boolean) => void;
  activeTrackingOrder: any | null;
  setActiveTrackingOrder: (order: any | null) => void;
  userAddresses: ShippingAddress[];
  userOrders: StoredOrder[];
  inTransitOrders: StoredOrder[];
  historyOrders: StoredOrder[];
  isOrdersSyncing: boolean;
  syncOrdersDelta: () => Promise<void>;
  refreshUserEcommerceData: () => Promise<void>;
  openCheckout: () => void;
  openTrackingForOrder: (orderNumber?: string) => void;
  
  // Product Detail State
  selectedProduct: any | null;
  setSelectedProduct: (product: any | null) => void;
  relatedProducts: any[];
  isRelatedLoading: boolean;
  
  // Cart State
  cartId: string | null;
  isCartOpen: boolean;
  setIsCartOpen: (open: boolean) => void;
  cartItems: any[];
  activeBasket: string;
  setActiveBasket: (name: string) => void;
  isAddingToCart: boolean;
  totalCartItems: number;
  totalWishlistItems: number;
  
  // BOM State
  isBomOpen: boolean;
  setIsBomOpen: (open: boolean) => void;
  bomText: string;
  handleUpdateBomText: (text: string) => void;
  isProcessingBom: boolean;
  bomResult: any | null;
  setBomResult: React.Dispatch<React.SetStateAction<any | null>>;
  selectedBomItems: Set<string>;
  setSelectedBomItems: (items: Set<string>) => void;
  
  // UI State
  sortBy: string;
  setSortBy: (sort: string) => void;
  priceRange: [number, number];
  setPriceRange: (range: [number, number]) => void;
  inStockOnly: boolean;
  setInStockOnly: (inStock: boolean) => void;
  currentPage: number;
  hasMore: boolean;
  isFetchingMore: boolean;
  isBackgroundFetching: boolean;
  activeCategory: string;
  setActiveCategory: (cat: string) => void;
  theme: "dark" | "light";
  setTheme: (theme: "dark" | "light") => void;
  
  // Image Modal State
  isImageModalOpen: boolean;
  setIsImageModalOpen: (open: boolean) => void;
  zoomLevel: number;
  setZoomLevel: (level: number | ((prev: number) => number)) => void;
  imagePosition: { x: number; y: number };
  setImagePosition: (pos: { x: number; y: number } | ((prev: { x: number; y: number }) => { x: number; y: number })) => void;
  isDragging: boolean;
  setIsDragging: (isDragging: boolean) => void;

  // Feature State
  wishlist: any[];
  isWishlistOpen: boolean;
  setIsWishlistOpen: (open: boolean) => void;
  recentlyViewed: any[];
  recentSearches: string[];
  setRecentSearches: React.Dispatch<React.SetStateAction<string[]>>;
  isSearchFocused: boolean;
  setIsSearchFocused: (focused: boolean) => void;
  compareList: any[];
  isCompareOpen: boolean;
  setIsCompareOpen: (open: boolean) => void;
  
  // Agent State
  isAgentOpen: boolean;
  setIsAgentOpen: (open: boolean) => void;
  agentInput: string;
  setAgentInput: (input: string) => void;
  agentMessages: any[];
  isAgentLoading: boolean;
  
  // Toast State
  toasts: { id: string; message: string; type: "success" | "info" }[];
  showToast: (message: string, type?: "success" | "info") => void;

  // Settings State
  isSettingsOpen: boolean;
  setIsSettingsOpen: (open: boolean) => void;
  sourcingMode: "manual" | "agentic";
  setSourcingMode: (mode: "manual" | "agentic") => void;
  scrollRootRef: React.RefObject<HTMLElement>;
  
  // Actions
  handleSearch: (vendorOverride?: string, queryOverride?: string, isAi?: boolean) => Promise<void>;
  loadMore: () => Promise<void>;
  fetchCart: (basketName?: string) => Promise<void>;
  handleAddToCart: (product: any) => Promise<void>;
  addToCart: (product: any) => Promise<void>;
  handleRemoveFromCart: (productId: string) => Promise<void>;
  handleUpdateQty: (productId: string, newQty: number) => Promise<void>;
  handleProcessBom: () => Promise<void>;
  handleAgentChat: (e?: React.FormEvent, overrideInput?: string) => Promise<void>;
  handleAgentParseBom: (text: string) => Promise<void>;
  handleClearBom: () => Promise<void>;
  handleMentionToAgent: (product: any) => void;
  toggleWishlist: (product: any, e: React.MouseEvent) => void;
  toggleCompare: (product: any, e: React.MouseEvent) => void;
  handleCategorySelect: (catId: string, catName: string) => void;
  loadInitialProducts: () => Promise<void>;
  
  handleExportCSV: () => void;
  handleExportWishlistCSV: () => void;
  handleOpenAllLinks: () => void;
  
  handleFindDatasheet: (productName: string) => void;
  handleViewPinout: (productName: string) => void;
  handleAddToBom: (product: any) => void;
  handleGenerateCode: (productName: string) => Promise<void>;
  handleCompareAcrossVendors: (product: any) => Promise<void>;
  
  // Constants
  VENDORS: { id: string; name: string }[];
  CATEGORIES: { id: string; name: string; image: string; query?: string; icon: any }[];
  handleOpenExternal: (link: string) => void;
  
  // Derived State
  deferredProcessedResults: any[];
  filteredSuggestions: string[];
}
