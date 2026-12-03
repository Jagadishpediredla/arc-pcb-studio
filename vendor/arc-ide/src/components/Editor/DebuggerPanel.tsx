import React, { useState } from 'react';
import { HardwareDebugState } from '../../types';
import { ArcSelectDropdown } from '../Common/ArcSelectDropdown';

interface DebuggerPanelProps {
    state: HardwareDebugState;
    onAction?: (action: string) => void;
    onBack?: () => void;
}

export const DebuggerPanel: React.FC<DebuggerPanelProps> = ({ state, onAction, onBack }) => {
    const session = state?.session || { isActive: false, locals: [], backtrace: [], breakpoints: [] };
    const locals = Array.isArray(session.locals) ? session.locals : [];
    const backtrace = Array.isArray(session.backtrace) ? session.backtrace : [];
    const breakpoints = Array.isArray(session.breakpoints) ? session.breakpoints : [];

    const [expanded, setExpanded] = useState({ 
        locals: true, 
        stack: true, 
        breakpoints: true, 
        registers: true, 
        peripherals: true 
    });

    const [selectedPeripheral, setSelectedPeripheral] = useState('GPIOA');
    const toggle = (key: keyof typeof expanded) => setExpanded(prev => ({ ...prev, [key]: !prev[key] }));

    return (
        <div data-arc-debugger className="flex flex-col h-full bg-panel font-display w-full overflow-hidden">
            {/* ── HEADER ── */}
            <div className="shrink-0 flex flex-col bg-card shadow-card">
                <div className="h-10 flex items-center justify-between px-3">
                    <div className="flex items-center gap-2">
                        <button 
                            onClick={() => {
                                onAction?.('stop');
                                onBack?.();
                            }}
                            className="w-7 h-7 flex items-center justify-center hover:bg-white/5 rounded-full text-text-tertiary hover:text-text-primary transition-all"
                            data-tooltip-right="Exit Debugging"
                        >
                            <span className="material-symbols-outlined text-[18px]">arrow_back</span>
                        </button>
                        <span className="text-[9px] font-black text-accent-amber uppercase tracking-[0.2em] flex items-center gap-1.5">
                            <span className="material-symbols-outlined text-[14px] animate-pulse">bug_report</span>
                            Debugging Mode
                        </span>
                    </div>
                    {session.isActive && (
                        <span className={`text-[8px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider ${
                            session.strategy === 'pro' 
                                ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' 
                                : 'bg-blue-500/10 text-blue-400 border border-blue-500/20'
                        }`}>
                            {session.strategy === 'pro' ? 'JTAG (PRO)' : 'Serial (BASIC)'}
                        </span>
                    )}
                </div>
                
                {/* ── ACTION BAR ── */}
                <div className="h-10 px-2 pb-2 flex items-center justify-center">
                    <div className="flex items-center gap-0.5 bg-white/5 p-0.5 rounded-lg border border-white/5 w-full justify-around">
                        <button 
                            onClick={() => onAction?.('continue')}
                            className="flex-1 py-1 hover:bg-emerald-500/10 rounded-md text-emerald-400 transition-all hover:scale-105" 
                            data-tooltip-below="Continue (F5)"
                        >
                            <span className="material-symbols-outlined text-[16px]">play_arrow</span>
                        </button>
                        <button 
                            onClick={() => onAction?.('step_over')}
                            className="flex-1 py-1 hover:bg-blue-500/10 rounded-md text-blue-400 transition-all hover:scale-105" 
                            data-tooltip-below="Step Over (F10)"
                        >
                            <span className="material-symbols-outlined text-[16px]">redo</span>
                        </button>
                        <button 
                            onClick={() => onAction?.('step_into')}
                            className="flex-1 py-1 hover:bg-white/5 rounded-md text-text-primary transition-all hover:scale-105" 
                            data-tooltip-below="Step Into (F11)"
                        >
                            <span className="material-symbols-outlined text-[16px]">south_east</span>
                        </button>
                        <div className="w-px h-3 bg-white/10"></div>
                        <button 
                            onClick={() => onAction?.('stop')}
                            className="flex-1 py-1 hover:bg-rose-500/10 rounded-md text-rose-400 transition-all hover:scale-105" 
                            data-tooltip-below="Stop Session"
                        >
                            <span className="material-symbols-outlined text-[16px]">stop</span>
                        </button>
                    </div>
                </div>
            </div>

            {/* ── CONTENT ── */}
            <div className="flex-1 overflow-y-auto custom-scrollbar p-2 flex flex-col gap-2">
                
                {/* Registers Card */}
                <div className="flex flex-col bg-white/[0.03] border border-white/5 rounded-xl overflow-hidden transition-all">
                    <div 
                        onClick={() => toggle('registers')}
                        className="px-3 py-2 bg-white/[0.02] hover:bg-white/[0.04] text-[9px] font-bold text-text-muted uppercase tracking-[0.15em] flex items-center justify-between group transition-colors cursor-pointer select-none"
                    >
                        <div className="flex items-center gap-2">
                            <span className="material-symbols-outlined text-[12px] text-cyan-400/70">memory</span>
                            CPU Registers
                        </div>
                        <span className={`material-symbols-outlined text-[14px] transition-transform duration-200 ${expanded.registers ? '' : '-rotate-90'}`}>expand_more</span>
                    </div>

                    {expanded.registers && (
                        <div className="p-2 flex flex-col gap-1.5 font-sans text-[10px]">
                            {locals.filter(v => ['PC', 'SP', 'LR'].includes(v.name)).length === 0 ? (
                                <div className="text-[10px] text-text-tertiary text-center italic opacity-30 py-2">
                                    Registers unavailable (target running)
                                </div>
                            ) : (
                                <div className="grid grid-cols-3 gap-2">
                                    {locals.filter(v => ['PC', 'SP', 'LR'].includes(v.name)).map((v, i) => (
                                        <div key={i} className="flex flex-col bg-white/5 p-1.5 rounded border border-white/5">
                                            <span className="text-[8px] text-text-tertiary font-bold tracking-wider uppercase">{v.name}</span>
                                            <span className="text-cyan-300 font-bold truncate mt-0.5">{v.value}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {/* Locals Card */}
                <div className="flex flex-col bg-white/[0.03] border border-white/5 rounded-xl overflow-hidden transition-all">
                    <div 
                        onClick={() => toggle('locals')}
                        className="px-3 py-2 bg-white/[0.02] hover:bg-white/[0.04] text-[9px] font-bold text-text-muted uppercase tracking-[0.15em] flex items-center justify-between group transition-colors cursor-pointer select-none"
                    >
                        <div className="flex items-center gap-2">
                            <span className="material-symbols-outlined text-[12px] text-[#fbbf24]/70">variables</span>
                            Variables
                        </div>
                        <span className={`material-symbols-outlined text-[14px] transition-transform duration-200 ${expanded.locals ? '' : '-rotate-90'}`}>expand_more</span>
                    </div>
                    
                    {expanded.locals && (
                        <div className="p-0.5">
                            {locals.filter(v => !['PC', 'SP', 'LR', 'Status'].includes(v.name)).length === 0 ? (
                                <div className="px-3 py-3 text-[10px] text-text-tertiary text-center italic opacity-30">
                                    No variables in scope
                                </div>
                            ) : (
                                <table className="w-full text-left text-[10px] font-sans">
                                    <tbody className="divide-y divide-white/[0.03]">
                                        {locals.filter(v => !['PC', 'SP', 'LR', 'Status'].includes(v.name)).map((v, i) => (
                                            <tr key={i} className="hover:bg-white/[0.03] group transition-colors">
                                                <td className="px-3 py-1.5 text-blue-300/60 font-medium truncate max-w-[80px]">{v.name}</td>
                                                <td className="px-3 py-1.5 text-amber-200/90 text-right font-bold group-hover:text-amber-100">{v.value}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                        </div>
                    )}
                </div>

                {/* Call Stack Card */}
                <div className="flex flex-col bg-white/[0.03] border border-white/5 rounded-xl overflow-hidden transition-all">
                    <div 
                        onClick={() => toggle('stack')}
                        className="px-3 py-2 bg-white/[0.02] hover:bg-white/[0.04] text-[9px] font-bold text-text-muted uppercase tracking-[0.15em] flex items-center justify-between group transition-colors cursor-pointer select-none"
                    >
                        <div className="flex items-center gap-2">
                            <span className="material-symbols-outlined text-[12px] text-primary/70">layers</span>
                            Call Stack
                        </div>
                        <span className={`material-symbols-outlined text-[14px] transition-transform duration-200 ${expanded.stack ? '' : '-rotate-90'}`}>expand_more</span>
                    </div>

                    {expanded.stack && (
                        <div className="flex flex-col p-1 gap-0.5">
                            {backtrace.length === 0 ? (
                                <div className="px-3 py-3 text-[10px] text-text-tertiary text-center italic opacity-30">
                                    Stack empty
                                </div>
                            ) : (
                                backtrace.map((frame, i) => (
                                    <div key={i} className={`px-2 py-1.5 rounded-lg text-[10px] font-sans cursor-pointer transition-all ${i === 0 ? 'bg-primary/10 text-primary border border-primary/20 shadow-sm' : 'text-text-secondary hover:bg-white/5 hover:text-text-primary'}`}>
                                        <div className="flex items-center gap-2 truncate">
                                            <span className={`w-1 h-1 rounded-full shrink-0 ${i === 0 ? 'bg-primary animate-pulse' : 'bg-white/20'}`}></span>
                                            <span className="truncate">{frame}</span>
                                        </div>
                                    </div>
                                ))
                            )}
                        </div>
                    )}
                </div>

                {/* Breakpoints Card */}
                <div className="flex flex-col bg-white/[0.03] border border-white/5 rounded-xl overflow-hidden transition-all">
                    <div 
                        className="px-3 py-2 bg-white/[0.02] text-[9px] font-bold text-text-muted uppercase tracking-[0.15em] flex justify-between items-center group transition-colors select-none"
                    >
                        <div 
                            className="flex items-center gap-2 cursor-pointer hover:text-text-primary transition-colors flex-1"
                            onClick={() => toggle('breakpoints')}
                        >
                            <span className="material-symbols-outlined text-[12px] text-rose-500/70">bookmark</span>
                            Breakpoints
                            <span className={`ml-auto material-symbols-outlined text-[14px] transition-transform duration-200 ${expanded.breakpoints ? '' : '-rotate-90'}`}>expand_more</span>
                        </div>
                    </div>

                    {expanded.breakpoints && (
                        <div className="flex flex-col p-1 gap-0.5">
                            {breakpoints.length === 0 ? (
                                <div className="px-3 py-4 text-[10px] text-text-tertiary italic opacity-30 text-center">
                                    No active breakpoints
                                </div>
                            ) : (
                                breakpoints.map((bp, i) => (
                                    <div key={i} className="px-2 py-1.5 flex items-center justify-between group rounded-lg hover:bg-white/5 transition-colors border border-transparent hover:border-white/5">
                                        <div className="flex items-center gap-2 overflow-hidden">
                                            <div className={`w-1.5 h-1.5 rounded-full shrink-0 ${bp.active ? 'bg-rose-500' : 'bg-rose-500/20'}`}></div>
                                            <span className="text-[10px] font-sans truncate text-text-secondary group-hover:text-text-primary">
                                                {bp.file.split(/[\\/]/).pop()}:{bp.line}
                                            </span>
                                        </div>
                                        <input 
                                            type="checkbox" 
                                            checked={bp.active} 
                                            readOnly 
                                            className="w-3 h-3 rounded-sm border-white/10 bg-white/5 text-primary focus:ring-0 cursor-pointer accent-primary" 
                                        />
                                    </div>
                                ))
                            )}
                        </div>
                    )}
                </div>

                {/* Peripherals Card */}
                <div className="flex flex-col bg-white/[0.03] border border-white/5 rounded-xl overflow-hidden transition-all">
                    <div 
                        onClick={() => toggle('peripherals')}
                        className="px-3 py-2 bg-white/[0.02] hover:bg-white/[0.04] text-[9px] font-bold text-text-muted uppercase tracking-[0.15em] flex items-center justify-between group transition-colors cursor-pointer select-none"
                    >
                        <div className="flex items-center gap-2">
                            <span className="material-symbols-outlined text-[12px] text-purple-400/70">settings_input_composite</span>
                            Peripheral Registers
                        </div>
                        <span className={`material-symbols-outlined text-[14px] transition-transform duration-200 ${expanded.peripherals ? '' : '-rotate-90'}`}>expand_more</span>
                    </div>

                    {expanded.peripherals && (
                        <div className="p-2 flex flex-col gap-2">
                            <div className="flex items-center gap-1.5">
                                <ArcSelectDropdown
                                    value={selectedPeripheral}
                                    onChange={setSelectedPeripheral}
                                    options={[
                                        { value: 'GPIOA', label: 'GPIOA (GPIO Port A)' },
                                        { value: 'GPIOB', label: 'GPIOB (GPIO Port B)' },
                                        { value: 'I2C1', label: 'I2C1 (I2C Controller 1)' },
                                        { value: 'SPI1', label: 'SPI1 (SPI Controller 1)' },
                                        { value: 'USART1', label: 'USART1 (Serial UART 1)' },
                                    ]}
                                    buttonClassName="h-7 px-2 text-[10px] flex-1"
                                />
                                <button 
                                    onClick={async () => {
                                        const peripheral = selectedPeripheral || 'GPIOA';
                                        const { invoke } = await import('@tauri-apps/api/core');
                                        try {
                                            const fqbn = state.session.strategy === 'pro' ? 'arduino:samd:arduino_zero' : 'unknown';
                                            const res = await invoke<string>('hw_debug_snapshot', { input: { fqbn, peripheral } });
                                            const parsed = JSON.parse(res);
                                            alert(`Snapshot of ${peripheral}:\n\n` + parsed.human_readable);
                                        } catch (e: any) {
                                            alert(`Failed to read peripheral: ${e.message || e}`);
                                        }
                                    }}
                                    className="px-2.5 h-7 bg-purple-600/20 hover:bg-purple-600/30 text-purple-300 border border-purple-500/20 hover:border-purple-500/35 rounded text-[10px] font-bold font-sans transition-all shrink-0"
                                >
                                    Read
                                </button>
                            </div>
                        </div>
                    )}
                </div>

            </div>
        </div>
    );
};
