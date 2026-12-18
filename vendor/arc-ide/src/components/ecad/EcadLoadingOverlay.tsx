import React, { useMemo } from 'react';

export type EcadViewerKind = 'schematic' | 'pcb' | '3d' | 'circuit';

interface EcadLoadingOverlayProps {
    label?: string;
    kind?: EcadViewerKind;
    opaque?: boolean;
}

const ECAD_LOADING_STYLE_ID = 'arc-ecad-loading-keyframes';
const ECAD_LOADING_KEYFRAMES = `
@keyframes ecadFlow60 {
    0% { stroke-dashoffset: 60; }
    100% { stroke-dashoffset: 0; }
}
@keyframes ecadFlow60Rev {
    0% { stroke-dashoffset: 0; }
    100% { stroke-dashoffset: -60; }
}
@keyframes ecadFlow20 {
    0% { stroke-dashoffset: 20; }
    100% { stroke-dashoffset: 0; }
}
@keyframes ecadFlow20Rev {
    0% { stroke-dashoffset: 0; }
    100% { stroke-dashoffset: -20; }
}
@keyframes ecadNodeBreathe {
    0%, 100% { transform: scale(1); opacity: 0.78; }
    50% { transform: scale(1.16); opacity: 1; }
}
@keyframes ecadIsoFloat {
    0%, 100% { transform: translate3d(0, 0px, 0); }
    50% { transform: translate3d(0, -2.5px, 0); }
}
@keyframes ecadIsoScan {
    0% { transform: translate3d(0, -10px, 0); opacity: 0; }
    20% { opacity: 0.9; }
    80% { opacity: 0.9; }
    100% { transform: translate3d(0, 12px, 0); opacity: 0; }
}
@keyframes ecadBeamSweep {
    0% { transform: translate3d(-110%, 0, 0); }
    100% { transform: translate3d(260%, 0, 0); }
}
`;

function ensureEcadLoadingKeyframes(): void {
    if (typeof document === 'undefined') return;
    if (document.getElementById(ECAD_LOADING_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = ECAD_LOADING_STYLE_ID;
    style.textContent = ECAD_LOADING_KEYFRAMES;
    document.head.appendChild(style);
}

/**
 * Modern, smooth, borderless opaque loading visualization for Circuit, Schematic, PCB, and 3D ECAD viewers.
 * Uses deduplicated document-level keyframes and exact-period linear dash flow to eliminate animation jumps and restart blinking.
 */
export const EcadLoadingOverlay: React.FC<EcadLoadingOverlayProps> = ({
    label = 'Circuit',
    kind,
    opaque = true,
}) => {
    ensureEcadLoadingKeyframes();

    const resolvedKind = useMemo<EcadViewerKind>(() => {
        if (kind) return kind;
        const lower = label.toLowerCase();
        if (lower.includes('schem')) return 'schematic';
        if (lower.includes('pcb') || lower.includes('layout')) return 'pcb';
        if (lower.includes('3d') || lower.includes('model')) return '3d';
        return 'circuit';
    }, [kind, label]);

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
            <div
                className="w-60 rounded-2xl bg-card px-6 py-5 flex flex-col items-center gap-4"
                style={{ boxShadow: '0 20px 48px rgba(0, 0, 0, 0.65)' }}
            >
                <div className="relative w-20 h-20 rounded-xl bg-panel flex items-center justify-center overflow-hidden">
                    {resolvedKind === 'schematic' && <SchematicTraceVisualizer />}
                    {resolvedKind === 'pcb' && <PcbRoutingVisualizer />}
                    {resolvedKind === '3d' && <Pcb3DSubstrateVisualizer />}
                    {resolvedKind === 'circuit' && <SiliconCoreVisualizer />}
                </div>

                <div className="text-[14px] font-semibold text-white tracking-[-0.25px] text-center">
                    {displayHeading}
                </div>

                <div className="w-full h-1 rounded-full bg-elevated overflow-hidden relative">
                    <div
                        className="h-full w-2/5 rounded-full bg-gradient-to-r from-transparent via-[#3B82F6] to-transparent will-change-transform"
                        style={{ animation: 'ecadBeamSweep 1.35s linear infinite' }}
                    />
                </div>
            </div>
        </div>
    );
};

/**
 * Schematic: Orthogonal logic nets with continuous period-matched signal packets.
 */
const SchematicTraceVisualizer: React.FC = () => (
    <svg className="w-16 h-16" viewBox="0 0 64 64" fill="none">
        <path d="M 12 20 L 32 20 L 32 44 L 52 44" stroke="#222B3A" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M 12 44 L 24 44 L 24 32 L 52 32" stroke="#222B3A" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />

        <path
            d="M 12 20 L 32 20 L 32 44 L 52 44"
            stroke="#38BDF8"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray="18 42"
            style={{ animation: 'ecadFlow60 1.35s linear infinite' }}
        />
        <path
            d="M 12 44 L 24 44 L 24 32 L 52 32"
            stroke="#3B82F6"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray="16 44"
            style={{ animation: 'ecadFlow60Rev 1.55s linear infinite' }}
        />

        <circle cx="12" cy="20" r="2.5" fill="#38BDF8" />
        <circle
            cx="32"
            cy="20"
            r="3"
            fill="#60A5FA"
            style={{ transformOrigin: '32px 20px', animation: 'ecadNodeBreathe 2.1s ease-in-out infinite' }}
        />
        <circle cx="24" cy="44" r="2.5" fill="#3B82F6" />
        <circle cx="52" cy="32" r="2.5" fill="#38BDF8" />
        <circle cx="52" cy="44" r="2.5" fill="#60A5FA" />
    </svg>
);

/**
 * PCB: 45-degree chamfered copper traces routing cleanly into via pads with seamless current flow.
 */
const PcbRoutingVisualizer: React.FC = () => (
    <svg className="w-16 h-16" viewBox="0 0 64 64" fill="none">
        <circle cx="18" cy="18" r="1" fill="#1E2634" />
        <circle cx="46" cy="18" r="1" fill="#1E2634" />
        <circle cx="18" cy="46" r="1" fill="#1E2634" />
        <circle cx="46" cy="46" r="1" fill="#1E2634" />

        <path d="M 14 16 L 28 16 L 38 26 L 50 26" stroke="#222B3A" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M 14 48 L 26 48 L 38 36 L 50 36" stroke="#222B3A" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />

        <path
            d="M 14 16 L 28 16 L 38 26 L 50 26"
            stroke="#10B981"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray="20 40"
            style={{ animation: 'ecadFlow60 1.25s linear infinite' }}
        />
        <path
            d="M 14 48 L 26 48 L 38 36 L 50 36"
            stroke="#3B82F6"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray="20 40"
            style={{ animation: 'ecadFlow60Rev 1.45s linear infinite' }}
        />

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
 * 3D View: Floating isometric PCB substrate with silky GPU-composited surface scan beam.
 */
const Pcb3DSubstrateVisualizer: React.FC = () => (
    <div
        className="relative w-16 h-16 flex items-center justify-center will-change-transform"
        style={{ animation: 'ecadIsoFloat 2.8s ease-in-out infinite' }}
    >
        <svg className="w-16 h-16 overflow-visible" viewBox="0 0 64 64" fill="none">
            <path d="M 10 33 L 32 46 L 54 33 L 54 37 L 32 50 L 10 37 Z" fill="#151A24" />
            <path d="M 32 46 L 54 33 L 54 37 L 32 50 Z" fill="#1A212E" />
            <path d="M 32 18 L 54 31 L 32 44 L 10 31 Z" fill="#1E2635" stroke="#283244" strokeWidth="1" strokeLinejoin="round" />
            <path d="M 28 27 L 36 22 L 40 25 L 32 29 Z" fill="#2B364A" />
            <path d="M 24 33 L 28 31 L 30 32 L 26 34 Z" fill="#38BDF8" fillOpacity="0.85" />
            <g className="will-change-transform" style={{ animation: 'ecadIsoScan 2.2s ease-in-out infinite' }}>
                <path d="M 16 31 L 32 41 L 48 31" stroke="#38BDF8" strokeWidth="1.5" strokeLinecap="round" strokeOpacity="0.88" />
            </g>
        </svg>
    </div>
);

/**
 * Silicon Core / Unified Circuit: Central die with continuous radial signal buses.
 */
const SiliconCoreVisualizer: React.FC = () => (
    <svg className="w-16 h-16" viewBox="0 0 64 64" fill="none">
        <line x1="32" y1="8" x2="32" y2="22" stroke="#222B3A" strokeWidth="2" strokeLinecap="round" />
        <line x1="32" y1="42" x2="32" y2="56" stroke="#222B3A" strokeWidth="2" strokeLinecap="round" />
        <line x1="8" y1="32" x2="22" y2="32" stroke="#222B3A" strokeWidth="2" strokeLinecap="round" />
        <line x1="42" y1="32" x2="56" y2="32" stroke="#222B3A" strokeWidth="2" strokeLinecap="round" />

        <line
            x1="32" y1="8" x2="32" y2="22"
            stroke="#38BDF8"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeDasharray="6 14"
            style={{ animation: 'ecadFlow20 0.95s linear infinite' }}
        />
        <line
            x1="32" y1="56" x2="32" y2="42"
            stroke="#38BDF8"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeDasharray="6 14"
            style={{ animation: 'ecadFlow20Rev 0.95s linear infinite' }}
        />
        <line
            x1="8" y1="32" x2="22" y2="32"
            stroke="#60A5FA"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeDasharray="6 14"
            style={{ animation: 'ecadFlow20 1.1s linear infinite' }}
        />
        <line
            x1="56" y1="32" x2="42" y2="32"
            stroke="#60A5FA"
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeDasharray="6 14"
            style={{ animation: 'ecadFlow20Rev 1.1s linear infinite' }}
        />

        <rect x="22" y="22" width="20" height="20" rx="4" fill="#1A2230" stroke="#2A3548" strokeWidth="1.5" />
        <rect
            x="26"
            y="26"
            width="12"
            height="12"
            rx="2"
            fill="#3B82F6"
            style={{ transformOrigin: '32px 32px', animation: 'ecadNodeBreathe 2.2s ease-in-out infinite' }}
        />
    </svg>
);
