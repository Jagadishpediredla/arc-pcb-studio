import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { localADK } from '../../services/local_adk';

interface FirmwareFlasherModalProps {
  isOpen: boolean;
  onClose: () => void;
  preloadedBinary?: Blob | null;
  boardName?: string;
}

export const FirmwareFlasherModal: React.FC<FirmwareFlasherModalProps> = ({ isOpen, onClose, preloadedBinary, boardName }) => {
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<'idle' | 'flashing' | 'success' | 'error'>('idle');
  const [log, setLog] = useState<string>('');

  const toBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.readAsDataURL(blob);
      reader.onload = () => resolve((reader.result as string).split(',')[1]);
      reader.onerror = error => reject(error);
  });

  const handleFlash = async () => {
      const blob = preloadedBinary || file;
      if (!blob) return;

      setStatus('flashing');
      setLog('Preparing binary...');
      
      try {
          const b64 = await toBase64(blob);
          setLog('Sending to Bridge...');
          const res = await localADK.flashBinary(boardName || "arduino:avr:uno", "COM3", b64);
          
          if (res.success) {
              setStatus('success');
              setLog(res.log);
          } else {
              setStatus('error');
              setLog(res.log || 'Unknown error');
          }
      } catch (e: any) {
          setStatus('error');
          setLog(e.message);
      }
  };

  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-[9999] bg-black/75 backdrop-blur-md flex items-center justify-center p-4 select-none">
        <div className="w-[460px] max-w-[92vw] bg-card border-0 rounded-2xl shadow-panel-floating overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-200">
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-3.5 bg-panel/60 border-0">
                <div className="flex items-center gap-2.5">
                    <span className="material-symbols-outlined text-primary text-[20px]">memory</span>
                    <h3 className="text-sm font-semibold text-text-primary tracking-tight">Flash Firmware</h3>
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    className="w-7 h-7 rounded-md flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors border-0 bg-transparent cursor-pointer"
                    data-tooltip="Close (Esc)"
                >
                    <span className="material-symbols-outlined text-[18px]">close</span>
                </button>
            </div>

            <div className="p-5 space-y-4">
                {!preloadedBinary && (
                    <input
                        type="file"
                        onChange={(e) => e.target.files && setFile(e.target.files[0])}
                        className="text-xs text-text-secondary file:mr-3 file:py-1 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-elevated file:text-text-primary hover:file:bg-elevated-hover cursor-pointer"
                    />
                )}
                
                <div className="h-32 bg-panel rounded-xl border-0 p-3 overflow-y-auto custom-scrollbar font-sans text-[11px] text-text-secondary whitespace-pre-wrap shadow-inner">
                    {log || "Ready to flash..."}
                </div>

                <div className="flex items-center justify-end pt-1">
                    <button 
                        type="button"
                        onClick={handleFlash}
                        disabled={(!file && !preloadedBinary) || status === 'flashing'}
                        className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary/90 text-white text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed transition-all border-0 cursor-pointer shadow-sm"
                    >
                        {status === 'flashing' ? (
                            <>
                                <span className="material-symbols-outlined text-[14px] animate-spin">progress_activity</span>
                                <span>Flashing...</span>
                            </>
                        ) : (
                            <>
                                <span className="material-symbols-outlined text-[14px]">bolt</span>
                                <span>Flash</span>
                            </>
                        )}
                    </button>
                </div>
            </div>
        </div>
    </div>,
    document.body
  );
};
