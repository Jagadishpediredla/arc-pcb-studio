import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  Search, 
  X, 
  Clock, 
  ChevronRight, 
  ShoppingCart, 
  User as UserIcon,
  ArrowLeft 
} from 'lucide-react';
import { NormalizedProduct } from '../../../services/ecommerce';
import { ShoppeeAgentRunningBar, ShoppeeAgentRunningState } from '../shoppee/ShoppeeAgentRunningBar';
import { CartItem, User } from './storefrontTypes';

export const POPULAR_WEB_SEARCHES = [
  'ESP32-S3',
  'BME280 Sensor',
  'Raspberry Pi Pico',
  '0.96 OLED Display',
  'L298N Motor Driver',
  '18650 Battery BMS',
  'HC-SR04 Ultrasonic',
  'Arduino Uno R3',
];

interface StorefrontHeaderProps {
  onLogoClick: () => void;
  onBackToHome?: () => void;
  agentRunningState: ShoppeeAgentRunningState;
  isArcIDE: boolean;
  setIsShoppeeOpen: (val: boolean) => void;
  searchQuery: string;
  setSearchQuery: (val: string) => void;
  isSearchFocused: boolean;
  setIsSearchFocused: (val: boolean) => void;
  onClearCategoryScreen: () => void;
  addRecentSearch: (term: string) => void;
  recentSearches: string[];
  clearRecentSearches: () => void;
  removeRecentSearch: (term: string) => void;
  isSuggestLoading: boolean;
  matchingComponents: NormalizedProduct[];
  handleSelectProduct: (product: NormalizedProduct) => void;
  handleOpenCart: () => void;
  cart: CartItem[];
  user: User | null;
  setIsProfileOpen: (val: boolean) => void;
  onExecuteSearch: (query: string) => void;
}

export const StorefrontHeader: React.FC<StorefrontHeaderProps> = ({
  onLogoClick,
  onBackToHome,
  agentRunningState,
  isArcIDE,
  setIsShoppeeOpen,
  searchQuery,
  setSearchQuery,
  isSearchFocused,
  setIsSearchFocused,
  onClearCategoryScreen,
  addRecentSearch,
  recentSearches,
  clearRecentSearches,
  removeRecentSearch,
  isSuggestLoading,
  matchingComponents,
  handleSelectProduct,
  handleOpenCart,
  cart,
  user,
  setIsProfileOpen,
  onExecuteSearch,
}) => {
  return (
    <header className="sticky top-0 z-40 bg-panel border-none shadow-panel px-3 sm:px-6 py-3.5">
      <div className="w-full flex items-center justify-between gap-4">
        {/* Return Back Icon (Web) and Logo */}
        <div className="flex items-center gap-2 sm:gap-2.5">
          {!isArcIDE && (
            <button
              type="button"
              onClick={onBackToHome || (() => { if (typeof window !== 'undefined') window.location.assign('/'); })}
              className="flex items-center justify-center w-8 h-8 rounded-lg bg-card hover:bg-elevated active:scale-95 text-zinc-400 hover:text-white transition-all border-0 cursor-pointer shadow-sm shrink-0"
              title="Back"
              aria-label="Back"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}

          <div 
            className="flex items-center cursor-pointer select-none"
            onClick={onLogoClick}
            title="Arc Electronics Storefront"
          >
            <img
              src="/brand/arc_electronics_logo_dark.png"
              alt="Arc Electronics"
              className="h-8 sm:h-9 object-contain"
            />
          </div>
        </div>

        {/* Center Area: Shoppee Agent Running Bar (Active) or Search Box */}
        <div className="flex-1 max-w-xl relative flex items-center justify-center">
          {/* Live Animated Shoppee Agent Running Bar */}
          <AnimatePresence>
            {!isArcIDE && agentRunningState.isRunning && (
              <div className="absolute inset-0 flex items-center justify-center z-50 pointer-events-auto">
                <ShoppeeAgentRunningBar
                  state={agentRunningState}
                  onClick={() => setIsShoppeeOpen(true)}
                />
              </div>
            )}
          </AnimatePresence>

          <div className={`w-full transition-all duration-200 ${agentRunningState.isRunning ? 'opacity-0 pointer-events-none scale-95' : 'opacity-100'}`}>
            <div className="relative flex items-center bg-card focus-within:bg-elevated rounded-xl px-3.5 py-2 transition-all border-none shadow-inner z-40">
              <Search className="w-4 h-4 text-slate-400 mr-2.5 shrink-0" />
              <input
                type="text"
                placeholder="Search chips, ESP32, sensors, displays, tools..."
                value={searchQuery}
                onFocus={() => setIsSearchFocused(true)}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    if (e.nativeEvent?.isComposing || e.keyCode === 229) return;
                    const trimmed = searchQuery.trim();
                    if (trimmed) {
                      addRecentSearch(trimmed);
                      onClearCategoryScreen();
                      onExecuteSearch(trimmed);
                    }
                    setIsSearchFocused(false);
                  } else if (e.key === 'Escape') {
                    setIsSearchFocused(false);
                  }
                }}
                className="w-full bg-transparent text-sm text-white placeholder:text-slate-400 focus:outline-none border-none font-medium"
              />
              {searchQuery && (
                <button 
                  onClick={() => setSearchQuery('')}
                  className="p-1 text-slate-400 hover:text-white border-none cursor-pointer bg-transparent"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Interactive Dropdown */}
          <AnimatePresence>
            {isSearchFocused && (
              <>
                {/* Transparent Backdrop to dismiss */}
                <div 
                  className="fixed inset-0 z-40" 
                  onClick={() => setIsSearchFocused(false)} 
                />

                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 10 }}
                  transition={{ duration: 0.15 }}
                  className="absolute top-full left-0 right-0 mt-2 bg-panel rounded-2xl shadow-popup overflow-hidden z-50 border-none"
                >
                  {!searchQuery.trim() ? (
                    /* STATE A: User typed NOTHING -> Show Recent Searches & Trending */
                    <div className="p-4 space-y-4">
                      {recentSearches.length > 0 && (
                        <div>
                          <div className="flex items-center justify-between pb-2 border-b border-border-dim">
                            <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider flex items-center gap-1.5">
                              <Clock className="w-3.5 h-3.5 text-text-secondary" /> Recent Searches
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                clearRecentSearches();
                              }}
                              className="text-[10px] font-semibold text-text-secondary hover:text-accent-rose border-none bg-transparent cursor-pointer transition-colors"
                            >
                              Clear
                            </button>
                          </div>
                          <div className="py-1">
                            {recentSearches.map((term, idx) => (
                              <div
                                key={idx}
                                onClick={() => {
                                  setSearchQuery(term);
                                  addRecentSearch(term);
                                  onClearCategoryScreen();
                                  onExecuteSearch(term);
                                  setIsSearchFocused(false);
                                }}
                                className="w-full px-3 py-2 text-xs font-medium text-text-secondary hover:bg-card hover:text-text-primary rounded-xl transition-all flex items-center justify-between group cursor-pointer"
                              >
                                <span className="flex items-center gap-2.5 min-w-0 truncate">
                                  <Clock className="w-3.5 h-3.5 text-text-secondary group-hover:text-text-secondary shrink-0" />
                                  <span className="truncate">{term}</span>
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    removeRecentSearch(term);
                                  }}
                                  className="p-1 text-text-secondary hover:text-accent-rose border-none bg-transparent cursor-pointer rounded transition-colors"
                                  title="Remove from history"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      <div>
                        <div className="pb-2 border-b border-border-dim">
                          <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider">
                            Popular Hardware
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-2 pt-2">
                          {POPULAR_WEB_SEARCHES.map((tag, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => {
                                setSearchQuery(tag);
                                addRecentSearch(tag);
                                onClearCategoryScreen();
                                onExecuteSearch(tag);
                                setIsSearchFocused(false);
                              }}
                              className="px-3.5 py-1.5 rounded-xl bg-card hover:bg-elevated-hover text-xs font-medium text-text-secondary hover:text-text-primary transition-all border-none cursor-pointer shadow-sm"
                            >
                              {tag}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                    /* STATE B: User is TYPING -> Show Direct Live Matching Components */
                    <div className="p-3">
                      <div className="flex items-center justify-between px-2 pb-2 border-b border-border-dim">
                        <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider flex items-center gap-2">
                          Top Matches
                          {isSuggestLoading && (
                            <span className="text-[10px] font-medium normal-case tracking-normal text-sky-400">Searching...</span>
                          )}
                        </span>
                        <span className="text-[10px] text-text-secondary font-mono">{matchingComponents.length} items</span>
                      </div>

                      {matchingComponents.length > 0 ? (
                        <div className="py-1 space-y-1">
                          {matchingComponents.map(item => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => {
                                addRecentSearch(item.title.slice(0, 30));
                                setIsSearchFocused(false);
                                handleSelectProduct(item);
                              }}
                              className="w-full text-left p-2 rounded-xl hover:bg-card transition-all flex items-center gap-3 group border-none bg-transparent cursor-pointer"
                            >
                              <img
                                src={item.image}
                                alt={item.title}
                                className="w-10 h-10 object-contain rounded-lg bg-white p-1 shrink-0"
                              />
                              <div className="flex-1 min-w-0">
                                <p className="text-xs font-semibold text-text-primary group-hover:text-text-primary truncate">
                                  {item.title}
                                </p>
                                <div className="flex items-center gap-2 mt-0.5">
                                  <span className="text-xs font-bold text-primary-bright">{item.price}</span>
                                  <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${
                                    item.inStock ? 'bg-emerald-500/10 text-emerald-400' : 'bg-rose-500/10 text-rose-400'
                                  }`}>
                                    {item.inStock ? 'In Stock' : 'Out of Stock'}
                                  </span>
                                </div>
                              </div>
                              <ChevronRight className="w-4 h-4 text-text-secondary group-hover:text-text-secondary shrink-0" />
                            </button>
                          ))}

                          <button
                            type="button"
                            onClick={() => {
                              addRecentSearch(searchQuery);
                              onExecuteSearch(searchQuery);
                              setIsSearchFocused(false);
                            }}
                            className="w-full text-center py-2.5 mt-1 rounded-xl bg-card hover:bg-elevated-hover text-xs font-semibold text-primary-bright transition-all border-none cursor-pointer flex items-center justify-center gap-2"
                          >
                            <Search className="w-3.5 h-3.5" />
                            <span>Search full catalog for "{searchQuery}"</span>
                          </button>
                        </div>
                      ) : (
                        <div className="py-6 text-center">
                          <p className="text-xs text-text-secondary">No instant preview for "{searchQuery}"</p>
                          <button
                            type="button"
                            onClick={() => {
                              addRecentSearch(searchQuery);
                              onExecuteSearch(searchQuery);
                              setIsSearchFocused(false);
                            }}
                            className="mt-2 px-4 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-white text-xs font-semibold border-none cursor-pointer"
                          >
                            Search catalog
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

        {/* Header Action Buttons */}
        <div className="flex items-center gap-2 sm:gap-3">
          {/* Cart Button */}
          <button
            type="button"
            onClick={handleOpenCart}
            className="relative px-3.5 py-2 rounded-xl bg-card hover:bg-elevated text-text-primary text-xs font-semibold flex items-center gap-2 transition-all border-none cursor-pointer shadow-sm select-none"
          >
            <ShoppingCart className="w-4 h-4 text-emerald-400" />
            <span className="hidden sm:inline font-bold">Cart</span>
            {cart.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-emerald-400 text-black text-[10px] font-black leading-none">
                {cart.reduce((a, b) => a + b.qty, 0)}
              </span>
            )}
          </button>

          {/* User Profile / Account Button */}
          {user ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsSearchFocused(false);
                window.dispatchEvent(new CustomEvent('arc-navigate-profile'));
              }}
              className="flex items-center gap-2 p-1 rounded-xl bg-card hover:bg-elevated border-none cursor-pointer transition-all shadow-sm"
              title="Customer Profile & Account"
            >
              {user.photoURL ? (
                <img src={user.photoURL} alt={user.displayName || 'User'} className="w-7 h-7 rounded-lg object-cover" />
              ) : (
                <div className="w-7 h-7 rounded-lg bg-sky-500 text-black flex items-center justify-center font-bold text-xs">
                  {(user.displayName || user.email || 'U')[0].toUpperCase()}
                </div>
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsSearchFocused(false);
                window.dispatchEvent(new CustomEvent('arc-navigate-profile'));
              }}
              className="h-9 px-3.5 rounded-xl bg-card hover:bg-elevated text-text-primary text-xs font-semibold flex items-center gap-1.5 transition-all border-none cursor-pointer shadow-sm select-none"
              title="Account"
            >
              <UserIcon className="w-3.5 h-3.5 text-slate-400" />
              <span>Account</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
