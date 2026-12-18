/**
 * vizTypeResolver.ts — Deterministic Visualization Engine Routing
 *
 * Resolves the target rendering engine from explicit `spec.type` aliases
 * or structural payload inspection (e.g. CIR v1 schematics with `c`/`n`
 * arrays or named-net dictionaries that omit a `type` field), preventing
 * silent misrouting to dummy waveform fallbacks.
 */

export type ResolvedVizType =
    | 'circuit'
    | 'waveform'
    | 'pinout'
    | 'pid'
    | 'simulation'
    | 'system'
    | 'unknown';

const EXPLICIT_TYPE_MAP: Record<string, ResolvedVizType> = {
    circuit: 'circuit',
    wiring: 'circuit',
    schematic: 'circuit',
    cir: 'circuit',
    netlist: 'circuit',
    pcb: 'circuit',
    connections: 'circuit',
    waveform: 'waveform',
    protocol: 'waveform',
    timing: 'waveform',
    oscilloscope: 'waveform',
    logic: 'waveform',
    signal: 'waveform',
    pinout: 'pinout',
    pins: 'pinout',
    mcu: 'pinout',
    pid: 'pid',
    control: 'pid',
    simulation: 'simulation',
    sim: 'simulation',
    system: 'system',
    architecture: 'system',
    diagram: 'system',
    block: 'system',
};

function isObjectOrArray(val: unknown): boolean {
    return val !== null && typeof val === 'object';
}

export function resolveVizType(spec: Record<string, any> | null | undefined): ResolvedVizType {
    if (!spec || typeof spec !== 'object') return 'unknown';

    const rawType = typeof spec.type === 'string' ? spec.type.trim().toLowerCase() : '';
    if (rawType) {
        if (EXPLICIT_TYPE_MAP[rawType]) {
            return EXPLICIT_TYPE_MAP[rawType];
        }
        if (
            rawType.includes('circuit') ||
            rawType.includes('schematic') ||
            rawType.includes('wiring') ||
            rawType.startsWith('cir') ||
            rawType.includes('netlist')
        ) {
            return 'circuit';
        }
        if (rawType.includes('wave') || rawType.includes('timing') || rawType.includes('protocol')) {
            return 'waveform';
        }
        if (rawType.includes('pin')) return 'pinout';
        if (rawType.includes('pid') || rawType.includes('control')) return 'pid';
        if (rawType.includes('sim')) return 'simulation';
        if (rawType.includes('system') || rawType.includes('arch')) return 'system';
    }

    // Structural inference when `type` is omitted or non-standard:
    // CIR v1 & standard circuit schematics (`connections_manager.json`)
    if (
        Array.isArray(spec.c) ||
        isObjectOrArray(spec.n) ||
        Array.isArray(spec.cmps) ||
        Array.isArray(spec.components) ||
        isObjectOrArray(spec.nets) ||
        Array.isArray(spec.connections) ||
        Array.isArray(spec.wiring) ||
        Array.isArray(spec.buses)
    ) {
        return 'circuit';
    }

    if (
        Array.isArray(spec.signals) ||
        Array.isArray(spec.traces) ||
        (typeof spec.protocol === 'string' && spec.protocol.trim().length > 0)
    ) {
        return 'waveform';
    }

    if (Array.isArray(spec.pins)) {
        return 'pinout';
    }

    if (Array.isArray(spec.layers)) {
        return 'system';
    }

    if (
        typeof spec.kp === 'number' ||
        typeof spec.ki === 'number' ||
        typeof spec.kd === 'number' ||
        typeof spec.setpoint === 'number'
    ) {
        return 'pid';
    }

    if (typeof spec.simType === 'string' && spec.simType.trim().length > 0) {
        return 'simulation';
    }

    return 'unknown';
}
