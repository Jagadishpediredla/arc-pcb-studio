import React from 'react';
import { createPortal } from 'react-dom';

export interface AskArcPopupProps {
    selection: { x: number; y: number; text: string } | null;
    onAskArc: (e: React.MouseEvent) => void;
    onCopySelection: (e: React.MouseEvent) => void;
}

export const AskArcPopup: React.FC<AskArcPopupProps> = React.memo(({
    selection,
    onAskArc,
    onCopySelection,
}) => {
    if (!selection) return null;

    return createPortal(
        <div
            data-ask-arc-popup
            className="fixed z-[99999] transform -translate-x-1/2 -translate-y-full animate-in zoom-in-95 fade-in duration-150"
            style={{ left: selection.x, top: selection.y - 6 }}
        >
            <div className="flex items-center bg-elevated/95 backdrop-blur-xl border border-white/10 rounded-lg shadow-2xl overflow-hidden text-[11px] font-bold text-white/90">
                <button
                    onMouseDown={onAskArc}
                    className="flex items-center gap-2 px-3 py-1.5 hover:bg-primary/20 hover:text-primary-bright transition-colors border-r border-white/5"
                >
                    <span className="material-symbols-outlined text-[14px] text-primary">auto_awesome</span>
                    Ask Arc
                </button>
                <button
                    onMouseDown={onCopySelection}
                    className="flex items-center gap-1.5 px-2 py-1.5 hover:bg-white/10 transition-colors text-white/50 hover:text-white"
                >
                    <span className="material-symbols-outlined text-[14px]">content_copy</span>
                </button>
            </div>
            <div className="absolute top-full left-1/2 -translate-x-1/2 border-x-[5px] border-x-transparent border-t-[5px] border-t-[#1a1a2e]/95"></div>
        </div>,
        document.body
    );
});
