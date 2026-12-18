/**
 * WaveformEngine.tsx — Deterministic Protocol & Waveform SVG Generator
 *
 * Algorithmically generates bit-accurate SVG waveforms from protocol specs.
 * Supports: UART, SPI, I2C, PWM, and custom digital SignalTimelines.
 */

import React, { useMemo, useState, useRef, useId } from 'react';
import { WaveformSpec, SignalTrace, ProtocolParams } from './types';

interface WaveformEngineProps {
    spec: WaveformSpec;
    isFullscreen?: boolean;
}

export const WaveformEngine: React.FC<WaveformEngineProps> = ({ spec, isFullscreen = false }) => {
    const [hoverX, setHoverX] = useState<number | null>(null);
    const [cursorTime, setCursorTime] = useState<string | null>(null);
    const [zoom, setZoom] = useState<number>(1);
    const containerRef = useRef<SVGSVGElement | null>(null);
    const gridPatternId = `wave-grid-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;

    // ── Generate Signals from Protocol or Use Direct Spec ─────────────────────────
    const { traces, timeLabels, totalUnits } = useMemo(() => {
        const proto = typeof spec.protocol === 'string' ? spec.protocol.trim().toLowerCase() : '';
        const p: ProtocolParams = spec.params || {};
        const rawSignals = Array.isArray(spec.signals) && spec.signals.length > 0
            ? spec.signals
            : (Array.isArray((spec as any).traces) && (spec as any).traces.length > 0 ? (spec as any).traces as SignalTrace[] : null);

        if (rawSignals) {
            // Calculate max time from transitions
            let maxT = 10;
            rawSignals.forEach(s => {
                s.transitions?.forEach(([t]) => { if (t > maxT) maxT = t; });
                s.data?.forEach(d => { if (d.end > maxT) maxT = d.end; });
            });
            return {
                traces: rawSignals,
                timeLabels: spec.labels || [],
                totalUnits: Math.max(maxT + 1, 10),
            };
        }

        // ── 1. UART Protocol Generator ──────────────────────────────────────────
        if (proto === 'uart') {
            const rawBytes = p.bytes || (typeof p.payload === 'string' ? p.payload.split('').map(c => c.charCodeAt(0)) : [0x55]);
            const byteVal = rawBytes[0] ?? 0x55;
            const bits: number[] = [];
            for (let i = 0; i < 8; i++) {
                bits.push((byteVal >> i) & 1); // LSB first
            }

            const trans: Array<[number, number]> = [];
            const dataLabels: Array<{ start: number; end: number; label: string; color?: string }> = [];

            // Idle state before packet (1 bit length)
            trans.push([0, 1]);
            dataLabels.push({ start: 0, end: 1, label: 'IDLE', color: '#64748b' });

            // Start bit (always 0)
            trans.push([1, 0]);
            dataLabels.push({ start: 1, end: 2, label: 'START (0)', color: '#f43f5e' });

            // 8 Data Bits
            for (let i = 0; i < 8; i++) {
                const bit = bits[i];
                const t = 2 + i;
                trans.push([t, bit]);
                dataLabels.push({
                    start: t,
                    end: t + 1,
                    label: `D${i}: ${bit}`,
                    color: bit ? '#10b981' : '#38bdf8'
                });
            }

            // Optional Parity or Stop Bit
            const stopStart = 10;
            trans.push([stopStart, 1]);
            dataLabels.push({ start: stopStart, end: stopStart + 1, label: 'STOP (1)', color: '#f59e0b' });
            trans.push([stopStart + 1, 1]); // IDLE tail

            const uartTrace: SignalTrace = {
                name: 'TX',
                color: '#38bdf8',
                transitions: trans,
                data: dataLabels
            };

            const labels = [
                { time: 1, text: 'Start', color: '#f43f5e' },
                { time: 6, text: `Byte: 0x${byteVal.toString(16).toUpperCase()} ('${String.fromCharCode(byteVal)}')`, color: '#10b981' },
                { time: 10, text: 'Stop', color: '#f59e0b' }
            ];

            return { traces: [uartTrace], timeLabels: labels, totalUnits: 12 };
        }

        // ── 2. SPI Protocol Generator ───────────────────────────────────────────
        if (proto === 'spi') {
            const cpol = p.cpol ?? 0; // clock idle level
            const cpha = p.cpha ?? 0; // clock phase
            const byteVal = (p.bytes && p.bytes[0]) || (typeof p.payload === 'string' ? p.payload.charCodeAt(0) : 0xA5);
            const bits: number[] = [];
            for (let i = 7; i >= 0; i--) {
                bits.push((byteVal >> i) & 1); // MSB first for SPI
            }

            const total = 20;
            // CS (Active Low)
            const csTrans: Array<[number, number]> = [[0, 1], [1, 0], [18, 1], [total, 1]];
            
            // SCLK (8 cycles from t=2 to t=18)
            const sclkTrans: Array<[number, number]> = [[0, cpol]];
            for (let t = 2; t < 18; t++) {
                const clockActive = (t % 2 === 0) ? (cpol === 0 ? 1 : 0) : cpol;
                sclkTrans.push([t, clockActive]);
            }
            sclkTrans.push([18, cpol]);

            // MOSI Data
            const mosiTrans: Array<[number, number]> = [[0, 0]];
            const mosiLabels: Array<{ start: number; end: number; label: string; color?: string }> = [];
            bits.forEach((b, idx) => {
                const start = 2 + idx * 2;
                mosiTrans.push([start, b]);
                mosiLabels.push({
                    start,
                    end: start + 2,
                    label: `b${7 - idx}: ${b}`,
                    color: b ? '#a855f7' : '#64748b'
                });
            });
            mosiTrans.push([18, 0]);

            return {
                traces: [
                    { name: 'CS / SS', color: '#f43f5e', transitions: csTrans },
                    { name: `SCLK (CPOL=${cpol})`, color: '#f59e0b', transitions: sclkTrans },
                    { name: 'MOSI (Data)', color: '#a855f7', transitions: mosiTrans, data: mosiLabels }
                ],
                timeLabels: [
                    { time: 1, text: 'CS Asserted', color: '#f43f5e' },
                    { time: 10, text: `SPI Byte: 0x${byteVal.toString(16).toUpperCase()}`, color: '#a855f7' },
                    { time: 18, text: 'CS Deasserted', color: '#f43f5e' }
                ],
                totalUnits: total
            };
        }

        // ── 3. I2C Protocol Generator ───────────────────────────────────────────
        if (proto === 'i2c') {
            const addr = p.address || '0x3C';
            const rw = (p.rw || 'W').toUpperCase().startsWith('W') ? '0 (W)' : '1 (R)';
            const total = 22;

            // SCL
            const sclTrans: Array<[number, number]> = [
                [0, 1], [1, 1], // START
                [2, 0], [3, 1], [4, 0], [5, 1], [6, 0], [7, 1], // Addr bits
                [8, 0], [9, 1], [10, 0], [11, 1], [12, 0], [13, 1],
                [14, 0], [15, 1], // RW
                [16, 0], [17, 1], // ACK
                [18, 0], [19, 1], [20, 1] // STOP
            ];

            // SDA
            const sdaTrans: Array<[number, number]> = [
                [0, 1], [1, 0], // START: SDA drops while SCL=1
                [2, 0], [4, 1], [6, 1], [8, 1], [10, 1], [12, 0], [14, 0], // Address bits
                [16, 0], // ACK (slave pulls low)
                [18, 0], [20, 1] // STOP: SDA rises while SCL=1
            ];

            const sdaLabels = [
                { start: 0, end: 2, label: 'START', color: '#f43f5e' },
                { start: 2, end: 14, label: `ADDR (${addr})`, color: '#38bdf8' },
                { start: 14, end: 16, label: `R/W: ${rw}`, color: '#a855f7' },
                { start: 16, end: 18, label: 'ACK (0)', color: '#10b981' },
                { start: 18, end: 21, label: 'STOP', color: '#f59e0b' }
            ];

            return {
                traces: [
                    { name: 'SCL (Clock)', color: '#f59e0b', transitions: sclTrans },
                    { name: 'SDA (Data)', color: '#38bdf8', transitions: sdaTrans, data: sdaLabels }
                ],
                timeLabels: [
                    { time: 1, text: 'START Condition', color: '#f43f5e' },
                    { time: 17, text: 'Slave ACK', color: '#10b981' },
                    { time: 20, text: 'STOP Condition', color: '#f59e0b' }
                ],
                totalUnits: total
            };
        }

        // ── 4. PWM Waveform Generator ───────────────────────────────────────────
        if (proto === 'pwm') {
            const duty = Math.min(Math.max((p.dutyCycle ?? 50), 5), 95);
            const total = 24;
            const period = 8;
            const highTime = (duty / 100) * period;

            const pwmTrans: Array<[number, number]> = [[0, 0]];
            for (let cycle = 0; cycle < 3; cycle++) {
                const cStart = cycle * period;
                pwmTrans.push([cStart, 1]);
                pwmTrans.push([cStart + highTime, 0]);
            }
            pwmTrans.push([total, 0]);

            return {
                traces: [
                    {
                        name: `PWM (${duty}% Duty)`,
                        color: '#10b981',
                        transitions: pwmTrans,
                        data: [
                            { start: 0, end: highTime, label: `T_on (${duty}%)`, color: '#10b981' },
                            { start: highTime, end: period, label: `T_off`, color: '#64748b' }
                        ]
                    }
                ],
                timeLabels: [
                    { time: 0, text: 'Cycle 1 Start', color: '#10b981' },
                    { time: period, text: 'Cycle 2', color: '#38bdf8' },
                    { time: period * 2, text: 'Cycle 3', color: '#38bdf8' }
                ],
                totalUnits: total
            };
        }

        // Do not fabricate dummy CLK/DATA traces when no signals or supported protocol are provided
        return {
            traces: [] as SignalTrace[],
            timeLabels: [] as Array<{ time: number; text: string; color?: string }>,
            totalUnits: 0
        };
    }, [spec]);

    // ── SVG Geometry Layout ───────────────────────────────────────────────────
    const labelWidth = isFullscreen ? 148 : 130;
    const signalHeight = isFullscreen ? 58 : 44;
    const signalGap = isFullscreen ? 28 : 24;
    const topPadding = isFullscreen ? 44 : 38;
    const bottomPadding = isFullscreen ? 36 : 30;
    const unitWidth = (isFullscreen ? 64 : 48) * zoom;
    const waveAreaWidth = totalUnits * unitWidth;
    const totalSvgWidth = labelWidth + waveAreaWidth + 30;
    const totalSvgHeight = topPadding + (traces.length * (signalHeight + signalGap)) + bottomPadding;

    // Build SVG polyline/path for each signal trace
    const renderedTraces = useMemo(() => {
        return traces.map((trace, idx) => {
            const yTop = topPadding + idx * (signalHeight + signalGap);
            const yBottom = yTop + signalHeight;

            // Sort transitions by time
            const trans = [...(trace.transitions || [])].sort((a, b) => a[0] - b[0]);
            if (trans.length === 0) return null;

            let pathD = '';
            let currentLevel = trans[0][1];
            let currentX = labelWidth + trans[0][0] * unitWidth;
            let currentY = currentLevel === 1 ? yTop : yBottom;

            pathD += `M ${currentX} ${currentY}`;

            for (let i = 1; i < trans.length; i++) {
                const [nextT, nextLevel] = trans[i];
                const nextX = labelWidth + nextT * unitWidth;
                const nextY = nextLevel === 1 ? yTop : yBottom;

                // Horizontal line to transition point
                pathD += ` L ${nextX} ${currentY}`;
                // Vertical transition edge
                if (nextLevel !== currentLevel) {
                    pathD += ` L ${nextX} ${nextY}`;
                }

                currentX = nextX;
                currentY = nextY;
                currentLevel = nextLevel;
            }

            return {
                trace,
                yTop,
                yBottom,
                pathD,
                color: trace.color || '#38bdf8'
            };
        });
    }, [traces, unitWidth, topPadding, signalHeight, signalGap]);

    if (traces.length === 0) {
        return (
            <div className="w-full flex flex-col items-center justify-center gap-1.5 py-8 px-4 text-center bg-card rounded-xl border-0">
                <span className="material-symbols-outlined text-[20px] text-zinc-500">waves</span>
                <p className="text-xs font-medium text-zinc-300">No waveform signals specified</p>
                <p className="text-[11px] text-zinc-500">Provide `signals` transitions or a supported `protocol` (UART, SPI, I2C, PWM).</p>
            </div>
        );
    }

    return (
        <div className={`w-full flex flex-col bg-transparent border-0 rounded-xl overflow-hidden shadow-none ${isFullscreen ? 'flex-1 h-full min-h-0' : ''}`}>
            {/* Toolbar */}
            <div className="flex items-center justify-between px-2 py-1.5 bg-transparent border-b border-white/5 text-[11px] select-none shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                    {!isFullscreen && (
                        <>
                            <span className="material-symbols-outlined text-[15px] text-cyan-400 shrink-0">show_chart</span>
                            <span className="font-bold text-text-primary tracking-wide uppercase text-[10px] truncate">
                                {spec.title || (spec.protocol ? `${spec.protocol.toUpperCase()} Timing Diagram` : 'Waveform Analyzer')}
                            </span>
                        </>
                    )}
                    {spec.protocol && (
                        <span className="px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-300 font-sans text-[9px] font-bold">
                            {spec.protocol.toUpperCase()}
                        </span>
                    )}
                    {isFullscreen && !spec.protocol && (
                        <span className="text-[10px] text-zinc-400 font-medium">{traces.length} Signals</span>
                    )}
                </div>

                <div className="flex items-center gap-1.5">
                    {cursorTime && (
                        <span className="font-sans text-[10px] text-zinc-400 mr-2">
                            t = <span className="text-cyan-300 font-bold">{cursorTime}</span>
                        </span>
                    )}
                    <button
                        type="button"
                        onClick={() => setZoom(z => Math.max(0.6, parseFloat((z - 0.2).toFixed(2))))}
                        className="w-6 h-6 rounded bg-elevated hover:bg-elevated-hover text-text-secondary flex items-center justify-center transition-colors text-xs font-bold border-0 cursor-pointer"
                        aria-label="Zoom Out"
                    >
                        -
                    </button>
                    <button
                        type="button"
                        onClick={() => setZoom(1)}
                        className="text-[10px] font-sans text-zinc-400 hover:text-text-primary w-9 text-center bg-transparent border-0 cursor-pointer"
                        title="Reset Zoom"
                    >
                        {Math.round(zoom * 100)}%
                    </button>
                    <button
                        type="button"
                        onClick={() => setZoom(z => Math.min(3, parseFloat((z + 0.2).toFixed(2))))}
                        className="w-6 h-6 rounded bg-elevated hover:bg-elevated-hover text-text-secondary flex items-center justify-center transition-colors text-xs font-bold border-0 cursor-pointer"
                        aria-label="Zoom In"
                    >
                        +
                    </button>
                </div>
            </div>

            {/* Scrollable SVG Viewport */}
            <div className={`w-full overflow-auto custom-scrollbar ${isFullscreen ? 'flex-1 min-h-0 flex items-center p-4 bg-card rounded-xl mt-2' : 'p-2'}`}>
                <svg
                    ref={containerRef}
                    viewBox={`0 0 ${totalSvgWidth} ${totalSvgHeight}`}
                    style={{ width: `${totalSvgWidth}px`, height: `${totalSvgHeight}px`, minWidth: '100%' }}
                    className="select-none font-sans"
                    onMouseMove={(e) => {
                        if (!containerRef.current) return;
                        const rect = containerRef.current.getBoundingClientRect();
                        const x = e.clientX - rect.left;
                        if (x >= labelWidth) {
                            setHoverX(x);
                            const tVal = ((x - labelWidth) / unitWidth).toFixed(2);
                            setCursorTime(`${tVal} ${spec.timeUnit || 'units'}`);
                        } else {
                            setHoverX(null);
                            setCursorTime(null);
                        }
                    }}
                    onMouseLeave={() => {
                        setHoverX(null);
                        setCursorTime(null);
                    }}
                >
                    <defs>
                        <pattern id={gridPatternId} width={unitWidth} height="20" patternUnits="userSpaceOnUse">
                            <line x1={unitWidth} y1="0" x2={unitWidth} y2="20" stroke="rgba(255,255,255,0.03)" strokeWidth="1" />
                        </pattern>
                    </defs>

                    {/* Vertical Time Gridlines */}
                    {Array.from({ length: totalUnits + 1 }).map((_, i) => {
                        const x = labelWidth + i * unitWidth;
                        return (
                            <g key={`grid-${i}`}>
                                <line
                                    x1={x}
                                    y1={topPadding - 10}
                                    x2={x}
                                    y2={totalSvgHeight - bottomPadding}
                                    stroke="rgba(255,255,255,0.05)"
                                    strokeWidth="1"
                                    strokeDasharray="2 3"
                                />
                                <text
                                    x={x}
                                    y={topPadding - 15}
                                    fill="rgba(255,255,255,0.3)"
                                    fontSize="9"
                                    fontFamily="sans-serif"
                                    textAnchor="middle"
                                >
                                    {i}
                                </text>
                            </g>
                        );
                    })}

                    {/* Render Traces & Data Blocks */}
                    {renderedTraces.map((item, idx) => {
                        if (!item) return null;
                        const { trace, yTop, yBottom, pathD, color } = item;

                        return (
                            <g key={`trace-${idx}`}>
                                {/* Signal Background Track */}
                                <rect
                                    x={labelWidth}
                                    y={yTop - 4}
                                    width={waveAreaWidth}
                                    height={signalHeight + 8}
                                    fill="rgba(255,255,255,0.015)"
                                    rx="4"
                                />

                                {/* Signal Name Badge */}
                                <g transform={`translate(10, ${yTop + signalHeight / 2})`}>
                                    <rect
                                        x="0"
                                        y="-12"
                                        width={labelWidth - 20}
                                        height="24"
                                        rx="5"
                                        fill="rgba(255,255,255,0.03)"
                                        stroke="rgba(255,255,255,0.08)"
                                    />
                                    <circle cx="10" cy="0" r="3.5" fill={color} />
                                    <text
                                        x="20"
                                        y="3.5"
                                        fill="#e2e8f0"
                                        fontSize="10"
                                        fontWeight="600"
                                        fontFamily="sans-serif"
                                    >
                                        {trace.name}
                                    </text>
                                </g>

                                {/* Logic Level 0/1 Guide Lines */}
                                <line
                                    x1={labelWidth}
                                    y1={yTop}
                                    x2={labelWidth + waveAreaWidth}
                                    y2={yTop}
                                    stroke="rgba(255,255,255,0.04)"
                                    strokeWidth="1"
                                />
                                <line
                                    x1={labelWidth}
                                    y1={yBottom}
                                    x2={labelWidth + waveAreaWidth}
                                    y2={yBottom}
                                    stroke="rgba(255,255,255,0.04)"
                                    strokeWidth="1"
                                />

                                {/* Data Block Labels (e.g. UART bit tags, I2C address) */}
                                {trace.data?.map((db, dbIdx) => {
                                    const bx = labelWidth + db.start * unitWidth;
                                    const bw = (db.end - db.start) * unitWidth;
                                    const bColor = db.color || color;
                                    return (
                                        <g key={`db-${dbIdx}`}>
                                            <rect
                                                x={bx + 1}
                                                y={yTop}
                                                width={bw - 2}
                                                height={signalHeight}
                                                fill={bColor}
                                                fillOpacity="0.08"
                                                stroke={bColor}
                                                strokeOpacity="0.25"
                                                rx="3"
                                            />
                                            <text
                                                x={bx + bw / 2}
                                                y={yTop + signalHeight / 2 + 3}
                                                fill={bColor}
                                                fontSize="9.5"
                                                fontWeight="bold"
                                                fontFamily="sans-serif"
                                                textAnchor="middle"
                                            >
                                                {db.label}
                                            </text>
                                        </g>
                                    );
                                })}

                                {/* The Actual Waveform Polyline */}
                                <path
                                    d={pathD}
                                    fill="none"
                                    stroke={color}
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                />
                            </g>
                        );
                    })}

                    {/* Timeline Event Markers */}
                    {timeLabels.map((lbl, i) => {
                        const lx = labelWidth + lbl.time * unitWidth;
                        const lColor = lbl.color || '#f43f5e';
                        return (
                            <g key={`marker-${i}`}>
                                <line
                                    x1={lx}
                                    y1={topPadding - 5}
                                    x2={lx}
                                    y2={totalSvgHeight - bottomPadding}
                                    stroke={lColor}
                                    strokeWidth="1.5"
                                    strokeDasharray="3 3"
                                    opacity="0.8"
                                />
                                <rect
                                    x={lx - 40}
                                    y={totalSvgHeight - bottomPadding + 6}
                                    width="80"
                                    height="18"
                                    rx="3"
                                    fill="rgba(15, 23, 42, 0.95)"
                                    stroke={lColor}
                                    strokeWidth="1"
                                />
                                <text
                                    x={lx}
                                    y={totalSvgHeight - bottomPadding + 18}
                                    fill="#f8fafc"
                                    fontSize="8.5"
                                    fontWeight="bold"
                                    textAnchor="middle"
                                >
                                    {lbl.text}
                                </text>
                            </g>
                        );
                    })}

                    {/* Interactive Mouse Hover Time Inspector Line */}
                    {hoverX !== null && (
                        <g>
                            <line
                                x1={hoverX}
                                y1={topPadding - 10}
                                x2={hoverX}
                                y2={totalSvgHeight - bottomPadding}
                                stroke="#22d3ee"
                                strokeWidth="1"
                                strokeDasharray="2 2"
                            />
                            <circle cx={hoverX} cy={topPadding - 10} r="3" fill="#22d3ee" />
                        </g>
                    )}
                </svg>
            </div>
        </div>
    );
};
