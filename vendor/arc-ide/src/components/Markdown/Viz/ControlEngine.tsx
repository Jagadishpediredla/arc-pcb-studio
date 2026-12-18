/**
 * ControlEngine.tsx — Closed-Loop Control & PID Simulation Renderer
 *
 * Renders technical block diagrams and real-time step response curves
 * with interactive sliders for Kp, Ki, and Kd.
 */

import React, { useState, useMemo } from 'react';
import { PIDSpec } from './types';

interface ControlEngineProps {
    spec: PIDSpec;
}

export const ControlEngine: React.FC<ControlEngineProps> = ({ spec }) => {
    const [kp, setKp] = useState<number>(spec.kp ?? 2.5);
    const [ki, setKi] = useState<number>(spec.ki ?? 0.8);
    const [kd, setKd] = useState<number>(spec.kd ?? 0.5);
    const setpoint = spec.setpoint ?? 1.0;

    // Simulate Step Response using 2nd-order discrete simulation
    const { points, peakOvershoot, settlingTime, steadyStateError } = useMemo(() => {
        const dt = 0.02;
        const totalTime = 4.0;
        const steps = Math.floor(totalTime / dt);

        let y = 0;       // Plant position/output
        let v = 0;       // Plant velocity
        let integral = 0;
        let prevError = 0;

        const pts: Array<[number, number]> = [];
        let maxVal = 0;
        let settledAt = totalTime;

        // Simple Plant: mass-damper system (m=1, b=1.5)
        for (let i = 0; i <= steps; i++) {
            const t = i * dt;
            const error = setpoint - y;
            integral += error * dt;
            const derivative = (error - prevError) / dt;
            prevError = error;

            // PID output (clamped to prevent runaway)
            const u = Math.max(Math.min(kp * error + ki * integral + kd * derivative, 20), -20);

            // Plant dynamics: dy/dt = v, dv/dt = (u - b*v) / m
            const acc = u - 1.8 * v;
            v += acc * dt;
            y += v * dt;

            pts.push([t, y]);
            if (y > maxVal) maxVal = y;

            // Check 2% settling band
            if (Math.abs(y - setpoint) > 0.03 * setpoint) {
                settledAt = t;
            }
        }

        const overshootPct = maxVal > setpoint ? (((maxVal - setpoint) / setpoint) * 100).toFixed(1) : '0.0';
        const ssError = Math.abs(setpoint - (pts[pts.length - 1]?.[1] || 0)).toFixed(3);

        return {
            points: pts,
            peakOvershoot: overshootPct,
            settlingTime: settledAt < totalTime ? `${settledAt.toFixed(2)}s` : '> 4.0s',
            steadyStateError: ssError
        };
    }, [kp, ki, kd, setpoint]);

    // Plot Dimensions
    const plotW = 340;
    const plotH = 140;
    const plotPadX = 35;
    const plotPadY = 20;

    // Build SVG Path for the Step Response Curve
    const plotPathD = useMemo(() => {
        if (points.length === 0) return '';
        const maxY = Math.max(setpoint * 1.5, 1.5);
        const mapX = (t: number) => plotPadX + (t / 4.0) * (plotW - plotPadX - 15);
        const mapY = (val: number) => plotH - plotPadY - (val / maxY) * (plotH - plotPadY * 2);

        let d = `M ${mapX(points[0][0])} ${mapY(points[0][1])}`;
        for (let i = 1; i < points.length; i++) {
            d += ` L ${mapX(points[i][0])} ${mapY(points[i][1])}`;
        }
        return d;
    }, [points, setpoint]);

    const setpointY = plotH - plotPadY - (setpoint / Math.max(setpoint * 1.5, 1.5)) * (plotH - plotPadY * 2);

    return (
        <div className="w-full flex flex-col bg-transparent border-0 rounded-xl overflow-hidden shadow-none">
            {/* Header */}
            <div className="flex items-center justify-between px-2 py-1.5 bg-transparent border-b border-white/5 text-[11px] select-none">
                <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-[15px] text-amber-400">tune</span>
                    <span className="font-bold text-zinc-200 tracking-wide uppercase text-[10px]">
                        {spec.title || 'Closed-Loop PID Control Simulation'}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/20 text-amber-300 font-sans text-[9px] font-bold">
                        Kp={kp.toFixed(1)} • Ki={ki.toFixed(2)} • Kd={kd.toFixed(2)}
                    </span>
                </div>

                <div className="flex items-center gap-3 text-[10px] font-sans text-zinc-400">
                    <span>Overshoot: <b className="text-amber-400">{peakOvershoot}%</b></span>
                    <span>Settling: <b className="text-cyan-400">{settlingTime}</b></span>
                    <span>Error: <b className="text-emerald-400">{steadyStateError}</b></span>
                </div>
            </div>

            {/* Split Visual: Block Diagram + Live Step Response */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-4 items-center">
                {/* 1. Block Diagram */}
                <div className="flex flex-col items-center">
                    <svg viewBox="0 0 340 140" className="w-full h-auto select-none font-sans">
                        {/* Setpoint Input Arrow */}
                        <line x1="10" y1="50" x2="45" y2="50" stroke="#94a3b8" strokeWidth="2" markerEnd="url(#arrow)" />
                        <text x="12" y="42" fill="#94a3b8" fontSize="9" fontFamily="sans-serif">r(t)</text>

                        {/* Summing Junction */}
                        <circle cx="55" cy="50" r="10" fill="var(--bg-elevated)" stroke="#cbd5e1" strokeWidth="1.5" />
                        <text x="52" y="53" fill="#cbd5e1" fontSize="11" fontWeight="bold">+</text>
                        <text x="52" y="72" fill="#ef4444" fontSize="11" fontWeight="bold">-</text>

                        {/* Error Signal */}
                        <line x1="65" y1="50" x2="90" y2="50" stroke="#94a3b8" strokeWidth="2" />
                        <text x="70" y="42" fill="#94a3b8" fontSize="8" fontFamily="sans-serif">e(t)</text>

                        {/* PID Controller Block */}
                        <rect x="90" y="28" width="90" height="44" rx="6" fill="var(--bg-elevated)" stroke="#f59e0b" strokeWidth="1.5" />
                        <text x="135" y="47" fill="#f8fafc" fontSize="10" fontWeight="bold" textAnchor="middle">PID Controller</text>
                        <text x="135" y="60" fill="#f59e0b" fontSize="8" fontFamily="sans-serif" textAnchor="middle">Kp + Ki/s + Kd·s</text>

                        {/* Control Effort Signal u(t) */}
                        <line x1="180" y1="50" x2="205" y2="50" stroke="#94a3b8" strokeWidth="2" />
                        <text x="187" y="42" fill="#94a3b8" fontSize="8" fontFamily="sans-serif">u(t)</text>

                        {/* Plant / Motor System Block */}
                        <rect x="205" y="28" width="80" height="44" rx="6" fill="var(--bg-elevated)" stroke="#38bdf8" strokeWidth="1.5" />
                        <text x="245" y="47" fill="#f8fafc" fontSize="10" fontWeight="bold" textAnchor="middle">{spec.labels?.plant || 'Motor / Plant'}</text>
                        <text x="245" y="60" fill="#38bdf8" fontSize="8" fontFamily="sans-serif" textAnchor="middle">G(s)</text>

                        {/* Output Line y(t) */}
                        <line x1="285" y1="50" x2="330" y2="50" stroke="#10b981" strokeWidth="2" />
                        <text x="310" y="42" fill="#10b981" fontSize="9" fontWeight="bold" fontFamily="sans-serif">y(t)</text>

                        {/* Feedback Loop Branch */}
                        <circle cx="305" cy="50" r="3" fill="#10b981" />
                        <path d="M 305 50 L 305 105 L 55 105 L 55 60" fill="none" stroke="#64748b" strokeWidth="1.5" strokeDasharray="3 3" />
                        <text x="180" y="118" fill="#64748b" fontSize="8" fontFamily="sans-serif" textAnchor="middle">Feedback Sensor H(s)</text>
                    </svg>

                    {/* Interactive Parameter Sliders */}
                    <div className="w-full flex items-center justify-between gap-3 mt-1 bg-white/[0.02] border border-white/5 p-2 rounded-lg text-[10px] font-sans">
                        <label className="flex items-center gap-1.5 flex-1">
                            <span className="text-amber-400 font-bold">Kp</span>
                            <input
                                type="range"
                                min="0.1"
                                max="8.0"
                                step="0.1"
                                value={kp}
                                onChange={(e) => setKp(parseFloat(e.target.value))}
                                className="w-full h-1 bg-white/10 rounded accent-amber-400 cursor-pointer"
                            />
                        </label>
                        <label className="flex items-center gap-1.5 flex-1">
                            <span className="text-cyan-400 font-bold">Ki</span>
                            <input
                                type="range"
                                min="0.0"
                                max="3.0"
                                step="0.05"
                                value={ki}
                                onChange={(e) => setKi(parseFloat(e.target.value))}
                                className="w-full h-1 bg-white/10 rounded accent-cyan-400 cursor-pointer"
                            />
                        </label>
                        <label className="flex items-center gap-1.5 flex-1">
                            <span className="text-purple-400 font-bold">Kd</span>
                            <input
                                type="range"
                                min="0.0"
                                max="2.0"
                                step="0.05"
                                value={kd}
                                onChange={(e) => setKd(parseFloat(e.target.value))}
                                className="w-full h-1 bg-white/10 rounded accent-purple-400 cursor-pointer"
                            />
                        </label>
                    </div>
                </div>

                {/* 2. Real-Time Step Response Plot */}
                <div className="flex flex-col items-center bg-panel border border-white/5 rounded-lg p-2">
                    <div className="w-full flex justify-between text-[9px] font-sans text-zinc-400 mb-1 px-2">
                        <span>Step Response Curve</span>
                        <span className="text-emerald-400">Target = {setpoint.toFixed(1)}</span>
                    </div>
                    <svg viewBox={`0 0 ${plotW} ${plotH}`} className="w-full h-auto select-none">
                        {/* Axes */}
                        <line x1={plotPadX} y1={plotH - plotPadY} x2={plotW - 10} y2={plotH - plotPadY} stroke="rgba(255,255,255,0.15)" strokeWidth="1" />
                        <line x1={plotPadX} y1={10} x2={plotPadX} y2={plotH - plotPadY} stroke="rgba(255,255,255,0.15)" strokeWidth="1" />

                        {/* Setpoint Reference Line */}
                        <line x1={plotPadX} y1={setpointY} x2={plotW - 10} y2={setpointY} stroke="#10b981" strokeWidth="1" strokeDasharray="3 3" opacity="0.6" />

                        {/* Time Ticks */}
                        <text x={plotPadX} y={plotH - 5} fill="rgba(255,255,255,0.3)" fontSize="8" fontFamily="sans-serif">0s</text>
                        <text x={plotW / 2} y={plotH - 5} fill="rgba(255,255,255,0.3)" fontSize="8" fontFamily="sans-serif">2s</text>
                        <text x={plotW - 20} y={plotH - 5} fill="rgba(255,255,255,0.3)" fontSize="8" fontFamily="sans-serif">4s</text>

                        {/* Dynamic Step Response Curve */}
                        <path d={plotPathD} fill="none" stroke="#22d3ee" strokeWidth="2" strokeLinecap="round" />
                    </svg>
                </div>
            </div>
        </div>
    );
};
