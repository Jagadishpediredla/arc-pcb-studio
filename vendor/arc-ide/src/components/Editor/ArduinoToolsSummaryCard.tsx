import React from 'react';
import { toast } from 'sonner';
import type { BoardDetails } from '../Tools/useBoardConfig';
import { CleanOptionDropdown, BoardInfoCard, formatBytes, formatCpuFreq } from './ArduinoToolsComponents';

interface ArduinoToolsSummaryCardProps {
    selectedBoard: string;
    effectiveFQBN: string;
    liveFullFqbn: string;
    boardDetails?: BoardDetails | null;
    connectedPort?: string | null;
    portOptions: Array<{ value: string; value_label: string }>;
    isPortDropdownOpen: boolean;
    showBoardInfo: boolean;
    onOpenBoardSelector?: () => void;
    onTogglePortDropdown: () => void;
    onSelectPort?: (port: string) => void;
    onRefreshPorts: () => void;
    onToggleBoardInfo: () => void;
}

export const ArduinoToolsSummaryCard: React.FC<ArduinoToolsSummaryCardProps> = ({
    selectedBoard,
    effectiveFQBN,
    liveFullFqbn,
    boardDetails,
    connectedPort,
    portOptions,
    isPortDropdownOpen,
    showBoardInfo,
    onOpenBoardSelector,
    onTogglePortDropdown,
    onSelectPort,
    onRefreshPorts,
    onToggleBoardInfo,
}) => {
    const buildProps = boardDetails?.build_properties || {};
    const mcuLabel = buildProps['build.mcu']?.toUpperCase() || null;
    const freqLabel = formatCpuFreq(buildProps['build.f_cpu']);
    const flashLabel = formatBytes(buildProps['upload.maximum_size']);
    const ramLabel = formatBytes(buildProps['upload.maximum_data_size']);

    return (
        <div className="max-w-4xl space-y-3">
            <div className="p-3.5 rounded-xl bg-card shadow-[0_8px_24px_rgba(0,0,0,0.35)] border-0 space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                        <span className="text-[11px] font-medium text-text-secondary">Target Board</span>
                        <button
                            type="button"
                            onClick={onOpenBoardSelector}
                            className="w-full flex items-center justify-between px-3 py-2 rounded-lg bg-card-hover hover:bg-elevated-hover text-xs text-text-primary font-medium border-0 cursor-pointer"
                        >
                            <span className="truncate">{selectedBoard || 'Choose Board...'}</span>
                            <span className="material-symbols-outlined text-[15px] text-text-secondary shrink-0">swap_horiz</span>
                        </button>
                    </div>

                    <div className={`space-y-1.5 relative ${isPortDropdownOpen ? 'z-30' : 'z-10'}`}>
                        <div className="flex items-center justify-between">
                            <span className="text-[11px] font-medium text-text-secondary">Port</span>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={onRefreshPorts}
                                    className="text-[11px] text-text-secondary hover:text-text-primary bg-transparent border-0 cursor-pointer p-0"
                                >
                                    Scan
                                </button>
                                <button
                                    type="button"
                                    onClick={onToggleBoardInfo}
                                    className="text-[11px] text-[#60A5FA] hover:text-[#93C5FD] bg-transparent border-0 cursor-pointer p-0"
                                >
                                    {showBoardInfo ? 'Hide Info' : 'Board Info'}
                                </button>
                            </div>
                        </div>
                        {portOptions.length > 0 ? (
                            <CleanOptionDropdown
                                id="port"
                                value={connectedPort || ''}
                                options={portOptions}
                                placeholder="Select Port..."
                                isOpen={isPortDropdownOpen}
                                onToggle={onTogglePortDropdown}
                                onSelect={(val) => onSelectPort?.(val)}
                            />
                        ) : (
                            <div className="px-3 py-2 rounded-lg bg-card-hover text-xs text-text-tertiary">
                                No serial ports detected
                            </div>
                        )}
                    </div>
                </div>

                {effectiveFQBN && (
                    <div className="pt-2 border-t border-border-dim space-y-2">
                        <div className="flex items-center justify-between gap-2">
                            <code className="text-[11px] font-mono text-text-primary truncate" title={liveFullFqbn}>
                                {liveFullFqbn}
                            </code>
                            <button
                                type="button"
                                onClick={() => {
                                    void navigator.clipboard?.writeText(liveFullFqbn);
                                    toast.success('FQBN copied');
                                }}
                                className="px-2 py-0.5 rounded-md bg-elevated hover:bg-[#2A3242] text-[10px] text-text-primary border-0 cursor-pointer shrink-0"
                            >
                                Copy FQBN
                            </button>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-text-secondary">
                            {boardDetails?.platform?.id && (
                                <span className="px-2 py-0.5 rounded-md bg-panel text-text-primary">
                                    Core: {boardDetails.platform.id}
                                    {boardDetails.platform.installed ? ` v${boardDetails.platform.installed}` : ''}
                                </span>
                            )}
                            {mcuLabel && <span className="px-2 py-0.5 rounded-md bg-panel">MCU: {mcuLabel}</span>}
                            {freqLabel && <span className="px-2 py-0.5 rounded-md bg-panel">Clock: {freqLabel}</span>}
                            {flashLabel && <span className="px-2 py-0.5 rounded-md bg-panel">Flash: {flashLabel}</span>}
                            {ramLabel && <span className="px-2 py-0.5 rounded-md bg-panel">RAM: {ramLabel}</span>}
                            {boardDetails?.debugging_supported && (
                                <span className="px-2 py-0.5 rounded-md bg-panel text-[#10B981]">HW Debug</span>
                            )}
                        </div>
                    </div>
                )}
            </div>

            {showBoardInfo && (
                <BoardInfoCard connectedPort={connectedPort} onClose={onToggleBoardInfo} />
            )}
        </div>
    );
};
