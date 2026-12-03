import React, { Suspense, lazy } from 'react';
import { terminalService } from '../../services/terminalService';
import { InlineTooltip } from '../Common/InlineTooltip';

const XTerminal = lazy(() => import('./XTerminal').then(m => ({ default: m.XTerminal })));

export interface SystemTerminalViewProps {
    height: number;
    onContextMenu?: (e: React.MouseEvent) => void;
    onMouseUp?: () => void;
}

export const SystemTerminalView: React.FC<SystemTerminalViewProps> = ({
    height,
    onContextMenu,
    onMouseUp,
}) => {
    const handleSendToAI = () => {
        const content = terminalService.getBuffer('user-terminal') || '';
        window.dispatchEvent(new CustomEvent('mention-to-ai', {
            detail: {
                type: 'terminal',
                content,
                label: 'Terminal Session',
                source: 'terminal',
                metadata: {
                    tab: 'terminal',
                    timestamp: new Date().toISOString()
                }
            }
        }));
    };

    return (
        <div
            className="flex flex-col h-full w-full min-w-0 overflow-hidden bg-app"
            onContextMenu={onContextMenu}
            onMouseUp={onMouseUp}
        >
            {/* Terminal bar */}
            <div className="flex items-center justify-between gap-3 px-3 py-1.5 bg-panel border-0 shrink-0 select-none">
                <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-sm text-primary">terminal</span>
                    <span className="text-[11px] font-bold text-text-secondary uppercase tracking-wider font-sans">Interactive PTY Shell</span>
                </div>

                <div className="flex items-center gap-1.5">
                    <InlineTooltip label="Mention Terminal in AI Chat (@)" side="bottom">
                        <button
                            onClick={handleSendToAI}
                            className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-primary bg-primary/10 hover:bg-primary/20 border-0 rounded-lg transition-all cursor-pointer"
                        >
                            <span className="material-symbols-outlined text-xs">auto_awesome</span>
                            Ask AI
                        </button>
                    </InlineTooltip>
                </div>
            </div>

            {/* PTY Instance */}
            <div className="flex-1 w-full min-w-0 min-h-0 relative">
                <Suspense fallback={
                    <div className="flex items-center justify-center h-full text-text-tertiary gap-2">
                        <span className="material-symbols-outlined animate-spin text-primary">progress_activity</span>
                        <span className="text-xs">Initializing PTY session...</span>
                    </div>
                }>
                    <XTerminal height={height - 80} className="w-full h-full" />
                </Suspense>
            </div>
        </div>
    );
};
