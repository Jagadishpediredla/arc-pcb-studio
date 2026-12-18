/**
 * picoFirmwareContext.ts — Filtered Firmware Code Context for Pico ECAD Specialist
 *
 * Provides the Pico Agent with targeted project context:
 * - Active project root directory
 * - Main sketch (.ino) file path
 * - Explicit guidance: these are firmware C/C++ code files (not KiCad files)
 *   that the agent can read via read_file() to verify pin definitions,
 *   GPIO assignments, bus interfaces, and peripheral connections before
 *   synthesizing or wiring KiCad schematics and PCBs.
 */

export interface PicoFirmwareContextInfo {
    projectRoot: string;
    mainInoPath: string;
    contextBlock: string;
}

/**
 * Resolves the active project root path from arguments, window globals, or localStorage.
 */
export function resolveActiveProjectRoot(explicitPath?: string): string {
    if (explicitPath && typeof explicitPath === 'string' && explicitPath.trim()) {
        return explicitPath.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    }

    const g: any = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : {});
    const candidate = g.__arcActiveProjectPath__ || g.__ARC_WORKSPACE__;
    if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    }

    const storage = typeof localStorage !== 'undefined' ? localStorage : g.localStorage;
    if (storage) {
        const stored =
            storage.getItem('arc-active-project') ||
            storage.getItem('projectPath') ||
            storage.getItem('arc-project-path');
        if (stored && typeof stored === 'string' && stored.trim()) {
            return stored.trim().replace(/\\/g, '/').replace(/\/+$/, '');
        }
    }

    return '';
}

/**
 * Resolves the primary Arduino .ino sketch file path for a given project root.
 */
export function resolveMainInoPath(projectRoot: string, explicitIno?: string): string {
    if (explicitIno && typeof explicitIno === 'string' && explicitIno.trim()) {
        const cleanIno = explicitIno.trim().replace(/\\/g, '/');
        if (cleanIno.startsWith('/') || /^[a-zA-Z]:\//.test(cleanIno)) {
            return cleanIno;
        }
        return `${projectRoot}/${cleanIno.replace(/^\/+/, '')}`;
    }

    const normRoot = projectRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!normRoot) return '';

    // Standard Arduino convention: the main sketch file shares the project directory name
    const folderName = normRoot.split('/').filter(Boolean).pop() || 'sketch';
    return `${normRoot}/${folderName}.ino`;
}

/**
 * Builds the compact, filtered <firmware_code_context> XML block for Pico Agent.
 */
export function buildPicoFirmwareContextBlock(
    projectPath?: string,
    mainInoPath?: string
): string {
    const root = resolveActiveProjectRoot(projectPath);
    if (!root) return '';

    const inoFile = resolveMainInoPath(root, mainInoPath);

    const lines: string[] = [
        '<firmware_code_context>',
        `  project_root: "${root}"`,
        `  main_ino_file: "${inoFile}"`,
        '  notice: The above files are firmware C/C++ source code files belonging to the USER embedded project (NOT KiCad EDA files, and NOT Arc IDE internal host files).',
        '  directive: Inspect the user project firmware code on-demand via read_file() to verify how the code is developed, confirm pin configurations (pinMode, GPIO numbers, analog channels, SPI/I2C/UART buses), and check peripheral connections. Develop your KiCad schematic symbols, net labels, and footprint pinouts based on these firmware assignments instead of designing blindly. Never inspect or modify Arc IDE internal host codebase files.',
        '  identity_guard: If active project paths, target identity, or verification evidence conflict with your requested design, stop immediately, report the exact mismatch to the user, and request confirmation before modifying any files.',
        '</firmware_code_context>'
    ];

    return lines.join('\n');
}
