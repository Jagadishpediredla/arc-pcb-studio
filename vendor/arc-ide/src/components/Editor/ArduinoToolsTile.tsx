import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
    BoardDetails,
    SelectedOptions,
    ConfigOption,
    useBoardConfig,
    buildFqbnString,
    getDefaultOptionsMap,
} from '../Tools/useBoardConfig';
import { resolveKnownFQBN } from '../../services/sketchService';
import { localADK } from '../../services/local_adk';
import { toast } from 'sonner';
import {
    CATEGORY_DEFINITIONS,
    classifyOptionCategory,
    CleanOptionDropdown,
    EspHardwareToolsCard,
} from './ArduinoToolsComponents';
import { ArduinoToolsSummaryCard } from './ArduinoToolsSummaryCard';

interface ArduinoToolsTileProps {
    selectedBoard?: string;
    selectedBoardFQBN?: string;
    boardDetails?: BoardDetails | null;
    selectedConfigOptions?: SelectedOptions;
    onSelectConfigOption?: (optionId: string, value: string) => void;
    selectedProgrammer?: string | null;
    onSelectProgrammer?: (programmerId: string) => void;
    connectedPort?: string | null;
    detectedPorts?: Array<{ path: string; manufacturer?: string }>;
    onSelectPort?: (port: string) => void;
    onOpenBoardSelector?: () => void;
    installedBoards?: Array<{ name: string; fqbn: string }>;
    isCompiling?: boolean;
    onVerify?: () => void;
    onUpload?: () => void;
    onCancelCompile?: () => void;
    compileStats?: any;
    projectPath?: string;
    onSaveFile?: (fileId?: string) => Promise<boolean>;
    onNewProject?: () => void;
}

export const ArduinoToolsTile: React.FC<ArduinoToolsTileProps> = ({
    selectedBoard = '',
    selectedBoardFQBN = '',
    boardDetails,
    selectedConfigOptions = {},
    onSelectConfigOption,
    selectedProgrammer,
    onSelectProgrammer,
    connectedPort,
    detectedPorts = [],
    onSelectPort,
    onOpenBoardSelector,
    isCompiling = false,
    onVerify,
    onUpload,
}) => {
    const [openDropdownId, setOpenDropdownId] = useState<string | null>(null);
    const [showBoardInfo, setShowBoardInfo] = useState(false);
    const [isReloading, setIsReloading] = useState(false);
    const [localPorts, setLocalPorts] = useState<Array<{ path: string; manufacturer?: string }>>(detectedPorts);
    const containerRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        setLocalPorts(detectedPorts);
    }, [detectedPorts]);

    const effectiveFQBN = (selectedBoardFQBN && selectedBoardFQBN.includes(':'))
        ? selectedBoardFQBN
        : (selectedBoard ? resolveKnownFQBN(selectedBoard) : '');

    const internalConfig = useBoardConfig(effectiveFQBN);

    const effectiveBoardDetails =
        boardDetails && boardDetails.config_options && boardDetails.config_options.length > 0
            ? { ...internalConfig.boardDetails, ...boardDetails }
            : internalConfig.boardDetails;

    const configOptions = effectiveBoardDetails?.config_options || [];
    const programmers = effectiveBoardDetails?.programmers || [];
    const currentProgrammerId =
        selectedProgrammer ||
        effectiveBoardDetails?.default_programmer_id ||
        (programmers[0]?.id ?? '');

    const effectiveSelectedOptions =
        selectedConfigOptions && Object.keys(selectedConfigOptions).length > 0
            ? selectedConfigOptions
            : internalConfig.selectedOptions;

    const defaultOptionsMap = useMemo(
        () => getDefaultOptionsMap(effectiveBoardDetails),
        [effectiveBoardDetails]
    );

    const modifiedCount = useMemo(() => {
        return configOptions.reduce((count, opt) => {
            const cur = effectiveSelectedOptions[opt.option];
            const def = defaultOptionsMap[opt.option];
            return cur && def && cur !== def ? count + 1 : count;
        }, 0);
    }, [configOptions, effectiveSelectedOptions, defaultOptionsMap]);

    const liveFullFqbn = useMemo(
        () => buildFqbnString(effectiveFQBN, effectiveSelectedOptions, effectiveBoardDetails),
        [effectiveFQBN, effectiveSelectedOptions, effectiveBoardDetails]
    );

    const isEspCore = useMemo(() => {
        const lower = effectiveFQBN.toLowerCase();
        return lower.startsWith('esp32:') || lower.startsWith('esp8266:') || lower.includes(':esp32:');
    }, [effectiveFQBN]);

    const handleSelectOption = (optionId: string, value: string) => {
        if (onSelectConfigOption) {
            onSelectConfigOption(optionId, value);
        }
        internalConfig.selectOption(optionId, value);
    };

    const handleSelectProgrammer = (programmerId: string) => {
        if (onSelectProgrammer) {
            onSelectProgrammer(programmerId);
        }
        internalConfig.selectProgrammerById(programmerId);
    };

    const handleResetDefaults = () => {
        if (!effectiveBoardDetails) return;
        const defaults = getDefaultOptionsMap(effectiveBoardDetails);
        if (onSelectConfigOption) {
            Object.entries(defaults).forEach(([k, v]) => onSelectConfigOption(k, v));
        }
        if (onSelectProgrammer && effectiveBoardDetails.default_programmer_id) {
            onSelectProgrammer(effectiveBoardDetails.default_programmer_id);
        }
        internalConfig.resetToDefaults();
        toast.success('Board options reset to core defaults');
    };

    const handleRefreshPorts = async () => {
        try {
            const ports = await localADK.listPorts();
            if (Array.isArray(ports)) {
                setLocalPorts(ports.map((p: any) => ({ path: p.path, manufacturer: p.manufacturer })));
                toast.success(`Found ${ports.length} port${ports.length === 1 ? '' : 's'}`);
            }
        } catch {
            toast.error('Failed to refresh ports');
        }
    };

    const handleReloadBoardData = async () => {
        setIsReloading(true);
        try {
            await localADK.updateBoardIndex();
            internalConfig.refreshBoardConfig();
            toast.success('Board data & indices refreshed');
        } catch (err: any) {
            toast.error(`Reload failed: ${err?.message || err}`);
        } finally {
            setIsReloading(false);
        }
    };

    const dispatchAction = (type: string) => {
        window.dispatchEvent(new CustomEvent('app-ui-action', { detail: { type } }));
    };

    useEffect(() => {
        if (!openDropdownId) return;
        const handleClickOutside = (e: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
                setOpenDropdownId(null);
            }
        };
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setOpenDropdownId(null);
        };
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [openDropdownId]);

    const categorizedGroups = useMemo(() => {
        const groups: Record<string, ConfigOption[]> = {};
        CATEGORY_DEFINITIONS.forEach((cat) => {
            groups[cat.id] = [];
        });
        configOptions.forEach((opt) => {
            const categoryId = classifyOptionCategory(opt.option);
            if (!groups[categoryId]) groups[categoryId] = [];
            groups[categoryId].push(opt);
        });
        return CATEGORY_DEFINITIONS.map((cat) => ({
            ...cat,
            options: groups[cat.id] || [],
        })).filter((group) => group.options.length > 0);
    }, [configOptions]);

    const portOptions = useMemo(() => {
        const base = localPorts.map((p) => ({
            value: p.path,
            value_label: p.manufacturer ? `${p.path} (${p.manufacturer})` : p.path,
        }));
        if (connectedPort && !base.some((o) => o.value === connectedPort)) {
            base.unshift({ value: connectedPort, value_label: connectedPort });
        }
        return base;
    }, [localPorts, connectedPort]);

    return (
        <div
            ref={containerRef}
            onClick={() => setOpenDropdownId(null)}
            className="flex-1 h-full flex flex-col bg-panel text-text-primary overflow-hidden font-sans select-none"
        >
            {/* Header Bar */}
            <div className="shrink-0 px-4 py-3 bg-card shadow-[0_4px_12px_rgba(0,0,0,0.3)] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    <span className="material-symbols-outlined text-[17px] text-text-primary">tune</span>
                    <h2 className="text-xs font-semibold text-text-primary tracking-wide shrink-0">Arduino Tools</h2>
                    <button
                        type="button"
                        onClick={onOpenBoardSelector}
                        className="text-[11px] text-text-secondary hover:text-text-primary transition-colors truncate ml-1 cursor-pointer border-0 bg-transparent"
                        title="Change Board"
                    >
                        • {selectedBoard || 'Select Board'}
                    </button>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                    {modifiedCount > 0 && (
                        <button
                            type="button"
                            onClick={handleResetDefaults}
                            className="px-2.5 py-1 rounded-lg bg-elevated hover:bg-[#2A3242] text-[11px] font-medium text-text-primary hover:text-text-primary border-0 cursor-pointer"
                            title="Reset all options to core defaults"
                        >
                            Reset ({modifiedCount})
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={handleReloadBoardData}
                        disabled={isReloading}
                        className="px-2.5 py-1 rounded-lg bg-elevated hover:bg-[#2A3242] text-[11px] font-medium text-text-primary hover:text-text-primary border-0 cursor-pointer disabled:opacity-50"
                        title="Reload Board Data & Sync Indices"
                    >
                        {isReloading ? 'Syncing...' : 'Reload'}
                    </button>
                    <button
                        type="button"
                        onClick={() => window.dispatchEvent(new CustomEvent('app-ui-navigate', { detail: 'hardware' }))}
                        className="px-2.5 py-1 rounded-lg bg-primary hover:bg-primary-hover text-[11px] font-medium text-on-primary border-0 cursor-pointer"
                    >
                        Boards Manager
                    </button>
                </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-4 custom-scrollbar space-y-5 pb-24">
                <ArduinoToolsSummaryCard
                    selectedBoard={selectedBoard}
                    effectiveFQBN={effectiveFQBN}
                    liveFullFqbn={liveFullFqbn}
                    boardDetails={effectiveBoardDetails}
                    connectedPort={connectedPort}
                    portOptions={portOptions}
                    isPortDropdownOpen={openDropdownId === 'port'}
                    showBoardInfo={showBoardInfo}
                    onOpenBoardSelector={onOpenBoardSelector}
                    onTogglePortDropdown={() => setOpenDropdownId(openDropdownId === 'port' ? null : 'port')}
                    onSelectPort={(val) => {
                        onSelectPort?.(val);
                        setOpenDropdownId(null);
                    }}
                    onRefreshPorts={handleRefreshPorts}
                    onToggleBoardInfo={() => setShowBoardInfo((v) => !v)}
                />

                {/* Deep Dynamic Board-Specific Configuration Options */}
                {configOptions.length === 0 ? (
                    <div className="max-w-4xl p-6 rounded-xl bg-card text-center text-text-secondary text-xs">
                        {internalConfig.isLoading ? (
                            <div className="flex flex-col items-center justify-center gap-2">
                                <span className="material-symbols-outlined text-lg animate-spin text-[#3B82F6]">progress_activity</span>
                                <span>Loading native board parameters for {selectedBoard || 'board'}...</span>
                            </div>
                        ) : selectedBoard ? (
                            'No extra board menu parameters defined by this core.'
                        ) : (
                            <div className="space-y-2.5">
                                <div>Select a board to inspect its core-specific options.</div>
                                <button
                                    type="button"
                                    onClick={onOpenBoardSelector}
                                    className="px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-medium border-0 cursor-pointer"
                                >
                                    Choose Board
                                </button>
                            </div>
                        )}
                    </div>
                ) : (
                    categorizedGroups.map((group) => (
                        <div key={group.id} className="space-y-2.5 max-w-4xl">
                            <div className="flex items-center gap-2 px-0.5">
                                <span className="material-symbols-outlined text-[14px] text-text-secondary">{group.icon}</span>
                                <h3 className="text-[11px] font-semibold text-text-secondary uppercase tracking-wider">
                                    {group.title}
                                </h3>
                                <div className="h-[1px] flex-1 bg-white/[0.08] ml-1" />
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                {group.options.map((opt) => {
                                    const currentValue =
                                        effectiveSelectedOptions[opt.option] ||
                                        opt.values.find((v) => v.selected)?.value ||
                                        opt.values[0]?.value ||
                                        '';
                                    const isModified =
                                        Boolean(defaultOptionsMap[opt.option]) &&
                                        currentValue !== defaultOptionsMap[opt.option];
                                    const isDropdownOpen = openDropdownId === opt.option;

                                    return (
                                        <div
                                            key={opt.option}
                                            className={`p-3 rounded-xl bg-card hover:bg-card-hover flex flex-col gap-1.5 transition-colors relative border-0 shadow-[0_6px_18px_rgba(0,0,0,0.3)] ${
                                                isDropdownOpen ? 'z-30' : 'z-10'
                                            }`}
                                        >
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="text-xs font-medium text-text-primary truncate flex items-center gap-1.5">
                                                    {opt.option_label}
                                                    {isModified && (
                                                        <span
                                                            className="w-1.5 h-1.5 rounded-full bg-[#3B82F6] shrink-0"
                                                            title="Modified from core default"
                                                        />
                                                    )}
                                                </span>
                                                <span className="text-[10px] font-mono text-text-tertiary shrink-0">
                                                    {opt.option}
                                                </span>
                                            </div>

                                            <CleanOptionDropdown
                                                id={opt.option}
                                                value={currentValue}
                                                options={opt.values}
                                                isOpen={isDropdownOpen}
                                                onToggle={() => setOpenDropdownId(isDropdownOpen ? null : opt.option)}
                                                onSelect={(val) => {
                                                    handleSelectOption(opt.option, val);
                                                    setOpenDropdownId(null);
                                                }}
                                            />
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    ))
                )}

                {/* Core-Specific Programmer & Bootloader Section */}
                {programmers.length > 0 && (
                    <div className="space-y-2.5 max-w-4xl pt-1">
                        <div className="flex items-center gap-2 px-0.5">
                            <span className="material-symbols-outlined text-[14px] text-text-secondary">flash_on</span>
                            <h3 className="text-[11px] font-semibold text-text-secondary uppercase tracking-wider">
                                Programmer & Bootloader
                            </h3>
                            <div className="h-[1px] flex-1 bg-white/[0.08] ml-1" />
                        </div>

                        <div
                            className={`p-3.5 rounded-xl bg-card shadow-[0_8px_24px_rgba(0,0,0,0.35)] border-0 space-y-3 relative ${
                                openDropdownId === 'programmer' ? 'z-30' : 'z-10'
                            }`}
                        >
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                                <span className="text-xs font-medium text-text-primary">Programmer</span>
                                <div className="sm:w-80">
                                    <CleanOptionDropdown
                                        id="programmer"
                                        value={currentProgrammerId}
                                        options={programmers.map((p) => ({
                                            value: p.id,
                                            value_label:
                                                p.id === effectiveBoardDetails?.default_programmer_id
                                                    ? `${p.name} (Default)`
                                                    : p.name,
                                        }))}
                                        isOpen={openDropdownId === 'programmer'}
                                        onToggle={() =>
                                            setOpenDropdownId(openDropdownId === 'programmer' ? null : 'programmer')
                                        }
                                        onSelect={(val) => {
                                            handleSelectProgrammer(val);
                                            setOpenDropdownId(null);
                                        }}
                                    />
                                </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 pt-1">
                                <button
                                    type="button"
                                    disabled={isCompiling}
                                    onClick={() => dispatchAction('upload_using_programmer')}
                                    className="px-3 py-1.5 rounded-lg bg-elevated hover:bg-[#2A3242] text-xs font-medium text-text-primary border-0 cursor-pointer disabled:opacity-50"
                                >
                                    Upload Using Programmer
                                </button>
                                <button
                                    type="button"
                                    disabled={isCompiling}
                                    onClick={() => dispatchAction('burn_bootloader')}
                                    className="px-3 py-1.5 rounded-lg bg-elevated hover:bg-[#2A3242] text-xs font-medium text-text-primary border-0 cursor-pointer disabled:opacity-50"
                                >
                                    Burn Bootloader
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {/* ESP32 / ESP8266 Core-Specific Hardware Tools */}
                {isEspCore && <EspHardwareToolsCard connectedPort={connectedPort} />}

                {/* Native Sketch & Toolchain Actions */}
                <div className="space-y-2.5 max-w-4xl pt-1">
                    <div className="flex items-center gap-2 px-0.5">
                        <span className="material-symbols-outlined text-[14px] text-text-secondary">build</span>
                        <h3 className="text-[11px] font-semibold text-text-secondary uppercase tracking-wider">Toolchain Actions</h3>
                        <div className="h-[1px] flex-1 bg-white/[0.08] ml-1" />
                    </div>

                    <div className="p-3.5 rounded-xl bg-card shadow-[0_8px_24px_rgba(0,0,0,0.35)] border-0 flex flex-wrap items-center gap-2">
                        {onVerify && (
                            <button type="button" disabled={isCompiling} onClick={onVerify} className="px-3 py-1.5 rounded-lg bg-elevated hover:bg-[#2A3242] text-xs font-medium text-text-primary border-0 cursor-pointer disabled:opacity-50">
                                Verify / Compile
                            </button>
                        )}
                        {onUpload && (
                            <button type="button" disabled={isCompiling} onClick={onUpload} className="px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-xs font-medium text-on-primary border-0 cursor-pointer disabled:opacity-50">
                                Upload
                            </button>
                        )}
                        <button type="button" disabled={isCompiling} onClick={() => dispatchAction('export_binary')} className="px-3 py-1.5 rounded-lg bg-elevated hover:bg-[#2A3242] text-xs font-medium text-text-primary border-0 cursor-pointer disabled:opacity-50">
                            Export Binary
                        </button>
                        <button type="button" onClick={() => dispatchAction('clean_build_cache')} className="px-3 py-1.5 rounded-lg bg-elevated hover:bg-[#2A3242] text-xs font-medium text-text-primary border-0 cursor-pointer">
                            Clean Cache
                        </button>
                        <button type="button" onClick={() => dispatchAction('open_serial_monitor')} className="px-3 py-1.5 rounded-lg bg-elevated hover:bg-[#2A3242] text-xs font-medium text-text-primary border-0 cursor-pointer">
                            Serial Monitor
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};
