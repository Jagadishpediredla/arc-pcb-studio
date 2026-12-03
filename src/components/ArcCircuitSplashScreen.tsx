import React, { useEffect, useState, useRef } from 'react';
import splashHorizon from '@arc-ide/assets/arc_splash_horizon.png';

interface ArcCircuitSplashScreenProps {
  onComplete: () => void;
  ready?: boolean;
  bypassSplash?: boolean;
}

const IndiaFlagIcon: React.FC<{ width?: number; height?: number }> = ({ width = 18, height = 12 }) => {
  const spokes = Array.from({ length: 24 }, (_, idx) => {
    const angle = (idx * 360) / 24;
    const rad = (angle * Math.PI) / 180;
    const x2 = 13.5 + Math.cos(rad) * 2.25;
    const y2 = 9 + Math.sin(rad) * 2.25;
    return (
      <line
        key={idx}
        x1="13.5"
        y1="9"
        x2={x2.toFixed(2)}
        y2={y2.toFixed(2)}
        stroke="#000080"
        strokeWidth="0.22"
      />
    );
  });

  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 27 18"
      className="shrink-0 rounded-[2px] shadow-[0_0_6px_rgba(255,255,255,0.18)]"
      aria-label="India Flag"
    >
      <rect width="27" height="6" y="0" fill="#FF9933" />
      <rect width="27" height="6" y="6" fill="#FFFFFF" />
      <rect width="27" height="6" y="12" fill="#138808" />
      <circle cx="13.5" cy="9" r="2.4" fill="none" stroke="#000080" strokeWidth="0.35" />
      {spokes}
      <circle cx="13.5" cy="9" r="0.4" fill="#000080" />
    </svg>
  );
};

export const ArcCircuitSplashScreen: React.FC<ArcCircuitSplashScreenProps> = ({
  onComplete,
  ready = true,
  bypassSplash = false,
}) => {
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState('Initializing ARC Circuit Core...');
  const [isFading, setIsFading] = useState(false);

  const progressRef = useRef(0);
  const completedRef = useRef(false);
  const startTimeRef = useRef<number | null>(null);

  useEffect(() => {
    (window as unknown as { __arcSplashActive__?: boolean }).__arcSplashActive__ = true;
    return () => {
      (window as unknown as { __arcSplashActive__?: boolean }).__arcSplashActive__ = false;
    };
  }, []);

  useEffect(() => {
    if (completedRef.current) return;

    if (bypassSplash && ready) {
      completedRef.current = true;
      (window as unknown as { __arcSplashActive__?: boolean }).__arcSplashActive__ = false;
      setIsFading(true);
      setTimeout(onComplete, 40);
      return;
    }

    if (startTimeRef.current === null) {
      startTimeRef.current = Date.now();
    }

    let rafId: number;
    const duration = 1450;

    const animate = () => {
      if (completedRef.current) return;

      const now = Date.now();
      const elapsed = now - (startTimeRef.current || now);

      let rawProgress = Math.min((elapsed / duration) * 100, 100);
      if (!ready && rawProgress > 92) {
        rawProgress = 92;
      }

      const easedProgress = 100 * (1 - Math.pow(1 - rawProgress / 100, 2.2));
      const nextProgress = Math.max(progressRef.current, easedProgress);

      progressRef.current = nextProgress;
      setProgress(nextProgress);

      if (nextProgress < 25) setStatus('Initializing ARC Circuit Core...');
      else if (nextProgress < 50) setStatus('Loading Arc Cloud Engine...');
      else if (nextProgress < 75) setStatus('Preparing ECAD & 3D PCB Engine...');
      else if (nextProgress < 95) setStatus('Syncing Workspace...');
      else setStatus('Ready.');

      const isFailsafe = elapsed >= 1550;
      if ((ready || isFailsafe) && (elapsed >= duration || nextProgress >= 99.5)) {
        completedRef.current = true;
        (window as unknown as { __arcSplashActive__?: boolean }).__arcSplashActive__ = false;
        setIsFading(true);
        setTimeout(onComplete, 200);
        return;
      }

      rafId = requestAnimationFrame(animate);
    };

    rafId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(rafId);
  }, [onComplete, ready, bypassSplash]);

  return (
    <div
      data-splash-screen="true"
      className={`splash-screen fixed inset-0 z-[9999] bg-black flex flex-col items-center justify-between font-sans select-none overflow-hidden transition-opacity duration-300 ease-out ${
        isFading ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {/* Main Fullscreen Horizon Artwork with ARC Logo & Planetary Horizon */}
      <div className="absolute inset-0 w-full h-full flex items-center justify-center overflow-hidden">
        <img
          src={splashHorizon}
          alt="Arc Horizon"
          className="w-full h-full object-cover object-center select-none pointer-events-none scale-[1.01]"
        />
      </div>

      {/* Seamless Bottom Vignette Overlay to blend loader into deep space */}
      <div className="absolute inset-x-0 bottom-0 h-56 bg-gradient-to-t from-black via-black/85 to-transparent pointer-events-none" />

      {/* Top Subtle SpaceX Product Title */}
      <div className="relative z-10 w-full flex items-center justify-center pt-7">
        <span className="font-spacex text-[12px] tracking-[3px] text-white/75 drop-shadow-[0_2px_10px_rgba(0,0,0,0.6)]">
          aRC CIRCUIT
        </span>
      </div>

      {/* Bottom Section: Loading Animation + India Flag Signature (Zero Login Gate) */}
      <div className="relative z-10 w-full flex flex-col items-center justify-center pb-7 sm:pb-9 px-6 min-h-[155px]">
        <div className="flex items-center gap-2.5 mb-3.5">
          <div className="w-3.5 h-3.5 rounded-full border-2 border-cyan-400/25 border-t-cyan-400 animate-spin shrink-0 shadow-[0_0_10px_rgba(34,211,238,0.4)]" />
          <span className="text-[12.5px] font-medium text-slate-200 tracking-wide">
            {status}
          </span>
        </div>

        <div className="w-64 max-w-[75vw] h-1 bg-white/10 rounded-full overflow-hidden relative shadow-[0_0_15px_rgba(56,189,248,0.25)]">
          <div
            className="absolute top-0 left-0 h-full bg-gradient-to-r from-cyan-400 via-primary to-purple-500 rounded-full shadow-[0_0_16px_rgba(167,139,250,0.85)] transition-all duration-100 ease-out"
            style={{ width: `${progress}%` }}
          />
        </div>

        {/* Designed & Engineered in India Signature + Version */}
        <div className="mt-5 flex flex-col items-center gap-1.5">
          <div className="flex items-center gap-2 px-3 py-1 rounded-[8px] bg-white/[0.05] backdrop-blur-sm border-0">
            <IndiaFlagIcon width={18} height={12} />
            <span className="text-[11px] font-medium tracking-[0.06em] text-slate-200/95">
              Designed &amp; Engineered in India
            </span>
          </div>
          <div className="text-[10.5px] font-sans text-slate-400 font-normal tracking-wider opacity-60">
            v2.0.0-alpha • Powered by Arc Core
          </div>
        </div>
      </div>
    </div>
  );
};

export default ArcCircuitSplashScreen;
