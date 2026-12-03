import { 
    BuildResult, BuildArtifact, Commit, FirmwareItem, LocalPort, MCPTool, 
    CLIBoardDetails, CLIProgrammer, CLIBoard, CLILibrary, BoardPackage,
    StructuredBoardDetails, RealPinMap, DataSessionStats,
    RhaiAnalysisResult, DataLiveSample, DataLiveSnapshot, DataSessionFileInfo,
    DataSessionMeta
} from '../../types';

export type { 
    CLILibrary, BoardPackage, CLIBoard, StructuredBoardDetails, RealPinMap,
    DataSessionStats, RhaiAnalysisResult, DataLiveSample,
    DataLiveSnapshot, DataSessionFileInfo, DataSessionMeta
};

import { getCompatStorage, setCompatStorage } from '../../utils/arcStorage';
export { getCompatStorage, setCompatStorage };

export interface ExampleNode {
    name: string;
    path: string;
    type: 'category' | 'library' | 'example';
    children: ExampleNode[];
}

// Detect Tauri Environment (Tauri v1 and v2 standard)
export const isTauri = typeof window !== 'undefined' && (!!(window as any).__TAURI__ || !!(window as any).__TAURI_INTERNALS__);

// Track active monitor state locally
export const activeMonitorState = new Map<string, number>(); // Port -> Baud

// Module-level board list cache to eliminate redundant CLI process execution
export let cachedBoardsList: CLIBoard[] | null = null;
export let cachedBoardsTimestamp = 0;
export let inFlightBoardsPromise: Promise<CLIBoard[]> | null = null;

export const setCachedBoards = (list: CLIBoard[] | null, ts: number = Date.now()) => {
    cachedBoardsList = list;
    cachedBoardsTimestamp = ts;
};

export const setInFlightBoardsPromise = (p: Promise<CLIBoard[]> | null) => {
    inFlightBoardsPromise = p;
};

export const invalidateBoardListCache = () => {
    cachedBoardsList = null;
    cachedBoardsTimestamp = 0;
};

// Bounded LRU-style cache for search results to avoid redundant IPC and memory leaks
export const searchCache = new Map<string, { data: any; timestamp: number }>();
export const CACHE_TTL = 300000; // 5 minutes
export const MAX_CACHE_ENTRIES = 50;

export function getCachedResult<T>(key: string): T | null {
    const cached = searchCache.get(key);
    if (cached) {
        if (Date.now() - cached.timestamp < CACHE_TTL) {
            return cached.data as T;
        }
        searchCache.delete(key);
    }
    return null;
}

export function setCachedResult(key: string, data: any) {
    if (searchCache.size >= MAX_CACHE_ENTRIES) {
        const now = Date.now();
        for (const [k, v] of searchCache.entries()) {
            if (now - v.timestamp >= CACHE_TTL || searchCache.size >= MAX_CACHE_ENTRIES) {
                searchCache.delete(k);
            }
        }
    }
    searchCache.set(key, { data, timestamp: Date.now() });
}

// Track in-flight requests to prevent parallel flooding
export const pendingRequests = new Map<string, Promise<any>>();

export function deduplicatedInvoke<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = pendingRequests.get(key);
    if (existing) return existing as Promise<T>;
    const promise = fn().finally(() => {
        pendingRequests.delete(key);
    });
    pendingRequests.set(key, promise);
    return promise;
}

// VCS Commit Helper
export function formatAutoCommitMessage(userMsg: string): string {
    const summary = userMsg.replace(/\s+/g, ' ').trim();
    const truncated = summary.length > 72 ? `${summary.substring(0, 69)}...` : summary;
    return `AI: ${truncated || 'Update project state'}`;
}

export function formatPlatformName(id: string, name?: string): string {
    if (name && name.trim().length > 0) return name.trim();
    if (!id) return 'Board Package';
    const part = id.split(':').pop() || id;
    const lower = part.toLowerCase();
    if (lower === 'avr') return 'Arduino AVR Boards';
    if (lower === 'esp32') return 'ESP32 Arduino Boards';
    if (lower === 'stm32') return 'STM32 MCU Based Boards';
    if (lower === 'esp8266') return 'ESP8266 Community Boards';
    if (lower === 'rp2040') return 'Raspberry Pi RP2040 Boards';
    return part.charAt(0).toUpperCase() + part.slice(1);
}

export const STORAGE_CACHED_INSTALLED_LIBS = 'arc_cached_installed_libs_v1';
export const STORAGE_CACHED_PREVIEW_LIBS = 'arc_cached_preview_libs_v1';
export const STORAGE_CACHED_INSTALLED_PLATFORMS = 'arc_cached_installed_platforms_v1';
export const STORAGE_CACHED_PREVIEW_PLATFORMS = 'arc_cached_preview_platforms_v1';

export function readStoredJson<T>(key: string): T | null {
    try {
        const raw = getCompatStorage(key);
        if (raw) return JSON.parse(raw) as T;
    } catch {}
    return null;
}

export function writeStoredJson(key: string, val: any) {
    try {
        setCompatStorage(key, JSON.stringify(val));
    } catch {}
}

export const POPULAR_DEFAULT_LIBRARIES: CLILibrary[] = [
    { name: "ArduinoJson", version: "7.3.0", author: "Benoit Blanchon", sentence: "A simple and efficient JSON library for embedded C++.", category: "Data Processing", installed: false, architectures: ["*"], types: ["Contributed"], website: "" },
    { name: "WiFi", version: "1.2.7", author: "Arduino", sentence: "Enables network connection using the Arduino WiFi shield.", category: "Communication", installed: false, architectures: ["*"], types: ["Arduino"], website: "" },
    { name: "FastLED", version: "3.9.13", author: "Daniel Garcia", sentence: "Multi-platform library for controlling LEDs.", category: "Display", installed: false, architectures: ["*"], types: ["Contributed"], website: "" },
    { name: "Adafruit GFX Library", version: "1.11.11", author: "Adafruit", sentence: "Core graphics library for all Adafruit displays.", category: "Display", installed: false, architectures: ["*"], types: ["Contributed"], website: "" },
    { name: "Adafruit NeoPixel", version: "1.12.4", author: "Adafruit", sentence: "Arduino library for controlling single-wire-based LED pixels and strip.", category: "Display", installed: false, architectures: ["*"], types: ["Contributed"], website: "" },
    { name: "PubSubClient", version: "2.8.0", author: "Nick O'Leary", sentence: "A client library for MQTT messaging.", category: "Communication", installed: false, architectures: ["*"], types: ["Contributed"], website: "" },
    { name: "Wire", version: "1.0.0", author: "Arduino", sentence: "Two Wire Interface (I2C) library for Arduino.", category: "Communication", installed: false, architectures: ["*"], types: ["Arduino"], website: "" },
    { name: "SPI", version: "1.0.0", author: "Arduino", sentence: "Serial Peripheral Interface library for Arduino.", category: "Communication", installed: false, architectures: ["*"], types: ["Arduino"], website: "" },
    { name: "DHT sensor library", version: "1.4.6", author: "Adafruit", sentence: "Arduino library for DHT11, DHT22, etc Temp & Humidity Sensors.", category: "Sensors", installed: false, architectures: ["*"], types: ["Contributed"], website: "" },
    { name: "Servo", version: "1.2.2", author: "Arduino", sentence: "Allows an Arduino board to control RC (hobby) servo motors.", category: "Device Control", installed: false, architectures: ["*"], types: ["Arduino"], website: "" },
    { name: "LiquidCrystal", version: "1.0.7", author: "Arduino", sentence: "Allows communication with alphabetical LCD displays.", category: "Display", installed: false, architectures: ["*"], types: ["Arduino"], website: "" },
    { name: "RTClib", version: "2.1.4", author: "Adafruit", sentence: "A fork of Jeelab's fantastic RTC library.", category: "Timing", installed: false, architectures: ["*"], types: ["Contributed"], website: "" },
    { name: "SD", version: "1.3.0", author: "Arduino", sentence: "Enables reading and writing on SD cards.", category: "Data Storage", installed: false, architectures: ["*"], types: ["Arduino"], website: "" },
    { name: "Keypad", version: "3.1.1", author: "Mark Stanley", sentence: "A library for using matrix keypads with Arduino.", category: "Signal Input/Output", installed: false, architectures: ["*"], types: ["Contributed"], website: "" },
    { name: "Stepper", version: "1.1.4", author: "Arduino", sentence: "Allows you to control unipolar or bipolar stepper motors.", category: "Device Control", installed: false, architectures: ["*"], types: ["Arduino"], website: "" },
    { name: "EEPROM", version: "2.0.0", author: "Arduino", sentence: "Enables reading and writing to the EEPROM storage.", category: "Data Storage", installed: false, architectures: ["*"], types: ["Arduino"], website: "" },
    { name: "ESPAsyncWebServer", version: "3.7.0", author: "lacamera", sentence: "Async HTTP and WebSocket Server for ESP8266 and ESP32.", category: "Communication", installed: false, architectures: ["esp32", "esp8266"], types: ["Contributed"], website: "" },
    { name: "AsyncTCP", version: "3.3.2", author: "dvarrel", sentence: "Async TCP Library for ESP32.", category: "Communication", installed: false, architectures: ["esp32"], types: ["Contributed"], website: "" },
    { name: "BleMouse", version: "0.4.1", author: "T-vK", sentence: "Bluetooth LE Mouse library for the ESP32.", category: "Communication", installed: false, architectures: ["esp32"], types: ["Contributed"], website: "" },
    { name: "TFT_eSPI", version: "2.5.43", author: "Bodmer", sentence: "Arduino and PlatformIO IDE compatible TFT library for ESP8266 and ESP32.", category: "Display", installed: false, architectures: ["esp32", "esp8266"], types: ["Contributed"], website: "" }
];
