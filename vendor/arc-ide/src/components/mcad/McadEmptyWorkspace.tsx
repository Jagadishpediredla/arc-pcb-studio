import React from 'react';
import type { McadRecentItem } from '../../stores/mcadStore';

interface McadEmptyWorkspaceProps {
  recentItems: McadRecentItem[];
  onCreateProject: () => void;
  onLoadProject: () => void;
  onOpenRecent: (item: McadRecentItem) => void;
  onRevealRecent: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onRequestDeleteRecent: (item: McadRecentItem) => void;
  onClearRecent: () => void;
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

export const McadEmptyWorkspace: React.FC<McadEmptyWorkspaceProps> = ({
  recentItems,
  onCreateProject,
  onLoadProject,
  onOpenRecent,
  onRevealRecent,
  onRemoveRecent,
  onRequestDeleteRecent,
  onClearRecent,
}) => {
  return (
    <div className="flex-1 w-full h-full flex flex-col items-center justify-center gap-5 p-6 bg-panel select-none">
      <div
        className="rounded-2xl bg-card p-6 flex flex-col items-center text-center gap-4 max-w-[440px] w-full"
        style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.45)' }}
      >
        <div className="w-12 h-12 rounded-xl bg-elevated flex items-center justify-center">
          <span className="material-symbols-outlined text-[26px] text-primary">deployed_code</span>
        </div>
        <h2 className="text-base font-semibold text-text-primary">Product 3D</h2>
        <div className="flex items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={onCreateProject}
            className="h-9 px-4 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-[13px] font-semibold cursor-pointer transition-colors flex items-center gap-1.5 border-0"
          >
            <span className="material-symbols-outlined text-[16px]">create_new_folder</span>
            <span>Create Project</span>
          </button>
          <button
            type="button"
            onClick={onLoadProject}
            className="h-9 px-4 rounded-xl bg-elevated hover:bg-elevated-hover text-text-primary text-[13px] font-semibold cursor-pointer transition-colors flex items-center gap-1.5 border-0"
          >
            <span className="material-symbols-outlined text-[15px]">folder_open</span>
            <span>Load Project</span>
          </button>
        </div>
      </div>

      {recentItems.length > 0 && (
        <div
          className="rounded-2xl bg-card p-4 flex flex-col gap-2 max-w-[440px] w-full"
          style={{ boxShadow: '0 14px 36px rgba(0, 0, 0, 0.45)' }}
        >
          <div className="flex items-center justify-between px-1 mb-0.5">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-text-primary">
              <span className="material-symbols-outlined text-[16px] text-text-secondary">history</span>
              <span>Recent Projects</span>
            </div>
            <button
              type="button"
              onClick={onClearRecent}
              className="text-[11px] text-text-secondary hover:text-[#EF4444] cursor-pointer transition-colors border-0 bg-transparent"
            >
              Clear All
            </button>
          </div>

          <div className="flex flex-col gap-1 max-h-[220px] overflow-y-auto">
            {recentItems.slice(0, 6).map((item) => (
              <div
                key={item.path}
                onClick={() => onOpenRecent(item)}
                className="w-full px-3 py-2 rounded-xl text-left hover:bg-elevated flex items-center justify-between gap-3 group transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <span className="material-symbols-outlined text-[16px] text-accent-blue shrink-0">
                    {item.kind === 'project' ? 'deployed_code' : 'view_in_ar'}
                  </span>
                  <span className="text-[12.5px] font-medium text-text-primary truncate flex-1">{item.name}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-[10px] text-text-secondary">{formatRelativeTime(item.openedAt)}</span>
                  <div className="opacity-0 group-hover:opacity-100 flex items-center gap-1 transition-opacity">
                    <button
                      type="button"
                      title="Reveal in File Explorer"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRevealRecent(item.path);
                      }}
                      className="w-5 h-5 rounded flex items-center justify-center text-text-secondary hover:text-white hover:bg-white/10 transition-all cursor-pointer border-0"
                    >
                      <span className="material-symbols-outlined text-[14px]">folder_open</span>
                    </button>
                    <button
                      type="button"
                      title="Remove from Recent"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveRecent(item.path);
                      }}
                      className="w-5 h-5 rounded flex items-center justify-center text-text-secondary hover:text-white hover:bg-white/10 transition-all cursor-pointer border-0"
                    >
                      <span className="material-symbols-outlined text-[14px]">close</span>
                    </button>
                    <button
                      type="button"
                      title="Delete Permanently"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRequestDeleteRecent(item);
                      }}
                      className="w-5 h-5 rounded flex items-center justify-center text-text-secondary hover:text-red-400 hover:bg-red-500/10 transition-all cursor-pointer border-0"
                    >
                      <span className="material-symbols-outlined text-[14px]">delete</span>
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
