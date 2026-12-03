import React from 'react';
import {
  ShoppingCart,
  Trash2,
  Plus,
  Minus,
  ArrowLeft,
  ArrowRight,
  Package,
  Heart,
  Check,
} from 'lucide-react';
import { NormalizedProduct } from '../../../services/ecommerce';
import { CartItem } from './storefrontTypes';

interface StorefrontCartDrawerProps {
  isCartOpen: boolean;
  onClose: () => void;
  cart: CartItem[];
  selectedCartIds: string[];
  selectedCart: CartItem[];
  toggleCartItemSelection: (id: string) => void;
  selectAllCartItems: (selectAll: boolean) => void;
  updateCartQty: (id: string, qty: number) => void;
  moveToFavorites: (item: CartItem) => void;
  moveSelectedToFavorites: () => void;
  wishlistProducts: NormalizedProduct[];
  moveFavoriteToCart: (product: NormalizedProduct) => void;
  toggleWishlist: (product: NormalizedProduct) => void;
  cartSubtotal: number;
  shippingFee: number;
  cartTotal: number;
  onProceedToCheckout: () => void;
}

export const StorefrontCartDrawer: React.FC<StorefrontCartDrawerProps> = ({
  isCartOpen,
  onClose,
  cart,
  selectedCartIds,
  selectedCart,
  toggleCartItemSelection,
  selectAllCartItems,
  updateCartQty,
  moveToFavorites,
  moveSelectedToFavorites,
  wishlistProducts,
  moveFavoriteToCart,
  toggleWishlist,
  cartSubtotal,
  shippingFee,
  cartTotal,
  onProceedToCheckout,
}) => {
  if (!isCartOpen) return null;

  const totalCartUnits = cart.reduce((acc, item) => acc + item.qty, 0);
  const selectedUnits = selectedCart.reduce((acc, item) => acc + item.qty, 0);
  const allSelected = cart.length > 0 && selectedCartIds.length === cart.length;
  const unselectedCount = Math.max(0, cart.length - selectedCart.length);

  return (
    <div className="w-full min-h-screen bg-app text-text-primary font-sans flex flex-col">
      {/* Top Bar */}
      <div className="sticky top-0 z-30 bg-panel px-4 sm:px-8 py-3.5 flex items-center justify-between shadow-card">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-lg bg-card hover:bg-elevated text-text-secondary hover:text-text-primary flex items-center justify-center transition-colors border-0 cursor-pointer shadow-card"
            title="Back to Store"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <h1 className="text-sm sm:text-base font-bold text-text-primary tracking-tight leading-none">
              Shopping Cart
            </h1>
            <span className="text-[11px] text-text-secondary font-medium">
              {selectedCart.length} of {cart.length} items selected ({selectedUnits} {selectedUnits === 1 ? 'unit' : 'units'})
            </span>
          </div>
        </div>

        {/* Step Indicator: 1. Cart -> 2. Checkout */}
        <div className="hidden sm:flex items-center gap-2 text-xs font-semibold">
          <span className="px-2.5 py-1 rounded-lg bg-elevated text-text-primary">
            1. Cart ({totalCartUnits})
          </span>
          <span className="text-text-tertiary">→</span>
          <span className="px-2.5 py-1 rounded-lg bg-card text-text-tertiary">
            2. Checkout
          </span>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-8 py-6 space-y-8">
        {cart.length === 0 ? (
          <div className="p-10 rounded-[12px] bg-card shadow-card flex flex-col items-center justify-center text-center space-y-3 my-4">
            <div className="w-12 h-12 rounded-xl bg-elevated flex items-center justify-center text-text-tertiary">
              <ShoppingCart className="w-6 h-6" />
            </div>
            <p className="text-sm font-bold text-text-primary">Your cart is empty</p>
            <p className="text-xs text-text-secondary">
              {wishlistProducts.length > 0
                ? 'Move items from your Favorites list below or browse the store.'
                : 'Add hardware components from the store to proceed.'}
            </p>
            <button
              type="button"
              onClick={onClose}
              className="mt-2 h-9 px-4 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary text-xs font-semibold transition-colors border-0 cursor-pointer shadow-card"
            >
              Browse Components
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
            {/* Left Column: Selection Bar + Cart Items */}
            <div className="lg:col-span-2 space-y-3">
              {/* Selection Header Bar */}
              <div className="px-4 py-3 rounded-[12px] bg-card shadow-card flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => selectAllCartItems(!allSelected)}
                  className="flex items-center gap-2.5 text-xs font-semibold text-text-primary border-0 bg-transparent cursor-pointer p-0 select-none"
                >
                  <span
                    className={`w-4 h-4 rounded-md flex items-center justify-center transition-colors ${
                      allSelected
                        ? 'bg-primary text-on-primary'
                        : 'bg-elevated text-transparent hover:bg-elevated-hover'
                    }`}
                  >
                    <Check className="w-3 h-3" strokeWidth={3} />
                  </span>
                  <span>
                    {allSelected ? 'Deselect All' : 'Select All'} ({selectedCart.length}/{cart.length})
                  </span>
                </button>

                <div className="flex items-center gap-2">
                  {selectedCart.length > 0 && (
                    <button
                      type="button"
                      onClick={moveSelectedToFavorites}
                      className="h-7 px-2.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors border-0 cursor-pointer"
                      title="Move selected items to Favorites for later"
                    >
                      <Heart className="w-3 h-3" />
                      <span>Move Selected to Favorites</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Cart Item Rows */}
              {cart.map((item) => {
                const isSelected = selectedCartIds.includes(item.id);
                const lineTotal = (item.numericPrice || 0) * (item.qty || 1);
                return (
                  <div
                    key={item.id}
                    className={`p-4 rounded-[12px] bg-card shadow-card flex flex-col sm:flex-row sm:items-center gap-3.5 border-0 transition-opacity ${
                      isSelected ? 'opacity-100' : 'opacity-65'
                    }`}
                  >
                    <div className="flex items-center gap-3 flex-1 min-w-0">
                      {/* Select Checkbox */}
                      <button
                        type="button"
                        onClick={() => toggleCartItemSelection(item.id)}
                        className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 transition-colors border-0 cursor-pointer ${
                          isSelected
                            ? 'bg-primary text-on-primary'
                            : 'bg-elevated text-transparent hover:bg-elevated-hover'
                        }`}
                        title={isSelected ? 'Included in checkout' : 'Excluded from checkout'}
                      >
                        <Check className="w-3.5 h-3.5" strokeWidth={3} />
                      </button>

                      {/* Thumbnail */}
                      <div
                        onClick={() => toggleCartItemSelection(item.id)}
                        className="w-14 h-14 rounded-lg bg-white p-1.5 flex items-center justify-center shrink-0 overflow-hidden cursor-pointer"
                      >
                        {item.image ? (
                          <img
                            src={item.image}
                            alt={item.title}
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <Package className="w-6 h-6 text-slate-400" />
                        )}
                      </div>

                      {/* Title & Unit Price */}
                      <div className="flex-1 min-w-0">
                        <h4
                          onClick={() => toggleCartItemSelection(item.id)}
                          className="text-xs sm:text-sm font-semibold text-text-primary truncate cursor-pointer"
                        >
                          {item.title}
                        </h4>
                        <div className="flex items-center gap-2 mt-0.5">
                          <span className="text-xs text-text-secondary font-mono">
                            ₹{item.numericPrice} each
                          </span>
                          {!isSelected && (
                            <span className="px-1.5 py-0.5 rounded bg-elevated text-[10px] font-semibold text-text-tertiary">
                              Saved in cart
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Controls: Quantity Stepper + Line Total + Move to Favorites + Delete */}
                    <div className="flex items-center justify-between sm:justify-end gap-2.5 pl-8 sm:pl-0">
                      {/* Quantity Stepper */}
                      <div className="flex items-center gap-1 bg-elevated rounded-lg px-1.5 py-1">
                        <button
                          type="button"
                          onClick={() => updateCartQty(item.id, item.qty - 1)}
                          className="w-6 h-6 rounded-md flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-elevated-hover border-0 cursor-pointer bg-transparent transition-colors"
                          title="Decrease Quantity"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="text-xs font-bold text-text-primary px-2 font-mono">
                          {item.qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateCartQty(item.id, item.qty + 1)}
                          className="w-6 h-6 rounded-md flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-elevated-hover border-0 cursor-pointer bg-transparent transition-colors"
                          title="Increase Quantity"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>

                      {/* Line Subtotal */}
                      <div className="text-right min-w-[64px]">
                        <span className="text-xs sm:text-sm font-bold text-text-primary font-mono">
                          ₹{lineTotal.toLocaleString('en-IN')}
                        </span>
                      </div>

                      {/* Move to Favorites Button */}
                      <button
                        type="button"
                        onClick={() => moveToFavorites(item)}
                        className="h-8 px-2.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-[11px] font-semibold inline-flex items-center gap-1 transition-colors border-0 cursor-pointer shrink-0"
                        title="Move to Favorites / Save for Later"
                      >
                        <Heart className="w-3.5 h-3.5" />
                        <span>Favorites</span>
                      </button>

                      {/* Remove Button */}
                      <button
                        type="button"
                        onClick={() => updateCartQty(item.id, 0)}
                        className="w-8 h-8 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-accent-rose flex items-center justify-center transition-colors border-0 cursor-pointer shrink-0"
                        title="Remove Item"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Right Column: Selective Order Summary */}
            <div className="lg:col-span-1 p-5 rounded-[12px] bg-card shadow-card space-y-4 border-0 sticky top-20">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-text-secondary">
                  Order Summary
                </h3>
                <span className="px-2 py-0.5 rounded-md bg-elevated text-[11px] font-mono text-text-secondary">
                  {selectedCart.length} selected
                </span>
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between text-text-secondary">
                  <span>Selected Subtotal ({selectedUnits} {selectedUnits === 1 ? 'item' : 'items'})</span>
                  <span className="text-text-primary font-mono font-semibold">
                    ₹{cartSubtotal.toFixed(2)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-text-secondary">
                  <span>Delivery</span>
                  <span className="text-accent-emerald font-mono font-semibold">
                    {selectedCart.length === 0 ? '—' : shippingFee === 0 ? 'FREE' : `₹${shippingFee}`}
                  </span>
                </div>
                <div className="pt-2.5 border-t border-border-dim flex items-center justify-between text-sm font-bold text-text-primary">
                  <span>Checkout Total</span>
                  <span className="font-mono text-base">₹{cartTotal.toFixed(2)}</span>
                </div>
              </div>

              {unselectedCount > 0 && (
                <div className="p-2.5 rounded-lg bg-elevated text-[11px] text-text-secondary leading-relaxed">
                  {unselectedCount} unselected {unselectedCount === 1 ? 'component' : 'components'} will stay saved in your cart for later.
                </div>
              )}

              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  disabled={selectedCart.length === 0}
                  onClick={onProceedToCheckout}
                  className={`w-full h-10 px-4 rounded-lg font-bold text-xs flex items-center justify-center gap-2 transition-colors border-0 shadow-card ${
                    selectedCart.length === 0
                      ? 'bg-elevated text-text-tertiary cursor-not-allowed'
                      : 'bg-primary hover:bg-primary-hover text-on-primary cursor-pointer'
                  }`}
                >
                  <span>
                    {selectedCart.length === 0
                      ? 'Select Items to Checkout'
                      : `Checkout Selected (${selectedCart.length})`}
                  </span>
                  {selectedCart.length > 0 && <ArrowRight className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full h-9 px-4 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary font-semibold text-xs transition-colors border-0 cursor-pointer"
                >
                  Continue Shopping
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Secondary Mechanism: Favorites / Saved for Later Section */}
        {wishlistProducts.length > 0 && (
          <div className="space-y-3 pt-2">
            <div className="flex items-center justify-between px-1">
              <div className="flex items-center gap-2">
                <Heart className="w-4 h-4 text-text-primary" />
                <h2 className="text-sm font-bold text-text-primary tracking-tight">
                  Favorites & Saved for Later
                </h2>
                <span className="px-2 py-0.5 rounded-md bg-card text-text-secondary text-xs font-mono">
                  {wishlistProducts.length}
                </span>
              </div>
              <span className="text-[11px] text-text-secondary">
                Move items back to Cart anytime to include in checkout
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {wishlistProducts.map((fav) => (
                <div
                  key={fav.id}
                  className="p-3.5 rounded-[12px] bg-card shadow-card flex items-center gap-3.5 border-0"
                >
                  <div className="w-12 h-12 rounded-lg bg-white p-1.5 flex items-center justify-center shrink-0 overflow-hidden">
                    {fav.image ? (
                      <img src={fav.image} alt={fav.title} className="w-full h-full object-contain" />
                    ) : (
                      <Package className="w-5 h-5 text-slate-400" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <h4 className="text-xs font-semibold text-text-primary truncate">
                      {fav.title}
                    </h4>
                    <span className="text-xs font-mono font-bold text-accent-emerald mt-0.5 block">
                      {fav.price || `₹${fav.numericPrice || 0}`}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => moveFavoriteToCart(fav)}
                    className="h-8 px-3 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary text-xs font-semibold inline-flex items-center gap-1.5 transition-colors border-0 cursor-pointer shrink-0"
                    title="Move back to Shopping Cart"
                  >
                    <ShoppingCart className="w-3.5 h-3.5" />
                    <span>Move to Cart</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleWishlist(fav)}
                    className="w-8 h-8 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-accent-rose flex items-center justify-center transition-colors border-0 cursor-pointer shrink-0"
                    title="Remove from Favorites"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
