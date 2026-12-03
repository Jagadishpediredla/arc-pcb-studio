import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ShoppeeChatView } from './ShoppeeChatView';
import { NormalizedProduct } from '../../../services/ecommerce';
import { ShoppeeAgentRunningState } from './ShoppeeAgentRunningBar';
import { ShoppeeTagIcon } from '../ShoppeeTagIcon';

interface ShoppeeFloatingAgentProps {
  cart: any[];
  onUpdateCart: (nextCart: any[]) => void;
  onOpenCartModal: () => void;
  onOpenCheckoutModal: () => void;
  onSelectProduct?: (product: NormalizedProduct) => void;
  onAgentStateChange?: (state: ShoppeeAgentRunningState) => void;
  isOpenControlled?: boolean;
  onToggleOpen?: (open: boolean) => void;
  attachedProduct?: NormalizedProduct | null;
  onClearAttachedProduct?: () => void;
}

export const ShoppeeFloatingAgent: React.FC<ShoppeeFloatingAgentProps> = ({
  cart,
  onUpdateCart,
  onOpenCartModal,
  onOpenCheckoutModal,
  onSelectProduct,
  onAgentStateChange,
  isOpenControlled,
  onToggleOpen,
  attachedProduct,
  onClearAttachedProduct,
}) => {
  const [internalIsOpen, setInternalIsOpen] = useState(false);
  const isOpen = isOpenControlled !== undefined ? isOpenControlled : internalIsOpen;
  const setIsOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    const val = typeof next === 'function' ? next(isOpen) : next;
    setInternalIsOpen(val);
    if (onToggleOpen) onToggleOpen(val);
  };

  const [isExpandedFull, setIsExpandedFull] = useState(false);

  return (
    <AnimatePresence>
      {/* ── 1. COLLAPSED FLOATING LAUNCHER (CIRCULAR BALL WITH SOFT AMBIENT GLOW) ── */}
      {!isOpen && (
        <motion.div
          key="shoppee-launcher-ball"
          initial={{ scale: 0.3, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.3, opacity: 0, transition: { duration: 0.15 } }}
          transition={{ type: 'spring', damping: 22, stiffness: 350 }}
          className="fixed bottom-6 right-6 z-50 origin-bottom-right"
        >
          <button
            type="button"
            onClick={() => setIsOpen(true)}
            className="w-13 h-13 sm:w-14 sm:h-14 rounded-full bg-[#161B24] flex items-center justify-center cursor-pointer border-none shadow-[0_0_24px_rgba(245,158,11,0.4),0_10px_25px_rgba(0,0,0,0.6)] hover:shadow-[0_0_32px_rgba(245,158,11,0.6),0_12px_30px_rgba(0,0,0,0.8)] hover:scale-105 transition-all duration-300 overflow-hidden p-2.5"
            title="Open Shoppee Agent"
          >
            <ShoppeeTagIcon size={32} />
          </button>
        </motion.div>
      )}

      {/* ── 2. OPEN FLOATING CHAT PANEL ── */}
      {isOpen && (
        <motion.div
          key="shoppee-chat-panel"
          style={{ transformOrigin: 'calc(100% - 28px) calc(100% - 28px)' }}
          initial={{ opacity: 0, scale: 0.1, y: 16, x: 16 }}
          animate={{ opacity: 1, scale: 1, y: 0, x: 0 }}
          exit={{ 
            opacity: 0, 
            scale: 0.1, 
            y: 16, 
            x: 16, 
            transition: { duration: 0.24, ease: [0.4, 0, 0.2, 1] } 
          }}
          transition={{ type: 'spring', damping: 26, stiffness: 320 }}
          className={`fixed bottom-6 right-6 z-50 bg-panel rounded-[22px] shadow-popup flex flex-col overflow-hidden border-none transition-[width,height] duration-300 ${
            isExpandedFull
              ? 'w-[780px] max-w-[calc(100vw-32px)] h-[86vh]'
              : 'w-[450px] max-w-[calc(100vw-32px)] h-[600px] max-h-[calc(100vh-80px)]'
          }`}
          onWheel={(e) => e.stopPropagation()}
          onTouchMove={(e) => e.stopPropagation()}
        >
          <ShoppeeChatView
            embedded={false}
            cart={cart}
            onUpdateCart={onUpdateCart}
            onOpenCartModal={onOpenCartModal}
            onOpenCheckoutModal={onOpenCheckoutModal}
            onSelectProduct={onSelectProduct}
            onAgentStateChange={onAgentStateChange}
            attachedProduct={attachedProduct}
            onClearAttachedProduct={onClearAttachedProduct}
            onClose={() => setIsOpen(false)}
            onToggleMaximize={() => setIsExpandedFull(!isExpandedFull)}
            isExpandedFull={isExpandedFull}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
};
