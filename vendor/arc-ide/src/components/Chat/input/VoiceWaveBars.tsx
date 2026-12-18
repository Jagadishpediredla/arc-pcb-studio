import React, { useEffect, useRef, useState } from 'react';

interface VoiceWaveBarsProps {
    className?: string;
}

export const VoiceWaveBars: React.FC<VoiceWaveBarsProps> = ({ className = '' }) => {
    const [heights, setHeights] = useState<[number, number, number]>([5, 8, 5]);
    const targetVolRef = useRef(0.15);
    const smoothVolRef = useRef(0.15);
    const animFrameRef = useRef<number | null>(null);

    useEffect(() => {
        const handleIntensity = (e: any) => {
            const vol = typeof e.detail?.volume === 'number' ? e.detail.volume : 0;
            targetVolRef.current = vol;
        };

        window.addEventListener('arc-voice-intensity', handleIntensity);

        let t = 0;
        const tick = () => {
            t += 0.15;
            // Smooth lerp volume toward target
            const target = Math.max(targetVolRef.current, 0.08); // small organic baseline breathe
            smoothVolRef.current += (target - smoothVolRef.current) * 0.22;
            const vol = smoothVolRef.current;

            // Organic wave modulation with distinct phases for the 3 bars
            const h1 = Math.min(14, Math.max(4, 4 + vol * 9.5 + Math.sin(t * 1.8) * 1.5));
            const h2 = Math.min(18, Math.max(7, 7 + vol * 11 + Math.cos(t * 2.2) * 1.8));
            const h3 = Math.min(14, Math.max(4, 4 + vol * 9.5 + Math.sin(t * 1.8 + 1.2) * 1.5));

            setHeights([h1, h2, h3]);
            animFrameRef.current = requestAnimationFrame(tick);
        };

        animFrameRef.current = requestAnimationFrame(tick);

        return () => {
            window.removeEventListener('arc-voice-intensity', handleIntensity);
            if (animFrameRef.current) {
                cancelAnimationFrame(animFrameRef.current);
            }
        };
    }, []);

    return (
        <div className={`flex items-center justify-center gap-[2.5px] h-full ${className}`}>
            <span
                className="w-[2.5px] rounded-full bg-white transition-all duration-75"
                style={{ height: `${heights[0]}px` }}
            />
            <span
                className="w-[2.5px] rounded-full bg-white transition-all duration-75"
                style={{ height: `${heights[1]}px` }}
            />
            <span
                className="w-[2.5px] rounded-full bg-white transition-all duration-75"
                style={{ height: `${heights[2]}px` }}
            />
        </div>
    );
};
