import React from 'react';
import { motion } from 'framer-motion';
import { Crown, Power, PowerOff, Zap, ZapOff } from 'lucide-react';
import {
    getThemeOverrides,
    THEMES,
} from '../../services/themeManager';
import { isRoyalTheme } from '../../services/theme/royalThemes';
import { ThemePreviewCard } from './ThemePreviewCard';
import { parseVSCodeThemeJSON, registerCustomVSCodeTheme } from '../../services/vsCodeThemeImporter';
import { arcToast } from '../../utils/toast';
import { LiquidSwitch } from '../ui/LiquidSwitch';
import { arcConfigManager } from '../../services/config/arcConfigManager';
import { TaperedVolumeSlider } from '../ui/TaperedVolumeSlider';

export interface AppearanceSettingsPanelProps {
    currentThemeId: string;
    onThemeChange?: (themeId: string) => void;
    defaultLaunchMode: string;
    handleLaunchModeChange: (mode: 'agent' | 'code') => void;
    editorFontSize: number;
    setEditorFontSize: (size: number) => void;
    persistEditorSetting: (key: string, value: string) => void;
    bypassSplashScreen?: boolean;
    onBypassSplashScreenChange?: (bypass: boolean) => void;
    runInBackground?: boolean;
    onRunInBackgroundChange?: (enabled: boolean) => void;
}

export const AppearanceSettingsPanel: React.FC<AppearanceSettingsPanelProps> = React.memo(({
    currentThemeId,
    onThemeChange,
    defaultLaunchMode,
    handleLaunchModeChange,
    editorFontSize,
    setEditorFontSize,
    persistEditorSetting,
    bypassSplashScreen,
    onBypassSplashScreenChange,
    runInBackground,
    onRunInBackgroundChange,
}) => {
    const [localBypass, setLocalBypass] = React.useState<boolean>(() => {
        if (typeof bypassSplashScreen === 'boolean') return bypassSplashScreen;
        return typeof localStorage !== 'undefined' && localStorage.getItem('arc-bypass-splash-screen') === 'true';
    });

    const [localRunInBackground, setLocalRunInBackground] = React.useState<boolean>(() => {
        if (typeof runInBackground === 'boolean') return runInBackground;
        return typeof localStorage !== 'undefined' ? localStorage.getItem('arc-run-in-background') !== 'false' : true;
    });

    const [bgStyle, setBgStyle] = React.useState<'gradient' | 'solid'>(() => {
        if (typeof localStorage === 'undefined') return 'gradient';
        return (localStorage.getItem('arc-bg-style') as 'gradient' | 'solid') || 'gradient';
    });

    const [overrides] = React.useState(() => getThemeOverrides());

    const { royalThemes, standardThemes } = React.useMemo(() => {
        const all = Object.values(THEMES);
        const royal = all.filter((t) => isRoyalTheme(t));
        const standard = all.filter((t) => !isRoyalTheme(t));
        return {
            royalThemes: royal,
            standardThemes: [
                ...standard.filter((t) => t.type === 'dark'),
                ...standard.filter((t) => t.type === 'light'),
            ],
        };
    }, [currentThemeId]);

    React.useEffect(() => {
        if (typeof bypassSplashScreen === 'boolean') {
            setLocalBypass(bypassSplashScreen);
        }
    }, [bypassSplashScreen]);

    React.useEffect(() => {
        if (typeof runInBackground === 'boolean') {
            setLocalRunInBackground(runInBackground);
        }
    }, [runInBackground]);

    React.useEffect(() => {
        const syncBg = (cfg: ReturnType<typeof arcConfigManager.getConfig>) => {
            setBgStyle(cfg.appearance?.bg_style === 'solid' ? 'solid' : 'gradient');
        };
        if (arcConfigManager.hasInitialized()) {
            syncBg(arcConfigManager.getConfig());
        }
        return arcConfigManager.subscribe(syncBg);
    }, []);

    const handleToggleBypass = () => {
        const next = !localBypass;
        setLocalBypass(next);
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('arc-bypass-splash-screen', String(next));
        }
        persistEditorSetting?.('arc-bypass-splash-screen', String(next));
        onBypassSplashScreenChange?.(next);
        window.dispatchEvent(new CustomEvent('arc-bypass-splash-screen-changed', { detail: next }));
    };

    const handleToggleRunInBackground = () => {
        const next = !localRunInBackground;
        setLocalRunInBackground(next);
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('arc-run-in-background', String(next));
        }
        persistEditorSetting?.('arc-run-in-background', String(next));
        onRunInBackgroundChange?.(next);
        window.dispatchEvent(new CustomEvent('arc-run-in-background-changed', { detail: next }));
    };

    const handleBgStyleChange = (style: 'gradient' | 'solid') => {
        setBgStyle(style);
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('arc-bg-style', style);
        }
        persistEditorSetting?.('arc-bg-style', style);
        window.dispatchEvent(new CustomEvent('arc-bg-style-changed', { detail: style }));
    };

    return (
        <div className="space-y-6">
            {/* THEME ENGINE HEADER */}
            <div className="flex items-center justify-between gap-3">
                <div>
                    <h3 className="text-[14px] font-semibold text-text-primary tracking-tight">Theme Engine</h3>
                </div>
                <label className="h-8 px-3.5 rounded-lg bg-elevated hover:bg-elevated-hover text-text-primary shadow-card text-xs font-medium flex items-center gap-2 cursor-pointer transition-all border-0">
                    <span className="material-symbols-outlined text-[16px] text-icon-accent">download</span>
                    Import VS Code Theme (.json)
                    <input
                        type="file"
                        accept=".json"
                        className="hidden"
                        onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            const reader = new FileReader();
                            reader.onload = (evt) => {
                                try {
                                    const jsonStr = evt.target?.result as string;
                                    const customTheme = parseVSCodeThemeJSON(jsonStr, file.name.replace(/\.json$/i, ''));
                                    registerCustomVSCodeTheme(customTheme);
                                    onThemeChange?.(customTheme.id);
                                    arcToast.success('Theme Imported', `VS Code theme "${customTheme.name}" activated.`);
                                } catch (err: any) {
                                    arcToast.error('Import Failed', err?.message || 'Invalid VS Code theme format.');
                                }
                            };
                            reader.readAsText(file);
                            e.target.value = '';
                        }}
                    />
                </label>
            </div>

            {/* ROYAL COLLECTION */}
            {royalThemes.length > 0 && (
                <div className="space-y-2.5">
                    <div className="flex items-center gap-2">
                        <Crown className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span className="text-[12.5px] font-semibold text-text-primary tracking-tight">
                            Royal Collection
                        </span>
                    </div>
                    <div className="grid grid-cols-2 gap-3.5">
                        {royalThemes.map((theme) => (
                            <ThemePreviewCard
                                key={theme.id}
                                theme={theme}
                                isSelected={currentThemeId === theme.id}
                                overrides={overrides}
                                onSelect={onThemeChange}
                            />
                        ))}
                    </div>
                </div>
            )}

            {/* STANDARD THEMES GRID (DARK ON TOP, LIGHT ON BOTTOM) */}
            <div className="space-y-2.5">
                <div className="text-[12.5px] font-semibold text-text-secondary tracking-tight">
                    Standard Themes
                </div>
                <div className="grid grid-cols-2 lg:grid-cols-3 gap-3.5">
                    {standardThemes.map((theme) => (
                        <ThemePreviewCard
                            key={theme.id}
                            theme={theme}
                            isSelected={currentThemeId === theme.id}
                            overrides={overrides}
                            onSelect={onThemeChange}
                        />
                    ))}
                </div>
            </div>

            {/* GENERAL DISPLAY & LAUNCH PREFERENCES */}
            <div className="space-y-2">
                <div className="text-[14px] font-semibold text-text-primary tracking-tight">Display & Launch Preferences</div>
                <div className="rounded-xl bg-card border-0 shadow-card divide-y divide-border-dim">
                    {/* Default Launch Mode Row */}
                    <div className="p-5 flex items-center justify-between">
                        <div className="text-[13.5px] font-medium text-text-primary tracking-tight">Default Launch Mode</div>
                        <div className="flex items-center bg-elevated p-1 rounded-lg border-0 shadow-card">
                            {(['agent', 'code'] as const).map((m) => {
                                const isActive = defaultLaunchMode === m;
                                return (
                                    <button
                                        key={m}
                                        type="button"
                                        onClick={() => handleLaunchModeChange(m)}
                                        className={`relative px-3 py-1 rounded-md text-xs font-medium transition-colors border-0 cursor-pointer ${
                                            isActive ? 'text-on-primary' : 'bg-transparent text-text-secondary hover:text-text-primary'
                                        }`}
                                    >
                                        {isActive && (
                                            <motion.span
                                                layoutId="appearance-launch-mode-pill"
                                                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                                                className="absolute inset-0 rounded-md bg-primary shadow-card"
                                            />
                                        )}
                                        <span className="relative z-10">
                                            {m === 'agent' ? 'Agent' : 'Editor'}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Background Style Row */}
                    <div className="p-5 flex items-center justify-between">
                        <div className="text-[13.5px] font-medium text-text-primary tracking-tight">Background Atmosphere</div>
                        <div className="flex items-center bg-elevated p-1 rounded-lg border-0 shadow-card">
                            {(['gradient', 'solid'] as const).map((style) => {
                                const isActive = bgStyle === style;
                                return (
                                    <button
                                        key={style}
                                        type="button"
                                        onClick={() => handleBgStyleChange(style)}
                                        className={`relative px-3 py-1 rounded-md text-xs font-medium transition-colors border-0 cursor-pointer ${
                                            isActive ? 'text-on-primary' : 'bg-transparent text-text-secondary hover:text-text-primary'
                                        }`}
                                    >
                                        {isActive && (
                                            <motion.span
                                                layoutId="appearance-bg-style-pill"
                                                transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                                                className="absolute inset-0 rounded-md bg-primary shadow-card"
                                            />
                                        )}
                                        <span className="relative z-10 capitalize">
                                            {style === 'gradient' ? 'Gradient' : 'Solid'}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Bypass Splash Screen Row */}
                    <div className="p-5 flex items-center justify-between">
                        <div className="text-[13.5px] font-medium text-text-primary tracking-tight">Bypass Splash Screen</div>
                        <LiquidSwitch
                            size="sm"
                            checked={localBypass}
                            onCheckedChange={() => handleToggleBypass()}
                            aria-label="Bypass Splash Screen"
                            iconOn={<Zap className="h-2.5 w-2.5 text-primary" />}
                            iconOff={<ZapOff className="h-2.5 w-2.5 text-icon-muted" />}
                        />
                    </div>

                    {/* Background Keep-Alive Row */}
                    <div className="p-5 flex items-center justify-between">
                        <div className="text-[13.5px] font-medium text-text-primary tracking-tight">Background Keep-Alive</div>
                        <LiquidSwitch
                            size="sm"
                            checked={localRunInBackground}
                            onCheckedChange={() => handleToggleRunInBackground()}
                            accentColor="emerald"
                            aria-label="Background Keep-Alive"
                            iconOn={<Power className="h-2.5 w-2.5 text-accent-emerald" />}
                            iconOff={<PowerOff className="h-2.5 w-2.5 text-icon-muted" />}
                        />
                    </div>

                    {/* Font Size Row */}
                    <div className="p-5 flex items-center justify-between gap-4">
                        <div className="text-[13.5px] font-medium text-text-primary tracking-tight">Font Size</div>
                        <div className="flex items-center w-64 pt-4">
                            <TaperedVolumeSlider
                                value={editorFontSize}
                                min={12}
                                max={22}
                                step={1}
                                showTicks={false}
                                onChange={(n) => {
                                    setEditorFontSize(n);
                                    persistEditorSetting('arc-editor-font-size', String(n));
                                    localStorage.setItem('arc-editor-font-size', String(n));
                                    window.dispatchEvent(new CustomEvent('arc-editor-font-size-changed', { detail: n }));
                                }}
                                formatValue={(v) => `${v}px`}
                                ariaLabel="Editor Font Size"
                                className="flex-1"
                            />
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
});
