import { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { 
  subscribeAddresses,
  subscribeUserCart,
  subscribeUserWishlist,
  subscribeCustomerOrders,
  hydrateCartWithShopify,
  hydrateWishlistWithShopify,
  NormalizedProduct,
} from '../../../services/ecommerce';
import { ShoppeeAgentRunningState } from '../shoppee/ShoppeeAgentRunningBar';
import { CartItem, User } from './storefrontTypes';
import { useStorefrontCatalog } from './useStorefrontCatalog';
import { useStorefrontCart } from './useStorefrontCart';
import { useStorefrontBom } from './useStorefrontBom';
import { useStorefrontCheckout } from './useStorefrontCheckout';
import { useStorefrontNavigation } from './useStorefrontNavigation';
import { getCompatStorage } from '../../../utils/arcStorage';
import { setFullscreenChatMinimized } from '../../../services/fullscreenChatPrefs';

export function useStorefrontState(onBackToHome?: () => void) {
  const authCtx = useAuth();
  const effectiveAuthUser = authCtx?.user || null;
  const [user, setUser] = useState<User | null>(() => {
    if (effectiveAuthUser) return effectiveAuthUser;
    try {
      const saved = getCompatStorage('arcAuthUserJson') || localStorage.getItem('arc-auth-user-json') || localStorage.getItem('arcAuthUserJson');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.uid) {
          return {
            uid: parsed.uid,
            email: parsed.email || '',
            displayName: parsed.displayName || 'Arc User',
            photoURL: parsed.photoURL || '',
            emailVerified: Boolean(parsed.emailVerified),
          } as unknown as User;
        }
      }
    } catch {}
    return null;
  });
  const [_authLoading, setAuthLoading] = useState(false);

  // Sync user state with App's global unified auth session immediately
  useEffect(() => {
    if (effectiveAuthUser) {
      setUser(effectiveAuthUser);
    }
  }, [effectiveAuthUser]);

  // Keep user in sync with storage changes across tabs/windows
  useEffect(() => {
    const handleStorage = () => {
      try {
        const saved = getCompatStorage('arcAuthUserJson') || localStorage.getItem('arc-auth-user-json') || localStorage.getItem('arcAuthUserJson');
        if (saved) {
          const parsed = JSON.parse(saved);
          if (parsed?.uid) {
            setUser(parsed as unknown as User);
          }
        } else {
          setUser(null);
        }
      } catch {}
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener('arc-auth-state-changed', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('arc-auth-state-changed', handleStorage);
    };
  }, []);

  // 1. Catalog & Shelves Hook
  const catalog = useStorefrontCatalog();

  // 2. Cart & Wishlist Hook
  const cartHook = useStorefrontCart(user);

  // 2b. Project BOM Hook (SSOT with Command Center & Shoppee Agent)
  const bomHook = useStorefrontBom();

  // 3. Unified Auth Handlers
  const handleGoogleSignIn = async () => {
    try {
      if (authCtx?.loginWithGoogle) {
        await authCtx.loginWithGoogle();
      }
    } catch (error: any) {
      console.error('Google Sign-In failed', error);
      alert('Sign-In failed: ' + (error.message || error));
    }
  };

  const handleSignOut = async () => {
    try {
      if (authCtx?.logout) {
        await authCtx.logout();
      }
      setIsProfileOpen(false);
    } catch (error) {
      console.error('Sign-Out failed', error);
    }
  };

  // 4. Checkout & Orders Hook (operates on selectedCart subset)
  const checkout = useStorefrontCheckout({
    user: effectiveAuthUser || user,
    cart: cartHook.selectedCart,
    setCart: cartHook.setCart,
    removeCheckedOutItems: cartHook.removeCheckedOutItems,
    cartSubtotal: cartHook.cartSubtotal,
    shippingFee: cartHook.shippingFee,
    cartTotal: cartHook.cartTotal,
    handleGoogleSignIn,
  });

  // 5. Navigation & Route Hook
  const nav = useStorefrontNavigation({
    onBackToHome,
    products: catalog.products,
    cacheProduct: catalog.cacheProduct,
    productCacheRef: catalog.productCacheRef,
    shelfArcCustom: catalog.shelfArcCustom,
    shelfDevBoards: catalog.shelfDevBoards,
    shelfSensors: catalog.shelfSensors,
    shelfDisplays: catalog.shelfDisplays,
    shelfRobotics: catalog.shelfRobotics,
    shelfWireless: catalog.shelfWireless,
    searchQuery: catalog.searchQuery,
    setSearchQuery: catalog.setSearchQuery,
    setActiveCategory: catalog.setActiveCategory,
    setIsCartOpen: cartHook.setIsCartOpen,
  });

  // 6. Profile & Shoppee Modals
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isBomOpen, setIsBomOpen] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOpenBom = () => {
      cartHook.setIsCartOpen(false);
      checkout.setIsCheckoutOpen(false);
      checkout.setIsOrdersOpen(false);
      cartHook.setIsWishlistOpen(false);
      setIsBomOpen(true);
    };
    const onOpenFavorites = () => {
      cartHook.setIsCartOpen(false);
      checkout.setIsCheckoutOpen(false);
      checkout.setIsOrdersOpen(false);
      setIsBomOpen(false);
      cartHook.setIsWishlistOpen(true);
    };
    const onOpenPcbServices = () => {
      cartHook.setIsCartOpen(false);
      checkout.setIsCheckoutOpen(false);
      checkout.setIsOrdersOpen(false);
      cartHook.setIsWishlistOpen(false);
      setIsBomOpen(false);
      setIsProfileOpen(false);
      nav.handleSelectCategory('pcb-services');
    };
    window.addEventListener("arc-open-bom", onOpenBom);
    window.addEventListener("arc-open-favorites", onOpenFavorites);
    window.addEventListener("arc-open-pcb-services", onOpenPcbServices);
    return () => {
      window.removeEventListener("arc-open-bom", onOpenBom);
      window.removeEventListener("arc-open-favorites", onOpenFavorites);
      window.removeEventListener("arc-open-pcb-services", onOpenPcbServices);
    };
  }, []);
  const [isProfileAddressEditing, setIsProfileAddressEditing] = useState(false);

  const [agentRunningState, setAgentRunningState] = useState<ShoppeeAgentRunningState>({
    isRunning: false,
    actionName: '',
    items: [],
    activeItemIndex: 0
  });
  const [attachedShoppeeProduct, setAttachedShoppeeProduct] = useState<NormalizedProduct | null>(null);
  const [isShoppeeOpen, setIsShoppeeOpen] = useState(false);

  const handleOpenAgent = useCallback((product?: NormalizedProduct) => {
    if (typeof window !== 'undefined') {
      // 1. Unminimize floating chat if in fullscreen
      try {
        setFullscreenChatMinimized(false);
      } catch {}

      // 2. Open chat panel if closed
      window.dispatchEvent(new CustomEvent('arc-open-chat', { detail: { mode: 'extensions', product } }));

      // 3. Mention / tag component into the chat input box as an interactive chip
      if (product) {
        setAttachedShoppeeProduct(product);
        const title = product.title || 'Component';
        const price = product.price || '';
        const vendor = product.vendor || 'Arc Electronics';
        const sku = product.sku || product.id || '';
        const specs = product.description ? product.description.slice(0, 300) : '';

        window.dispatchEvent(new CustomEvent('mention-to-ai', {
          detail: {
            type: 'shoppee-product',
            source: 'shoppee',
            label: title,
            content: `Component: ${title}\nPrice: ${price}\nSKU: ${sku}\nBrand: ${vendor}\n${specs ? `Details: ${specs}` : ''}`.trim(),
            path: product.handle ? `/electronics/p/${product.handle}` : '',
            image: product.image,
            thumbnail: product.image,
            color: '#38bdf8',
            icon: 'memory',
            product: {
              id: product.id,
              title: product.title,
              price: product.price,
              numericPrice: product.numericPrice,
              image: product.image,
              handle: product.handle,
              sku: product.sku,
              vendor: product.vendor,
              inStock: product.inStock,
            }
          }
        }));
      }

      if (!((window as any).__TAURI_INTERNALS__ || window.location.protocol === 'tauri:')) {
        setIsShoppeeOpen(true);
      }
    }
  }, []);

  // 7. RTDB Real-Time Synchronization Listeners
  const rtdbUnsubsRef = useRef<Array<() => void>>([]);

  useEffect(() => {
    if (authCtx?.user) {
      setUser(authCtx.user as any);
    }
    setAuthLoading(false);
  }, [authCtx?.user]);

  // Sync Cloud Ecommerce Data whenever user identity changes or is available
  useEffect(() => {
    rtdbUnsubsRef.current.forEach(u => { try { u(); } catch {} });
    rtdbUnsubsRef.current = [];

    const uid = user?.uid;
    if (uid) {
      const unsubCart = subscribeUserCart(null, uid, (compactItems) => {
        if (compactItems && compactItems.length > 0) {
          hydrateCartWithShopify(compactItems).then(hydrated => {
            cartHook.setCart(hydrated as CartItem[]);
          }).catch(() => {});
        } else {
          try {
            const saved = localStorage.getItem('arc_web_cart');
            const localItems = saved ? JSON.parse(saved) : [];
            if (localItems.length > 0) {
              const compact: any[] = localItems.map((it: any) => ({
                id: it.id,
                vId: it.variantId,
                qty: it.qty,
                price: it.numericPrice
              }));
              saveUserCart(null, uid, compact).catch(() => {});
              cartHook.setCart(localItems);
            } else {
              cartHook.setCart([]);
            }
          } catch {
            cartHook.setCart([]);
          }
        }
      });
      rtdbUnsubsRef.current.push(unsubCart);

      const unsubWish = subscribeUserWishlist(null, uid, (ids) => {
        cartHook.setWishlistIds(ids || []);
        if (ids && ids.length > 0) {
          hydrateWishlistWithShopify(ids).then(hydrated => {
            cartHook.setWishlistProducts(hydrated);
          }).catch(() => {});
        } else {
          cartHook.setWishlistProducts([]);
        }
      });
      rtdbUnsubsRef.current.push(unsubWish);

      const unsubOrders = subscribeCustomerOrders(null, uid, (orders) => {
        checkout.setUserOrders(orders);
      });
      rtdbUnsubsRef.current.push(unsubOrders);

      const unsubAddrs = subscribeAddresses(null, uid, (addrs) => {
        checkout.setSavedAddresses(addrs);
        checkout.setSelectedAddressId(prev => prev || (addrs.length > 0 ? addrs[0].id : ''));
      });
      rtdbUnsubsRef.current.push(unsubAddrs);
    } else {
      checkout.setSavedAddresses([]);
      checkout.setUserOrders([]);
    }

    return () => {
      rtdbUnsubsRef.current.forEach(u => { try { u(); } catch {} });
      rtdbUnsubsRef.current = [];
    };
  }, [user?.uid]);

  // All views (Cart, Checkout, Orders, Wishlist, Profile) render as full-screen pages

  return {
    navigate: nav.navigate,
    location: nav.location,
    searchQuery: catalog.searchQuery,
    setSearchQuery: catalog.setSearchQuery,
    activeCategory: catalog.activeCategory,
    setActiveCategory: catalog.setActiveCategory,
    sortBy: catalog.sortBy,
    setSortBy: catalog.setSortBy,
    inStockOnly: catalog.inStockOnly,
    setInStockOnly: catalog.setInStockOnly,
    products: catalog.products,
    isLoading: catalog.isLoading,
    isSortOpen: catalog.isSortOpen,
    setIsSortOpen: catalog.setIsSortOpen,
    isSearchFocused: catalog.isSearchFocused,
    setIsSearchFocused: catalog.setIsSearchFocused,
    recentSearches: catalog.recentSearches,
    addRecentSearch: catalog.addRecentSearch,
    removeRecentSearch: catalog.removeRecentSearch,
    clearRecentSearches: catalog.clearRecentSearches,
    shelfArcCustom: catalog.shelfArcCustom,
    shelfDevBoards: catalog.shelfDevBoards,
    shelfSensors: catalog.shelfSensors,
    shelfDisplays: catalog.shelfDisplays,
    shelfRobotics: catalog.shelfRobotics,
    shelfWireless: catalog.shelfWireless,
    recentlyViewedProducts: nav.recentlyViewedProducts,
    selectedProduct: nav.selectedProduct,
    setSelectedProduct: nav.setSelectedProduct,
    selectedCategoryScreen: nav.selectedCategoryScreen,
    setSelectedCategoryScreen: nav.setSelectedCategoryScreen,
    isSearchPageView: nav.isSearchPageView,
    setIsSearchPageView: nav.setIsSearchPageView,
    handleSelectProduct: nav.handleSelectProduct,
    handleSelectCategory: nav.handleSelectCategory,
    mobileNavTab: nav.mobileNavTab,
    setMobileNavTab: nav.setMobileNavTab,
    isCartOpen: cartHook.isCartOpen,
    setIsCartOpen: cartHook.setIsCartOpen,
    handleOpenCart: cartHook.handleOpenCart,
    handleCloseCart: cartHook.handleCloseCart,
    cart: cartHook.cart,
    setCart: cartHook.setCart,
    selectedCartIds: cartHook.selectedCartIds,
    selectedCart: cartHook.selectedCart,
    toggleCartItemSelection: cartHook.toggleCartItemSelection,
    selectAllCartItems: cartHook.selectAllCartItems,
    selectOnlyCartItem: cartHook.selectOnlyCartItem,
    moveToFavorites: cartHook.moveToFavorites,
    moveSelectedToFavorites: cartHook.moveSelectedToFavorites,
    moveFavoriteToCart: cartHook.moveFavoriteToCart,
    wishlistIds: cartHook.wishlistIds,
    wishlistProducts: cartHook.wishlistProducts,
    isWishlistOpen: cartHook.isWishlistOpen,
    setIsWishlistOpen: cartHook.setIsWishlistOpen,
    isCheckoutOpen: checkout.isCheckoutOpen,
    setIsCheckoutOpen: checkout.setIsCheckoutOpen,
    isOrdersOpen: checkout.isOrdersOpen,
    setIsOrdersOpen: checkout.setIsOrdersOpen,
    isProfileOpen,
    setIsProfileOpen,
    isBomOpen,
    setIsBomOpen,
    isProfileAddressEditing,
    setIsProfileAddressEditing,
    userOrders: checkout.userOrders,
    agentRunningState,
    setAgentRunningState,
    attachedShoppeeProduct,
    setAttachedShoppeeProduct,
    isShoppeeOpen,
    setIsShoppeeOpen,
    handleOpenAgent,
    savedAddresses: checkout.savedAddresses,
    activeTracking: checkout.activeTracking,
    isTrackingLoading: checkout.isTrackingLoading,
    selectedAddressId: checkout.selectedAddressId,
    setSelectedAddressId: checkout.setSelectedAddressId,
    isAddressFormOpen: checkout.isAddressFormOpen,
    setIsAddressFormOpen: checkout.setIsAddressFormOpen,
    editingAddressId: checkout.editingAddressId,
    setEditingAddressId: checkout.setEditingAddressId,
    isLocatingGps: checkout.isLocatingGps,
    gpsStatusText: checkout.gpsStatusText,
    addressForm: checkout.addressForm,
    setAddressForm: checkout.setAddressForm,
    orderPlacedSuccess: checkout.orderPlacedSuccess,
    setOrderPlacedSuccess: checkout.setOrderPlacedSuccess,
    isPlacingOrder: checkout.isPlacingOrder,
    copiedVpa: checkout.copiedVpa,
    checkoutPaymentMethod: checkout.checkoutPaymentMethod,
    setCheckoutPaymentMethod: checkout.setCheckoutPaymentMethod,
    paymentError: checkout.paymentError,
    setPaymentError: checkout.setPaymentError,
    shortPaymentId: checkout.shortPaymentId,
    paymentTimeRemaining: checkout.paymentTimeRemaining,
    isPaymentCancelled: checkout.isPaymentCancelled,
    handleCancelPayment: checkout.handleCancelPayment,
    MERCHANT_VPA: checkout.MERCHANT_VPA,
    user: effectiveAuthUser || user,
    currentProductHandle: nav.currentProductHandle,
    currentCategoryHandle: nav.currentCategoryHandle,
    activeViewMode: nav.activeViewMode,
    handleAppBack: nav.handleAppBack,
    activeProduct: nav.activeProduct,
    handleGoogleSignIn,
    handleSignOut,
    arcControllerProduct: catalog.arcControllerProduct,
    processedProducts: catalog.processedProducts,
    isHomeView: catalog.isHomeView,
    activeCategoryItem: catalog.activeCategoryItem,
    isCatalogLoading: catalog.isCatalogLoading,
    addToCart: cartHook.addToCart,
    updateCartQty: cartHook.updateCartQty,
    toggleWishlist: cartHook.toggleWishlist,
    cartSubtotal: cartHook.cartSubtotal,
    shippingFee: cartHook.shippingFee,
    cartTotal: cartHook.cartTotal,
    handleGpsAutofill: checkout.handleGpsAutofill,
    handleSaveAddress: checkout.handleSaveAddress,
    handleEditAddress: checkout.handleEditAddress,
    handleDeleteAddress: checkout.handleDeleteAddress,
    handleRazorpayCheckout: checkout.handleRazorpayCheckout,
    handlePlaceOrder: checkout.handlePlaceOrder,
    handleTrackOrder: checkout.handleTrackOrder,
    copyVpaToClipboard: checkout.copyVpaToClipboard,
    matchingComponents: catalog.matchingComponents,
    isSuggestLoading: catalog.isSuggestLoading,
    bomItems: bomHook.bomItems,
    bomSourceFile: bomHook.bomSourceFile,
    bomFilePath: bomHook.bomFilePath,
    isBomLoading: bomHook.isBomLoading,
    isBomMutating: bomHook.isBomMutating,
    bomStatusMessage: bomHook.bomStatusMessage,
    bomEstimatedSubtotal: bomHook.bomEstimatedSubtotal,
    addPartToBom: bomHook.addPartToBom,
    importBomFile: bomHook.importBomFile,
    importRawBomText: bomHook.importRawBomText,
    updateBomQty: bomHook.updateBomQty,
    removeBomItem: bomHook.removeBomItem,
    clearBom: bomHook.clearBom,
    sendBomToAi: bomHook.sendBomToAi,
  };
}
