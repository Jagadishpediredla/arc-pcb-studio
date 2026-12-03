import React, { useMemo } from 'react';

export type EcadViewerKind = 'schematic' | 'pcb' | '3d' | 'circuit';

interface EcadLoadingOverlayProps {
    label?: string;
    kind?: EcadViewerKind;
    opaque?: boolean;
}

/**
 * Modern, smooth, borderless opaque loading visualization for Circuit, Schematic, PCB, and 3D ECAD viewers.
 * Replaces generic spinners with dedicated high-precision circuit trace and substrate animations.
 */
export const EcadLoadingOverlay: React.FC<EcadLoadingOverlayProps> = ({
    label = 'Circuit',
    kind,
    opaque = true,
}) => {
    // Resolve viewer kind from explicit prop or label text
    const resolvedKind = useMemo<EcadViewerKind>(() => {
        if (kind) return kind;
        const lower = label.toLowerCase();
        if (lower.includes('schem')) return 'schematic';
        if (lower.includes('pcb') || lower.includes('layout')) return 'pcb';
        if (lower.includes('3d') || lower.includes('model')) return '3d';
        return 'circuit';
    }, [kind, label]);

    // Format concise 1-2 word heading
    const displayHeading = useMemo(() => {
        const clean = label.replace(/^(loading|opening)\s+/i, '').trim();
        return clean || 'Circuit';
    }, [label]);

    return (
        <div
            role="status"
            aria-live="polite"
            className={`absolute inset-0 z-30 flex items-center justify-center pointer-events-auto select-none ${
                opaque ? 'bg-panel' : 'bg-[#0E1117]'
            }`}
        >
            <style>{`
                @keyframes ecadTracePulseA {
                    0% { stroke-dashoffset: 120; opacity: 0.3; }
                    50% { opacity: 1; }
                    100% { stroke-dashoffset: 0; opacity: 0.3; }
                }
                @keyframes ecadTracePulseB {
                    0% { stroke-dashoffset: 0; opacity: 0.3; }
                    50% { opacity: 1; }
                    100% { stroke-dashoffset: -120; opacity: 0.3; }
                }
                @keyframes ecadNodeBreathe {
                    0%, 100% { transform: scale(1); opacity: 0.7; }
                    50% { transform: scale(1.25); opacity: 1; }
                }
                @keyframes ecadIsoFloat {
                    0%, 100% { transform: translateY(0px); }
                    50% { transform: translateY(-3px); }
                }
                @keyframes ecadIsoScan {
                    0% { transform: translateY(-16px); opacity: 0; }
                    25% { opacity: 0.85; }
                    75% { opacity: 0.85; }
                    100% { transform: translateY(24px); opacity: 0; }
                }
                @keyframes ecadBeamSweep {
                    0% { transform: translateX(-100%); }
                    100% { transform: translateX(200%); }
                }
            `}</style>

            <div
                className="w-60 rounded-2xl bg-card px-6 py-5 flex flex-col items-center gap-4"
                style={{ boxShadow: '0 20px 48px rgba(0, 0, 0, 0.65)' }}
            >
                {/* Visualizer Stage */}
                <div className="relative w-20 h-20 rounded-xl bg-panel flex items-center justify-center overflow-hidden">
                    {resolvedKind === 'schematic' && <SchematicTraceVisualizer />}
                    {resolvedKind === 'pcb' && <PcbRoutingVisualizer />}
                    {resolvedKind === '3d' && <Pcb3DSubstrateVisualizer />}
                    {resolvedKind === 'circuit' && <SiliconCoreVisualizer />}
                </div>

                {/* Main Heading */}
                <div className="text-[14px] font-semibold text-white tracking-[-0.25px] text-center">
                    {displayHeading}
                </div>

                {/* Modern Precision Telemetry Track */}
                <div className="w-full h-1 rounded-full bg-elevated overflow-hidden relative">
                    <div
                        className="h-full w-2/5 rounded-full bg-gradient-to-r from-transparent via-[#3B82F6] to-transparent"
                        style={{ animation: 'ecadBeamSweep 1.25s cubic-bezier(0.4, 0, 0.2, 1) infinite' }}
                    />
                </div>
            </div>
        </div>
    );
};

/**
 * Schematic: Orthogonal logic nets with traveling signal packets and pulsing junctions.
 */
const SchematicTraceVisualizer: React.FC = () => (
    <svg className="w-16 h-16" viewBox="0 0 64 64" fill="none">
        {/* Static Base Net Bus */}
        <path d="M 12 20 L 32 20 L 32 44 L 52 44" stroke="#222B3A" strokeWidth="2" strokeLinecap="round" />
        <path d="M 12 44 L 24 44 L 24 32 L 52 32" stroke="#222B3A" strokeWidth="2" strokeLinecap="round" />

        {/* Traveling Signal Pulses */}
        <path
            d="M 12 20 L 32 20 L 32 44 L 52 44"
            stroke="#38BDF8"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeDasharray="18 42"
            style={{ animation: 'ecadTracePulseA 1.6s cubic-bezier(0.4, 0, 0.2, 1) infinite' }}
        />
        <path
            d="M 12 44 L 24 44 L 24 32 L 52 32"
            stroke="#2563EB"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeDasharray="16 44"
            style={{ animation: 'ecadTracePulseB 1.8s cubic-bezier(0.4, 0, 0.2, 1) infinite' }}
        />

        {/* Junction Nodes */}
        <circle cx="12" cy="20" r="2.5" fill="#38BDF8" />
        <circle cx="32" cy="20" r="3" fill="#60A5FA" style={{ transformOrigin: '32px 20px', animation: 'ecadNodeBreathe 1.6s ease-in-out infinite' }} />
        <circle cx="24" cy="44" r="2.5" fill="#3B82F6" />
        <circle cx="52" cy="32" r="2.5" fill="#38BDF8" />
        <circle cx="52" cy="44" r="2.5" fill="#60A5FA" />
    </svg>
);

/**
 * PCB: 45-degree chamfered copper traces routing into surface via pads.
 */
const PcbRoutingVisualizer: React.FC = () => (
    <svg className="w-16 h-16" viewBox="0 0 64 64" fill="none">
        {/* PCB Background Grid Points */}
        <circle cx="18" cy="18" r="1" fill="#1E2634" />
        <circle cx="46" cy="18" r="1" fill="#1E2634" />
        <circle cx="18" cy="46" r="1" fill="#1E2634" />
        <circle cx="46" cy="46" r="1" fill="#1E2634" />

        {/* Base PCB Traces */}
        <path d="M 14 16 L 28 16 L 38 26 L 50 26" stroke="#222B3A" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M 14 48 L 26 48 L 38 36 L 50 36" stroke="#222B3A" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />

        {/* Active Copper Current Pulses */}
        <path
            d="M 14 16 L 28 16 L 38 26 L 50 26"
            stroke="#10B981"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray="20 40"
            style={{ animation: 'ecadTracePulseA 1.5s cubic-bezier(0.4, 0, 0.2, 1) infinite' }}
        />
        <path
            d="M 14 48 L 26 48 L 38 36 L 50 36"
            stroke="#3B82F6"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray="20 40"
            style={{ animation: 'ecadTracePulseB 1.7s cubic-bezier(0.4, 0, 0.2, 1) infinite' }}
        />

        {/* Via Pads (Donut rings) */}
        <circle cx="14" cy="16" r="4" stroke="#10B981" strokeWidth="1.5" fill="#12151D" />
        <circle cx="14" cy="16" r="1.5" fill="#10B981" />

        <circle cx="50" cy="26" r="4" stroke="#10B981" strokeWidth="1.5" fill="#12151D" />
        <circle cx="50" cy="26" r="1.5" fill="#10B981" />

        <circle cx="14" cy="48" r="4" stroke="#3B82F6" strokeWidth="1.5" fill="#12151D" />
        <circle cx="14" cy="48" r="1.5" fill="#3B82F6" />

        <circle cx="50" cy="36" r="4" stroke="#3B82F6" strokeWidth="1.5" fill="#12151D" />
        <circle cx="50" cy="36" r="1.5" fill="#3B82F6" />
    </svg>
);

/**
 * 3D View: Floating isometric PCB substrate with smooth surface telemetry scanning line.
 */
const Pcb3DSubstrateVisualizer: React.FC = () => (
    <div className="relative w-16 h-16 flex items-center justify-center" style={{ animation: 'ecadIsoFloat 2.4s ease-in-out infinite' }}>
        <svg className="w-16 h-16 overflow-visible" viewBox="0 0 64 64" fill="none">
            {/* Isometric PCB Substrate Slab */}
            {/* Bottom Thickness Edge */}
            <path d="M 10 33 L 32 46 L 54 33 L 54 37 L 32 50 L 10 37 Z" fill="#151A24" />
            <path d="M 32 46 L 54 33 L 54 37 L 32 50 Z" fill="#1A212E" />

            {/* Top PCB Surface */}
            <path d="M 32 18 L 54 31 L 32 44 L 10 31 Z" fill="#1E2635" stroke="#283244" strokeWidth="1" strokeLinejoin="round" />

            {/* Micro Component on Surface */}
            <path d="M 28 27 L 36 22 L 40 25 L 32 29 Z" fill="#2B364A" />
            <path d="M 24 33 L 28 31 L 30 32 L 26 34 Z" fill="#38BDF8" fillOpacity="0.8" />

            {/* Sweeping Surface Scanning Beam */}
            <g style={{ animation: 'ecadIsoScan 2s ease-in-out infinite' }}>
                <path d="M 16 31 L 32 41 L 48 31" stroke="#38BDF8" strokeWidth="1.5" strokeLinecap="round" strokeOpacity="0.85" />
            </g>
        </svg>
    </div>
);

/**
 * Silicon Core / Unified Circuit: Central micro-controller die with radial signal buses.
 */
const SiliconCoreVisualizer: React.FC = () => (
    <svg className="w-16 h-16" viewBox="0 0 64 64" fill="none">
        {/* Bus Traces */}
        <line x1="32" y1="8" x2="32" y2="22" stroke="#222B3A" strokeWidth="2" strokeLinecap="round" />
        <line x1="32" y1="42" x2="32" y2="56" stroke="#222B3A" strokeWidth="2" strokeLinecap="round" />
        <line x1="8" y1="32" x2="22" y2="32" stroke="#222B3A" strokeWidth="2" strokeLinecap="round" />
        <line x1="42" y1="32" x2="56" y2="32" stroke="#222B3A" strokeWidth="2" strokeLinecap="round" />

        {/* Traveling Radial Signal Pulses */}
        <line
            x1="32" y1="8" x2="32" y2="22"
            stroke="#38BDF8"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeDasharray="6 14"
            style={{ animation: 'ecadTracePulseA 1.4s ease-in-out infinite' }}
        />
        <line
            x1="32" y1="56" x2="32" y2="42"
            stroke="#38BDF8"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeDasharray="6 14"
            style={{ animation: 'ecadTracePulseB 1.4s ease-in-out infinite' }}
        />
        <line
            x1="8" y1="32" x2="22" y2="32"
            stroke="#60A5FA"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeDasharray="6 14"
            style={{ animation: 'ecadTracePulseA 1.6s ease-in-out infinite' }}
        />
        <line
            x1="56" y1="32" x2="42" y2="32"
            stroke="#60A5FA"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeDasharray="6 14"
            style={{ animation: 'ecadTracePulseB 1.6s ease-in-out infinite' }}
        />

        {/* Central Silicon Die */}
        <rect x="22" y="22" width="20" height="20" rx="4" fill="#1A2230" stroke="#2A3548" strokeWidth="1.5" />
        {/* Core Die Pulse Glow */}
        <rect
            x="26" y="26" width="12" height="12" rx="2"
            fill="#3B82F6"
            style={{ transformOrigin: '32px 32px', animation: 'ecadNodeBreathe 2s ease-in-out infinite' }}
        />
    </svg>
);
