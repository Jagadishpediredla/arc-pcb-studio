// Build Settings UI Component
// Add to Settings Area or as new toolbar section

import React, { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { TaperedVolumeSlider } from '../ui/TaperedVolumeSlider';
import { ArcSelectDropdown } from '../Common/ArcSelectDropdown';

interface CLICapabilities {
    cli_version: string;
    enhanced_version: string;
    features: {
        parallel_compilation: boolean;
        content_caching: boolean;
        optimize_for_debug: boolean;
        warning_levels: string[];
        mcp_server: boolean;
        ai_caching: boolean;
    };
}

interface CompileOptions {
    optimizeForDebug: boolean;
    warnings: 'none' | 'default' | 'more' | 'all';
    verbose: boolean;
    useCache: boolean;
    workers: number;
    useLto: boolean;           // Link Time Optimization
    parallelEnabled: boolean;  // Parallel compilation
}

export const BuildSettings: React.FC = () => {
    const [capabilities, setCapabilities] = useState<CLICapabilities | null>(null);
    const [options, setOptions] = useState<CompileOptions>({
        optimizeForDebug: false,
        warnings: 'default',
        verbose: false,
        useCache: true,
        workers: 10,
        useLto: false,
        parallelEnabled: true
    });

    useEffect(() => {
        loadCapabilities();
    }, []);

    const loadCapabilities = async () => {
        try {
            const caps = await invoke<string>('get_cli_capabilities');
            setCapabilities(JSON.parse(caps));
        } catch (e) {
            console.error('Failed to load CLI capabilities:', e);
        }
    };

    const saveOptions = async () => {
        // Save to settings
        try {
            await invoke('save_settings', {
                settings: { buildOptions: options }
            });
        } catch (e) {
            console.error('Failed to save settings:', e);
        }
    };

    return (
        <div className="build-settings p-4 space-y-4">
            <h2 className="text-lg font-semibold text-text-primary">Build Settings</h2>

            {/* Optimization Mode */}
            <div className="space-y-2">
                <label className="flex items-center gap-2 cursor-pointer">
                    <input
                        type="checkbox"
                        checked={options.optimizeForDebug}
                        onChange={(e) => setOptions({ ...options, optimizeForDebug: e.target.checked })}
                        className="w-4 h-4"
                    />
                    <span className="text-text-secondary">
                        Optimize for Debug (includes debug symbols)
                    </span>
                </label>
            </div>

            {/* Warning Level */}
            <div className="space-y-2">
                <label className="block text-text-secondary text-sm">Warning Level</label>
                <ArcSelectDropdown
                    value={options.warnings}
                    onChange={(val) => setOptions({ ...options, warnings: val as any })}
                    options={[
                        { value: 'none', label: 'None' },
                        { value: 'default', label: 'Default' },
                        { value: 'more', label: 'More' },
                        { value: 'all', label: 'All' },
                    ]}
                    className="w-full"
                />
            </div>

            {/* Verbose Output */}
            <div className="space-y-2">
                <label className="flex items-center gap-2 cursor-pointer">
                    <input
                        type="checkbox"
                        checked={options.verbose}
                        onChange={(e) => setOptions({ ...options, verbose: e.target.checked })}
                        className="w-4 h-4"
                    />
                    <span className="text-text-secondary">
                        Verbose Output (detailed compiler messages)
                    </span>
                </label>
            </div>

            {/* Caching */}
            <div className="space-y-2">
                <label className="flex items-center gap-2 cursor-pointer">
                    <input
                        type="checkbox"
                        checked={options.useCache}
                        onChange={(e) => setOptions({ ...options, useCache: e.target.checked })}
                        className="w-4 h-4"
                    />
                    <span className="text-text-secondary">
                        Use Content Cache (faster incremental builds)
                    </span>
                </label>
            </div>

            {/* LTO - Link Time Optimization */}
            <div className="space-y-2">
                <label className="flex items-center gap-2 cursor-pointer">
                    <input
                        type="checkbox"
                        checked={options.useLto}
                        onChange={(e) => setOptions({ ...options, useLto: e.target.checked })}
                        className="w-4 h-4"
                    />
                    <span className="text-text-secondary">
                        Link Time Optimization (smaller binary, slower compile)
                    </span>
                </label>
            </div>

            {/* Parallel Compilation */}
            <div className="space-y-2">
                <label className="flex items-center gap-2 cursor-pointer">
                    <input
                        type="checkbox"
                        checked={options.parallelEnabled}
                        onChange={(e) => setOptions({ ...options, parallelEnabled: e.target.checked })}
                        className="w-4 h-4"
                    />
                    <span className="text-text-secondary">
                        ⚡ Parallel Compilation (2-4x faster builds)
                    </span>
                </label>
            </div>

            {/* Parallel Workers */}
            <div className="space-y-2">
                <div className="flex items-center justify-between text-text-secondary text-sm mb-6">
                    <span>Parallel Workers</span>
                </div>
                <TaperedVolumeSlider
                    value={options.workers}
                    min={1}
                    max={20}
                    step={1}
                    onChange={(workers) => setOptions({ ...options, workers })}
                    ariaLabel="Parallel Workers"
                />
                <div className="flex justify-between text-[10px] text-text-tertiary">
                    <span>1 (Slow)</span>
                    <span>10 (Default)</span>
                    <span>20 (Fast)</span>
                </div>
            </div>

            {/* CLI Info */}
            {capabilities && (
                <div className="mt-4 p-3 bg-activity rounded border border-border-dim">
                    <div className="text-xs text-text-tertiary space-y-1">
                        <div>Arduino CLI: v{capabilities.cli_version}</div>
                        <div className="flex gap-2 mt-2">
                            {capabilities.features.parallel_compilation && (
                                <span className="px-2 py-1 bg-green-500/20 text-green-400 rounded text-xs">
                                    ⚡ Parallel
                                </span>
                            )}
                            {capabilities.features.content_caching && (
                                <span className="px-2 py-1 bg-blue-500/20 text-blue-400 rounded text-xs">
                                    💾 Cache
                                </span>
                            )}
                            {capabilities.features.ai_caching && (
                                <span className="px-2 py-1 bg-purple-500/20 text-purple-400 rounded text-xs">
                                    🤖 AI
                                </span>
                            )}
                        </div>
                    </div>
                </div>
            )}

            <button
                onClick={saveOptions}
                className="w-full px-4 py-2 bg-primary hover:bg-primary-hover text-on-primary rounded"
            >
                Save Settings
            </button>
        </div>
    );
};

// Export options for use in compile command
export const getBuildOptions = async (): Promise<CompileOptions> => {
    try {
        const settings = await invoke<string>('load_settings');
        const parsed = JSON.parse(settings);
        return parsed.buildOptions || {
            optimizeForDebug: false,
            warnings: 'default',
            verbose: false,
            useCache: true,
            workers: 10
        };
    } catch (e) {
        return {
            optimizeForDebug: false,
            warnings: 'default',
            verbose: false,
            useCache: true,
            workers: 10,
            useLto: false,
            parallelEnabled: true
        };
    }
};

