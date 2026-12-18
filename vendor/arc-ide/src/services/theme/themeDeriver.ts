import type { AppTheme } from '../../types/core';
import {
    ensureTextContrast,
    getRelativeLuminance,
    mixColors,
    parseColor,
    pickContrastForeground,
    rotateHue,
    shiftColorLightness,
    toHex,
    toRgba,
    toRgbTriplet,
} from './colorMath';

export interface ThemeOverrides {
    primary?: string;
    secondary?: string;
    tertiary?: string;
}

/**
 * Derives a complete, mode-aware (dark & light) 3-tier token table from a seed
 * theme's base surfaces and primary/secondary accents using OKLCH tonal math.
 */
export function deriveThemeTokens(
    theme: AppTheme,
    overrides?: ThemeOverrides
): Record<string, string> {
    const base = theme.colors || {};
    const isLight = theme.type === 'light';

    // 1. Seed Core Surfaces
    const appHex = base['--bg-app'] || (isLight ? '#F8FAFC' : '#08090C');
    const appRgb = parseColor(appHex);
    const actualIsLight = theme.type === 'light' || getRelativeLuminance(appRgb) > 0.45;

    const panelRgb = parseColor(
        base['--bg-panel'] || toHex(shiftColorLightness(appRgb, actualIsLight ? -0.025 : 0.035))
    );
    const sidebarRgb = parseColor(
        base['--bg-sidebar'] || toHex(shiftColorLightness(appRgb, actualIsLight ? -0.03 : 0.02))
    );
    const activityRgb = parseColor(
        base['--bg-activity'] || toHex(shiftColorLightness(sidebarRgb, actualIsLight ? -0.04 : 0.015))
    );

    // Ensure card/input/elevated surfaces have crisp perceptual separation from panel
    const rawCardRgb = parseColor(
        base['--bg-card'] || toHex(shiftColorLightness(panelRgb, actualIsLight ? 0.022 : 0.03))
    );
    const cardRgb =
        actualIsLight && toHex(rawCardRgb) === toHex(panelRgb)
            ? shiftColorLightness(panelRgb, -0.032)
            : !actualIsLight && toHex(rawCardRgb) === toHex(panelRgb)
              ? shiftColorLightness(panelRgb, 0.028)
              : rawCardRgb;

    const inputRgb = parseColor(
        base['--bg-input'] || toHex(shiftColorLightness(cardRgb, actualIsLight ? 0.015 : 0.018))
    );
    const cardHoverRgb = shiftColorLightness(cardRgb, actualIsLight ? -0.022 : 0.032);
    const elevatedRgb = shiftColorLightness(cardRgb, actualIsLight ? 0.025 : 0.045);
    const elevatedHoverRgb = shiftColorLightness(elevatedRgb, actualIsLight ? -0.028 : 0.035);

    // 2. Primary & Derived Secondary Harmony Scale
    const primarySeed = overrides?.primary || base['--primary'] || (actualIsLight ? '#0284C7' : '#38BDF8');
    const primaryRgb = parseColor(primarySeed);
    const primaryHoverRgb = shiftColorLightness(primaryRgb, actualIsLight ? -0.06 : 0.06);
    const primaryActiveRgb = shiftColorLightness(primaryRgb, actualIsLight ? -0.11 : -0.05);
    const primaryBrightRgb = shiftColorLightness(primaryRgb, actualIsLight ? 0.1 : 0.14, 0.92);

    const secondarySeed =
        overrides?.secondary ||
        base['--secondary'] ||
        toHex(rotateHue(primaryRgb, 38, actualIsLight ? 0.9 : 0.88));
    const secondaryRgb = parseColor(secondarySeed);
    const secondaryHoverRgb = shiftColorLightness(secondaryRgb, actualIsLight ? -0.06 : 0.06);

    const tertiarySeed =
        overrides?.tertiary ||
        base['--tertiary'] ||
        toHex(rotateHue(secondaryRgb, 52, actualIsLight ? 0.88 : 0.86));
    const tertiaryRgb = parseColor(tertiarySeed);
    const tertiaryHoverRgb = shiftColorLightness(tertiaryRgb, actualIsLight ? -0.06 : 0.06);

    const onPrimary = pickContrastForeground(primaryRgb);
    const onSecondary = pickContrastForeground(secondaryRgb);
    const onTertiary = pickContrastForeground(tertiaryRgb);

    // 3. Text & Icon Hierarchy (WCAG AA checked against surface)
    const textSurface = [appRgb, panelRgb, cardRgb, cardHoverRgb, elevatedRgb, elevatedHoverRgb, inputRgb, sidebarRgb, activityRgb]
        .reduce((worst, color) => {
            const difference = getRelativeLuminance(color) - getRelativeLuminance(worst);
            return (actualIsLight ? difference < 0 : difference > 0) ? color : worst;
        });
    const textMainRgb = ensureTextContrast(
        parseColor(base['--text-main'] || (actualIsLight ? '#0F172A' : '#E2E8F0')),
        textSurface, actualIsLight, 7.0
    );
    const readableColor = (key: string, mix: number) => ensureTextContrast(
        base[key] ? parseColor(base[key]) : mixColors(textMainRgb, panelRgb, mix),
        textSurface, actualIsLight, 4.6
    );
    const textSecondaryRgb = readableColor('--text-secondary', 0.34);
    const textMutedRgb = readableColor('--text-muted', 0.52);
    const textTertiaryRgb = readableColor('--text-tertiary', 0.65);
    const textAccentRgb = ensureTextContrast(primaryRgb, textSurface, actualIsLight, 4.6);

    // Dedicated Icon Tokens derived from text + primary hierarchy
    const iconMainRgb = mixColors(textMainRgb, panelRgb, 0.1);
    const iconSecondaryRgb = textSecondaryRgb;
    const iconMutedRgb = textMutedRgb;

    // 4. Tinted Multi-Stop Gradients Derived From Active Theme + Primary
    const atmosphere = theme.atmosphere;
    const isRoyal = theme.collection === 'royal' && !!atmosphere;
    const royalGlowWeight = atmosphere?.panelGlow ?? 0.085;
    const royalMidStopRgb = atmosphere?.stops?.[1] ? parseColor(atmosphere.stops[1]) : primaryRgb;

    const panelTopRgb = isRoyal
        ? mixColors(
              mixColors(shiftColorLightness(panelRgb, 0.03), royalMidStopRgb, royalGlowWeight * 1.4),
              primaryRgb,
              0.045
          )
        : mixColors(
              shiftColorLightness(panelRgb, actualIsLight ? 0.015 : 0.028),
              primaryRgb,
              actualIsLight ? 0.025 : 0.045
          );
    const panelMidRgb = panelRgb;
    const panelBottomRgb = isRoyal
        ? mixColors(panelRgb, appRgb, 0.62)
        : mixColors(panelRgb, appRgb, 0.55);

    const gradientRoyalAmbient =
        isRoyal && atmosphere && atmosphere.stops.length >= 4
            ? `linear-gradient(155deg, ${toRgba(parseColor(atmosphere.stops[0]), 0.32)} 0%, ${toRgba(parseColor(atmosphere.stops[1]), 0.22)} 34%, ${toRgba(parseColor(atmosphere.stops[3]), 0.14)} 74%, ${toRgba(parseColor(atmosphere.stops[atmosphere.stops.length - 1]), 0.16)} 100%)`
            : 'none';

    const inputTopRgb = mixColors(
        shiftColorLightness(inputRgb, actualIsLight ? 0.01 : 0.03),
        primaryRgb,
        actualIsLight ? 0.02 : 0.04
    );
    const inputBottomRgb = shiftColorLightness(inputRgb, actualIsLight ? -0.015 : -0.012);
    const inputFocusTopRgb = mixColors(
        shiftColorLightness(inputRgb, actualIsLight ? 0.018 : 0.052),
        primaryRgb,
        actualIsLight ? 0.045 : 0.075
    );
    const inputFocusBottomRgb = mixColors(inputRgb, primaryRgb, actualIsLight ? 0.015 : 0.03);

    const cardGradTop = mixColors(cardRgb, panelRgb, 0.08);
    const cardGradBottom = mixColors(cardRgb, appRgb, actualIsLight ? 0.38 : 0.2);

    // 5. Borders, Overlays & Scrollbars
    const borderRgb = actualIsLight ? { r: 15, g: 23, b: 42, a: 0.11 } : { r: 255, g: 255, b: 255, a: 0.08 };
    const borderDimRgb = actualIsLight ? { r: 15, g: 23, b: 42, a: 0.06 } : { r: 255, g: 255, b: 255, a: 0.04 };
    const borderColor = base['--border'] || toRgba(borderRgb);
    const borderDimColor = base['--border-dim'] || toRgba(borderDimRgb);
    const borderAccentColor = toRgba(primaryRgb, actualIsLight ? 0.38 : 0.36);

    const hoverOverlay = base['--bg-hover'] || (actualIsLight ? 'rgba(15, 23, 42, 0.05)' : 'rgba(255, 255, 255, 0.06)');
    const activeOverlay = toRgba(primaryRgb, actualIsLight ? 0.12 : 0.15);

    // 6. Mode-Adaptive Elevation Shadows (light = ambient occlusion, dark = deep occlusion + inner rim)
    const rimHighlight = actualIsLight
        ? '0 0 0 1px rgba(15, 23, 42, 0.06) inset'
        : isRoyal
          ? `0 0 0 1px ${toRgba(primaryRgb, 0.11)} inset`
          : '0 0 0 1px rgba(255, 255, 255, 0.04) inset';
    const rimHover = actualIsLight
        ? '0 0 0 1px rgba(15, 23, 42, 0.1) inset'
        : isRoyal
          ? `0 0 0 1px ${toRgba(primaryRgb, 0.19)} inset`
          : '0 0 0 1px rgba(255, 255, 255, 0.07) inset';

    const shadowPanel = actualIsLight
        ? `0 8px 28px -6px rgba(15, 23, 42, 0.09), 0 2px 6px rgba(15, 23, 42, 0.04), ${rimHighlight}`
        : `0 14px 40px -8px rgba(0, 0, 0, 0.65), ${rimHighlight}`;
    const shadowPanelFloating = actualIsLight
        ? `0 16px 42px -8px rgba(15, 23, 42, 0.14), 0 4px 12px rgba(15, 23, 42, 0.06), ${rimHighlight}`
        : `0 20px 56px -8px rgba(0, 0, 0, 0.85), ${rimHighlight}`;
    const shadowCard = actualIsLight
        ? `0 4px 14px -2px rgba(15, 23, 42, 0.07), 0 1px 3px rgba(15, 23, 42, 0.04)`
        : `0 8px 24px -4px rgba(0, 0, 0, 0.45), ${rimHighlight}`;
    const shadowCardHover = actualIsLight
        ? `0 10px 24px -4px rgba(15, 23, 42, 0.12), 0 2px 6px rgba(15, 23, 42, 0.05)`
        : `0 12px 32px -4px rgba(0, 0, 0, 0.6), ${rimHover}`;
    const shadowInput = actualIsLight
        ? `0 10px 30px -6px rgba(15, 23, 42, 0.10), 0 2px 8px rgba(15, 23, 42, 0.05), 0 0 0 1px rgba(15, 23, 42, 0.08)`
        : `0 16px 48px rgba(0, 0, 0, 0.72), 0 4px 16px rgba(0, 0, 0, 0.45), ${rimHighlight}`;
    const shadowInputFocus = actualIsLight
        ? `0 14px 36px -6px rgba(15, 23, 42, 0.14), 0 0 0 1.5px ${toRgba(primaryRgb, 0.45)}`
        : `0 20px 56px rgba(0, 0, 0, 0.82), 0 0 0 1px ${toRgba(primaryRgb, 0.36)}`;
    const shadowPopup = actualIsLight
        ? `0 18px 44px -6px rgba(15, 23, 42, 0.16), 0 4px 12px rgba(15, 23, 42, 0.06), 0 0 0 1px rgba(15, 23, 42, 0.08)`
        : `0 18px 48px rgba(0, 0, 0, 0.78), ${rimHighlight}`;
    const shadowGlow = `0 0 18px -2px ${toRgba(primaryRgb, actualIsLight ? 0.35 : 0.48)}`;

    // 7. Adaptive Semantic Status Accents (contrast-safe for both Light & Dark)
    const accentGreen = actualIsLight ? '#059669' : '#10B981';
    const accentEmerald = actualIsLight ? '#047857' : '#34D399';
    const accentAmber = actualIsLight ? '#924F08' : '#FBBF24';
    const accentOrange = actualIsLight ? '#EA580C' : '#FB923C';
    const accentRose = actualIsLight ? '#E11D48' : '#FB7185';
    const accentPink = actualIsLight ? '#DB2777' : '#F472B6';
    const accentCyan = actualIsLight ? '#0891B2' : '#22D3EE';
    const accentBlue = actualIsLight ? '#2563EB' : '#60A5FA';
    const accentIndigo = actualIsLight ? '#4F46E5' : '#818CF8';
    const accentViolet = actualIsLight ? '#7C3AED' : '#A78BFA';

    const scrollbarThumb = actualIsLight ? 'rgba(15, 23, 42, 0.18)' : 'rgba(255, 255, 255, 0.16)';
    const scrollbarThumbHover = actualIsLight ? 'rgba(15, 23, 42, 0.34)' : 'rgba(255, 255, 255, 0.36)';

    return {
        // Core surfaces
        '--bg-app': toHex(appRgb),
        '--bg-app-rgb': toRgbTriplet(appRgb),
        '--bg-panel': toHex(panelRgb),
        '--bg-panel-rgb': toRgbTriplet(panelRgb),
        '--bg-sidebar': toHex(sidebarRgb),
        '--bg-activity': toHex(activityRgb),
        '--bg-input': toHex(inputRgb),
        '--bg-card': toHex(cardRgb),
        '--bg-card-hover': toHex(cardHoverRgb),
        '--bg-elevated': toHex(elevatedRgb),
        '--bg-elevated-hover': toHex(elevatedHoverRgb),
        '--bg-toast': actualIsLight ? toRgba(elevatedRgb, 0.95) : toRgba(elevatedRgb, 0.94),
        '--bg-hover': hoverOverlay,
        '--bg-active': activeOverlay,
        '--bg-scrim': actualIsLight ? 'rgba(15, 23, 42, 0.32)' : 'rgba(0, 0, 0, 0.65)',

        // Derived gradients
        '--gradient-panel': `linear-gradient(180deg, ${toHex(panelTopRgb)} 0%, ${toHex(panelMidRgb)} 50%, ${toHex(panelBottomRgb)} 100%)`,
        '--gradient-royal-ambient': gradientRoyalAmbient,
        '--gradient-input': `linear-gradient(180deg, ${toHex(inputTopRgb)} 0%, ${toHex(inputBottomRgb)} 100%)`,
        '--gradient-input-focus': `linear-gradient(180deg, ${toHex(inputFocusTopRgb)} 0%, ${toHex(inputFocusBottomRgb)} 100%)`,
        '--gradient-card': `linear-gradient(180deg, ${toHex(cardGradTop)} 0%, ${toHex(cardGradBottom)} 100%)`,
        '--gradient-accent': `linear-gradient(135deg, ${toHex(primaryRgb)} 0%, ${toHex(secondaryRgb)} 100%)`,
        '--gradient-fade-top': actualIsLight
            ? `linear-gradient(to bottom, rgba(0, 0, 0, 0.12) 0%, rgba(0, 0, 0, 0.03) 60%, transparent 100%)`
            : `linear-gradient(to bottom, rgba(0, 0, 0, 0.75) 0%, rgba(0, 0, 0, 0.25) 60%, transparent 100%)`,
        '--gradient-fade-bottom': actualIsLight
            ? `linear-gradient(to top, rgba(0, 0, 0, 0.16) 0%, rgba(0, 0, 0, 0.07) 35%, transparent 100%)`
            : `linear-gradient(to top, ${toHex(panelRgb)} 0%, ${toRgba(panelRgb, 0.85)} 30%, ${toRgba(panelRgb, 0.45)} 65%, transparent 100%)`,

        // Borders
        '--border': borderColor,
        '--border-dim': borderDimColor,
        '--border-accent': borderAccentColor,

        // Text hierarchy
        '--text-main': toHex(textMainRgb),
        '--text-secondary': toHex(textSecondaryRgb),
        '--text-muted': toHex(textMutedRgb),
        '--text-tertiary': toHex(textTertiaryRgb),
        '--text-accent': toHex(textAccentRgb),
        '--text-highlight': accentEmerald,
        '--on-primary': onPrimary,
        '--on-secondary': onSecondary,
        '--on-tertiary': onTertiary,

        // Icon hierarchy
        '--icon-main': toHex(iconMainRgb),
        '--icon-secondary': toHex(iconSecondaryRgb),
        '--icon-muted': toHex(iconMutedRgb),
        '--icon-accent': toHex(textAccentRgb),
        '--icon-on-primary': onPrimary,

        // Primary & Secondary scale
        '--primary': toHex(primaryRgb),
        '--primary-rgb': toRgbTriplet(primaryRgb),
        '--primary-hover': toHex(primaryHoverRgb),
        '--primary-active': toHex(primaryActiveRgb),
        '--primary-bright': toHex(primaryBrightRgb),
        '--primary-soft': toRgba(primaryRgb, actualIsLight ? 0.12 : 0.16),
        '--primary-subtle': toRgba(primaryRgb, actualIsLight ? 0.07 : 0.08),
        '--secondary': toHex(secondaryRgb),
        '--secondary-rgb': toRgbTriplet(secondaryRgb),
        '--secondary-hover': toHex(secondaryHoverRgb),
        '--secondary-soft': toRgba(secondaryRgb, actualIsLight ? 0.12 : 0.16),
        '--tertiary': toHex(tertiaryRgb),
        '--tertiary-rgb': toRgbTriplet(tertiaryRgb),
        '--tertiary-hover': toHex(tertiaryHoverRgb),
        '--tertiary-soft': toRgba(tertiaryRgb, actualIsLight ? 0.12 : 0.16),

        // Shadows
        '--shadow-panel': shadowPanel,
        '--shadow-panel-floating': shadowPanelFloating,
        '--shadow-card': shadowCard,
        '--shadow-card-hover': shadowCardHover,
        '--shadow-input': shadowInput,
        '--shadow-input-focus': shadowInputFocus,
        '--shadow-popup': shadowPopup,
        '--shadow-glow': shadowGlow,

        // Adaptive semantic status tokens
        '--accent-green': accentGreen,
        '--accent-emerald': accentEmerald,
        '--accent-amber': accentAmber,
        '--accent-orange': accentOrange,
        '--accent-rose': accentRose,
        '--accent-pink': accentPink,
        '--accent-cyan': accentCyan,
        '--accent-blue': accentBlue,
        '--accent-indigo': accentIndigo,
        '--accent-violet': accentViolet,
        '--status-success-bg': actualIsLight ? 'rgba(5, 150, 105, 0.12)' : 'rgba(16, 185, 129, 0.15)',
        '--status-error-bg': actualIsLight ? 'rgba(225, 29, 72, 0.11)' : 'rgba(244, 63, 94, 0.16)',
        '--status-warning-bg': actualIsLight ? 'rgba(217, 119, 6, 0.12)' : 'rgba(251, 191, 36, 0.16)',

        // Scrollbars & Text Selection
        '--scrollbar-thumb': scrollbarThumb,
        '--scrollbar-thumb-hover': scrollbarThumbHover,
        '--scrollbar-track': 'transparent',
        '--selection-bg': toRgba(primaryRgb, actualIsLight ? 0.25 : 0.38),
        '--selection-text': actualIsLight ? toHex(textMainRgb) : '#FFFFFF',
    };
}
