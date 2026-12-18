/**
 * Compile Output Parser
 * 
 * Extracts memory usage statistics from arduino-cli compile output across
 * all architectures (AVR, ESP32, ESP8266, STM32, RP2040, nRF52, ARM GCC).
 * 
 * Handles formats:
 * - Standard Arduino: "Sketch uses 12345 bytes (45%) of program storage space. Maximum is 32256 bytes."
 * - Formatted numbers with commas: "Sketch uses 1,234,567 bytes (18%) of program storage space. Maximum is 4,194,304 bytes."
 * - RP2040: "Program size: 123,456 bytes (used 6% of a 2,097,152 byte code area)"
 * - ARM size output: "text    data     bss     dec     hex filename"
 */

export interface CompileStats {
    flash: { used: number; max: number; percent: number; formatted?: string };
    ram: { used: number; max: number; percent: number; formatted?: string };
    buildTime?: number;
    cached?: boolean;
    isEstimated?: boolean;
}

const cleanNum = (str: string): number => {
    if (!str) return 0;
    return parseInt(str.replace(/[,_\s]/g, ''), 10) || 0;
};

/**
 * Format bytes to human-readable string (B, KB, MB)
 */
export function formatBytes(bytes: number): string {
    if (!bytes || isNaN(bytes)) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Get status color based on usage percentage
 */
export function getUsageColor(percent: number): string {
    if (percent < 70) return '#22c55e'; // green
    if (percent < 85) return '#eab308'; // yellow
    return '#ef4444'; // red
}

/**
 * Parse compile output to extract memory statistics
 * @param output Raw compile output string from CLI
 * @returns Parsed compile stats or null if parsing fails
 */
export function parseCompileOutput(output: string): CompileStats | null {
    if (!output || typeof output !== 'string') return null;

    const stats: CompileStats = {
        flash: { used: 0, max: 0, percent: 0 },
        ram: { used: 0, max: 0, percent: 0 }
    };

    let foundFlash = false;
    let foundRam = false;

    // 1. Standard Arduino with percentage (supports numbers with commas like "1,234,567")
    const flashMatch = output.match(/Sketch uses ([\d,_\s]+) bytes \((\d+)%\) of program storage.*?Maximum is ([\d,_\s]+)/i);
    if (flashMatch) {
        stats.flash.used = cleanNum(flashMatch[1]);
        stats.flash.percent = parseInt(flashMatch[2], 10);
        stats.flash.max = cleanNum(flashMatch[3]);
        foundFlash = true;
    }

    // Alternative Arduino flash without percentage
    if (!foundFlash) {
        const flashAltMatch = output.match(/Sketch uses ([\d,_\s]+) bytes.*?Maximum is ([\d,_\s]+)/i);
        if (flashAltMatch) {
            stats.flash.used = cleanNum(flashAltMatch[1]);
            stats.flash.max = cleanNum(flashAltMatch[2]);
            if (stats.flash.max > 0) {
                stats.flash.percent = Math.round((stats.flash.used / stats.flash.max) * 100);
            }
            foundFlash = true;
        }
    }

    // 2. Standard Arduino RAM with percentage
    const ramMatch = output.match(/Global variables use ([\d,_\s]+) bytes \((\d+)%\) of dynamic memory.*?Maximum is ([\d,_\s]+)/i);
    if (ramMatch) {
        stats.ram.used = cleanNum(ramMatch[1]);
        stats.ram.percent = parseInt(ramMatch[2], 10);
        stats.ram.max = cleanNum(ramMatch[3]);
        foundRam = true;
    }

    // Alternative Arduino RAM without percentage
    if (!foundRam) {
        const ramAltMatch = output.match(/Global variables use ([\d,_\s]+) bytes.*?Maximum is ([\d,_\s]+)/i);
        if (ramAltMatch) {
            stats.ram.used = cleanNum(ramAltMatch[1]);
            stats.ram.max = cleanNum(ramAltMatch[2]);
            if (stats.ram.max > 0) {
                stats.ram.percent = Math.round((stats.ram.used / stats.ram.max) * 100);
            }
            foundRam = true;
        }
    }

    // 3. RP2040 / Raspberry Pi Pico / mbed style
    // "Program size: 123,456 bytes (used 6% of a 2,097,152 byte code area)"
    if (!foundFlash) {
        const picoFlashMatch = output.match(/Program size:\s*([\d,_\s]+) bytes\s*\(used\s*(\d+)%\s*of a\s*([\d,_\s]+) byte/i);
        if (picoFlashMatch) {
            stats.flash.used = cleanNum(picoFlashMatch[1]);
            stats.flash.percent = parseInt(picoFlashMatch[2], 10);
            stats.flash.max = cleanNum(picoFlashMatch[3]);
            foundFlash = true;
        }
    }
    if (!foundRam) {
        const picoRamMatch = output.match(/Data size:\s*([\d,_\s]+) bytes\s*\(used\s*(\d+)%\s*of a\s*([\d,_\s]+) byte/i);
        if (picoRamMatch) {
            stats.ram.used = cleanNum(picoRamMatch[1]);
            stats.ram.percent = parseInt(picoRamMatch[2], 10);
            stats.ram.max = cleanNum(picoRamMatch[3]);
            foundRam = true;
        }
    }

    // 4. ARM size table (STM32 / bare metal / CMSIS)
    // "   text    data     bss     dec     hex filename"
    // "  45120    1024    4096   50240    c440 project.ino.elf"
    if (!foundFlash || !foundRam) {
        const armSizeMatch = output.match(/\s*text\s+data\s+bss\s+dec\s+hex\s+filename\s*\n\s*(\d+)\s+(\d+)\s+(\d+)/i);
        if (armSizeMatch) {
            const text = parseInt(armSizeMatch[1], 10) || 0;
            const data = parseInt(armSizeMatch[2], 10) || 0;
            const bss = parseInt(armSizeMatch[3], 10) || 0;
            if (!foundFlash) {
                stats.flash.used = text + data;
                // Typical default max flash if unknown: 128KB or derived from board
                stats.flash.max = stats.flash.used > 65536 ? 524288 : 131072;
                stats.flash.percent = Math.min(100, Math.round((stats.flash.used / stats.flash.max) * 100));
                foundFlash = true;
            }
            if (!foundRam) {
                stats.ram.used = data + bss;
                stats.ram.max = stats.ram.used > 32768 ? 131072 : 65536;
                stats.ram.percent = Math.min(100, Math.round((stats.ram.used / stats.ram.max) * 100));
                foundRam = true;
            }
        }
    }

    if (!foundFlash && !foundRam) {
        return null;
    }

    // Format human readable labels
    if (stats.flash.max > 0) {
        stats.flash.formatted = `${formatBytes(stats.flash.used)} / ${formatBytes(stats.flash.max)} (${stats.flash.percent}%)`;
    } else {
        stats.flash.formatted = formatBytes(stats.flash.used);
    }

    if (stats.ram.max > 0) {
        stats.ram.formatted = `${formatBytes(stats.ram.used)} / ${formatBytes(stats.ram.max)} (${stats.ram.percent}%)`;
    } else {
        stats.ram.formatted = formatBytes(stats.ram.used);
    }

    // Check for cache hit
    if (output.includes('Using cached') || output.includes('cache hit')) {
        stats.cached = true;
    }

    // Parse build time if available
    const timeMatch = output.match(/(?:built in|compile time:|completed in)\s*([\d.]+)\s*(?:s|seconds|ms)/i);
    if (timeMatch) {
        const val = parseFloat(timeMatch[1]);
        stats.buildTime = timeMatch[0].toLowerCase().includes('ms') ? val : val * 1000;
    }

    return stats;
}

export default parseCompileOutput;
