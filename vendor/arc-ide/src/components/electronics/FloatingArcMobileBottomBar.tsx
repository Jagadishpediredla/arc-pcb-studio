import React from 'react';
import { Home, Search, Clock, User as UserIcon } from 'lucide-react';
import { ShoppeeTagIcon } from './ShoppeeTagIcon';

export type ArcMobileNavTab = 'home' | 'search' | 'agent' | 'orders' | 'profile';

interface FloatingArcMobileBottomBarProps {
  activeTab: ArcMobileNavTab;
  onTabPress: (tab: ArcMobileNavTab) => void;
  cartCount?: number;
  lightSurface?: boolean;
}

export const FloatingArcMobileBottomBar: React.FC<FloatingArcMobileBottomBarProps> = ({
  activeTab,
  onTabPress,
  lightSurface = false,
}) => {
  const tabs = [
    {
      id: 'home' as const,
      label: 'Home',
      icon: (isActive: boolean) => (
        <Home
          className={`w-[22px] h-[22px] ${isActive ? 'text-[#2563EB]' : 'text-[#64748B]'}`}
          strokeWidth={isActive ? 2.4 : 1.9}
        />
      ),
    },
    {
      id: 'search' as const,
      label: 'Search',
      icon: (isActive: boolean) => (
        <Search
          className={`w-[22px] h-[22px] ${isActive ? 'text-[#2563EB]' : 'text-[#64748B]'}`}
          strokeWidth={isActive ? 2.4 : 1.9}
        />
      ),
    },
    {
      id: 'agent' as const,
      label: 'Shoppee',
      icon: (isActive: boolean) => (
        <ShoppeeTagIcon size={26} className={isActive ? 'scale-105' : 'opacity-85'} />
      ),
    },
    {
      id: 'orders' as const,
      label: 'Orders',
      icon: (isActive: boolean) => (
        <Clock
          className={`w-[22px] h-[22px] ${isActive ? 'text-[#2563EB]' : 'text-[#64748B]'}`}
          strokeWidth={isActive ? 2.4 : 1.9}
        />
      ),
    },
    {
      id: 'profile' as const,
      label: 'Profile',
      icon: (isActive: boolean) => (
        <UserIcon
          className={`w-[22px] h-[22px] ${isActive ? 'text-[#2563EB]' : 'text-[#64748B]'}`}
          strokeWidth={isActive ? 2.4 : 1.9}
        />
      ),
    },
  ];

  return (
    <div className="fixed bottom-0 left-0 right-0 z-40 hidden max-md:block md:!hidden pointer-events-none pb-safe">
      {/* 1. Smooth Top Merge Gradient matching arc-mobile FloatingArcBottomBar */}
      <div
        className="absolute inset-x-0 bottom-0 h-24 pointer-events-none"
        style={{
          background: lightSurface
            ? 'linear-gradient(to bottom, rgba(248,250,252,0) 0%, rgba(248,250,252,0.72) 55%, rgba(248,250,252,1) 100%)'
            : 'linear-gradient(to bottom, rgba(5,6,9,0) 0%, rgba(5,6,9,0.8) 60%, rgba(5,6,9,1) 100%)',
        }}
      />

      {/* 2. Floating White 70px Rounded Pill Bar (Exact arc-mobile replica) */}
      <div className="relative px-4 pb-3 pt-1 pointer-events-auto">
        <nav
          aria-label="Mobile Navigation"
          className="h-[68px] bg-white rounded-[35px] flex items-center justify-between px-2.5 border-none"
          style={{ boxShadow: '0 4px 20px rgba(0,0,0,0.12)' }}
        >
          {tabs.map((tab) => {
            const isActive = tab.id !== 'agent' && activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabPress(tab.id)}
                className={`flex items-center justify-center transition-all border-none cursor-pointer select-none ${
                  isActive
                    ? 'bg-[#F1F5F9] px-4 py-2.5 rounded-[24px] gap-1.5'
                    : 'w-12 h-12 rounded-full bg-transparent active:bg-[#F1F5F9]'
                }`}
              >
                {tab.icon(isActive)}
                {isActive && (
                  <span className="text-[13px] font-bold text-[#0F172A] tracking-tight">
                    {tab.label}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
};
