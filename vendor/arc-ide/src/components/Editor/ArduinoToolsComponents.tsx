import React, { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { localADK } from '../../services/local_adk';
import type { ConnectedBoardInfo } from '../../services/adk_modules/adkPackages';

export interface CategoryDefinition {
    id: string;
    title: string;
    icon: string;
}

export const CATEGORY_DEFINITIONS: CategoryDefinition[] = [
    { id: 'cpu', title: 'MCU & Core Architecture', icon: 'memory' },
    { id: 'memory', title: 'Memory & Partitions', icon: 'storage' },
    { id: 'flash_upload', title: 'Upload, Flash & Bootloader', icon: 'bolt' },
    { id: 'usb_connectivity', title: 'USB, Serial & Connectivity', icon: 'usb' },
    { id: 'debug', title: 'Debugging & Diagnostics', icon: 'bug_report' },
    { id: 'general', title: 'Board-Specific Options', icon: 'tune' },
];

export function classifyOptionCategory(optionKey: string): string {
    const key = optionKey.toLowerCase();

    if (
        key === 'pnum' ||
        key === 'chip' ||
        key === 'opt' ||
        key === 'rtlib' ||
        key === 'lto' ||
        key === 'bod' ||
        key === 'freq' ||
        key === 'frequency' ||
        key === 'millis' ||
        key === 'pinmapping' ||
        key === 'exceptions' ||
        key === 'rtti' ||
        key === 'stackprotect' ||
        key.includes('cpu') ||
        key.includes('clock') ||
        key.includes('variant') ||
        (key.includes('speed') && !key.includes('upload') && !key.includes('flash'))
    ) {
        return 'cpu';
    }

    if (
        key === 'flash' ||
        key === 'fs' ||
        key.includes('psram') ||
        key.includes('partition') ||
        key.includes('flashsize') ||
        key.includes('eeprom') ||
        key.includes('spiffs') ||
        key.includes('fatfs') ||
        key.includes('littlefs') ||
        key.includes('memory')
    ) {
        return 'memory';
    }

    if (
        key.includes('upload') ||
        key.includes('flash') ||
        key.includes('erase') ||
        key.includes('baud') ||
        key.includes('programmer') ||
        key.includes('bootloader') ||
        key.includes('reset')
    ) {
        return 'flash_upload';
    }

    if (
        key === 'keys' ||
        key === 'xusb' ||
        key === 'xserial' ||
        key === 'wificc' ||
        key === 'ipbtstack' ||
        key === 'softdevice' ||
        key.includes('usb') ||
        key.includes('cdc') ||
        key.includes('msc') ||
        key.includes('dfu') ||
        key.includes('serial') ||
        key.includes('zigbee') ||
        key.includes('wifi') ||
        key.includes('bluetooth') ||
        key.includes('ble')
    ) {
        return 'usb_connectivity';
    }

    if (
        key.includes('debug') ||
        key.includes('jtag') ||
        key.includes('dbg') ||
        key.includes('log') ||
        key.includes('trace') ||
        key.includes('eventscore') ||
        key.includes('loopcore') ||
        key.includes('gdb')
    ) {
        return 'debug';
    }

    return 'general';
}

export function formatBytes(raw?: string): string | null {
    if (!raw) return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    if (n >= 1024) return `${Math.round(n / 1024)} KB`;
    return `${n} B`;
}

export function formatCpuFreq(raw?: string): string | null {
    if (!raw) return null;
    const cleaned = raw.replace(/[^0-9]/g, '');
    const hz = Number(cleaned);
    if (!Number.isFinite(hz) || hz <= 0) return null;
    if (hz >= 1_000_000) return `${Math.round(hz / 1_000_000)} MHz`;
    if (hz >= 1_000) return `${Math.round(hz / 1_000)} kHz`;
    return `${hz} Hz`;
}

export interface CleanOptionDropdownProps {
    id: string;
    value: string;
    options: Array<{ value: string; value_label: string }>;
    isOpen: boolean;
    onToggle: () => void;
    onSelect: (val: string) => void;
    placeholder?: string;
}

export const CleanOptionDropdown: React.FC<CleanOptionDropdownProps> = ({
    value,
    options,
    isOpen,
    onToggle,
    onSelect,
    placeholder = 'Select...',
}) => {
    const selectedOption = options.find((o) => o.value === value) || options[0];
    const displayLabel = selectedOption?.value_label || value || placeholder;

    return (
        <div className="relative w-full">
            <button
                type="button"
                onClick={(e) => {
                    e.stopPropagation();
                    onToggle();
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg bg-card-hover hover:bg-elevated-hover border-0 transition-colors text-xs text-left cursor-pointer ${
                    isOpen ? 'bg-elevated-hover' : ''
                }`}
            >
                <span className="truncate text-[#F1F5F9] font-medium mr-2">{displayLabel}</span>
                <span
                    className={`material-symbols-outlined text-[15px] text-text-secondary shrink-0 transition-transform duration-150 ${
                        isOpen ? 'rotate-180 text-text-primary' : ''
                    }`}
                >
                    expand_more
                </span>
            </button>

            {isOpen && (
                <div
                    className="absolute top-full left-0 right-0 mt-1.5 z-50 bg-panel border-0 rounded-xl shadow-[0_12px_32px_rgba(0,0,0,0.65)] max-h-60 overflow-y-auto custom-scrollbar p-1"
                    onClick={(e) => e.stopPropagation()}
                >
                    {options.map((opt) => {
                        const isSelected = opt.value === value;
                        return (
                            <button
                                key={opt.value}
                                type="button"
                                onClick={() => onSelect(opt.value)}
                                className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs transition-colors flex items-center justify-between cursor-pointer border-0 ${
                                    isSelected
                                        ? 'bg-elevated-hover text-text-primary font-medium'
                                        : 'text-text-primary hover:bg-card-hover hover:text-text-primary'
                                }`}
                            >
                                <span className="truncate mr-2">{opt.value_label}</span>
                                {isSelected && (
                                    <span className="material-symbols-outlined text-[14px] text-[#3B82F6] shrink-0">
                                        check
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

interface BoardInfoCardProps {
    connectedPort?: string | null;
    onClose: () => void;
}

export const BoardInfoCard: React.FC<BoardInfoCardProps> = ({ connectedPort, onClose }) => {
    const [loading, setLoading] = useState(false);
    const [items, setItems] = useState<ConnectedBoardInfo[] | null>(null);

    const fetchInfo = async () => {
        setLoading(true);
        try {
            const list = await localADK.getConnectedBoardInfo(connectedPort || undefined);
            setItems(list);
        } catch {
            setItems([]);
        } finally {
            setLoading(false);
        }
    };

    React.useEffect(() => {
        void fetchInfo();
    }, [connectedPort]);

    return (
        <div className="p-3.5 rounded-xl bg-card shadow-[0_8px_24px_rgba(0,0,0,0.35)] border-0 space-y-2.5">
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-[15px] text-text-secondary">info</span>
                    <span className="text-xs font-semibold text-text-primary">Board Info</span>
                </div>
                <div className="flex items-center gap-1.5">
                    <button
                        type="button"
                        onClick={fetchInfo}
                        disabled={loading}
                        className="px-2 py-1 rounded-lg bg-elevated hover:bg-[#2A3242] text-[11px] text-text-primary border-0 cursor-pointer"
                    >
                        {loading ? 'Scanning...' : 'Refresh'}
                    </button>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-1 rounded-lg bg-transparent hover:bg-elevated text-text-secondary hover:text-text-primary border-0 cursor-pointer"
                    >
                        <span className="material-symbols-outlined text-[14px]">close</span>
                    </button>
                </div>
            </div>

            {loading && !items ? (
                <div className="text-xs text-text-secondary py-2">Querying USB hardware descriptors...</div>
            ) : !items || items.length === 0 ? (
                <div className="text-xs text-text-secondary py-1">
                    {connectedPort ? `No USB descriptors reported on ${connectedPort}.` : 'No connected boards detected.'}
                </div>
            ) : (
                <div className="space-y-2">
                    {items.map((item) => (
                        <div key={item.port} className="p-2.5 rounded-lg bg-panel grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px]">
                            <div>
                                <span className="text-text-tertiary">BN: </span>
                                <span className="text-text-primary font-medium">{item.boardName || 'Unknown Board'}</span>
                            </div>
                            <div>
                                <span className="text-text-tertiary">Port: </span>
                                <span className="text-text-primary font-mono">{item.port}</span>
                            </div>
                            <div>
                                <span className="text-text-tertiary">VID / PID: </span>
                                <span className="text-text-primary font-mono">
                                    {item.vid || '—'} / {item.pid || '—'}
                                </span>
                            </div>
                            <div>
                                <span className="text-text-tertiary">SN: </span>
                                <span className="text-text-primary font-mono">{item.serialNumber || '—'}</span>
                            </div>
                            {item.fqbn && (
                                <div className="col-span-2">
                                    <span className="text-text-tertiary">FQBN: </span>
                                    <span className="text-text-secondary font-mono">{item.fqbn}</span>
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

interface EspHardwareToolsCardProps {
    connectedPort?: string | null;
}

export const EspHardwareToolsCard: React.FC<EspHardwareToolsCardProps> = ({ connectedPort }) => {
    const [busyAction, setBusyAction] = useState<string | null>(null);
    const [confirmErase, setConfirmErase] = useState(false);
    const [output, setOutput] = useState<string | null>(null);

    const runEspTool = async (cmd: string, label: string) => {
        if (!connectedPort) {
            toast.error('Select a serial port first');
            return;
        }
        setBusyAction(cmd);
        setConfirmErase(false);
        try {
            const res = await invoke<string>(cmd, { port: connectedPort });
            setOutput(typeof res === 'string' ? res.trim() : JSON.stringify(res));
            toast.success(`${label} completed`);
        } catch (err: any) {
            const msg = String(err?.message || err);
            setOutput(msg);
            toast.error(`${label} failed`);
        } finally {
            setBusyAction(null);
        }
    };

    return (
        <div className="space-y-2.5 max-w-4xl pt-1">
            <div className="flex items-center gap-2 px-0.5">
                <span className="material-symbols-outlined text-[14px] text-text-secondary">developer_chip</span>
                <h3 className="text-[11px] font-semibold text-text-secondary uppercase tracking-wider">
                    ESP Hardware Tools
                </h3>
                <div className="h-[1px] flex-1 bg-white/[0.08] ml-1" />
            </div>

            <div className="p-3.5 rounded-xl bg-card shadow-[0_8px_24px_rgba(0,0,0,0.35)] border-0 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        disabled={!!busyAction}
                        onClick={() => runEspTool('esptool_chip_info', 'Chip Info')}
                        className="px-3 py-1.5 rounded-lg bg-elevated hover:bg-[#2A3242] text-xs font-medium text-text-primary border-0 cursor-pointer disabled:opacity-50"
                    >
                        {busyAction === 'esptool_chip_info' ? 'Reading...' : 'Chip Info'}
                    </button>
                    <button
                        type="button"
                        disabled={!!busyAction}
                        onClick={() => runEspTool('esptool_read_mac', 'Read MAC')}
                        className="px-3 py-1.5 rounded-lg bg-elevated hover:bg-[#2A3242] text-xs font-medium text-text-primary border-0 cursor-pointer disabled:opacity-50"
                    >
                        {busyAction === 'esptool_read_mac' ? 'Reading...' : 'Read MAC'}
                    </button>
                    {!confirmErase ? (
                        <button
                            type="button"
                            disabled={!!busyAction}
                            onClick={() => setConfirmErase(true)}
                            className="px-3 py-1.5 rounded-lg bg-elevated hover:bg-[#3A2026] text-xs font-medium text-[#F87171] border-0 cursor-pointer disabled:opacity-50"
                        >
                            Erase Flash
                        </button>
                    ) : (
                        <div className="flex items-center gap-1.5">
                            <button
                                type="button"
                                disabled={!!busyAction}
                                onClick={() => runEspTool('esptool_erase_flash', 'Erase Flash')}
                                className="px-3 py-1.5 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] text-xs font-medium text-text-primary border-0 cursor-pointer"
                            >
                                {busyAction === 'esptool_erase_flash' ? 'Erasing...' : 'Confirm Erase'}
                            </button>
                            <button
                                type="button"
                                onClick={() => setConfirmErase(false)}
                                className="px-2.5 py-1.5 rounded-lg bg-elevated hover:bg-[#2A3242] text-xs text-text-primary border-0 cursor-pointer"
                            >
                                Cancel
                            </button>
                        </div>
                    )}
                </div>

                {output && (
                    <pre className="p-2.5 rounded-lg bg-panel text-[11px] font-mono text-text-primary whitespace-pre-wrap max-h-36 overflow-y-auto custom-scrollbar m-0">
                        {output}
                    </pre>
                )}
            </div>
        </div>
    );
};
