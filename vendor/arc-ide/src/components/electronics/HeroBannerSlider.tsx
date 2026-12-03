import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { StoreBanner, subscribeStoreBanners, DEFAULT_ARC_BANNERS } from '../../services/ecommerce';

interface HeroBannerSliderProps {
  onSelectCategory?: (categoryHandle: string) => void;
  onSelectProduct?: (productHandle: string) => void;
}

const slideVariants = {
  enter: (direction: number) => ({
    x: direction >= 0 ? '100%' : '-100%',
  }),
  center: {
    x: '0%',
  },
  exit: (direction: number) => ({
    x: direction >= 0 ? '-100%' : '100%',
  }),
};

export const HeroBannerSlider: React.FC<HeroBannerSliderProps> = ({ onSelectCategory, onSelectProduct }) => {
  const [banners, setBanners] = useState<StoreBanner[]>(DEFAULT_ARC_BANNERS);
  const [[currentIndex, direction], setPage] = useState<[number, number]>([0, 1]);
  const timerRef = useRef<any>(null);

  useEffect(() => {
    const unsub = subscribeStoreBanners(null, (loaded) => {
      if (loaded && loaded.length > 0) {
        setBanners(loaded);
      }
    });
    return () => unsub();
  }, []);

  const paginate = (newDirection: number) => {
    setPage(([prevIndex]) => {
      const nextIndex = (prevIndex + newDirection + banners.length) % banners.length;
      return [nextIndex, newDirection];
    });
  };

  // Continuous auto-scroll timer: rotates every 10 seconds with smooth pushing motion
  useEffect(() => {
    if (banners.length <= 1) return;

    timerRef.current = setInterval(() => {
      paginate(1);
    }, 10000);

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [banners.length]);

  const resetTimer = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (banners.length > 1) {
      timerRef.current = setInterval(() => {
        paginate(1);
      }, 10000);
    }
  };

  const handlePrev = (e: React.MouseEvent) => {
    e.stopPropagation();
    paginate(-1);
    resetTimer();
  };

  const handleNext = (e: React.MouseEvent) => {
    e.stopPropagation();
    paginate(1);
    resetTimer();
  };

  const handleClickBanner = () => {
    const activeBanner = banners[currentIndex] || DEFAULT_ARC_BANNERS[0];
    if (activeBanner.id === 'banner_arc_controller' || activeBanner.categoryHandle === 'arc-products' || activeBanner.categoryHandle === 'arc_products') {
      if (onSelectProduct) {
        onSelectProduct('8535891607786');
        return;
      }
    }
    if (activeBanner.categoryHandle && onSelectCategory) {
      onSelectCategory(activeBanner.categoryHandle);
    }
  };

  const currentBanner = banners[currentIndex] || DEFAULT_ARC_BANNERS[0];

  return (
    <div
      className="relative w-full rounded-2xl overflow-hidden shadow-2xl bg-[#090a14] border-none select-none group aspect-[1891/831]"
      style={{ aspectRatio: '1891 / 831' }}
    >
      {/* Clickable Banner Image Layer (Only clicking the actual banner navigates) */}
      <div
        className="absolute inset-0 w-full h-full cursor-pointer z-10"
        onClick={handleClickBanner}
        title={currentBanner.title || 'View Category'}
      >
        <AnimatePresence initial={false} custom={direction}>
          <motion.div
            key={currentBanner.id || currentIndex}
            custom={direction}
            variants={slideVariants}
            initial="enter"
            animate="center"
            exit="exit"
            transition={{
              x: { type: 'tween', ease: [0.25, 1, 0.5, 1], duration: 0.75 },
            }}
            className="absolute inset-0 w-full h-full pointer-events-none"
          >
            <img
              src={currentBanner.imageUrl}
              alt={currentBanner.title || 'Arc Banner'}
              className="w-full h-full object-contain object-center block"
            />
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Sleek Navigation Arrows (Isolated z-30 siblings, rock-solid positioning without movement or twitch) */}
      <button
        type="button"
        onMouseDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
        }}
        onClick={handlePrev}
        className="absolute left-3 sm:left-4 top-1/2 -translate-y-1/2 z-30 w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-black/75 hover:bg-black/95 text-white/90 hover:text-white transition-all duration-200 border-none cursor-pointer shadow-lg flex items-center justify-center opacity-0 group-hover:opacity-90 hover:opacity-100 focus-visible:opacity-100"
        aria-label="Previous Banner"
      >
        <ChevronLeft className="w-5 h-5" />
      </button>

      <button
        type="button"
        onMouseDown={(e) => {
          e.stopPropagation();
          e.preventDefault();
        }}
        onClick={handleNext}
        className="absolute right-3 sm:right-4 top-1/2 -translate-y-1/2 z-30 w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-black/75 hover:bg-black/95 text-white/90 hover:text-white transition-all duration-200 border-none cursor-pointer shadow-lg flex items-center justify-center opacity-0 group-hover:opacity-90 hover:opacity-100 focus-visible:opacity-100"
        aria-label="Next Banner"
      >
        <ChevronRight className="w-5 h-5" />
      </button>

      {/* Subtle Slide Indicators */}
      {banners.length > 1 && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/40">
          {banners.map((_, i) => (
            <button
              key={i}
              type="button"
              onMouseDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
              }}
              onClick={(e) => {
                e.stopPropagation();
                if (i === currentIndex) return;
                const newDir = i > currentIndex ? 1 : -1;
                setPage([i, newDir]);
                resetTimer();
              }}
              className={`h-1.5 rounded-full transition-all duration-300 border-none cursor-pointer p-0 ${
                i === currentIndex ? 'w-5 bg-white' : 'w-1.5 bg-white/40 hover:bg-white/70'
              }`}
              aria-label={`Go to slide ${i + 1}`}
            />
          ))}
        </div>
      )}
    </div>
  );
};
