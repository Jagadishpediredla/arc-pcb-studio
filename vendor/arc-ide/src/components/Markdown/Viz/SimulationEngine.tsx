/**
 * SimulationEngine.tsx — Real-Time Interactive Technical Simulation
 *
 * Provides physical hardware and sensor simulations (e.g. Radar sweep,
 * motor shaft rotation, distance sensor) with 60fps requestAnimationFrame.
 */

import React, { useState, useEffect, useRef } from 'react';
import { SimulationSpec } from './types';

interface SimulationEngineProps {
    spec: SimulationSpec;
}

export const SimulationEngine: React.FC<SimulationEngineProps> = ({ spec }) => {
    const [isRunning, setIsRunning] = useState<boolean>(true);
    const [speed, setSpeed] = useState<number>(1);
    const [angle, setAngle] = useState<number>(0);
    const [motorRpm, setMotorRpm] = useState<number>(spec.initialParams?.rpm ?? 120);

    const animFrameRef = useRef<number | null>(null);
    const lastTimeRef = useRef<number>(performance.now());

    // Continuous 60fps Loop
    useEffect(() => {
        const loop = (now: number) => {
            const dt = (now - lastTimeRef.current) / 1000;
            lastTimeRef.current = now;

            if (isRunning) {
                if (spec.simType === 'radar') {
                    setAngle(prev => (prev + 90 * speed * dt) % 360);
                } else if (spec.simType === 'motor') {
                    setAngle(prev => (prev + (motorRpm * 6) * speed * dt) % 360);
                }
            }

            animFrameRef.current = requestAnimationFrame(loop);
        };

        animFrameRef.current = requestAnimationFrame(loop);
        return () => {
            if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
        };
    }, [isRunning, speed, motorRpm, spec.simType]);

    // Radar Targets
    const radarTargets = [
        { angle: 45, dist: 70, label: 'T1: 70cm' },
        { angle: 160, dist: 110, label: 'T2: 110cm' },
        { angle: 280, dist: 50, label: 'T3: 50cm' },
    ];

    const radarCenterX = 150;
    const radarCenterY = 150;
    const radarRadius = 120;

    const sweepRad = (angle * Math.PI) / 180;
    const sweepX = radarCenterX + radarRadius * Math.cos(sweepRad);
    const sweepY = radarCenterY + radarRadius * Math.sin(sweepRad);

    return (
        <div className="w-full flex flex-col bg-transparent border-0 rounded-xl overflow-hidden shadow-none">
            {/* Header Toolbar */}
            <div className="flex items-center justify-between px-2 py-1.5 bg-transparent border-b border-white/5 text-[11px] select-none">
                <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-[15px] text-emerald-400">radar</span>
                    <span className="font-bold text-text-primary tracking-wide uppercase text-[10px]">
                        {spec.simType === 'radar' ? 'Ultrasonic / Radar Field Sweep' : 'DC Motor Shaft Simulation'}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 font-sans text-[9px] font-bold">
                        {isRunning ? 'RUNNING' : 'PAUSED'}
                    </span>
                </div>

                {/* Simulation Control Buttons */}
                <div className="flex items-center gap-2">
                    <button
                        onClick={() => setIsRunning(r => !r)}
                        className={`px-2.5 py-1 rounded text-[10px] font-bold flex items-center gap-1 transition-colors ${
                            isRunning ? 'bg-amber-500/20 text-amber-300 hover:bg-amber-500/30' : 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30'
                        }`}
                    >
                        <span className="material-symbols-outlined text-[12px]">{isRunning ? 'pause' : 'play_arrow'}</span>
                        {isRunning ? 'Pause' : 'Resume'}
                    </button>

                    <button
                        onClick={() => { setAngle(0); }}
                        className="px-2 py-1 rounded bg-elevated hover:bg-elevated-hover text-text-secondary text-[10px] font-sans transition-colors"
                        aria-label="Reset Orientation"
                    >
                        Reset
                    </button>

                    {/* Speed Selector */}
                    <div className="flex items-center gap-1 ml-2 text-[10px] font-sans text-zinc-400">
                        <span>Speed:</span>
                        {[0.5, 1, 2].map(s => (
                            <button
                                key={s}
                                onClick={() => setSpeed(s)}
                                className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                                    speed === s ? 'bg-cyan-500/30 text-cyan-300' : 'bg-white/5 text-zinc-400 hover:bg-white/10'
                                }`}
                            >
                                {s}x
                            </button>
                        ))}
                    </div>
                </div>
            </div>

            {/* Canvas Viewport */}
            <div className="w-full flex items-center justify-center p-4">
                {spec.simType === 'radar' ? (
                    <div className="flex flex-col md:flex-row items-center gap-6">
                        {/* Radar Scope */}
                        <svg viewBox="0 0 300 300" className="w-64 h-64 select-none">
                            <defs>
                                <radialGradient id="radar-glow" cx="50%" cy="50%" r="50%">
                                    <stop offset="0%" stopColor="#10b981" stopOpacity="0.12" />
                                    <stop offset="90%" stopColor="#10b981" stopOpacity="0.02" />
                                    <stop offset="100%" stopColor="#10b981" stopOpacity="0" />
                                </radialGradient>
                            </defs>

                            {/* Base Screen */}
                            <circle cx={radarCenterX} cy={radarCenterY} r={radarRadius} fill="#06120e" stroke="#10b981" strokeWidth="1.5" />
                            <circle cx={radarCenterX} cy={radarCenterY} r={radarRadius} fill="url(#radar-glow)" />

                            {/* Range Rings */}
                            {[30, 60, 90, 120].map(r => (
                                <circle
                                    key={r}
                                    cx={radarCenterX}
                                    cy={radarCenterY}
                                    r={r}
                                    fill="none"
                                    stroke="rgba(16, 185, 129, 0.2)"
                                    strokeWidth="1"
                                    strokeDasharray="2 3"
                                />
                            ))}

                            {/* Crosshairs */}
                            <line x1={radarCenterX - radarRadius} y1={radarCenterY} x2={radarCenterX + radarRadius} y2={radarCenterY} stroke="rgba(16, 185, 129, 0.25)" strokeWidth="1" />
                            <line x1={radarCenterX} y1={radarCenterY - radarRadius} x2={radarCenterX} y2={radarCenterY + radarRadius} stroke="rgba(16, 185, 129, 0.25)" strokeWidth="1" />

                            {/* Rotating Sweep Beam */}
                            <line x1={radarCenterX} y1={radarCenterY} x2={sweepX} y2={sweepY} stroke="#34d399" strokeWidth="2" opacity="0.9" />

                            {/* Targets */}
                            {radarTargets.map((tgt, i) => {
                                const rad = (tgt.angle * Math.PI) / 180;
                                const tx = radarCenterX + tgt.dist * Math.cos(rad);
                                const ty = radarCenterY + tgt.dist * Math.sin(rad);

                                // Diff with current sweep angle for phosphor effect
                                const angleDiff = Math.abs((angle - tgt.angle + 360) % 360);
                                const isIlluminated = angleDiff < 30;

                                return (
                                    <g key={`tgt-${i}`} opacity={isIlluminated ? 1 : 0.45}>
                                        <circle cx={tx} cy={ty} r="4.5" fill="#f43f5e" />
                                        {isIlluminated && <circle cx={tx} cy={ty} r="9" fill="none" stroke="#f43f5e" strokeWidth="1.5" className="animate-ping" />}
                                        <text x={tx + 7} y={ty + 3} fill="#f43f5e" fontSize="9" fontFamily="sans-serif" fontWeight="bold">
                                            {tgt.label}
                                        </text>
                                    </g>
                                );
                            })}
                        </svg>

                        {/* Telemetry Readout Table */}
                        <div className="flex flex-col gap-2 bg-white/[0.02] border border-white/5 p-3 rounded-lg text-[10px] font-sans w-48">
                            <span className="text-zinc-400 font-bold border-b border-white/5 pb-1">RADAR TELEMETRY</span>
                            <div className="flex justify-between">
                                <span className="text-zinc-500">Angle:</span>
                                <span className="text-emerald-400 font-bold">{Math.round(angle)}°</span>
                            </div>
                            <div className="flex justify-between">
                                <span className="text-zinc-500">Targets:</span>
                                <span className="text-cyan-400 font-bold">3 Detected</span>
                            </div>
                            <div className="flex justify-between">
                                <span className="text-zinc-500">Scan Rate:</span>
                                <span className="text-amber-400 font-bold">{(15 * speed).toFixed(0)} RPM</span>
                            </div>
                        </div>
                    </div>
                ) : (
                    /* DC Motor Shaft View */
                    <div className="flex flex-col items-center gap-4">
                        <svg viewBox="0 0 200 200" className="w-48 h-48 select-none">
                            <circle cx="100" cy="100" r="70" fill="var(--bg-elevated)" stroke="#38bdf8" strokeWidth="2" />
                            {/* Stator Coils */}
                            {[0, 90, 180, 270].map(deg => {
                                const rad = (deg * Math.PI) / 180;
                                return (
                                    <circle
                                        key={deg}
                                        cx={100 + 55 * Math.cos(rad)}
                                        cy={100 + 55 * Math.sin(rad)}
                                        r="10"
                                        fill="#f59e0b"
                                        opacity="0.8"
                                    />
                                );
                            })}
                            {/* Rotating Rotor */}
                            <g transform={`rotate(${angle} 100 100)`}>
                                <circle cx="100" cy="100" r="30" fill="var(--bg-panel)" stroke="#cbd5e1" strokeWidth="2" />
                                <rect x="96" y="70" width="8" height="60" fill="#f43f5e" rx="2" />
                                <circle cx="100" cy="74" r="3" fill="#ffffff" />
                            </g>
                        </svg>

                        <div className="flex items-center gap-3 bg-white/[0.02] border border-white/5 px-4 py-2 rounded-lg text-[10px] font-sans">
                            <span className="text-zinc-400">RPM:</span>
                            <input
                                type="range"
                                min="0"
                                max="300"
                                value={motorRpm}
                                onChange={(e) => setMotorRpm(parseInt(e.target.value, 10))}
                                className="w-28 accent-cyan-400"
                            />
                            <span className="text-cyan-400 font-bold w-12">{motorRpm} RPM</span>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};
