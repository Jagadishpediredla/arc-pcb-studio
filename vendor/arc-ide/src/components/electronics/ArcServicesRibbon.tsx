import React, { useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { ARC_SERVICES, ArcServiceItem } from '../../services/ecommerce';

interface ArcServicesRibbonProps {
  selectedService: string;
  onSelectService: (serviceHandle: string) => void;
}

export const ArcServicesRibbon: React.FC<ArcServicesRibbonProps> = ({
  selectedService,
  onSelectService,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);

  const scroll = (direction: 'left' | 'right') => {
    if (scrollRef.current) {
      const scrollAmount = direction === 'left' ? -420 : 420;
      scrollRef.current.scrollBy({ left: scrollAmount, behavior: 'smooth' });
    }
  };

  if (ARC_SERVICES.length === 0) return null;

  return (
    <section className="relative w-full py-3 select-none">
      <div className="flex items-center justify-between gap-3 mb-4 px-1 flex-wrap">
        <div className="flex items-baseline gap-2.5">
          <h2 className="text-xl sm:text-2xl font-bold text-text-primary tracking-tight">
            Arc Services
          </h2>
          <span className="text-xs font-medium text-text-secondary">
            {ARC_SERVICES.length} {ARC_SERVICES.length === 1 ? 'service' : 'services'}
          </span>
        </div>

        {ARC_SERVICES.length > 4 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => scroll('left')}
              className="p-1.5 sm:p-2 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary transition-all border-none cursor-pointer shadow-md"
              aria-label="Scroll Arc Services Left"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => scroll('right')}
              className="p-1.5 sm:p-2 rounded-lg bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary transition-all border-none cursor-pointer shadow-md"
              aria-label="Scroll Arc Services Right"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      <div
        ref={scrollRef}
        className="flex items-center gap-3 sm:gap-4 overflow-x-auto no-scrollbar scroll-smooth py-2 px-1"
        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
      >
        {ARC_SERVICES.map((svc: ArcServiceItem) => {
          const isSelected = selectedService === svc.handle || selectedService === svc.id;
          return (
            <button
              key={svc.id}
              type="button"
              onClick={() => onSelectService(svc.handle)}
              className={`shrink-0 flex flex-col items-center w-36 sm:w-44 md:w-48 rounded-xl sm:rounded-2xl overflow-hidden p-2.5 sm:p-3 transition-all cursor-pointer border-none shadow-card group ${
                isSelected
                  ? 'bg-elevated text-sky-400 scale-[1.02]'
                  : 'bg-card hover:bg-card-hover text-text-primary hover:scale-[1.02]'
              }`}
            >
              <div className="w-full h-24 sm:h-28 md:h-30 rounded-lg sm:rounded-xl overflow-hidden bg-app flex items-center justify-center mb-2 shadow-inner">
                <img
                  src={svc.icon || svc.image}
                  alt={svc.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                  loading="lazy"
                />
              </div>
              <div className="flex flex-col items-center justify-center px-1 py-0.5 w-full text-center">
                <span className="text-xs sm:text-[13px] font-bold text-text-primary group-hover:text-sky-400 tracking-tight leading-snug line-clamp-1 transition-colors">
                  {svc.title}
                </span>
                <span className="text-[10px] sm:text-[11px] text-text-secondary group-hover:text-sky-400 font-medium mt-0.5 transition-colors">
                  {svc.subtitle} →
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};
