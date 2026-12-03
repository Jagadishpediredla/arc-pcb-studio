import React from 'react';

/**
 * StorefrontShelfSkeleton - sleek, borderless horizontal shelf skeleton.
 * Used when catalog products are in-flight or on first load.
 */
export const StorefrontShelfSkeleton: React.FC<{ titleWidth?: string }> = ({
  titleWidth = 'w-48',
}) => {
  return (
    <section className="w-full py-3 select-none" aria-busy="true" aria-label="Loading shelf">
      {/* Shelf Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-3 px-1">
        <div>
          <div className={`h-6 ${titleWidth} rounded-lg bg-card animate-pulse`} />
          <div className="h-3.5 w-64 rounded bg-card animate-pulse mt-2" />
        </div>
        <div className="h-4 w-28 rounded bg-card animate-pulse hidden sm:block" />
      </div>

      {/* Horizontal Cards Shelf */}
      <div
        className="flex gap-3 sm:gap-4 overflow-x-hidden pb-3 pt-1"
        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
      >
        {[1, 2, 3, 4, 5, 6].map((idx) => (
          <div
            key={idx}
            className="w-44 sm:w-48 md:w-52 shrink-0 rounded-2xl bg-card p-3 flex flex-col justify-between shadow-card border-none select-none"
          >
            {/* Top Media / Thumbnail Placeholder */}
            <div>
              <div className="w-full h-36 rounded-xl bg-elevated animate-pulse relative overflow-hidden" />
              <div className="mt-3 space-y-2">
                <div className="h-3 w-16 rounded bg-elevated animate-pulse" />
                <div className="h-4 w-5/6 rounded bg-elevated animate-pulse" />
                <div className="h-3.5 w-3/5 rounded bg-elevated animate-pulse" />
              </div>
            </div>

            {/* Bottom Price & Button Placeholder */}
            <div className="mt-4 pt-3 flex items-center justify-between">
              <div className="h-5 w-20 rounded bg-elevated animate-pulse" />
              <div className="h-8 w-8 rounded-lg bg-elevated animate-pulse" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
};

/**
 * StorefrontSkeleton - Full-page initial skeleton UI for Arc Electronics.
 * Replaces the bare spinning sync icon in Suspense fallback with a 100% solid, borderless layout.
 */
export const StorefrontSkeleton: React.FC = () => {
  return (
    <div className="w-full h-full bg-app text-text-primary flex flex-col overflow-y-auto no-scrollbar select-none">
      {/* Header Skeleton */}
      <header className="sticky top-0 z-40 bg-panel border-none shadow-panel px-3 sm:px-6 py-3.5">
        <div className="w-full flex items-center justify-between gap-4">
          {/* Logo Placeholder */}
          <div className="flex items-center gap-2">
            <div className="h-8 w-36 rounded-xl bg-card animate-pulse" />
          </div>

          {/* Search Input Placeholder */}
          <div className="flex-1 max-w-xl">
            <div className="h-10 w-full rounded-xl bg-card animate-pulse" />
          </div>

          {/* Action Icons Placeholder */}
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-card animate-pulse" />
            <div className="w-9 h-9 rounded-xl bg-card animate-pulse" />
            <div className="w-9 h-9 rounded-xl bg-card animate-pulse" />
          </div>
        </div>
      </header>

      {/* Main Content Skeleton */}
      <main className="w-full px-4 sm:px-6 lg:px-8 py-4 space-y-5 sm:space-y-6">
        {/* Hero Banner Skeleton */}
        <div className="w-full h-44 sm:h-52 md:h-64 rounded-2xl bg-card shadow-card border-none animate-pulse relative overflow-hidden">
          <div className="absolute bottom-6 left-6 space-y-2">
            <div className="h-4 w-28 rounded bg-elevated animate-pulse" />
            <div className="h-7 w-72 sm:w-96 rounded-lg bg-elevated animate-pulse" />
          </div>
        </div>

        {/* Category Ribbon Skeleton */}
        <div className="w-full py-2">
          <div className="flex items-center justify-between mb-3 px-1">
            <div className="h-6 w-44 rounded-lg bg-card animate-pulse" />
            <div className="h-4 w-24 rounded bg-card animate-pulse hidden sm:block" />
          </div>
          <div className="flex gap-3 overflow-x-hidden py-1">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((cat) => (
              <div
                key={cat}
                className="w-28 sm:w-32 h-12 rounded-xl bg-card shrink-0 animate-pulse"
              />
            ))}
          </div>
        </div>

        {/* Shelves Skeleton (2 horizontal rows) */}
        <div className="space-y-4 sm:space-y-5 py-1">
          <StorefrontShelfSkeleton titleWidth="w-56" />
          <StorefrontShelfSkeleton titleWidth="w-48" />
        </div>
      </main>
    </div>
  );
};
