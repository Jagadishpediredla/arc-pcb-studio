import React from 'react';
import { Heart, ShoppingCart, Trash2, ArrowLeft, ClipboardPlus } from 'lucide-react';
import { NormalizedProduct } from '../../../services/ecommerce';

interface StorefrontWishlistDrawerProps {
  isWishlistOpen: boolean;
  onClose: () => void;
  wishlistIds: string[];
  wishlistProducts: NormalizedProduct[];
  addToCart: (product: NormalizedProduct) => void;
  toggleWishlist: (product: NormalizedProduct) => void;
  onAddToBom?: (product: NormalizedProduct) => void;
  onSelectProduct?: (product: NormalizedProduct) => void;
}

export const StorefrontWishlistDrawer: React.FC<StorefrontWishlistDrawerProps> = ({
  isWishlistOpen,
  onClose,
  wishlistIds,
  wishlistProducts,
  addToCart,
  toggleWishlist,
  onAddToBom,
  onSelectProduct,
}) => {
  if (!isWishlistOpen) return null;

  return (
    <div className="w-full min-h-screen bg-app text-text-primary font-sans flex flex-col">
      {/* Top Bar */}
      <div className="sticky top-0 z-30 bg-panel px-4 sm:px-8 py-3.5 flex items-center justify-between shadow-card">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg bg-card hover:bg-elevated text-text-secondary hover:text-text-primary flex items-center justify-center transition-colors border-0 cursor-pointer"
            title="Back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="flex items-center gap-2">
            <Heart className="w-4 h-4 text-text-primary" />
            <h1 className="text-sm sm:text-base font-bold text-text-primary tracking-tight">
              Favorites
            </h1>
            <span className="px-2 py-0.5 rounded-md bg-card text-text-secondary text-xs font-mono">
              {wishlistIds.length}
            </span>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-8 py-6">
        {wishlistIds.length === 0 ? (
          <div className="p-10 rounded-[12px] bg-card shadow-card flex flex-col items-center justify-center space-y-3 text-center my-6">
            <div className="w-12 h-12 rounded-xl bg-elevated flex items-center justify-center text-text-tertiary">
              <Heart className="w-6 h-6" />
            </div>
            <p className="text-sm font-bold text-text-primary">No Favorites</p>
            <button
              type="button"
              onClick={onClose}
              className="mt-1 h-9 px-4 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary text-xs font-semibold transition-colors border-0 cursor-pointer shadow-card"
            >
              Browse Catalog
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {wishlistProducts.map((item) => (
              <div key={item.id} className="flex items-center gap-4 bg-card p-4 rounded-[12px] shadow-card border-0">
                <button
                  type="button"
                  onClick={() => onSelectProduct?.(item)}
                  className="w-14 h-14 rounded-lg bg-white p-1.5 flex items-center justify-center shrink-0 border-0 cursor-pointer"
                >
                  <img src={item.image} alt={item.title} className="max-w-full max-h-full object-contain" />
                </button>
                <div className="flex-1 min-w-0">
                  <button
                    type="button"
                    onClick={() => onSelectProduct?.(item)}
                    className="text-left text-xs sm:text-sm font-semibold text-text-primary hover:text-primary-bright truncate block w-full bg-transparent border-0 p-0 cursor-pointer"
                  >
                    {item.title}
                  </button>
                  <span className="text-xs text-emerald-400 font-mono font-bold mt-0.5 block">{item.price}</span>
                </div>
                {onAddToBom && (
                  <button
                    type="button"
                    onClick={() => onAddToBom(item)}
                    className="h-8 px-3 rounded-lg bg-panel hover:bg-elevated text-text-secondary hover:text-text-primary text-xs font-semibold inline-flex items-center gap-1.5 transition-colors border-0 cursor-pointer shrink-0"
                  >
                    <ClipboardPlus className="w-3.5 h-3.5" />
                    <span>BOM</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    addToCart(item);
                    toggleWishlist(item);
                  }}
                  className="h-8 px-3 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary text-xs font-semibold inline-flex items-center gap-1.5 transition-colors border-0 cursor-pointer shrink-0"
                >
                  <ShoppingCart className="w-3.5 h-3.5" />
                  <span>Add to Cart</span>
                </button>
                <button
                  type="button"
                  onClick={() => toggleWishlist(item)}
                  className="w-8 h-8 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-rose-400 flex items-center justify-center transition-colors border-0 cursor-pointer shrink-0"
                  title="Remove"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
