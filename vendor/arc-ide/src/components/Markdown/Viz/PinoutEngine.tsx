/**
 * PinoutEngine.tsx — Microcontroller & Board Pinout Map Renderer
 *
 * Renders interactive board pinout schematics with color-coded alternate function tags
 * (ADC, DAC, PWM, I2C, SPI, UART, Capacitive Touch, Power, Ground).
 * Supports embedding custom board images or SVG chip renders.
 */

import React, { useState, useMemo } from 'react';
import { PinoutSpec, PinoutPin } from './types';

interface PinoutEngineProps {
    spec: PinoutSpec;
}

const PIN_TYPE_COLORS: Record<string, { bg: string; border: string; text: string }> = {
    pwr: { bg: '#ef4444', border: '#b91c1c', text: '#ffffff' },
    gnd: { bg: '#475569', border: '#334155', text: '#f1f5f9' },
    gpio: { bg: '#0284c7', border: '#0369a1', text: '#ffffff' },
    analog: { bg: '#10b981', border: '#047857', text: '#ffffff' },
    comm: { bg: '#a855f7', border: '#7e22ce', text: '#ffffff' },
};

export const PinoutEngine: React.FC<PinoutEngineProps> = ({ spec }) => {
    const [selectedFunction, setSelectedFunction] = useState<string | null>(null);

    // Group pins by left and right
    const { leftPins, rightPins, allFunctions } = useMemo(() => {
        const left: PinoutPin[] = [];
        const right: PinoutPin[] = [];
        const funcs = new Set<string>();

        (spec.pins || []).forEach((pin, idx) => {
            const side = pin.side || (idx % 2 === 0 ? 'left' : 'right');
            if (side === 'left') left.push(pin);
            else right.push(pin);

            (pin.functions || []).forEach(f => funcs.add(f.split('_')[0].toUpperCase()));
            if (pin.type) funcs.add(pin.type.toUpperCase());
        });

        return {
            leftPins: left,
            rightPins: right,
            allFunctions: Array.from(funcs).slice(0, 8),
        };
    }, [spec]);

    const maxPinCount = Math.max(leftPins.length, rightPins.length, 10);
    const pinRowHeight = 28;
    const boardWidth = 180;
    const boardHeight = Math.max(maxPinCount * pinRowHeight + 50, 240);
    const totalW = 660;
    const totalH = boardHeight + 60;
    const boardCenterX = totalW / 2;
    const boardLeftX = boardCenterX - boardWidth / 2;

    const isPinActive = (pin: PinoutPin) => {
        if (!selectedFunction) return true;
        const sf = selectedFunction.toUpperCase();
        if (pin.type?.toUpperCase() === sf) return true;
        return (pin.functions || []).some(f => f.toUpperCase().includes(sf));
    };

    return (
        <div className="w-full flex flex-col bg-card rounded-2xl overflow-hidden shadow-[0_8px_32px_rgba(0,0,0,0.5)] border-none my-2">
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-2.5 bg-panel border-none text-xs select-none">
                <div className="flex items-center gap-2.5">
                    <span className="material-symbols-outlined text-[17px] text-sky-400">memory</span>
                    <span className="font-bold text-white tracking-wide uppercase text-[11px]">
                        {spec.title || `${spec.boardName || 'Board'} Pinout Diagram`}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-elevated text-sky-300 font-mono text-[10px] font-bold">
                        {(spec.pins || []).length} Pins
                    </span>
                </div>

                {/* Filter Function Pills */}
                <div className="flex items-center gap-1.5 flex-wrap">
                    {selectedFunction && (
                        <button
                            onClick={() => setSelectedFunction(null)}
                            className="px-1.5 py-0.5 rounded bg-white/10 text-white text-[9px] font-bold"
                        >
                            Clear
                        </button>
                    )}
                    {allFunctions.map(f => (
                        <button
                            key={f}
                            onClick={() => setSelectedFunction(sf => sf === f ? null : f)}
                            className={`px-1.5 py-0.5 rounded text-[9px] font-sans font-bold transition-colors ${
                                selectedFunction === f
                                    ? 'bg-sky-500 text-white'
                                    : 'bg-white/5 hover:bg-white/10 text-zinc-400'
                            }`}
                        >
                            {f}
                        </button>
                    ))}
                </div>
            </div>

            {/* Pinout Canvas */}
            <div className="w-full overflow-x-auto custom-scrollbar p-3 flex justify-center">
                <svg
                    viewBox={`0 0 ${totalW} ${totalH}`}
                    style={{ width: `${totalW}px`, height: `${totalH}px`, minWidth: '100%' }}
                    className="select-none font-sans"
                >
                    {/* Center Board PCB Body */}
                    <rect
                        x={boardLeftX}
                        y="30"
                        width={boardWidth}
                        height={boardHeight}
                        rx="12"
                        fill="var(--bg-panel)"
                        stroke="#38bdf8"
                        strokeWidth="2"
                        filter="drop-shadow(0 10px 25px rgba(0,0,0,0.6))"
                    />

                    {/* USB Port Outline at Top */}
                    <rect
                        x={boardCenterX - 22}
                        y="18"
                        width="44"
                        height="20"
                        rx="3"
                        fill="#334155"
                        stroke="#64748b"
                        strokeWidth="1.5"
                    />
                    <text x={boardCenterX} y="32" fill="#94a3b8" fontSize="8" fontFamily="sans-serif" textAnchor="middle">
                        USB-C
                    </text>

                    {/* Optional Custom Board Image Embedded in Center */}
                    {spec.image ? (
                        <image
                            href={spec.image}
                            x={boardLeftX + 15}
                            y="75"
                            width={boardWidth - 30}
                            height={boardHeight - 130}
                            preserveAspectRatio="xMidYMid meet"
                            opacity="0.9"
                        />
                    ) : (
                        /* Default MCU IC Package in Center */
                        <g transform={`translate(${boardCenterX - 45}, ${boardHeight / 2 - 30})`}>
                            <rect
                                x="0"
                                y="0"
                                width="90"
                                height="90"
                                rx="6"
                                fill="var(--bg-elevated)"
                                stroke="#475569"
                                strokeWidth="1.5"
                            />
                            {/* Pin 1 Dot */}
                            <circle cx="12" cy="12" r="3" fill="#64748b" />
                            <text x="45" y="48" fill="#f8fafc" fontSize="11" fontWeight="bold" textAnchor="middle">
                                {spec.boardName}
                            </text>
                            <text x="45" y="62" fill="#94a3b8" fontSize="8" fontFamily="sans-serif" textAnchor="middle">
                                SoC / MCU
                            </text>
                        </g>
                    )}

                    {/* Left Pins */}
                    {leftPins.map((pin, i) => {
                        const y = 55 + i * pinRowHeight;
                        const active = isPinActive(pin);
                        const pCol = PIN_TYPE_COLORS[pin.type || 'gpio'] || PIN_TYPE_COLORS.gpio;

                        return (
                            <g key={`lpin-${i}`} opacity={active ? 1 : 0.25} className="transition-opacity duration-150">
                                {/* Connecting Wire Trace */}
                                <line x1="170" y1={y} x2={boardLeftX} y2={y} stroke="#475569" strokeWidth="1.5" />
                                <circle cx={boardLeftX + 8} cy={y} r="3" fill="#facc15" stroke="#713f12" strokeWidth="1" />

                                {/* Pin Number Badge */}
                                <rect x="145" y={y - 8} width="22" height="16" rx="3" fill="var(--bg-elevated)" stroke="#334155" />
                                <text x="156" y={y + 3.5} fill="#94a3b8" fontSize="8" fontFamily="sans-serif" textAnchor="middle">
                                    {pin.pin}
                                </text>

                                {/* Pin Name Pill */}
                                <rect
                                    x="45"
                                    y={y - 9}
                                    width="95"
                                    height="18"
                                    rx="4"
                                    fill={pCol.bg}
                                    stroke={pCol.border}
                                />
                                <text x="92" y={y + 3.5} fill={pCol.text} fontSize="9" fontWeight="bold" fontFamily="sans-serif" textAnchor="middle">
                                    {pin.name}
                                </text>

                                {/* Alternate Function Badges */}
                                {pin.functions?.slice(0, 1).map((fn, fIdx) => (
                                    <text key={fIdx} x="40" y={y + 3.5} fill="#a855f7" fontSize="8" fontFamily="sans-serif" textAnchor="end">
                                        {fn}
                                    </text>
                                ))}
                            </g>
                        );
                    })}

                    {/* Right Pins */}
                    {rightPins.map((pin, i) => {
                        const y = 55 + i * pinRowHeight;
                        const active = isPinActive(pin);
                        const pCol = PIN_TYPE_COLORS[pin.type || 'gpio'] || PIN_TYPE_COLORS.gpio;
                        const rightBoardX = boardLeftX + boardWidth;

                        return (
                            <g key={`rpin-${i}`} opacity={active ? 1 : 0.25} className="transition-opacity duration-150">
                                {/* Connecting Wire Trace */}
                                <line x1={rightBoardX} y1={y} x2={totalW - 170} y2={y} stroke="#475569" strokeWidth="1.5" />
                                <circle cx={rightBoardX - 8} cy={y} r="3" fill="#facc15" stroke="#713f12" strokeWidth="1" />

                                {/* Pin Number Badge */}
                                <rect x={totalW - 167} y={y - 8} width="22" height="16" rx="3" fill="var(--bg-elevated)" stroke="#334155" />
                                <text x={totalW - 156} y={y + 3.5} fill="#94a3b8" fontSize="8" fontFamily="sans-serif" textAnchor="middle">
                                    {pin.pin}
                                </text>

                                {/* Pin Name Pill */}
                                <rect
                                    x={totalW - 140}
                                    y={y - 9}
                                    width="95"
                                    height="18"
                                    rx="4"
                                    fill={pCol.bg}
                                    stroke={pCol.border}
                                />
                                <text x={totalW - 92} y={y + 3.5} fill={pCol.text} fontSize="9" fontWeight="bold" fontFamily="sans-serif" textAnchor="middle">
                                    {pin.name}
                                </text>

                                {/* Alternate Function Badges */}
                                {pin.functions?.slice(0, 1).map((fn, fIdx) => (
                                    <text key={fIdx} x={totalW - 40} y={y + 3.5} fill="#a855f7" fontSize="8" fontFamily="sans-serif" textAnchor="start">
                                        {fn}
                                    </text>
                                ))}
                            </g>
                        );
                    })}
                </svg>
            </div>
        </div>
    );
};
