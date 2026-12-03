import React, { useEffect, useMemo, useState } from 'react';
import { useLogs } from '../../store/LogStore';

export interface ProblemsViewProps {
    clearedAfter?: number;
    onNavigateToError?: (msg: string) => void;
    onContextMenu?: (e: React.MouseEvent) => void;
    onMouseUp?: () => void;
}

export const ProblemsView: React.FC<ProblemsViewProps> = ({
    clearedAfter = 0,
    onNavigateToError,
    onContextMenu,
    onMouseUp,
}) => {
    const terminalLogs = useLogs('terminal');
    const [eventClearedAt, setEventClearedAt] = useState(0);

    useEffect(() => {
        const handleClear = () => setEventClearedAt(Date.now());
        window.addEventListener('arc-clear-problems', handleClear);
        return () => window.removeEventListener('arc-clear-problems', handleClear);
    }, []);

    const effectiveClearedAfter = Math.max(clearedAfter, eventClearedAt);

    const { errors, warnings, problems } = useMemo(() => {
        const logMessages = terminalLogs
            .filter(l => l.timestamp > effectiveClearedAfter)
            .map(l => l.message);
        const errs = logMessages.filter(l =>
            l.toLowerCase().includes('error') ||
            l.includes(': error:') ||
            l.includes('fatal:')
        );
        const warns = logMessages.filter(l =>
            l.toLowerCase().includes('warning') &&
            !l.toLowerCase().includes('error')
        );

        const list = [
            ...errs.map(e => ({ type: 'error' as const, msg: e })),
            ...warns.map(w => ({ type: 'warning' as const, msg: w }))
        ];

        return { errors: errs, warnings: warns, problems: list };
    }, [terminalLogs, effectiveClearedAfter]);

    return (
        <div
            className="h-full w-full min-w-0 flex flex-col overflow-y-auto custom-scrollbar select-text cursor-text bg-app"
            onContextMenu={onContextMenu}
            onMouseUp={onMouseUp}
        >
            {problems.length === 0 ? (
                <div className="flex flex-col items-center justify-center flex-1 w-full text-text-tertiary opacity-70 select-none py-12">
                    <span className="material-symbols-outlined text-4xl mb-2 text-emerald-500/60">check_circle</span>
                    <span className="text-xs font-medium">No problems detected in workspace.</span>
                </div>
            ) : (
                <>
                    {/* Summary bar */}
                    <div className="flex items-center gap-4 px-4 py-2 border-b border-white/[0.06] text-xs text-text-secondary bg-panel sticky top-0 z-10 select-none w-full">
                        <span className="flex items-center gap-1.5 font-medium">
                            <span className="material-symbols-outlined text-sm text-rose-400">cancel</span>
                            <strong className="text-rose-300">{errors.length}</strong> Errors
                        </span>
                        <span className="flex items-center gap-1.5 font-medium">
                            <span className="material-symbols-outlined text-sm text-amber-400">warning</span>
                            <strong className="text-amber-300">{warnings.length}</strong> Warnings
                        </span>
                    </div>

                    {/* Problems list */}
                    <div className="divide-y divide-white/[0.04] w-full flex-1">
                        {problems.map((p, i) => {
                            const errorMatch = p.msg.match(/^(.+?):(\d+):(\d+):/);
                            return (
                                <div
                                    key={i}
                                    className="flex items-start gap-2.5 p-3 hover:bg-white/[0.04] cursor-pointer group transition-colors font-sans"
                                    onClick={() => errorMatch && onNavigateToError && onNavigateToError(p.msg)}
                                >
                                    <span className={`material-symbols-outlined text-base mt-0.5 shrink-0 ${p.type === 'error' ? 'text-rose-400' : 'text-amber-400'}`}>
                                        {p.type === 'error' ? 'cancel' : 'warning'}
                                    </span>
                                    <div className="flex-1 min-w-0">
                                        <span className="text-xs text-text-primary break-all leading-relaxed">{p.msg}</span>
                                        {errorMatch && (
                                            <div className="text-[11px] text-text-tertiary mt-1 font-sans group-hover:text-primary transition-colors flex items-center gap-1">
                                                <span className="material-symbols-outlined text-xs">open_in_new</span>
                                                {errorMatch[1]}:{errorMatch[2]}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </>
            )}
        </div>
    );
};
