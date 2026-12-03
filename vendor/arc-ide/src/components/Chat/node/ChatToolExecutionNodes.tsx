import React, { useState, useRef, useEffect } from 'react';
import { parseCompileOutput } from '../../../utils/compileOutputParser';

export const CollapsiblePreviousCalls: React.FC<{
    label: string;
    tags: { icon: string; label: string; color: string }[];
    children: React.ReactNode;
}> = ({ label, tags, children }) => {
    const [collapsed, setCollapsed] = useState(true);
    return (
        <div className="bg-panel rounded-2xl shadow-[0_4px_24px_rgba(0,0,0,0.45)] my-2 overflow-hidden select-none">
            <button
                type="button"
                onClick={() => setCollapsed(!collapsed)}
                className="w-full flex items-center justify-between px-3.5 py-2.5 hover:bg-white/[0.02] transition-colors cursor-pointer group text-left"
            >
                <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-5 h-5 rounded-full bg-card flex items-center justify-center ring-2 ring-panel shadow-sm text-text-primary shrink-0">
                        <span className="material-symbols-outlined text-[13px] text-purple-400">history</span>
                    </div>
                    <span className="text-[13px] font-medium text-white/90 tracking-tight">
                        {label}
                    </span>
                    {collapsed && tags.length > 0 && (
                        <div className="hidden sm:flex items-center gap-1.5 ml-1 overflow-hidden">
                            {tags.map((t, idx) => (
                                <span key={idx} className="text-[12px] font-sans text-slate-400 font-normal truncate">
                                    · {t.label}
                                </span>
                            ))}
                        </div>
                    )}
                </div>

                <span className="material-symbols-outlined text-[16px] text-white/40 group-hover:text-white/80 transition-transform duration-200 shrink-0">
                    {collapsed ? 'chevron_right' : 'expand_more'}
                </span>
            </button>
            
            {!collapsed && (
                <div className="border-t border-white/[0.04] px-2 py-1.5 space-y-1 text-slate-400 [&_p]:!text-slate-400 [&_span]:!text-slate-400 [&_strong]:!text-slate-300">
                    {children}
                </div>
            )}
        </div>
    );
};

export const ThinkingNode = ({ thought }: { thought: string }) => {
    const [expanded, setExpanded] = useState(false);

    return (
        <div className="mb-4 border-l-2 border-primary/20 pl-3">
            <button
                type="button"
                onClick={() => setExpanded(!expanded)}
                className="flex items-center gap-2 text-[10px] font-bold text-primary hover:text-primary-bright transition-colors"
            >
                <span className="material-symbols-outlined text-[14px]">
                    {expanded ? 'expand_more' : 'chevron_right'}
                </span>
                <span>{expanded ? 'HIDE THOUGHT PROCESS' : 'VIEW THOUGHT PROCESS'}</span>
                {expanded && <span className="animate-pulse">●</span>}
            </button>
            {expanded && (
                <div className="mt-2 text-xs text-text-secondary italic leading-relaxed animate-in fade-in slide-in-from-top-1">
                    {thought}
                </div>
            )}
        </div>
    );
};

export const ToolCallNode = ({ toolCall, isCompleted }: { toolCall: any; isCompleted?: boolean; result?: any }) => {
    const isCompileOrUpload = toolCall.name?.includes('compile') || toolCall.name?.includes('upload');
    const [elapsedSeconds, setElapsedSeconds] = useState(0);
    const startTimeRef = useRef<number>(Date.now());

    useEffect(() => {
        if (!isCompleted && isCompileOrUpload) {
            startTimeRef.current = Date.now();
            let stopped = false;
            let timer: ReturnType<typeof setTimeout> | null = null;
            const tick = () => {
                if (stopped) return;
                setElapsedSeconds(Math.floor((Date.now() - startTimeRef.current) / 1000));
                timer = setTimeout(tick, 1000);
            };
            tick();
            return () => {
                stopped = true;
                if (timer) clearTimeout(timer);
            };
        }
    }, [isCompleted, isCompileOrUpload]);

    if (isCompileOrUpload) {
        return (
            <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 mr-1 mb-1 rounded-lg text-[10px] font-sans border ${isCompleted
                ? 'bg-green-500/10 text-green-400 border-green-500/20'
                : 'bg-blue-500/10 text-blue-400 border-blue-500/20 animate-pulse'
                }`}>
                <span className={`material-symbols-outlined text-xs ${!isCompleted ? 'animate-spin' : ''}`}>
                    {isCompleted ? 'check_circle' : 'memory'}
                </span>
                <span className="font-semibold">{toolCall.name?.includes('upload') ? 'Uploading' : 'Compiling'}</span>
                <span className="text-[9px] opacity-70">
                    {isCompleted ? '' : `⏱️ ${elapsedSeconds}s`}
                </span>
            </span>
        );
    }

    return (
        <span className={`inline-flex items-center gap-1 px-2 py-0.5 mr-1 mb-1 rounded-full text-[10px] font-sans border ${isCompleted ? 'bg-green-500/10 text-green-400 border-green-500/20' : 'bg-activity/50 text-text-tertiary border-border-dim'}`}>
            <span className={`material-symbols-outlined text-[10px] ${!isCompleted ? 'animate-spin' : ''}`}>
                {isCompleted ? 'check_circle' : 'settings'}
            </span>
            <span className="max-w-[120px] truncate">{toolCall.name}</span>
        </span>
    );
};

export const ToolResultNode = ({ result }: { result: any }) => {
    const [expanded, setExpanded] = useState(false);
    const isSuccess = !result.functionResponse?.response?.error;
    const toolName = result.functionResponse?.name || 'tool';
    const response = result.functionResponse?.response;

    const isCompileOrUpload = toolName.includes('compile') || toolName.includes('upload') || toolName.includes('manage_arduino_sketch');
    if (isCompileOrUpload) {
        return null;
    }

    try {
        if (typeof response === 'string' && response.includes('EDIT_RESULT')) {
            const stats = JSON.parse(response);
            if (stats.type === 'EDIT_RESULT') {
                return (
                    <div className="mb-2 mt-2 text-xs border border-green-500/20 bg-green-500/5 rounded-lg p-2 animate-in fade-in">
                        <div className="flex items-center gap-2 mb-1">
                            <span className="material-symbols-outlined text-[14px] text-green-400">edit_note</span>
                            <span className="font-bold text-green-400">Edited {stats.file}</span>
                        </div>
                        <div className="flex gap-3 text-[10px] font-sans text-text-secondary pl-6">
                            <span className="text-green-400">+{stats.added} lines</span>
                            <span className="text-red-400">-{stats.removed} lines</span>
                            <span className="text-text-tertiary">Lines {stats.lines}</span>
                        </div>
                    </div>
                );
            }
        }
    } catch (e) {}

    return (
        <span
            onClick={() => setExpanded(!expanded)}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-sans cursor-pointer transition-colors mr-1 group relative ${isSuccess
                ? 'bg-green-500/10 text-green-400 hover:bg-green-500/20'
                : 'bg-red-500/10 text-red-400 hover:bg-red-500/20'
                }`}
        >
            <span className="material-symbols-outlined text-[10px]">
                {isSuccess ? 'check' : 'close'}
            </span>
            <span className="max-w-[100px] truncate">{toolName}</span>

            {expanded && (
                <div className="absolute top-6 left-0 z-50 bg-elevated border border-white/10 p-2 rounded-lg shadow-xl w-[300px] whitespace-pre-wrap text-[10px] text-text-secondary">
                    {typeof result === 'string' ? result : JSON.stringify(result, null, 2)}
                </div>
            )}
        </span>
    );
};

export const CompileUploadResultNode = ({ result }: { result: any }) => {
    const res = result.functionResponse?.response;
    const name = result.functionResponse?.name || '';
    const isUpload = name.includes('upload');

    let parsedText = '';
    let parsedObj: any = null;

    if (typeof res === 'string') {
        parsedText = res;
        try {
            parsedObj = JSON.parse(res);
        } catch (e) {}
    } else if (res && typeof res.result === 'string') {
        parsedText = res.result;
        try {
            parsedObj = JSON.parse(res.result);
        } catch (e) {}
    } else if (res && typeof res === 'object') {
        parsedObj = res;
    }

    let isSuccess = false;
    let board = 'Unknown Board';
    let duration = 0;
    let flash: any = undefined;
    let ram: any = undefined;
    let port = '';
    let errors: string[] = [];

    if (parsedObj) {
        isSuccess = parsedObj.status === 'success' || parsedObj.success === true;
        board = parsedObj.board || board;
        duration = parsedObj.duration || parsedObj.duration_ms || duration;
        port = parsedObj.port || port;
        errors = parsedObj.errors || [];
        
        if (parsedObj.flash) {
            flash = {
                used: parsedObj.flash.used,
                max: parsedObj.flash.max || parsedObj.flash.total || 0,
                percent: parsedObj.flash.percent
            };
        }
        if (parsedObj.ram) {
            ram = {
                used: parsedObj.ram.used,
                max: parsedObj.ram.max || parsedObj.ram.total || 0,
                percent: parsedObj.ram.percent
            };
        }
    } else if (parsedText) {
        isSuccess = !parsedText.toLowerCase().includes('failed') && !parsedText.toLowerCase().includes('error');
        const parsedStats = parseCompileOutput(parsedText);
        if (parsedStats) {
            flash = parsedStats.flash;
            ram = parsedStats.ram;
        }
        
        const flashMatch = parsedText.match(/Flash:\s*(\d+)\s*\/\s*(\d+)\s*bytes\s*\((\d+)%\)/i);
        if (flashMatch) {
            flash = {
                used: parseInt(flashMatch[1], 10),
                max: parseInt(flashMatch[2], 10),
                percent: parseInt(flashMatch[3], 10)
            };
        }
        const ramMatch = parsedText.match(/RAM:\s*(\d+)\s*\/\s*(\d+)\s*bytes\s*\((\d+)%\)/i);
        if (ramMatch) {
            ram = {
                used: parseInt(ramMatch[1], 10),
                max: parseInt(ramMatch[2], 10),
                percent: parseInt(ramMatch[3], 10)
            };
        }
    }

    const flashPercent = flash ? Math.min((flash.used / flash.max) * 100, 100) : 0;
    const ramPercent = ram ? Math.min((ram.used / ram.max) * 100, 100) : 0;
    const getBarColor = (pct: number) => pct < 70 ? '#22c55e' : pct < 90 ? '#eab308' : '#ef4444';

    return (
        <div className={`my-2 p-2 rounded-lg border ${isSuccess ? 'bg-green-500/5 border-green-500/20' : 'bg-red-500/5 border-red-500/20'}`}>
            <div className="flex items-center gap-2">
                <span className={`material-symbols-outlined text-base ${isSuccess ? 'text-green-400' : 'text-red-400'}`}>
                    {isSuccess ? 'check_circle' : 'error'}
                </span>
                <span className={`text-xs font-semibold ${isSuccess ? 'text-green-400' : 'text-red-400'}`}>
                    {isUpload ? (isSuccess ? 'Uploaded' : 'Upload Failed') : (isSuccess ? 'Compiled' : 'Build Failed')}
                </span>
                <span className="text-[10px] text-text-tertiary">{board}</span>
                {port && <span className="text-[10px] text-text-tertiary">→ {port}</span>}
                <span className="text-[10px] text-text-tertiary ml-auto">{(duration / 1000).toFixed(1)}s</span>
            </div>

            {isSuccess && !isUpload && flash && ram && (
                <div className="flex items-center gap-4 mt-2 pl-6">
                    <div className="flex items-center gap-1.5">
                        <span className="text-[9px] text-text-tertiary w-7">Flash</span>
                        <div className="w-14 h-1.5 bg-white/10 rounded-full overflow-hidden">
                            <div className="h-full rounded-full" style={{ width: `${flashPercent}%`, backgroundColor: getBarColor(flashPercent) }} />
                        </div>
                        <span className="text-[9px] text-text-secondary w-6">{Math.round(flashPercent)}%</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <span className="text-[9px] text-text-tertiary w-5">RAM</span>
                        <div className="w-14 h-1.5 bg-white/10 rounded-full overflow-hidden">
                            <div className="h-full rounded-full" style={{ width: `${ramPercent}%`, backgroundColor: getBarColor(ramPercent) }} />
                        </div>
                        <span className="text-[9px] text-text-secondary w-6">{Math.round(ramPercent)}%</span>
                    </div>
                </div>
            )}

            {!isSuccess && errors.length > 0 && (
                <div className="mt-2 pl-6 space-y-0.5">
                    {errors.slice(0, 3).map((err: string, i: number) => (
                        <div key={i} className="text-[10px] text-red-300 font-sans truncate" data-tooltip={err}>
                            • {err}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

export const AgentIdentityBadge = ({ agentName }: { agentName?: string }) => {
    if (!agentName || agentName === 'Aura Core') return null;

    const agentStyles: Record<string, { icon: string; color: string; bg: string }> = {
        'research_agent': { icon: 'search', color: 'text-blue-400', bg: 'bg-blue-500/10 border-blue-500/30' },
        'hardware_agent': { icon: 'developer_board', color: 'text-orange-400', bg: 'bg-orange-500/10 border-orange-500/30' },
        'coding_agent': { icon: 'code', color: 'text-green-400', bg: 'bg-green-500/10 border-green-500/30' },
        'workflow_agent': { icon: 'route', color: 'text-purple-400', bg: 'bg-purple-500/10 border-purple-500/30' },
        'analysis_agent': { icon: 'analytics', color: 'text-cyan-400', bg: 'bg-cyan-500/10 border-cyan-500/30' },
    };

    const style = agentStyles[agentName] || { icon: 'smart_toy', color: 'text-primary', bg: 'bg-primary/10 border-primary/30' };

    return (
        <div className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-full border text-[9px] font-bold uppercase tracking-wider ${style.bg} ${style.color}`}>
            <span className="material-symbols-outlined text-[12px]">{style.icon}</span>
            {agentName.replace('_agent', '').replace('_', ' ')}
        </div>
    );
};
