import { useEffect, useState } from 'react';
import type { AppTheme } from '../types/core';
import { getResolvedTheme } from '../services/themeManager';

export interface ActiveThemeState {
  theme: AppTheme;
  tokens: Record<string, string>;
  isLight: boolean;
  isDark: boolean;
  fontFamily: string;
}

const DEFAULT_UI_FONT = '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

export function getAppFontFamily(): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return DEFAULT_UI_FONT;
  }
  try {
    const computed = window.getComputedStyle(document.body || document.documentElement).fontFamily;
    if (computed && computed.trim().length > 0) return computed.trim();
  } catch {
    // Fallback to default Inter stack
  }
  return DEFAULT_UI_FONT;
}

export function getAppThemeSnapshot(): ActiveThemeState {
  const { theme, tokens } = getResolvedTheme();
  const isLight = theme.type === 'light';
  return {
    theme,
    tokens,
    isLight,
    isDark: !isLight,
    fontFamily: getAppFontFamily(),
  };
}

export function useActiveTheme(): ActiveThemeState {
  const [state, setState] = useState<ActiveThemeState>(() => getAppThemeSnapshot());

  useEffect(() => {
    const sync = (evt?: Event) => {
      const detail = (evt as CustomEvent<{ theme?: AppTheme; tokens?: Record<string, string> }> | undefined)?.detail;
      if (detail?.theme && detail?.tokens) {
        const isLight = detail.theme.type === 'light';
        setState({
          theme: detail.theme,
          tokens: detail.tokens,
          isLight,
          isDark: !isLight,
          fontFamily: getAppFontFamily(),
        });
        return;
      }
      setState(getAppThemeSnapshot());
    };

    window.addEventListener('arc-theme-changed', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('arc-theme-changed', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  return state;
}
