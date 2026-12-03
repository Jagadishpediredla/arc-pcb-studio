import React from 'react';
import { CrashInfo } from './serialMonitorTypes';
import { redactSecrets } from '../../utils/security';

interface CrashNotificationBannerProps {
  crash: CrashInfo | null;
  onDismiss: () => void;
}

export const CrashNotificationBanner: React.FC<CrashNotificationBannerProps> = ({
  crash,
  onDismiss
}) => {
  if (!crash) return null;

  const handleDiagnose = () => {
    window.dispatchEvent(
      new CustomEvent('mention-to-ai', {
        detail: {
          type: 'hardware-panic',
          content: redactSecrets(
            `MCU Crash / Panic Report (${crash.type}):\nError Signature: ${crash.summary}\n\nRecent Serial Logs & Backtrace:\n${crash.backtrace}\n\nPlease analyze this MCU panic signature and pinpoint the root cause in firmware.`
          ),
          label: `Crash: ${crash.type}`
        }
      })
    );
  };

  return (
    <div className="mx-3 my-1.5 p-2.5 rounded-xl bg-[#221016] shadow-2xl flex items-center justify-between gap-3 text-xs animate-in slide-in-from-top-2 duration-200 shrink-0 border-0">
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="material-symbols-outlined text-rose-400 text-lg animate-pulse">warning</span>
        <div className="min-w-0 font-sans">
          <div className="text-rose-200 font-bold text-xs">{crash.type}</div>
          <div className="text-rose-300/70 text-[10px] truncate max-w-lg">{crash.summary}</div>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          onClick={handleDiagnose}
          className="px-3 py-1 rounded-lg bg-rose-500/25 hover:bg-rose-500/35 text-rose-100 text-[11px] font-semibold transition-all flex items-center gap-1.5 border-0 cursor-pointer shadow-md"
        >
          <span className="material-symbols-outlined text-xs">auto_awesome</span>
          <span>Diagnose with Arc AI</span>
        </button>
        <button
          onClick={onDismiss}
          className="text-rose-400/60 hover:text-rose-200 p-1 transition-colors rounded-lg hover:bg-white/5 border-0 cursor-pointer"
        >
          <span className="material-symbols-outlined text-xs">close</span>
        </button>
      </div>
    </div>
  );
};
