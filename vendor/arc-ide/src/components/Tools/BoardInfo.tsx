import React, { useEffect, useState, useMemo } from 'react';
import { toast } from 'sonner';
import { localADK, type StructuredBoardDetails } from '../../services/local_adk';

interface BoardInfoProps {
    boardName: string;
    boardFQBN?: string;
    onOpenPinMap?: () => void;
    onSelectBoardsTab?: () => void;
}

interface BoardFamilyConfig {
    family: string;
    chipName: string;
    icon: string;
    badgeBg: string;
    badgeText: string;
    architectureType: string;
    defaultFeatures: string[];
}

function detectBoardFamily(fqbn?: string, name?: string, arch?: string): BoardFamilyConfig {
    const raw = `${fqbn || ''} ${name || ''} ${arch || ''}`.toLowerCase();

    // ESP32 Family
    if (raw.includes('esp32') || raw.includes('espressif')) {
        let chip = 'ESP32';
        if (raw.includes('s3')) chip = 'ESP32-S3';
        else if (raw.includes('c3')) chip = 'ESP32-C3';
        else if (raw.includes('c6')) chip = 'ESP32-C6';
        else if (raw.includes('h2')) chip = 'ESP32-H2';
        else if (raw.includes('s2')) chip = 'ESP32-S2';
        const isRiscV = raw.includes('c3') || raw.includes('c6') || raw.includes('h2');
        return {
            family: 'Espressif Systems',
            chipName: chip,
            icon: 'wifi',
            badgeBg: 'bg-red-500/15',
            badgeText: 'text-red-400',
            architectureType: isRiscV ? '32-bit RISC-V Core' : 'Xtensa 32-bit LX7 Dual-Core',
            defaultFeatures: ['Wi-Fi 802.11 b/g/n', 'Bluetooth 5.0 / BLE', 'Hardware Crypto', 'Deep Sleep / RTC'],
        };
    }

    // STM32 Family
    if (raw.includes('stm32') || raw.includes('stmicroelectronics')) {
        let chip = 'STM32';
        if (raw.includes('f4')) chip = 'STM32F4';
        else if (raw.includes('f1')) chip = 'STM32F1';
        else if (raw.includes('f7')) chip = 'STM32F7';
        else if (raw.includes('h7')) chip = 'STM32H7';
        else if (raw.includes('g4')) chip = 'STM32G4';
        else if (raw.includes('l4')) chip = 'STM32L4';
        return {
            family: 'STMicroelectronics',
            chipName: chip,
            icon: 'precision_manufacturing',
            badgeBg: 'bg-sky-500/15',
            badgeText: 'text-sky-400',
            architectureType: 'ARM Cortex-M 32-bit MCU',
            defaultFeatures: ['ST-Link SWD Debug', 'Hardware Timers', 'USB OTG / FS', 'DMA Channels'],
        };
    }

    // Raspberry Pi RP2040 / RP2350
    if (raw.includes('rp2040') || raw.includes('rp2350') || raw.includes('pico') || raw.includes('raspberrypi')) {
        const is2350 = raw.includes('2350') || raw.includes('pico 2');
        return {
            family: 'Raspberry Pi Silicon',
            chipName: is2350 ? 'RP2350' : 'RP2040',
            icon: 'memory',
            badgeBg: 'bg-pink-500/15',
            badgeText: 'text-pink-400',
            architectureType: is2350 ? 'Dual Cortex-M33 / Hazard3 RISC-V' : 'Dual ARM Cortex-M0+ @ 133MHz',
            defaultFeatures: ['Programmable I/O (PIO)', 'Dual-Core Execution', '12-bit ADC', 'USB 1.1 Host/Device'],
        };
    }

    // Classic Arduino AVR
    if (raw.includes('avr') || raw.includes('uno') || raw.includes('nano') || raw.includes('mega') || raw.includes('atmega')) {
        return {
            family: 'Arduino AVR',
            chipName: raw.includes('2560') || raw.includes('mega') ? 'ATmega2560' : 'ATmega328P',
            icon: 'developer_board',
            badgeBg: 'bg-emerald-500/15',
            badgeText: 'text-emerald-400',
            architectureType: '8-bit AVR RISC @ 16MHz',
            defaultFeatures: ['Digital GPIO Pins', 'Analog ADC Inputs', 'Hardware PWM Timers', 'UART Serial Bootloader'],
        };
    }

    // ARM Embedded (SAMD / Nordic nRF52 / Renesas)
    if (raw.includes('samd') || raw.includes('nrf') || raw.includes('renesas') || raw.includes('arm')) {
        return {
            family: 'ARM Embedded',
            chipName: raw.includes('nrf52') ? 'nRF52840' : (raw.includes('samd21') ? 'SAMD21' : 'ARM Cortex-M'),
            icon: 'memory',
            badgeBg: 'bg-purple-500/15',
            badgeText: 'text-purple-400',
            architectureType: 'ARM 32-bit Cortex-M Series',
            defaultFeatures: ['CMSIS Architecture', 'Native USB Support', 'Low Power Sleep', 'Direct Register Access'],
        };
    }

    // Generic Fallback
    return {
        family: 'Embedded Hardware',
        chipName: 'Microcontroller',
        icon: 'developer_board',
        badgeBg: 'bg-blue-500/15',
        badgeText: 'text-blue-400',
        architectureType: arch ? `${arch.toUpperCase()} Architecture` : 'Embedded Processor',
        defaultFeatures: ['Digital GPIO', 'Hardware Interfaces', 'Serial Communication'],
    };
}

function formatOptionValue(optionKey: string, optionLabel: string, rawValue: string): string {
    if (!rawValue || rawValue === 'Default' || rawValue === 'Not Set') return rawValue;
    const key = (optionKey || '').toLowerCase();
    const label = (optionLabel || '').toLowerCase();
    const str = String(rawValue).trim();

    // 1. Upload Speed / Baud Rate (bps -> Mbps / kbps with baud)
    if (key.includes('speed') || key.includes('baud') || label.includes('speed') || label.includes('baud')) {
        const num = parseInt(str.replace(/[^\d]/g, ''), 10);
        if (!isNaN(num) && num > 0) {
            if (num >= 1000000) {
                const mbps = (num / 1000000).toFixed(num % 1000000 === 0 ? 0 : 2);
                return `${mbps} Mbps (${num.toLocaleString()} baud)`;
            }
            if (num >= 1000) {
                const kbps = (num / 1000).toFixed(num % 1000 === 0 ? 0 : 1);
                return `${kbps} kbps (${num.toLocaleString()} baud)`;
            }
            return `${num} baud`;
        }
    }

    // 2. CPU / Flash / Clock Frequency (MHz, GHz, kHz)
    if (
        key.includes('freq') ||
        key.includes('clock') ||
        label.includes('frequency') ||
        label.includes('freq') ||
        label.includes('clock')
    ) {
        if (/\b(mhz|ghz|khz)\b/i.test(str)) {
            return str.replace(/(\d+)\s*(mhz|ghz|khz)/i, '$1 $2');
        }
        const num = parseInt(str.replace(/[^\d]/g, ''), 10);
        if (!isNaN(num) && num > 0) {
            if (num >= 1000000) {
                return `${Math.round(num / 1000000)} MHz`;
            }
            if (num >= 1000) {
                return `${Math.round(num / 1000)} kHz`;
            }
            return `${num} MHz`;
        }
    }

    // 3. Flash Size / Memory / RAM (MB, KB)
    if (
        key.includes('size') ||
        key.includes('flash') ||
        key.includes('ram') ||
        key.includes('memory') ||
        label.includes('size') ||
        label.includes('memory')
    ) {
        if (/\b(mb|kb|gb)\b/i.test(str)) {
            return str.replace(/(\d+)\s*(mb|kb|gb)/i, '$1 $2');
        }
        const num = parseInt(str.replace(/[^\d]/g, ''), 10);
        if (!isNaN(num) && num > 0) {
            if (num >= 1048576) {
                return `${Math.round(num / 1048576)} MB`;
            }
            if (num >= 1024) {
                return `${Math.round(num / 1024)} KB`;
            }
            if (num <= 128) {
                return `${num} MB`;
            }
        }
    }

    // 4. Voltage
    if (key.includes('volt') || label.includes('voltage')) {
        if (!str.toLowerCase().endsWith('v')) {
            const num = parseFloat(str);
            if (!isNaN(num)) return `${num}V`;
        }
    }

    // Format clean spacing for any embedded unit strings
    return str.replace(/(\d+)(MHz|GHz|kHz|MB|KB|GB|kbps|Mbps)/g, '$1 $2');
}

export const BoardInfo: React.FC<BoardInfoProps> = ({
    boardName,
    boardFQBN,
    onOpenPinMap,
    onSelectBoardsTab,
}) => {
    const [details, setDetails] = useState<StructuredBoardDetails | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [copiedFqbn, setCopiedFqbn] = useState(false);

    useEffect(() => {
        let cancelled = false;

        const load = async () => {
            if (!boardFQBN) {
                setDetails(null);
                setError(null);
                return;
            }
            setIsLoading(true);
            setError(null);
            try {
                const data = await localADK.getBoardDetailsStructured(boardFQBN);
                if (cancelled) return;
                setDetails(data);
            } catch (e: any) {
                if (cancelled) return;
                setDetails(null);
                setError(e?.message || String(e));
            } finally {
                if (!cancelled) setIsLoading(false);
            }
        };

        void load();
        return () => {
            cancelled = true;
        };
    }, [boardFQBN]);

    const activeFQBN = details?.fqbn || boardFQBN || '';
    const activeName = details?.name || boardName || 'No Board Selected';
    const cpuName = details?.cpu?.name || '';
    const platformName = details?.platform?.name || '';
    const platformArch = details?.platform?.architecture || details?.cpu?.architecture || '';

    const family = useMemo(
        () => detectBoardFamily(activeFQBN, activeName, platformArch),
        [activeFQBN, activeName, platformArch]
    );

    const handleCopyFqbn = () => {
        if (!activeFQBN) return;
        void navigator.clipboard.writeText(activeFQBN);
        setCopiedFqbn(true);
        toast.success(`Copied FQBN: ${activeFQBN}`);
        setTimeout(() => setCopiedFqbn(false), 2000);
    };

    const handleTagToAi = () => {
        if (!activeFQBN) return;
        window.dispatchEvent(new CustomEvent('arc-open-chat'));
        requestAnimationFrame(() => {
            window.dispatchEvent(
                new CustomEvent('mention-to-ai', {
                    detail: {
                        type: 'circuit-component',
                        label: `@${activeName}`,
                        content: `Target Board: ${activeName} (${activeFQBN})\nArchitecture: ${family.architectureType}\nMCU: ${cpuName || family.chipName}\n[Tools: manage_arduino_board, arduino_cli]`,
                        source: 'hardware-manager',
                        icon: 'developer_board',
                        color: '#38BDF8',
                        metadata: {
                            source: 'hardware-manager',
                            boardName: activeName,
                            fqbn: activeFQBN,
                            mcu: cpuName || family.chipName,
                            tools: ['manage_arduino_board', 'arduino_cli'],
                        },
                    },
                })
            );
            window.dispatchEvent(new CustomEvent('arc-focus-chat-input'));
        });
    };

    const configOptions = details?.config_options || details?.configOptions || [];

    if (!boardFQBN) {
        return (
            <div className="flex flex-col items-center justify-center h-full text-center p-8 bg-app select-none">
                <div className="w-14 h-14 rounded-2xl bg-card flex items-center justify-center text-text-tertiary mb-4 shadow-lg shadow-black/40">
                    <span className="material-symbols-outlined text-3xl">developer_board_off</span>
                </div>
                <h3 className="text-base font-semibold text-text-primary mb-1">No Board Selected</h3>
                <p className="text-xs text-text-secondary max-w-sm mb-5 leading-relaxed">
                    Select a connected board from the top device header or install a board package from the Boards catalog.
                </p>
                {onSelectBoardsTab && (
                    <button
                        type="button"
                        onClick={onSelectBoardsTab}
                        className="px-4 py-2 rounded-xl bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold transition-colors cursor-pointer border-0 shadow-md shadow-blue-500/20"
                    >
                        Browse Board Packages
                    </button>
                )}
            </div>
        );
    }

    if (isLoading) {
        return (
            <div className="flex flex-col items-center justify-center h-full gap-3 text-text-tertiary select-none">
                <span className="material-symbols-outlined animate-spin text-3xl text-primary">sync</span>
                <span className="text-xs font-medium">Inspecting board hardware parameters...</span>
            </div>
        );
    }

    if (error) {
        return (
            <div className="flex flex-col items-center justify-center h-full text-center p-8 select-none">
                <div className="w-12 h-12 rounded-xl bg-red-500/10 text-red-400 flex items-center justify-center mb-3">
                    <span className="material-symbols-outlined text-2xl">error</span>
                </div>
                <div className="text-sm font-semibold text-text-primary mb-1">Failed to Load Board Info</div>
                <div className="text-xs text-red-400 max-w-md font-mono">{error}</div>
            </div>
        );
    }

    return (
        <div className="flex flex-col h-full bg-app overflow-y-auto custom-scrollbar p-6 select-none">
            <div className="max-w-5xl mx-auto w-full space-y-6">
                {/* ── TOP HEADER HERO ── */}
                <div className="rounded-2xl bg-card p-5 shadow-lg shadow-black/40 border-0 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-start gap-4 min-w-0">
                        <div className="w-12 h-12 rounded-xl bg-primary/15 text-primary flex items-center justify-center shrink-0">
                            <span className="material-symbols-outlined text-[26px]">{family.icon}</span>
                        </div>
                        <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap mb-1">
                                <h1 className="text-lg font-bold text-text-primary truncate">{activeName}</h1>
                                <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${family.badgeBg} ${family.badgeText}`}>
                                    {family.family}
                                </span>
                            </div>

                            <div className="flex items-center gap-2 flex-wrap">
                                <button
                                    type="button"
                                    onClick={handleCopyFqbn}
                                    title="Click to copy FQBN"
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-elevated hover:bg-elevated-hover text-[11px] font-mono text-text-secondary hover:text-text-primary transition-colors cursor-pointer border-0"
                                >
                                    <span className="material-symbols-outlined text-[13px] text-primary">
                                        {copiedFqbn ? 'check' : 'content_copy'}
                                    </span>
                                    <span>{activeFQBN}</span>
                                </button>
                                <span className="text-xs text-text-tertiary">
                                    {family.architectureType}
                                </span>
                            </div>
                        </div>
                    </div>

                    {/* Quick Actions */}
                    <div className="flex items-center gap-2 shrink-0">
                        {onOpenPinMap && (
                            <button
                                type="button"
                                onClick={onOpenPinMap}
                                className="h-8 px-3 rounded-xl bg-elevated hover:bg-elevated-hover text-text-primary text-xs font-medium transition-colors cursor-pointer border-0 flex items-center gap-1.5 shadow-sm"
                            >
                                <span className="material-symbols-outlined text-[16px] text-emerald-400">grid_view</span>
                                <span>Pin Map</span>
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={handleTagToAi}
                            className="h-8 px-3 rounded-xl bg-sky-500/10 hover:bg-sky-500/20 text-sky-400 text-xs font-medium transition-colors cursor-pointer border-0 flex items-center gap-1.5 shadow-sm"
                            title="Tag board to AI chat"
                        >
                            <span className="material-symbols-outlined text-[15px]">alternate_email</span>
                            <span>Ask AI</span>
                        </button>
                    </div>
                </div>

                {/* ── KEY HARDWARE METRICS GRID ── */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    {/* MCU Card */}
                    <div className="rounded-xl bg-card p-4 shadow-md shadow-black/30 border-0 flex flex-col justify-between">
                        <div className="flex items-center justify-between gap-2 mb-2">
                            <span className="text-[10px] font-bold text-text-tertiary uppercase tracking-wider">
                                Processor / MCU
                            </span>
                            <span className="material-symbols-outlined text-base text-cyan-400">memory</span>
                        </div>
                        <div className="text-sm font-bold text-text-primary truncate">
                            {cpuName || family.chipName}
                        </div>
                        <div className="text-[11px] text-text-tertiary truncate mt-0.5">
                            {details?.cpu?.variant || family.architectureType}
                        </div>
                    </div>

                    {/* Platform Core Card */}
                    <div className="rounded-xl bg-card p-4 shadow-md shadow-black/30 border-0 flex flex-col justify-between">
                        <div className="flex items-center justify-between gap-2 mb-2">
                            <span className="text-[10px] font-bold text-text-tertiary uppercase tracking-wider">
                                Core Platform
                            </span>
                            <span className="material-symbols-outlined text-base text-purple-400">dns</span>
                        </div>
                        <div className="text-sm font-bold text-text-primary truncate">
                            {platformName || family.family}
                        </div>
                        <div className="text-[11px] text-text-tertiary truncate mt-0.5">
                            {details?.platform?.version ? `v${details.platform.version}` : 'Native Core'}
                        </div>
                    </div>

                    {/* Interface & USB */}
                    <div className="rounded-xl bg-card p-4 shadow-md shadow-black/30 border-0 flex flex-col justify-between">
                        <div className="flex items-center justify-between gap-2 mb-2">
                            <span className="text-[10px] font-bold text-text-tertiary uppercase tracking-wider">
                                Interface & USB
                            </span>
                            <span className="material-symbols-outlined text-base text-emerald-400">usb</span>
                        </div>
                        <div className="text-sm font-bold text-text-primary font-mono truncate">
                            {details?.usb ? `${details.usb.vid}:${details.usb.pid}` : 'USB CDC / UART'}
                        </div>
                        <div className="text-[11px] text-text-tertiary truncate mt-0.5">
                            Hardware Identification
                        </div>
                    </div>

                    {/* Architecture & Core */}
                    <div className="rounded-xl bg-card p-4 shadow-md shadow-black/30 border-0 flex flex-col justify-between">
                        <div className="flex items-center justify-between gap-2 mb-2">
                            <span className="text-[10px] font-bold text-text-tertiary uppercase tracking-wider">
                                Architecture
                            </span>
                            <span className="material-symbols-outlined text-base text-amber-400">developer_board</span>
                        </div>
                        <div className="text-sm font-bold text-text-primary truncate">
                            {platformArch || details?.cpu?.core || 'Standard'}
                        </div>
                        <div className="text-[11px] text-text-tertiary truncate mt-0.5">
                            {configOptions.length} Configurable Parameters
                        </div>
                    </div>
                </div>

                {/* ── HARDWARE CAPABILITIES PILLS ── */}
                <div className="rounded-xl bg-card p-4 shadow-md shadow-black/30 border-0 space-y-2">
                    <div className="text-[10px] font-bold text-text-tertiary uppercase tracking-wider">
                        Hardware Capabilities & Interfaces
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                        {family.defaultFeatures.map((feat) => (
                            <span
                                key={feat}
                                className="px-2.5 py-1 rounded-lg bg-elevated text-text-secondary text-[11px] font-medium"
                            >
                                {feat}
                            </span>
                        ))}
                    </div>
                </div>

                {/* ── HARDWARE CONFIGURATION PARAMETERS ── */}
                <div className="space-y-3">
                    <div className="flex items-center justify-between">
                        <h3 className="text-xs font-bold text-text-secondary uppercase tracking-wider">
                            Hardware Configuration Parameters ({configOptions.length})
                        </h3>
                    </div>

                    {configOptions.length === 0 ? (
                        <div className="p-5 rounded-xl bg-card text-center text-text-tertiary text-xs shadow-md shadow-black/30">
                            This board uses fixed default hardware registers without runtime config options.
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                            {configOptions.map((opt: any) => {
                                const optKey = opt.option || '';
                                const optLabel = opt.option_label || opt.optionLabel || opt.option || '';
                                const selectedItem = opt.values?.find(
                                    (v: any) => v.selected || (opt.value && v.value === opt.value)
                                );
                                const rawVal = selectedItem?.value_label || selectedItem?.valueLabel || opt.value || 'Default';
                                const formattedVal = formatOptionValue(optKey, optLabel, rawVal);
                                const altCount = Array.isArray(opt.values) ? opt.values.length : 0;

                                return (
                                    <div
                                        key={opt.option}
                                        className="rounded-xl bg-card p-3.5 shadow-md shadow-black/30 border-0 flex flex-col justify-between gap-2"
                                    >
                                        <div className="text-xs font-semibold text-text-primary truncate">
                                            {optLabel}
                                        </div>
                                        <div className="flex items-center justify-between gap-2 pt-1">
                                            <span className="px-2 py-0.5 rounded-md bg-elevated text-primary text-[11px] font-semibold truncate font-sans tabular-nums">
                                                {formattedVal}
                                            </span>
                                            {altCount > 1 && (
                                                <span className="text-[10px] text-text-tertiary shrink-0">
                                                    {altCount} options
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};
