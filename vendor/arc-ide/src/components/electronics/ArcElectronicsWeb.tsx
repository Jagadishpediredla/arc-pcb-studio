import React, { useEffect, useRef, useState } from 'react';
import { ARC_REAL_CATEGORIES, isArcIDE } from '../../services/ecommerce';
import { ProductFullPageView } from './ProductFullPageView';
import { CategoryFullPageView } from './CategoryFullPageView';
import { SearchFullPageView } from './SearchFullPageView';
import { ProfileFullPageView } from './ProfileFullPageView';
import { ArcStoreFooter } from './ArcStoreFooter';
import { FloatingArcMobileBottomBar } from './FloatingArcMobileBottomBar';
import { useStorefrontState } from './web/useStorefrontState';
import { StorefrontHeader } from './web/StorefrontHeader';
import { StorefrontHomeContent } from './web/StorefrontHomeContent';
import { StorefrontOverlaysHost } from './web/StorefrontOverlaysHost';
import { StorefrontCartDrawer } from './web/StorefrontCartDrawer';
import { StorefrontCheckoutModal } from './web/StorefrontCheckoutModal';
import { StorefrontOrdersModal } from './web/StorefrontOrdersModal';
import { StorefrontWishlistDrawer } from './web/StorefrontWishlistDrawer';
import { StorefrontBomView } from './web/StorefrontBomView';
import { PcbServicesView } from './web/PcbServicesView';
import { MobileElectronicsHomeTab } from './mobile/MobileElectronicsHomeTab';

const checkMobileViewport = (): boolean =>
  !isArcIDE && typeof window !== 'undefined' && window.innerWidth < 768;

export const ArcElectronicsWeb: React.FC<{ onBackToHome?: () => void }> = ({ onBackToHome }) => {
  const state = useStorefrontState(onBackToHome);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() => checkMobileViewport());

  useEffect(() => {
    const onResize = () => setIsMobileViewport(checkMobileViewport());
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('orientationchange', onResize, { passive: true });
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  useEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({ top: 0, behavior: 'instant' });
      scrollContainerRef.current.scrollTop = 0;
    }
    if (isMobileViewport && typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    }
  }, [
    state.activeViewMode,
    state.selectedProduct?.id,
    state.activeProduct?.id,
    state.selectedCategoryScreen,
    state.currentCategoryHandle,
    state.isCartOpen,
    state.isCheckoutOpen,
    state.isOrdersOpen,
    state.isWishlistOpen,
    state.isBomOpen,
    state.isProfileOpen,
    isMobileViewport,
  ]);

  useEffect(() => {
    const handleScrollTop = () => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTo({ top: 0, behavior: 'instant' });
        scrollContainerRef.current.scrollTop = 0;
      }
      if (isMobileViewport) window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    };
    window.addEventListener('arc-storefront-scroll-top', handleScrollTop);
    return () => window.removeEventListener('arc-storefront-scroll-top', handleScrollTop);
  }, [isMobileViewport]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const currentProd = state.activeProduct || state.selectedProduct;
      (window as any).__arcElectronicsState__ = {
        viewMode: state.activeViewMode,
        product: currentProd?.title || null,
        category: state.currentCategoryHandle || state.selectedCategoryScreen || null,
        query: state.searchQuery || null,
        cartCount: state.cart.reduce((a, b) => a + b.qty, 0),
        isMobileViewport,
      };
    }
  }, [
    state.activeViewMode,
    state.activeProduct,
    state.selectedProduct,
    state.currentCategoryHandle,
    state.selectedCategoryScreen,
    state.searchQuery,
    state.cart,
    isMobileViewport,
  ]);

  useEffect(() => {
    const currentProd = state.activeProduct || state.selectedProduct;
    if (state.activeViewMode === 'product' && currentProd) {
      document.title = `${currentProd.title} | Buy Online at Arc Electronics`;
      const schema = {
        "@context": "https://schema.org/",
        "@type": "Product",
        "name": currentProd.title,
        "image": currentProd.image,
        "description": `Buy ${currentProd.title} online at Arc Electronics India. Fast dispatch, 0% UPI fee, in stock at ${currentProd.price}.`,
        "sku": currentProd.sku || currentProd.id,
        "brand": { "@type": "Brand", "name": currentProd.vendor || "Arc Electronics" },
        "offers": {
          "@type": "Offer",
          "url": `https://newmain-37ec8.web.app/electronics/p/${currentProd.handle}`,
          "priceCurrency": "INR",
          "price": currentProd.numericPrice,
          "availability": currentProd.inStock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
          "seller": { "@type": "Organization", "name": "Arc Electronics" },
        },
      };
      let script = document.getElementById('arc-product-schema') as HTMLScriptElement | null;
      if (!script) {
        script = document.createElement('script');
        script.id = 'arc-product-schema';
        script.type = 'application/ld+json';
        document.head.appendChild(script);
      }
      script.text = JSON.stringify(schema);
    } else if (state.activeViewMode === 'category') {
      const activeCat = state.currentCategoryHandle || state.selectedCategoryScreen;
      const catObj = ARC_REAL_CATEGORIES.find((c) => c.handle === activeCat);
      document.title = `${catObj ? catObj.title : 'Category'} | Arc Electronics`;
      document.getElementById('arc-product-schema')?.remove();
    } else if (state.activeViewMode === 'search') {
      document.title = state.searchQuery ? `Search "${state.searchQuery}" | Arc Electronics` : 'Search Catalog | Arc Electronics';
      document.getElementById('arc-product-schema')?.remove();
    } else {
      document.title = 'Arc Electronics | Sovereign Hardware & Components';
      document.getElementById('arc-product-schema')?.remove();
    }
  }, [state.activeProduct, state.selectedProduct, state.activeViewMode, state.currentCategoryHandle, state.selectedCategoryScreen, state.searchQuery]);

  const isFullScreenFlow = state.isCartOpen || state.isCheckoutOpen || state.isOrdersOpen || state.isWishlistOpen || state.isBomOpen || state.isProfileOpen;
  const hasModal = false;
  const isMobileHome = isMobileViewport && state.activeViewMode === 'home';
  const totalCartCount = state.cart.reduce((a, b) => a + b.qty, 0);

  const executeSearch = (query: string) => {
    const trimmed = String(query || state.searchQuery || '').trim();
    state.setSearchQuery(trimmed);
    state.setSelectedProduct(null);
    state.setSelectedCategoryScreen(null);
    state.setIsSearchPageView(true);
    const target = trimmed
      ? `/electronics/search?q=${encodeURIComponent(trimmed)}`
      : '/electronics/search';
    state.navigate(target);
  };

  return (
    <div
      className={`${
        isMobileViewport
          ? 'min-h-screen w-full relative overflow-x-hidden'
          : 'h-full w-full flex-1 relative overflow-hidden'
      } ${isMobileHome ? 'bg-[#F8FAFC] text-[#0F172A]' : 'bg-app text-text-primary'} font-sans selection:bg-emerald-500/30 flex flex-col`}
    >
      <div
        ref={scrollContainerRef}
        className={
          isMobileViewport
            ? 'w-full flex-1 overflow-x-hidden'
            : `h-full w-full flex-1 overflow-x-hidden no-scrollbar ${hasModal ? 'overflow-y-hidden' : 'overflow-y-auto'}`
        }
      >
        {state.activeViewMode === 'home' && !isFullScreenFlow && !isMobileViewport && (
          <StorefrontHeader
            onLogoClick={() => {
              state.navigate('/electronics');
              state.setSelectedCategoryScreen(null);
              state.setSelectedProduct(null);
              state.setIsSearchPageView(false);
              state.setSearchQuery('');
              state.setActiveCategory('all');
            }}
            agentRunningState={state.agentRunningState}
            isArcIDE={isArcIDE}
            setIsShoppeeOpen={state.setIsShoppeeOpen}
            searchQuery={state.searchQuery}
            setSearchQuery={state.setSearchQuery}
            isSearchFocused={state.isSearchFocused}
            setIsSearchFocused={state.setIsSearchFocused}
            onClearCategoryScreen={() => {
              if (state.selectedCategoryScreen) state.setSelectedCategoryScreen(null);
            }}
            addRecentSearch={state.addRecentSearch}
            recentSearches={state.recentSearches}
            clearRecentSearches={state.clearRecentSearches}
            removeRecentSearch={state.removeRecentSearch}
            isSuggestLoading={state.isSuggestLoading}
            matchingComponents={state.matchingComponents}
            handleSelectProduct={state.handleSelectProduct}
            handleOpenCart={state.handleOpenCart}
            cart={state.cart}
            user={state.user}
            setIsProfileOpen={state.setIsProfileOpen}
            onExecuteSearch={executeSearch}
          />
        )}

        <main
          className={`w-full ${
            isFullScreenFlow || state.activeViewMode !== 'home' || isMobileViewport
              ? 'p-0'
              : 'px-4 sm:px-6 lg:px-8 py-4 space-y-5 sm:space-y-6'
          }`}
        >
          {state.isOrdersOpen ? (
            <StorefrontOrdersModal
              isOrdersOpen={state.isOrdersOpen}
              onClose={() => state.setIsOrdersOpen(false)}
              user={state.user}
              userOrders={state.userOrders}
              handleGoogleSignIn={state.handleGoogleSignIn}
              handleTrackOrder={state.handleTrackOrder}
              isTrackingLoading={state.isTrackingLoading}
              activeTracking={state.activeTracking}
            />
          ) : state.isWishlistOpen ? (
            <StorefrontWishlistDrawer
              isWishlistOpen={state.isWishlistOpen}
              onClose={() => state.setIsWishlistOpen(false)}
              wishlistIds={state.wishlistIds}
              wishlistProducts={state.wishlistProducts}
              addToCart={state.addToCart}
              toggleWishlist={state.toggleWishlist}
              onAddToBom={(p) => state.addPartToBom(p)}
              onSelectProduct={(p) => {
                state.setIsWishlistOpen(false);
                state.setIsProfileOpen(false);
                state.handleSelectProduct(p);
              }}
            />
          ) : state.isBomOpen ? (
            <StorefrontBomView
              isBomOpen={state.isBomOpen}
              onClose={() => state.setIsBomOpen(false)}
              bomItems={state.bomItems}
              bomSourceFile={state.bomSourceFile}
              isBomLoading={state.isBomLoading}
              isBomMutating={state.isBomMutating}
              bomStatusMessage={state.bomStatusMessage}
              bomEstimatedSubtotal={state.bomEstimatedSubtotal}
              onImportFile={state.importBomFile}
              onImportRawText={state.importRawBomText}
              onAddPart={state.addPartToBom}
              onUpdateQty={state.updateBomQty}
              onRemoveItem={state.removeBomItem}
              onClearBom={state.clearBom}
              onSendToAi={() => {
                state.setIsBomOpen(false);
                state.sendBomToAi(() => state.handleOpenAgent());
              }}
              onAddToCart={state.addToCart}
              onSelectProduct={(p) => {
                state.setIsBomOpen(false);
                state.setIsProfileOpen(false);
                state.handleSelectProduct(p);
              }}
            />
          ) : state.isCheckoutOpen ? (
            <StorefrontCheckoutModal
              isCheckoutOpen={state.isCheckoutOpen}
              onClose={() => state.setIsCheckoutOpen(false)}
              onBackToCart={() => {
                state.setIsCheckoutOpen(false);
                state.setIsCartOpen(true);
              }}
              cart={state.selectedCart}
              cartSubtotal={state.cartSubtotal}
              shippingFee={state.shippingFee}
              orderPlacedSuccess={state.orderPlacedSuccess}
              setOrderPlacedSuccess={state.setOrderPlacedSuccess}
              setIsOrdersOpen={state.setIsOrdersOpen}
              savedAddresses={state.savedAddresses}
              selectedAddressId={state.selectedAddressId}
              setSelectedAddressId={state.setSelectedAddressId}
              isAddressFormOpen={state.isAddressFormOpen}
              setIsAddressFormOpen={state.setIsAddressFormOpen}
              editingAddressId={state.editingAddressId}
              setEditingAddressId={state.setEditingAddressId}
              addressForm={state.addressForm}
              setAddressForm={state.setAddressForm}
              handleGpsAutofill={state.handleGpsAutofill}
              isLocatingGps={state.isLocatingGps}
              gpsStatusText={state.gpsStatusText}
              handleEditAddress={state.handleEditAddress}
              handleDeleteAddress={state.handleDeleteAddress}
              handleSaveAddress={state.handleSaveAddress}
              paymentError={state.paymentError}
              setPaymentError={state.setPaymentError}
              checkoutPaymentMethod={state.checkoutPaymentMethod}
              setCheckoutPaymentMethod={state.setCheckoutPaymentMethod}
              cartTotal={state.cartTotal}
              MERCHANT_VPA={state.MERCHANT_VPA}
              copyVpaToClipboard={state.copyVpaToClipboard}
              copiedVpa={state.copiedVpa}
              isPlacingOrder={state.isPlacingOrder}
              shortPaymentId={state.shortPaymentId}
              paymentTimeRemaining={state.paymentTimeRemaining}
              isPaymentCancelled={state.isPaymentCancelled}
              handleCancelPayment={state.handleCancelPayment}
              handleRazorpayCheckout={state.handleRazorpayCheckout}
              handlePlaceOrder={state.handlePlaceOrder}
            />
          ) : state.isCartOpen ? (
            <StorefrontCartDrawer
              isCartOpen={state.isCartOpen}
              onClose={state.handleCloseCart}
              cart={state.cart}
              selectedCartIds={state.selectedCartIds}
              selectedCart={state.selectedCart}
              toggleCartItemSelection={state.toggleCartItemSelection}
              selectAllCartItems={state.selectAllCartItems}
              updateCartQty={state.updateCartQty}
              moveToFavorites={state.moveToFavorites}
              moveSelectedToFavorites={state.moveSelectedToFavorites}
              wishlistProducts={state.wishlistProducts}
              moveFavoriteToCart={state.moveFavoriteToCart}
              toggleWishlist={state.toggleWishlist}
              cartSubtotal={state.cartSubtotal}
              shippingFee={state.shippingFee}
              cartTotal={state.cartTotal}
              onProceedToCheckout={() => {
                if (state.selectedCart.length === 0) return;
                state.setIsCartOpen(false);
                state.setIsCheckoutOpen(true);
              }}
            />
          ) : state.activeViewMode === 'product' ? (
            state.activeProduct || state.selectedProduct ? (
              <ProductFullPageView
                product={state.activeProduct || state.selectedProduct!}
                onBack={state.handleAppBack}
                onAddToCart={(p, q) => state.addToCart(p, q)}
                onAddToBom={(p, q) => state.addPartToBom(p, q)}
                onToggleWishlist={(p) => state.toggleWishlist(p)}
                isWishlisted={state.wishlistIds.includes((state.activeProduct || state.selectedProduct!).id)}
                onBuyNow={(p, q) => {
                  state.addToCart(p, q);
                  state.setIsCheckoutOpen(false);
                  state.handleOpenCart();
                }}
                onOpenCart={state.handleOpenCart}
                cartCount={totalCartCount}
                onOpenAgent={state.handleOpenAgent}
                allProducts={state.products}
                onSelectProduct={state.handleSelectProduct}
                recentlyViewedProducts={state.recentlyViewedProducts}
              />
            ) : (
              <div className="w-full flex flex-col items-center justify-center py-24 text-text-secondary">
                <span className="inline-flex h-6 w-6 animate-spin rounded-full border-2 border-sky-400 border-t-transparent mb-3" />
                <span className="text-xs font-semibold text-text-secondary uppercase tracking-wider">Loading Component...</span>
              </div>
            )
          ) : state.activeViewMode === 'pcb-services' ? (
            <PcbServicesView
              user={state.user}
              savedAddresses={state.savedAddresses}
              onSignIn={state.handleGoogleSignIn}
              onOrderCreated={(ord) => state.setUserOrders(prev => [ord, ...prev.filter(o => o.orderId !== ord.orderId)])}
              onBack={state.handleAppBack}
            />
          ) : state.activeViewMode === 'category' ? (
            <CategoryFullPageView
              categoryHandle={state.currentCategoryHandle || state.selectedCategoryScreen || 'all'}
              onSelectCategory={state.handleSelectCategory}
              onBack={state.handleAppBack}
              allProducts={state.products}
              onSelectProduct={(p) => state.handleSelectProduct(p)}
              onAddToCart={(p, q) => state.addToCart(p, q)}
              onToggleWishlist={(p) => state.toggleWishlist(p)}
              wishlistIds={state.wishlistIds}
              onOpenCart={state.handleOpenCart}
              cartCount={totalCartCount}
              onOpenAgent={state.handleOpenAgent}
            />
          ) : state.activeViewMode === 'search' ? (
            <SearchFullPageView
              initialQuery={state.searchQuery}
              initialCategory={state.activeCategory}
              onBack={state.handleAppBack}
              onSelectProduct={(p) => state.handleSelectProduct(p)}
              onAddToCart={(p, q) => state.addToCart(p, q)}
              onToggleWishlist={(p) => state.toggleWishlist(p)}
              wishlistIds={state.wishlistIds}
              onOpenAgent={state.handleOpenAgent}
              cartCount={totalCartCount}
              onOpenCart={state.handleOpenCart}
              recentSearches={state.recentSearches}
              onAddRecentSearch={state.addRecentSearch}
              onRemoveRecentSearch={state.removeRecentSearch}
              onClearRecentSearches={state.clearRecentSearches}
            />
          ) : (state.isProfileOpen || state.activeViewMode === 'profile') ? (
            <ProfileFullPageView
              onBack={() => {
                if (state.isProfileOpen) {
                  state.setIsProfileOpen(false);
                  state.setIsProfileAddressEditing(false);
                } else {
                  state.handleAppBack();
                }
              }}
              user={state.user}
              isProfileAddressEditing={state.isProfileAddressEditing}
              setIsProfileAddressEditing={state.setIsProfileAddressEditing}
              editingAddressId={state.editingAddressId}
              setEditingAddressId={state.setEditingAddressId}
              addressForm={state.addressForm}
              setAddressForm={state.setAddressForm}
              handleGpsAutofill={state.handleGpsAutofill}
              isLocatingGps={state.isLocatingGps}
              gpsStatusText={state.gpsStatusText}
              handleSaveAddress={state.handleSaveAddress}
              handleEditAddress={state.handleEditAddress}
              handleDeleteAddress={state.handleDeleteAddress}
              savedAddresses={state.savedAddresses}
              userOrders={state.userOrders}
              wishlistProducts={state.wishlistProducts}
              wishlistIds={state.wishlistIds}
              cart={state.cart}
              handleOpenCart={state.handleOpenCart}
              handleGoogleSignIn={state.handleGoogleSignIn}
              handleSignOut={state.handleSignOut}
              setIsOrdersOpen={state.setIsOrdersOpen}
              setIsWishlistOpen={state.setIsWishlistOpen}
              bomCount={state.bomItems.length}
              onOpenBom={() => state.setIsBomOpen(true)}
            />
          ) : isMobileViewport ? (
            <MobileElectronicsHomeTab
              onBack={() => (onBackToHome ? onBackToHome() : state.navigate('/'))}
              wishlistCount={state.wishlistIds.length}
              wishlistIds={state.wishlistIds}
              cartCount={totalCartCount}
              onOpenWishlist={() => state.setIsWishlistOpen(true)}
              onOpenCart={state.handleOpenCart}
              searchQuery={state.searchQuery}
              setSearchQuery={state.setSearchQuery}
              onExecuteSearch={executeSearch}
              activeCategory={state.activeCategory}
              onSelectCategory={state.handleSelectCategory}
              arcControllerProduct={state.arcControllerProduct}
              shelfArcCustom={state.shelfArcCustom}
              shelfDevBoards={state.shelfDevBoards}
              shelfSensors={state.shelfSensors}
              shelfDisplays={state.shelfDisplays}
              shelfRobotics={state.shelfRobotics}
              recentlyViewedProducts={state.recentlyViewedProducts}
              allProducts={state.products}
              isLoading={state.isLoading || Boolean(state.isCatalogLoading)}
              userName={state.user?.displayName || 'Maker'}
              onSelectProduct={state.handleSelectProduct}
              onAddToCart={state.addToCart}
              onToggleWishlist={state.toggleWishlist}
              onOpenAgent={state.handleOpenAgent}
            />
          ) : (
            <StorefrontHomeContent
              handleSelectCategory={state.handleSelectCategory}
              arcControllerProduct={state.arcControllerProduct}
              handleSelectProduct={state.handleSelectProduct}
              activeCategory={state.activeCategory}
              isHomeView={state.isHomeView}
              recentlyViewedProducts={state.recentlyViewedProducts}
              shelfArcCustom={state.shelfArcCustom}
              shelfDevBoards={state.shelfDevBoards}
              shelfSensors={state.shelfSensors}
              shelfDisplays={state.shelfDisplays}
              shelfRobotics={state.shelfRobotics}
              shelfWireless={state.shelfWireless}
              addToCart={state.addToCart}
              toggleWishlist={state.toggleWishlist}
              wishlistIds={state.wishlistIds}
              handleOpenAgent={state.handleOpenAgent}
              searchQuery={state.searchQuery}
              setSearchQuery={state.setSearchQuery}
              setActiveCategory={state.setActiveCategory}
              activeCategoryItem={state.activeCategoryItem}
              processedProducts={state.processedProducts}
              inStockOnly={state.inStockOnly}
              setInStockOnly={state.setInStockOnly}
              sortBy={state.sortBy}
              setSortBy={state.setSortBy}
              isSortOpen={state.isSortOpen}
              setIsSortOpen={state.setIsSortOpen}
              isLoading={state.isLoading}
              isCatalogLoading={state.isCatalogLoading}
            />
          )}
        </main>

        {state.activeViewMode === 'home' && !isFullScreenFlow && !isMobileViewport && (
          <ArcStoreFooter
            onSelectCategory={(catHandle) => {
              state.handleSelectCategory(catHandle);
              window.scrollTo({ top: 0, behavior: 'instant' });
            }}
            onOpenTracking={() => {
              if (!state.user) state.handleGoogleSignIn();
              else state.setIsOrdersOpen(true);
            }}
          />
        )}
      </div>

      <StorefrontOverlaysHost state={state} />

      <FloatingArcMobileBottomBar
        activeTab={state.mobileNavTab}
        cartCount={totalCartCount}
        lightSurface={isMobileHome}
        onTabPress={(tab) => {
          if (tab === 'agent') {
            if (isArcIDE) {
              window.dispatchEvent(new CustomEvent('arc-open-chat', { detail: { mode: 'extensions' } }));
            } else {
              state.setIsShoppeeOpen(true);
            }
            return;
          }
          state.setMobileNavTab(tab);
          if (tab === 'home') {
            if (state.location.pathname !== '/electronics') {
              state.navigate('/electronics');
            } else {
              state.setSelectedProduct(null);
              state.setSelectedCategoryScreen(null);
              state.setIsSearchPageView(false);
              state.setActiveCategory('all');
              state.setSearchQuery('');
            }
            window.scrollTo({ top: 0, behavior: 'smooth' });
          } else if (tab === 'search') {
            executeSearch(state.searchQuery);
          } else if (tab === 'orders') {
            if (!state.user) state.handleGoogleSignIn();
            else state.setIsOrdersOpen(true);
          } else if (tab === 'profile') {
            state.setIsProfileOpen(true);
          }
        }}
      />
    </div>
  );
};
