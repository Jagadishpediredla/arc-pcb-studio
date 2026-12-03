import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  ChevronLeft, 
  ArrowUpDown, 
  RefreshCw, 
  Package 
} from 'lucide-react';
import { NormalizedProduct, SHOPIFY_SORT_OPTIONS } from '../../../services/ecommerce';
import { HeroBannerSlider } from '../HeroBannerSlider';
import { CategoryRibbon } from '../CategoryRibbon';
import { ArcServicesRibbon } from '../ArcServicesRibbon';
import { HomeCategoryShelf } from '../HomeCategoryShelf';
import { ElectronicsProductGridCard } from '../ElectronicsProductGridCard';
import { StorefrontShelfSkeleton } from './StorefrontSkeleton';

interface StorefrontHomeContentProps {
  handleSelectCategory: (catHandle: string) => void;
  arcControllerProduct: NormalizedProduct;
  handleSelectProduct: (product: NormalizedProduct) => void;
  activeCategory: string;
  isHomeView: boolean;
  recentlyViewedProducts: NormalizedProduct[];
  shelfArcCustom: NormalizedProduct[];
  shelfDevBoards: NormalizedProduct[];
  shelfSensors: NormalizedProduct[];
  shelfDisplays: NormalizedProduct[];
  shelfRobotics: NormalizedProduct[];
  shelfWireless: NormalizedProduct[];
  addToCart: (product: NormalizedProduct, quantity?: number) => void;
  toggleWishlist: (product: NormalizedProduct) => void;
  wishlistIds: string[];
  handleOpenAgent: (product?: NormalizedProduct) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  setActiveCategory: (cat: string) => void;
  activeCategoryItem?: { title: string };
  processedProducts: NormalizedProduct[];
  inStockOnly: boolean;
  setInStockOnly: (val: boolean) => void;
  sortBy: string;
  setSortBy: (sort: string) => void;
  isSortOpen: boolean;
  setIsSortOpen: (val: boolean) => void;
  isLoading: boolean;
  isCatalogLoading?: boolean;
}

export const StorefrontHomeContent: React.FC<StorefrontHomeContentProps> = ({
  handleSelectCategory,
  arcControllerProduct,
  handleSelectProduct,
  activeCategory,
  isHomeView,
  recentlyViewedProducts,
  shelfArcCustom,
  shelfDevBoards,
  shelfSensors,
  shelfDisplays,
  shelfRobotics,
  shelfWireless,
  addToCart,
  toggleWishlist,
  wishlistIds,
  handleOpenAgent,
  searchQuery,
  setSearchQuery,
  setActiveCategory,
  activeCategoryItem,
  processedProducts,
  inStockOnly,
  setInStockOnly,
  sortBy,
  setSortBy,
  isSortOpen,
  setIsSortOpen,
  isLoading,
  isCatalogLoading,
}) => {
  const hasShelvesData = (
    shelfArcCustom.length > 0 ||
    shelfDevBoards.length > 0 ||
    shelfSensors.length > 0 ||
    shelfDisplays.length > 0 ||
    shelfRobotics.length > 0 ||
    shelfWireless.length > 0
  );

  return (
    <>
      {/* 4 AUTO-SCROLLING BANNERS */}
      <HeroBannerSlider
        onSelectCategory={handleSelectCategory}
        onSelectProduct={() => {
          handleSelectProduct(arcControllerProduct);
        }}
      />

      {/* 14 REAL CATEGORY CARDS RIBBON */}
      <CategoryRibbon
        selectedCategory={activeCategory}
        onSelectCategory={handleSelectCategory}
      />

      {/* DEDICATED HORIZONTAL ARC SERVICES TAB RIBBON */}
      <ArcServicesRibbon
        selectedService={activeCategory}
        onSelectService={handleSelectCategory}
      />

      {/* HOME VIEW: CURATED HORIZONTAL CATEGORY SHELVES */}
      {isHomeView ? (
        <div className="space-y-4 sm:space-y-5 py-1">
          {/* LAST VISITED - ALWAYS SHOWN FROM CACHE (INSTANT 0MS) */}
          {recentlyViewedProducts.length > 0 && (
            <HomeCategoryShelf
              title="Last Visited"
              subtitle="Recently viewed components & modules"
              viewAllText=""
              categoryHandle="last-visited"
              products={recentlyViewedProducts}
              onSelectCategory={() => {}}
              onSelectProduct={(p) => handleSelectProduct(p)}
              onAddToCart={(p, q) => addToCart(p, q)}
              onToggleWishlist={(p) => toggleWishlist(p)}
              wishlistIds={wishlistIds}
              onOpenAgent={handleOpenAgent}
            />
          )}

          {!hasShelvesData ? (
            <div className="space-y-4 sm:space-y-5 py-1">
              <StorefrontShelfSkeleton titleWidth="w-56" />
              <StorefrontShelfSkeleton titleWidth="w-48" />
              <StorefrontShelfSkeleton titleWidth="w-52" />
            </div>
          ) : (
            <>
              {/* Shelf 1: Arc Custom Components */}
              <HomeCategoryShelf
                title="Arc Custom Components"
                subtitle="Official Arc controllers, ESP32-S3, STM32, and high-performance embedded platforms."
                viewAllText="View all Custom Components →"
                categoryHandle="arc-products"
                products={shelfArcCustom}
                onSelectCategory={handleSelectCategory}
                onSelectProduct={(p) => handleSelectProduct(p)}
                onAddToCart={(p, q) => addToCart(p, q)}
                onToggleWishlist={(p) => toggleWishlist(p)}
                wishlistIds={wishlistIds}
                onOpenAgent={handleOpenAgent}
              />

          {/* Shelf 2: Development Boards */}
          <HomeCategoryShelf
            title="Development Boards"
            subtitle="Raspberry Pi, Arduino, ESP32-S3, and high-speed microcontroller platforms."
            viewAllText="View all Development Boards →"
            categoryHandle="development-boards"
            products={shelfDevBoards}
            onSelectCategory={handleSelectCategory}
            onSelectProduct={(p) => handleSelectProduct(p)}
            onAddToCart={(p, q) => addToCart(p, q)}
            onToggleWishlist={(p) => toggleWishlist(p)}
            wishlistIds={wishlistIds}
            onOpenAgent={handleOpenAgent}
          />

          {/* Shelf 3: Sensors */}
          <HomeCategoryShelf
            title="Sensors"
            subtitle="Calibrated environmental, IMU motion tracking, optical, and acoustic modules."
            viewAllText="View all Sensors →"
            categoryHandle="sensors"
            products={shelfSensors}
            onSelectCategory={handleSelectCategory}
            onSelectProduct={(p) => handleSelectProduct(p)}
            onAddToCart={(p, q) => addToCart(p, q)}
            onToggleWishlist={(p) => toggleWishlist(p)}
            wishlistIds={wishlistIds}
            onOpenAgent={handleOpenAgent}
          />

          {/* Shelf 4: Displays */}
          <HomeCategoryShelf
            title="Displays"
            subtitle="OLED, TFT touch screens, LCD graphics, and e-paper modules."
            viewAllText="View all Displays →"
            categoryHandle="displays"
            products={shelfDisplays}
            onSelectCategory={handleSelectCategory}
            onSelectProduct={(p) => handleSelectProduct(p)}
            onAddToCart={(p, q) => addToCart(p, q)}
            onToggleWishlist={(p) => toggleWishlist(p)}
            wishlistIds={wishlistIds}
            onOpenAgent={handleOpenAgent}
          />

          {/* Shelf 5: Robotics & Motors */}
          <HomeCategoryShelf
            title="Robotics & Motors"
            subtitle="Stepper motors, motor drivers, robotics chassis, and high-torque actuators."
            viewAllText="View all Robotics →"
            categoryHandle="robotics"
            products={shelfRobotics}
            onSelectCategory={handleSelectCategory}
            onSelectProduct={(p) => handleSelectProduct(p)}
            onAddToCart={(p, q) => addToCart(p, q)}
            onToggleWishlist={(p) => toggleWishlist(p)}
            wishlistIds={wishlistIds}
            onOpenAgent={handleOpenAgent}
          />

          {/* Shelf 6: Wireless & IoT */}
          <HomeCategoryShelf
            title="Wireless & IoT"
            subtitle="Wi-Fi 6, Bluetooth 5.4, LoRa RF transceivers, and GPS location modules."
            viewAllText="View all Wireless →"
            categoryHandle="wireless-iot"
            products={shelfWireless}
            onSelectCategory={handleSelectCategory}
            onSelectProduct={(p) => handleSelectProduct(p)}
            onAddToCart={(p, q) => addToCart(p, q)}
            onToggleWishlist={(p) => toggleWishlist(p)}
            wishlistIds={wishlistIds}
            onOpenAgent={handleOpenAgent}
          />
            </>
          )}
        </div>
      ) : (
        /* CATALOG / SEARCH VIEW: DEDICATED RESULTS CANVAS */
        <div className="space-y-4">
          {/* Department / Search Title Banner */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-card p-4 sm:p-5 rounded-2xl border-none shadow-card">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setActiveCategory('all');
                  setSearchQuery('');
                }}
                className="px-3 py-1.5 rounded-xl bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-xs font-semibold flex items-center gap-1.5 transition-colors border-none cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Back to Store Home</span>
              </button>
              <div>
                <h2 className="text-base sm:text-lg font-bold text-white tracking-tight">
                  {searchQuery ? `Search: "${searchQuery}"` : (activeCategoryItem?.title || activeCategory.replace(/-/g, ' ').toUpperCase())}
                </h2>
                <p className="text-xs text-slate-400">
                  Showing <strong className="text-white font-mono">{processedProducts.length}</strong> verified components
                </p>
              </div>
            </div>

            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-xs font-semibold text-rose-400 hover:text-rose-300 transition-colors border-none bg-transparent cursor-pointer self-start sm:self-auto"
              >
                Clear search
              </button>
            )}
          </div>

          {/* Toolbar: In-Stock Toggle, Sorting */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-panel p-3 rounded-2xl border-none shadow-card">
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2 px-3 py-1 rounded-lg bg-cyan-500/10 text-primary-bright text-xs font-semibold border-none">
                
                <span>Arc Verified Hardware</span>
                <span className="text-[10px] text-cyan-400/60 hidden sm:inline">| Express Dispatch</span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {/* In Stock Only Pill */}
              <button
                onClick={() => setInStockOnly(!inStockOnly)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all border-none cursor-pointer ${
                  inStockOnly
                    ? 'bg-emerald-500/20 text-emerald-300 font-semibold'
                    : 'bg-bg-hover text-text-secondary hover:text-text-primary'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${inStockOnly ? 'bg-emerald-400' : 'bg-zinc-600'}`} />
                <span>In Stock</span>
              </button>

              {/* Shopify Sort Dropdown */}
              <div className="relative">
                <button
                  onClick={() => setIsSortOpen(!isSortOpen)}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-bg-hover hover:bg-bg-hover text-xs font-medium text-text-secondary hover:text-text-primary transition-all border-none cursor-pointer"
                >
                  <span>
                    {SHOPIFY_SORT_OPTIONS.find(o => o.id === sortBy)?.label || 'Sort'}
                  </span>
                  <ArrowUpDown className="w-3.5 h-3.5 text-text-secondary" />
                </button>

                <AnimatePresence>
                  {isSortOpen && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={() => setIsSortOpen(false)} />
                      <motion.div
                        initial={{ opacity: 0, y: 6, scale: 0.95 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 6, scale: 0.95 }}
                        className="absolute right-0 top-full mt-1.5 w-52 bg-panel rounded-xl shadow-card p-1.5 z-50 border-none"
                      >
                        {SHOPIFY_SORT_OPTIONS.map((opt) => (
                          <button
                            key={opt.id}
                            onClick={() => {
                              setSortBy(opt.id);
                              setIsSortOpen(false);
                            }}
                            className={`w-full text-left px-3 py-2 rounded-lg text-xs font-medium transition-all border-none cursor-pointer ${
                              sortBy === opt.id
                                ? 'bg-bg-hover text-text-primary font-semibold'
                                : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </motion.div>
                    </>
                  )}
                </AnimatePresence>
              </div>
            </div>
          </div>

          {/* Full Responsive Product Grid */}
          {isLoading ? (
            <div className="grid gap-3.5 sm:gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))' }}>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((idx) => (
                <div
                  key={idx}
                  className="rounded-2xl bg-card p-3 flex flex-col justify-between shadow-card border-none select-none"
                >
                  <div>
                    <div className="w-full h-36 rounded-xl bg-elevated animate-pulse" />
                    <div className="mt-3 space-y-2">
                      <div className="h-3 w-16 rounded bg-elevated animate-pulse" />
                      <div className="h-4 w-5/6 rounded bg-elevated animate-pulse" />
                      <div className="h-3.5 w-3/5 rounded bg-elevated animate-pulse" />
                    </div>
                  </div>
                  <div className="mt-4 pt-3 flex items-center justify-between">
                    <div className="h-5 w-20 rounded bg-elevated animate-pulse" />
                    <div className="h-8 w-8 rounded-lg bg-elevated animate-pulse" />
                  </div>
                </div>
              ))}
            </div>
          ) : processedProducts.length === 0 ? (
            <div className="h-80 flex flex-col items-center justify-center space-y-3 text-center">
              <Package className="w-10 h-10 text-text-secondary" />
              <p className="text-sm font-semibold text-text-secondary">No components found</p>
              <p className="text-xs text-text-secondary">Try searching with a broader keyword like "ESP32", "Sensor", or "OLED"</p>
            </div>
          ) : (
            <div className="grid gap-3.5 sm:gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))' }}>
              {processedProducts.map((p) => (
                <ElectronicsProductGridCard
                  key={p.id}
                  product={p}
                  isWishlisted={wishlistIds.includes(p.id)}
                  onSelectProduct={handleSelectProduct}
                  onAddToCart={(item, q) => addToCart(item, q)}
                  onToggleWishlist={toggleWishlist}
                  onOpenAgent={handleOpenAgent}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
};
