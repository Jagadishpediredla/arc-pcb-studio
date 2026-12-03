import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';

export interface AgentRunningItem {
  id: string;
  title: string;
  image?: string;
  icon?: string;
}

export interface ShoppeeAgentRunningState {
  isRunning: boolean;
  actionName: string;
  items: AgentRunningItem[];
  activeItemIndex: number;
}

interface ShoppeeAgentRunningBarProps {
  state: ShoppeeAgentRunningState;
  onClick?: () => void;
  className?: string;
}

// High-quality hardware fallback thumbnails in case live network product has no image yet
const HARDWARE_FALLBACK_IMAGES = [
  'https://images.unsplash.com/photo-1518770660439-4636190af475?auto=format&fit=crop&w=120&q=80', // ESP32
  'https://images.unsplash.com/photo-1555680202-c86f0e12f086?auto=format&fit=crop&w=120&q=80', // Sensor
  'https://images.unsplash.com/photo-1608564697071-ddf911d81370?auto=format&fit=crop&w=120&q=80', // Dev Board
];

export const ShoppeeAgentRunningBar: React.FC<ShoppeeAgentRunningBarProps> = ({
  state,
  onClick,
  className = ''
}) => {
  const { isRunning, actionName, items, activeItemIndex } = state;

  // Internal rotation index to cycle highlight if multiple items are displayed
  const [cycleIndex, setCycleIndex] = useState(0);

  useEffect(() => {
    if (!isRunning || items.length <= 1) return;
    const interval = setInterval(() => {
      setCycleIndex((prev) => (prev + 1) % items.length);
    }, 1800);
    return () => clearInterval(interval);
  }, [isRunning, items.length]);

  const displayItems = items.length > 0 ? items.slice(-4) : [
    { id: 'esp32_default', title: 'ESP32', image: HARDWARE_FALLBACK_IMAGES[0] },
    { id: 'sensor_default', title: 'Sensor', image: HARDWARE_FALLBACK_IMAGES[1] },
    { id: 'board_default', title: 'Microcontroller', image: HARDWARE_FALLBACK_IMAGES[2] },
  ];

  const currentHighlight = activeItemIndex >= 0 && activeItemIndex < displayItems.length
    ? activeItemIndex
    : cycleIndex % displayItems.length;

  return (
    <motion.div
      initial={{ opacity: 0, y: -6, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -6, scale: 0.96 }}
      transition={{ duration: 0.22, ease: 'easeOut' }}
      onClick={onClick}
      className={`px-3.5 py-1.5 rounded-full bg-card shadow-card flex items-center gap-2.5 sm:gap-3 cursor-pointer select-none border-none transition-transform hover:scale-[1.02] ${className}`}
      title="Click to open Shoppee AI Agent dialogue"
    >
      {/* ── 1. LEFT SIDE: Glowing Pulsing Dot + Status Text ── */}
      <div className="flex items-center gap-1.5 shrink-0">
        <motion.span
          animate={{ scale: [1, 1.35, 1], opacity: [0.6, 1, 0.6] }}
          transition={{ duration: 1.2, repeat: Infinity, ease: 'easeInOut' }}
          className="w-2 h-2 rounded-full bg-emerald-400 shrink-0 shadow-[0_0_8px_rgba(52,211,153,0.8)]"
        />
        <span className="text-[11px] font-bold text-text-primary tracking-tight whitespace-nowrap">
          Shopee Agent Running
        </span>
      </div>

      {/* ── 2. MIDDLE: Animated Component & Tool Thumbnails (Moving Rightwards) ── */}
      <div className="flex items-center gap-1.5 pl-2 border-l border-border-dim shrink-0 overflow-hidden">
        <AnimatePresence initial={false} mode="popLayout">
          {displayItems.map((item, idx) => {
            const isCurrent = idx === currentHighlight;
            const imgSrc = item.image || HARDWARE_FALLBACK_IMAGES[idx % HARDWARE_FALLBACK_IMAGES.length];

            return (
              <motion.div
                key={item.id || idx}
                layout
                initial={{ opacity: 0, x: -14, scale: 0.8 }}
                animate={{
                  opacity: isCurrent ? 1 : 0.6,
                  x: 0,
                  scale: isCurrent ? 1.15 : 0.92,
                  transition: { type: 'spring', stiffness: 380, damping: 24 }
                }}
                exit={{ opacity: 0, x: 14, scale: 0.75 }}
                className={`w-6 h-6 rounded-md overflow-hidden bg-black flex items-center justify-center shrink-0 transition-all ${
                  isCurrent 
                    ? 'ring-2 ring-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.5)] z-10' 
                    : 'opacity-60'
                }`}
              >
                <img
                  src={imgSrc}
                  alt={item.title}
                  className="w-full h-full object-cover"
                  onError={(e) => {
                    // Fallback to local hardware thumbnail if remote image fails
                    (e.target as HTMLImageElement).src = HARDWARE_FALLBACK_IMAGES[idx % HARDWARE_FALLBACK_IMAGES.length];
                  }}
                />
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>

      {/* ── 3. FULL RIGHT SIDE: Action Name Label ── */}
      <div className="min-w-0 shrink truncate">
        <AnimatePresence mode="wait">
          <motion.span
            key={actionName || 'Running'}
            initial={{ opacity: 0, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -3 }}
            transition={{ duration: 0.18 }}
            className="text-[10.5px] font-sans text-accent-emerald font-semibold tracking-tight whitespace-nowrap block truncate"
          >
            {actionName || 'Executing actions...'}
          </motion.span>
        </AnimatePresence>
      </div>
    </motion.div>
  );
};
