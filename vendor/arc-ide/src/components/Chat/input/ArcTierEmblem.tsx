import React from 'react';
import { ArcTierKind } from '../../../constants/arcTierModels';

export const ArcTierEmblem: React.FC<{ kind: ArcTierKind; size?: 'sm' | 'md' }> = React.memo(({
    kind,
    size = 'md',
}) => {
    const dim = size === 'sm' ? 'w-7 h-7 rounded-lg' : 'w-10 h-10 rounded-xl';

    if (kind === 'comet') {
        return (
            <div className={`${dim} shrink-0 overflow-hidden ring-1 ring-sky-400/25 bg-[#060E20] flex items-center justify-center shadow-inner`}>
                <svg viewBox="0 0 40 40" className="w-full h-full">
                    <defs>
                        <radialGradient id="arc-comet-bg" cx="28%" cy="72%" r="85%">
                            <stop offset="0%" stopColor="#132F5E" />
                            <stop offset="65%" stopColor="#08142C" />
                            <stop offset="100%" stopColor="#040814" />
                        </radialGradient>
                        <linearGradient id="arc-comet-tail" x1="11" y1="29" x2="33" y2="8" gradientUnits="userSpaceOnUse">
                            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.95" />
                            <stop offset="30%" stopColor="#7DD3FC" stopOpacity="0.65" />
                            <stop offset="100%" stopColor="#38BDF8" stopOpacity="0" />
                        </linearGradient>
                    </defs>
                    <rect width="40" height="40" fill="url(#arc-comet-bg)" />
                    <path d="M10.5 29.5 L31 6 L34.5 9.5 Z" fill="url(#arc-comet-tail)" />
                    <path d="M11 29 L26 14" stroke="#E0F2FE" strokeWidth="1.4" strokeLinecap="round" opacity="0.8" />
                    <circle cx="11" cy="29" r="3" fill="#7DD3FC" opacity="0.45" />
                    <circle cx="11" cy="29" r="1.7" fill="#FFFFFF" />
                    <circle cx="29" cy="28" r="0.6" fill="#BAE6FD" opacity="0.6" />
                    <circle cx="9" cy="11" r="0.6" fill="#E0F2FE" opacity="0.55" />
                </svg>
            </div>
        );
    }

    if (kind === 'cosmos') {
        return (
            <div className={`${dim} shrink-0 overflow-hidden ring-1 ring-indigo-400/25 bg-[#070B1D] flex items-center justify-center shadow-inner`}>
                <svg viewBox="0 0 40 40" className="w-full h-full">
                    <defs>
                        <radialGradient id="arc-cosmos-bg" cx="55%" cy="45%" r="75%">
                            <stop offset="0%" stopColor="#1A2B5E" />
                            <stop offset="65%" stopColor="#0B1330" />
                            <stop offset="100%" stopColor="#050816" />
                        </radialGradient>
                    </defs>
                    <rect width="40" height="40" fill="url(#arc-cosmos-bg)" />
                    {[
                        [8, 9, 0.7, 0.85], [14, 15, 1.0, 0.9], [23, 8, 0.8, 0.7], [31, 13, 0.65, 0.85],
                        [19, 21, 1.2, 1.0], [27, 20, 0.7, 0.75], [10, 27, 0.9, 0.85], [22, 31, 0.75, 0.8],
                        [32, 29, 1.05, 0.9], [16, 8, 0.55, 0.65], [29, 24, 0.55, 0.65], [7, 19, 0.6, 0.6],
                        [25, 14, 0.55, 0.75], [15, 29, 0.55, 0.6], [34, 7, 0.5, 0.6], [12, 22, 0.5, 0.7],
                    ].map(([cx, cy, r, op], i) => (
                        <circle key={i} cx={cx} cy={cy} r={r} fill="#E0E7FF" opacity={op} />
                    ))}
                </svg>
            </div>
        );
    }

    if (kind === 'stellar') {
        return (
            <div className={`${dim} shrink-0 overflow-hidden ring-1 ring-purple-300/35 bg-[#0A1328] flex items-center justify-center shadow-inner`}>
                <svg viewBox="0 0 40 40" className="w-full h-full">
                    <defs>
                        <radialGradient id="arc-stellar-corona" cx="50%" cy="50%" r="55%">
                            <stop offset="0%" stopColor="#FFFFFF" />
                            <stop offset="42%" stopColor="#E0F7FF" />
                            <stop offset="68%" stopColor="#7DD3FC" stopOpacity="0.65" />
                            <stop offset="100%" stopColor="#09152E" stopOpacity="0" />
                        </radialGradient>
                    </defs>
                    <rect width="40" height="40" fill="#08142B" />
                    <circle cx="20" cy="20" r="19" fill="url(#arc-stellar-corona)" />
                    <circle cx="20" cy="20" r="9.5" fill="#F0F9FF" />
                    <circle cx="20" cy="20" r="8" fill="#FFFFFF" />
                </svg>
            </div>
        );
    }

    return (
        <div className={`${dim} shrink-0 overflow-hidden ring-1 ring-amber-400/35 bg-[#070816] flex items-center justify-center shadow-inner`}>
            <svg viewBox="0 0 40 40" className="w-full h-full">
                <defs>
                    <linearGradient id="arc-pulsar-beam" x1="6" y1="34" x2="34" y2="6" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stopColor="#6366F1" stopOpacity="0" />
                        <stop offset="45%" stopColor="#A78BFA" stopOpacity="0.95" />
                        <stop offset="50%" stopColor="#FFFFFF" stopOpacity="1" />
                        <stop offset="55%" stopColor="#A78BFA" stopOpacity="0.95" />
                        <stop offset="100%" stopColor="#6366F1" stopOpacity="0" />
                    </linearGradient>
                </defs>
                <rect width="40" height="40" fill="#060814" />
                <ellipse cx="20" cy="20" rx="13" ry="6" transform="rotate(-38 20 20)" fill="none" stroke="#818CF8" strokeWidth="0.9" opacity="0.45" />
                <ellipse cx="20" cy="20" rx="10" ry="4.5" transform="rotate(52 20 20)" fill="none" stroke="#60A5FA" strokeWidth="0.8" opacity="0.4" />
                <line x1="4" y1="36" x2="36" y2="4" stroke="url(#arc-pulsar-beam)" strokeWidth="4.2" strokeLinecap="round" />
                <circle cx="20" cy="20" r="4.5" fill="#A5B4FC" opacity="0.55" />
                <circle cx="20" cy="20" r="2.6" fill="#FFFFFF" />
            </svg>
        </div>
    );
});

ArcTierEmblem.displayName = 'ArcTierEmblem';
