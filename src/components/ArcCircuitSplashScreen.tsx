import React, { useEffect, useState, useRef } from 'react';
import splashHorizon from '@arc-ide/assets/arc_splash_horizon.png';
import { useAuth } from '@arc-ide/contexts/AuthContext';

interface ArcCircuitSplashScreenProps {
  onComplete: () => void;
  ready?: boolean;
  bypassSplash?: boolean;
}

const GoogleLogoIcon: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 48 48" className="shrink-0">
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
  </svg>
);

const IndiaFlagIcon: React.FC<{ width?: number; height?: number }> = ({ width = 18, height = 12 }) => {
  const spokes = Array.from({ length: 24 }, (_, idx) => {
    const angle = (idx * 360) / 24;
    const rad = (angle * Math.PI) / 180;
    const x2 = 13.5 + Math.cos(rad) * 2.25;
    const y2 = 9 + Math.sin(rad) * 2.25;
    return <line key={idx} x1="13.5" y1="9" x2={x2.toFixed(2)} y2={y2.toFixed(2)} stroke="#000080" strokeWidth="0.22" />;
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
  const { user, loading: authLoading, waitingForAuth, loginWithGoogle, cancelLogin, authError } = useAuth();
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState('Initializing ARC Circuit Core...');
  const [isFading, setIsFading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [allowOfflineContinue, setAllowOfflineContinue] = useState(false);
  const progressRef = useRef(0);
  const completedRef = useRef(false);
  const startTimeRef = useRef<number | null>(null);

  useEffect(() => {
    (window as unknown as { __arcSplashActive__?: boolean }).__arcSplashActive__ = true;
    return () => {
      (window as unknown as { __arcSplashActive__?: boolean }).__arcSplashActive__ = false;
    };
  }, []);

  const handleGoogleSignIn = async () => {
    setIsSubmitting(true);
    try {
      await loginWithGoogle();
    } catch {
      setIsSubmitting(false);
    }
  };

  useEffect(() => {
    if (authLoading) return;

    if (!user && !allowOfflineContinue) {
      setProgress(0);
      progressRef.current = 0;
      startTimeRef.current = null;
      return;
    }

    if (completedRef.current) return;

    const isBypassEnabled =
      bypassSplash ||
      (typeof localStorage !== 'undefined' &&
        localStorage.getItem('arc-bypass-splash-screen') === 'true');

    if (isBypassEnabled && ready) {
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
    const duration = 1350;

    const animate = () => {
      if (completedRef.current) return;

      if (isBypassEnabled && ready) {
        completedRef.current = true;
        (window as unknown as { __arcSplashActive__?: boolean }).__arcSplashActive__ = false;
        setIsFading(true);
        setTimeout(onComplete, 40);
        return;
      }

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

      const isFailsafe = elapsed >= 1400;
      if ((ready || isFailsafe) && (elapsed >= duration || nextProgress >= 99.5)) {
        completedRef.current = true;
        (window as unknown as { __arcSplashActive__?: boolean }).__arcSplashActive__ = false;
        setIsFading(true);
        setTimeout(onComplete, 180);
        return;
      }

      rafId = requestAnimationFrame(animate);
    };

    rafId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(rafId);
  }, [onComplete, ready, authLoading, user, bypassSplash, allowOfflineContinue]);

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

      {/* Bottom Section: Positioned beneath Earth Horizon */}
      <div className="relative z-10 w-full flex flex-col items-center justify-center pb-7 sm:pb-9 px-6 min-h-[155px]">
        {authLoading || user || allowOfflineContinue ? (
          <>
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
          </>
        ) : (
          <div className="flex flex-col items-center w-full max-w-xs transition-opacity duration-300">
            {authError && (
              <div className="w-full mb-3 px-3 py-1.5 rounded-lg bg-red-500/20 text-red-300 text-xs font-medium text-center border-0 shadow-sm">
                {authError}
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleGoogleSignIn()}
              disabled={waitingForAuth || isSubmitting}
              className="w-64 max-w-[75vw] h-11 rounded-xl bg-[#1E2430] hover:bg-[#252E3E] text-white font-medium text-xs shadow-[0_10px_30px_rgba(0,0,0,0.6)] transition-all flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-75 disabled:cursor-not-allowed border-0"
            >
              {waitingForAuth || isSubmitting ? (
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-3.5 rounded-full border-2 border-cyan-400/25 border-t-cyan-400 animate-spin shrink-0 shadow-[0_0_8px_rgba(34,211,238,0.4)]" />
                  <span className="text-xs font-semibold tracking-wide">Connecting...</span>
                </div>
              ) : (
                <>
                  <GoogleLogoIcon size={16} />
                  <span className="text-xs font-semibold tracking-wide">Sign in with Google</span>
                </>
              )}
            </button>

            <div className="mt-2.5 flex items-center gap-3">
              {waitingForAuth && (
                <button
                  type="button"
                  onClick={cancelLogin}
                  className="text-[11px] font-medium text-slate-400 hover:text-white transition-colors cursor-pointer border-0 bg-transparent"
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                onClick={() => setAllowOfflineContinue(true)}
                className="text-[11px] font-medium text-slate-400/80 hover:text-slate-200 transition-colors cursor-pointer border-0 bg-transparent"
              >
                Continue to Workspace
              </button>
            </div>
          </div>
        )}

        {/* Made / Engineered in India Signature + Version */}
        <div className="mt-5 flex flex-col items-center gap-1.5">
          <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.04] backdrop-blur-sm">
            <IndiaFlagIcon width={18} height={12} />
            <span className="text-[11px] font-medium tracking-[0.06em] text-slate-200/90">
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
