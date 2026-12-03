import React from 'react';
import { isArcIDE } from '../../../services/ecommerce';
import { ShoppeeFloatingAgent } from '../shoppee/ShoppeeFloatingAgent';
import { ShoppeeAgentRunningBar } from '../shoppee/ShoppeeAgentRunningBar';
import { useStorefrontState } from './useStorefrontState';

type StorefrontState = ReturnType<typeof useStorefrontState>;

export const StorefrontOverlaysHost: React.FC<{ state: StorefrontState }> = ({ state }) => (
  <>
    {!isArcIDE && (state.activeViewMode === 'product' || state.activeViewMode === 'category') && state.agentRunningState.isRunning && (
      <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 pointer-events-auto">
        <ShoppeeAgentRunningBar state={state.agentRunningState} onClick={() => state.setIsShoppeeOpen(true)} />
      </div>
    )}

    {!isArcIDE && (
      <ShoppeeFloatingAgent
        cart={state.cart}
        onUpdateCart={(next) => state.setCart(next)}
        onOpenCartModal={() => {
          state.setIsCheckoutOpen(false);
          state.setIsOrdersOpen(false);
          state.setIsWishlistOpen(false);
          state.setIsProfileOpen(false);
          state.setIsCartOpen(true);
        }}
        onOpenCheckoutModal={() => {
          state.setIsCartOpen(false);
          state.setIsOrdersOpen(false);
          state.setIsWishlistOpen(false);
          state.setIsProfileOpen(false);
          state.setIsCheckoutOpen(true);
        }}
        onSelectProduct={(p) => {
          state.setIsCartOpen(false);
          state.setIsCheckoutOpen(false);
          state.setIsOrdersOpen(false);
          state.setIsWishlistOpen(false);
          state.setIsProfileOpen(false);
          state.handleSelectProduct(p);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onAgentStateChange={state.setAgentRunningState}
        isOpenControlled={state.isShoppeeOpen}
        onToggleOpen={state.setIsShoppeeOpen}
        attachedProduct={state.attachedShoppeeProduct}
        onClearAttachedProduct={() => state.setAttachedShoppeeProduct(null)}
      />
    )}
  </>
);
