// Library Detector Service
// Detects missing libraries from #include statements and auto-installs them

import { invoke } from '@tauri-apps/api/core';

// Core Arduino, C/C++ standard library, and MCU SDK headers that never require library installation
const CORE_HEADERS = new Set([
    // Arduino core
    'Arduino.h', 'Wire.h', 'SPI.h', 'EEPROM.h', 'Servo.h',
    'SoftwareSerial.h', 'HardwareSerial.h', 'Stream.h',
    'Print.h', 'Printable.h', 'WString.h', 'WProgram.h', 'WCharacter.h',
    'IPAddress.h', 'Client.h', 'Server.h', 'Udp.h', 'HID.h', 'Keyboard.h', 'Mouse.h',
    // C standard library
    'assert.h', 'ctype.h', 'errno.h', 'float.h', 'inttypes.h', 'limits.h', 'locale.h',
    'math.h', 'setjmp.h', 'signal.h', 'stdarg.h', 'stdbool.h', 'stddef.h', 'stdint.h',
    'stdio.h', 'stdlib.h', 'string.h', 'strings.h', 'time.h', 'unistd.h', 'fcntl.h',
    'pthread.h', 'stdatomic.h', 'tgmath.h', 'wchar.h', 'wctype.h',
    // C++ standard library
    'algorithm', 'array', 'atomic', 'bitset', 'cassert', 'cctype', 'cerrno', 'cfloat',
    'chrono', 'cinttypes', 'climits', 'cmath', 'cstdarg', 'cstddef', 'cstdint', 'cstdio',
    'cstdlib', 'cstring', 'ctime', 'deque', 'functional', 'initializer_list', 'iomanip',
    'iostream', 'iterator', 'limits', 'list', 'map', 'memory', 'mutex', 'new', 'numeric',
    'optional', 'queue', 'random', 'set', 'sstream', 'stack', 'stdexcept', 'string',
    'string_view', 'thread', 'tuple', 'type_traits', 'unordered_map', 'unordered_set',
    'utility', 'variant', 'vector',
    // AVR / ESP32 / RP2040 / STM32 bundled SDK headers
    'avr/io.h', 'avr/interrupt.h', 'avr/pgmspace.h', 'avr/wdt.h', 'avr/sleep.h', 'avr/eeprom.h',
    'pgmspace.h', 'pins_arduino.h', 'sdkconfig.h', 'nvs.h', 'nvs_flash.h',
    'WiFi.h', 'WiFiClient.h', 'WiFiClientSecure.h', 'WiFiServer.h', 'WiFiUdp.h', 'WiFiMulti.h',
    'WiFiAP.h', 'WiFiSTA.h', 'WiFiType.h', 'WiFiGeneric.h', 'WiFiScan.h',
    'Network.h', 'NetworkClient.h', 'NetworkClientSecure.h', 'NetworkServer.h', 'NetworkUdp.h',
    'ETH.h', 'HTTPClient.h', 'HTTPUpdate.h', 'WebServer.h', 'ESPmDNS.h', 'DNSServer.h',
    'ArduinoOTA.h', 'Update.h', 'Ticker.h', 'Preferences.h', 'FS.h', 'SPIFFS.h', 'LittleFS.h',
    'FFat.h', 'SD.h', 'SD_MMC.h', 'BluetoothSerial.h', 'HWCDC.h', 'USB.h', 'USBCDC.h',
    'USBHID.h', 'USBHIDKeyboard.h', 'USBHIDMouse.h', 'USBMSC.h', 'USBVendor.h',
    'BLEDevice.h', 'BLEServer.h', 'BLEUtils.h', 'BLE2902.h', 'BLEAdvertising.h', 'BLEClient.h',
    'BLEScan.h', 'BLEAdvertisedDevice.h', 'BLEAddress.h', 'BLEUUID.h',
    'ESP.h', 'Esp.h', 'esp32-hal.h', 'esp32-hal-gpio.h', 'esp32-hal-ledc.h', 'esp32-hal-timer.h',
    'esp32-hal-adc.h', 'esp32-hal-dac.h', 'esp32-hal-i2c.h', 'esp32-hal-spi.h', 'esp32-hal-uart.h',
    'esp32-hal-cpu.h', 'esp32-hal-psram.h', 'esp32-hal-rgb-led.h', 'esp32-hal-tinyusb.h',
]);

const CORE_HEADER_PREFIXES = [
    'esp_', 'esp32', 'freertos/', 'driver/', 'soc/', 'hal/', 'rom/', 'lwip/',
    'mbedtls/', 'sys/', 'avr/', 'pico/', 'hardware/', 'stm32', 'nrf', 'sam',
    'cmsis', 'usb/', 'tinyusb', 'tusb', 'bt/', 'nimble/', 'nvs_', 'spi_flash',
    'vfs_', 'wpa_supplicant/', 'mdns', 'lwip', 'newlib/', 'xtensa/', 'riscv/',
];

// Storage key for library cache
const LIB_CACHE_KEY = 'aura-lib-cache';
const LIB_CACHE_TIME_KEY = 'aura-lib-cache-time';
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

// In-memory cache (loaded from localStorage once)
let libraryCache: Map<string, string> = loadCacheFromStorage();
let libraryCacheLoaded = libraryCache.size > 0;
let cacheRefreshInProgress = false;

// Storage key for auto-install preference
const AUTO_INSTALL_KEY = 'aura-ide-auto-install-libs';

export interface DetectedLibrary {
    header: string;
    libraryName: string;
    version?: string;
}

export interface LibraryDetectionResult {
    missingLibraries: DetectedLibrary[];
    installedHeaders: string[];
}

/**
 * Parse code for #include statements
 */
export function parseIncludes(code: string): string[] {
    const includeRegex = /#include\s*[<"]([^>"]+)[>"]/g;
    const matches = [...code.matchAll(includeRegex)];
    return matches.map(m => m[1]);
}

/**
 * Filter out core headers that don't need installation
 */
export function filterCoreHeaders(headers: string[]): string[] {
    return headers.filter(h => {
        const normalized = h.trim().replace(/\\/g, '/');
        if (!normalized) return false;
        const baseName = normalized.split('/').pop() || normalized;
        if (CORE_HEADERS.has(normalized) || CORE_HEADERS.has(baseName)) return false;
        const lowerFull = normalized.toLowerCase();
        const lowerBase = baseName.toLowerCase();
        if (CORE_HEADER_PREFIXES.some(p => lowerFull.startsWith(p) || lowerBase.startsWith(p))) {
            return false;
        }
        return true;
    });
}

/**
 * Load library cache from localStorage (instant, synchronous)
 */
function loadCacheFromStorage(): Map<string, string> {
    if (typeof localStorage === 'undefined') return new Map();
    try {
        const cached = localStorage.getItem(LIB_CACHE_KEY);
        if (cached) {
            const entries = JSON.parse(cached);
            return new Map(entries);
        }
    } catch (e) {
        console.warn('[LibDetector] Cache load failed:', e);
    }
    return new Map();
}

/**
 * Save library cache to localStorage
 */
function saveCacheToStorage(cache: Map<string, string>): void {
    if (typeof localStorage === 'undefined') return;
    try {
        const entries = Array.from(cache.entries());
        localStorage.setItem(LIB_CACHE_KEY, JSON.stringify(entries));
        localStorage.setItem(LIB_CACHE_TIME_KEY, Date.now().toString());
    } catch (e) {
        console.warn('[LibDetector] Cache save failed:', e);
    }
}

/**
 * Check if cache needs refresh
 */
function isCacheStale(): boolean {
    if (typeof localStorage === 'undefined') return true;
    try {
        const cacheTime = localStorage.getItem(LIB_CACHE_TIME_KEY);
        if (!cacheTime) return true;
        return Date.now() - parseInt(cacheTime) > CACHE_MAX_AGE_MS;
    } catch {
        return true;
    }
}

/**
 * Refresh library cache in BACKGROUND (non-blocking)
 * NOW: Only called MANUALLY (e.g., after library install) - NEVER during startup/detection
 * This prevents the 30+ second CLI call from blocking UI
 */
/**
 * Helper to parse CommandResult from execute_shell_command
 */
function parseCommandResult(result: any): { success: boolean; stdout: string; stderr: string; data?: any } {
    if (!result) return { success: false, stdout: '', stderr: 'Empty result' };
    if (typeof result === 'string') {
        try {
            return { success: true, stdout: result, stderr: '', data: JSON.parse(result) };
        } catch {
            return { success: true, stdout: result, stderr: '' };
        }
    }
    const success = Boolean(result.success !== false && !String(result.stderr || '').toLowerCase().includes('error'));
    const stdout = String(result.stdout || '');
    const stderr = String(result.stderr || '');
    let data;
    const trimmed = stdout.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
            data = JSON.parse(trimmed);
        } catch {}
    }
    return { success, stdout, stderr, data };
}

export function refreshLibraryCacheInBackground(): void {
    if (cacheRefreshInProgress) return;
    cacheRefreshInProgress = true;

    console.log('[LibDetector] Starting background cache refresh...');

    // Use very long delay to ensure UI is fully loaded first
    setTimeout(async () => {
        try {
            console.log('[LibDetector] Executing CLI lib list...');
            const result = await invoke<any>('execute_shell_command', {
                command: 'arduino-cli lib list --format json'
            });

            const parsed = parseCommandResult(result);
            const data = parsed.data || (parsed.stdout ? JSON.parse(parsed.stdout) : null);
            if (!data) {
                console.log('[LibDetector] Unexpected result format:', typeof result);
                cacheRefreshInProgress = false;
                return;
            }

            console.log('[LibDetector] Parsing result, installed_libraries:', data.installed_libraries?.length || 0);

            const newCache = new Map<string, string>();

            if (data.installed_libraries) {
                for (const lib of data.installed_libraries) {
                    const name = lib.library?.name || '';
                    const includes = lib.library?.provides_includes || [];

                    for (const header of includes) {
                        newCache.set(header, name);
                    }
                    newCache.set(`${name}.h`, name);
                }
            }

            // Update both memory and localStorage
            libraryCache = newCache;
            libraryCacheLoaded = true;
            saveCacheToStorage(newCache);

            console.log(`[LibDetector] Cache refreshed: ${newCache.size} headers indexed`);
        } catch (e) {
            console.error('[LibDetector] Background refresh failed:', e);
        }
        cacheRefreshInProgress = false;
    }, 5000); // 5 second delay - ensures UI is fully loaded
}

/**
 * Get list of installed libraries with their headers
 * FAST: Uses Rust filesystem scan (~10-50ms) instead of CLI
 * Falls back to localStorage cache if scan fails
 */
export async function getInstalledLibraries(): Promise<Map<string, string>> {
    if (libraryCacheLoaded && libraryCache.size > 0) {
        return libraryCache;
    }
    // Try fast filesystem scan first (like Arduino IDE)
    try {
        const sketchbookPath = await invoke<string>('get_sketchbook_path').catch(() => '');
        if (sketchbookPath) {
            const t0 = Date.now();
            const libraries = await invoke<any[]>('scan_installed_libraries', { sketchbookPath });

            const newCache = new Map<string, string>();
            for (const lib of libraries) {
                for (const header of lib.headers) {
                    newCache.set(header, lib.name);
                }
            }

            // Update memory cache
            libraryCache = newCache;
            libraryCacheLoaded = true;

            // Also save to localStorage for offline use
            saveCacheToStorage(newCache);

            console.log(`[LibDetector] Scanned ${libraries.length} libraries (${newCache.size} headers) in ${Date.now() - t0}ms`);
            return newCache;
        }
    } catch (e) {
        console.warn('[LibDetector] Filesystem scan failed, using cache:', e);
    }

    // Fallback to localStorage cache
    if (!libraryCacheLoaded) {
        libraryCache = loadCacheFromStorage();
        libraryCacheLoaded = true;
        console.log(`[LibDetector] Loaded ${libraryCache.size} headers from cache`);
    }

    return libraryCache;
}

/**
 * Search for a library by header name
 */
export async function searchLibraryByHeader(header: string): Promise<DetectedLibrary | null> {
    try {

        // Extract base name without .h extension for search
        const searchTerm = header.replace('.h', '').replace(/_/g, ' ');

        const result = await invoke<any>('execute_shell_command', {
            command: `arduino-cli lib search "${searchTerm}" --format json`
        });

        // If result is already an object, use it directly; otherwise parse
        const parsed = parseCommandResult(result);
        const data = parsed.data || (parsed.stdout ? JSON.parse(parsed.stdout) : null);

        if (data?.libraries && data.libraries.length > 0) {
            const cleanHeader = header.replace('.h', '').toLowerCase();
            const best = data.libraries.find((l: any) => 
                l.name.toLowerCase() === cleanHeader || 
                l.name.toLowerCase().replace(/[\s_-]+/g, '') === cleanHeader.replace(/[\s_-]+/g, '')
            ) || data.libraries[0];

            return {
                header,
                libraryName: best.name,
                version: best.latest?.version
            };
        }

        return null;
    } catch (e) {
        console.error(`[LibDetector] Search failed for ${header}:`, e);
        return null;
    }
}

/**
 * Detect missing libraries from code
 * INSTANT: Only uses cached data, NO CLI calls
 * Missing libraries are flagged based on: not in cache && not a core header
 */
export async function detectMissingLibraries(code: string, boardArch?: string): Promise<LibraryDetectionResult> {
    const allHeaders = parseIncludes(code);
    const nonCoreHeaders = filterCoreHeaders(allHeaders);
    const installedLibs = await getInstalledLibraries();

    const missingHeaders: string[] = [];
    const installedHeaders: string[] = [];

    for (const header of nonCoreHeaders) {
        if (installedLibs.has(header)) {
            installedHeaders.push(header);
        } else {
            missingHeaders.push(header);
        }
    }

    const missingLibraries: DetectedLibrary[] = [];
    if (missingHeaders.length > 0) {
        try {
            // High-speed Rust Reverse-Index Lookup (< 0.2ms)
            const resolved = await invoke<Array<{
                header: string;
                library_name: string;
                version?: string;
                author?: string;
                category?: string;
                is_core: boolean;
            }>>('resolve_missing_headers', {
                headers: missingHeaders,
                boardArch: boardArch || null
            });

            if (Array.isArray(resolved) && resolved.length > 0) {
                const resolvedMap = new Map(resolved.map(r => [r.header.toLowerCase(), r]));
                for (const header of missingHeaders) {
                    const match = resolvedMap.get(header.toLowerCase());
                    if (match) {
                        if (match.is_core) {
                            installedHeaders.push(header);
                        } else {
                            missingLibraries.push({
                                header: match.header,
                                libraryName: match.library_name,
                                version: match.version
                            });
                        }
                    } else {
                        missingLibraries.push({
                            header,
                            libraryName: header.replace(/\.[^/.]+$/, ''),
                            version: undefined
                        });
                    }
                }
            } else {
                for (const header of missingHeaders) {
                    missingLibraries.push({
                        header,
                        libraryName: header.replace(/\.[^/.]+$/, ''),
                        version: undefined
                    });
                }
            }
        } catch (e) {
            console.warn('[LibDetector] Fast resolver error, using fallback:', e);
            for (const header of missingHeaders) {
                missingLibraries.push({
                    header,
                    libraryName: header.replace(/\.[^/.]+$/, ''),
                    version: undefined
                });
            }
        }
    }

    return { missingLibraries, installedHeaders };
}

/**
 * Install a library by name
 */
export async function installLibrary(name: string, header?: string): Promise<boolean> {
    try {
        // Attempt 1: Direct install with given name with flag
        let raw = await invoke<any>('execute_shell_command', {
            command: `arduino-cli lib install "${name}"`
        });
        let res = parseCommandResult(raw);
        if (res.success && !res.stderr.toLowerCase().includes('not found') && !res.stderr.toLowerCase().includes('error:')) {
            libraryCacheLoaded = false;
            return true;
        }

        // Attempt 2: If direct install failed or we have a header, query the fast Rust index for canonical package name
        const searchHeader = header || (name.endsWith('.h') ? name : `${name}.h`);
        try {
            const resolved = await invoke<Array<{ header: string; library_name: string }>>('resolve_missing_headers', {
                headers: [searchHeader]
            });
            if (resolved && resolved.length > 0 && resolved[0].library_name && resolved[0].library_name !== name) {
                const officialName = resolved[0].library_name;
                raw = await invoke<any>('execute_shell_command', {
                    command: `arduino-cli lib install "${officialName}"`
                });
                res = parseCommandResult(raw);
                if (res.success && !res.stderr.toLowerCase().includes('not found')) {
                    libraryCacheLoaded = false;
                    return true;
                }
            }
        } catch (err) {
            console.warn('[LibDetector] Index resolution error during install fallback:', err);
        }

        console.error(`[LibDetector] Failed to install ${name}:`, res.stderr || res.stdout);
        return false;
    } catch (e) {
        console.error(`[LibDetector] Failed to install ${name}:`, e);
        return false;
    }
}

/**
 * Install multiple libraries
 */
export async function installLibraries(
    libraries: DetectedLibrary[],
    onProgress?: (lib: string, index: number, total: number) => void
): Promise<{ success: string[]; failed: string[] }> {
    const success: string[] = [];
    const failed: string[] = [];

    for (let i = 0; i < libraries.length; i++) {
        const lib = libraries[i];
        onProgress?.(lib.libraryName, i + 1, libraries.length);

        const ok = await installLibrary(lib.libraryName, lib.header);
        if (ok) {
            success.push(lib.libraryName);
        } else {
            failed.push(lib.libraryName);
        }
    }

    return { success, failed };
}

/**
 * Check if auto-install is enabled
 */
export function isAutoInstallEnabled(): boolean {
    return localStorage.getItem(AUTO_INSTALL_KEY) === 'true';
}

/**
 * Set auto-install preference
 */
export function setAutoInstall(enabled: boolean): void {
    localStorage.setItem(AUTO_INSTALL_KEY, enabled ? 'true' : 'false');
}

// Background Warmup of Rust Header Index
if (typeof window !== 'undefined') {
    setTimeout(() => {
        void invoke('ensure_header_index_warm').catch(() => {});
    }, 2000);
}
