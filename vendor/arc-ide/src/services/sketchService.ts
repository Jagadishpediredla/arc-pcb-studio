/**
 * Project Service - Management of Arc IDE projects.
 *
 * Canonical project layout:
 *   ~/.arc/projects/<ProjectName>/
 *   - project.json
 *   - <ProjectName>.ino
 *   - src/
 *   - modules/
 *   - specs/
 *   - tests/
 *   - build/history/
 *   - .adk/config.json
 */

import { invoke } from '@tauri-apps/api/core';

export interface ProjectMetadata {
    name: string;
    created: string;
    updated: string;
    board: string;
    framework: string;
    description: string;
    version: string;
    ide: string;
    tags: string[];
}

export interface NewProjectResult {
    success: boolean;
    projectPath: string;
    mainFile: string;
    metadata?: ProjectMetadata;
    error?: string;
}

const DEFAULT_PROJECT_TEMPLATE = `/*
 * Project: {{PROJECT_NAME}}
 * Created: {{CREATED_DATE}}
 */

// Built-in LED pin (Pin 13 on Arduino Uno/Nano, Pin 2 on ESP32/ESP8266)
#ifndef LED_BUILTIN
#define LED_BUILTIN 2
#endif

void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.begin(115200);
}

void loop() {
  digitalWrite(LED_BUILTIN, HIGH);
  delay(1000);
  digitalWrite(LED_BUILTIN, LOW);
  delay(1000);
}
`;

function generateProjectName(): string {
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const now = new Date();
    const month = months[now.getMonth()];
    const day = now.getDate().toString();
    const suffix = String.fromCharCode(97 + (now.getHours() * 60 + now.getMinutes()) % 26);
    return `Project_${month}${day}${suffix}`;
}

async function joinPath(...segments: string[]): Promise<string> {
    try {
        const joined = await invoke<string>('join_paths', { segments });
        return joined.replace(/\\/g, '/');
    } catch {
        return segments.join('/').replace(/\\/g, '/');
    }
}

async function safeFileExists(path: string): Promise<boolean> {
    try {
        return await invoke<boolean>('file_exists', { path });
    } catch {
        return false;
    }
}

export function isPlausibleFqbn(fqbn?: string | null): boolean {
    if (!fqbn || typeof fqbn !== 'string') return false;
    const trimmed = fqbn.trim();
    if (!trimmed) return false;
    const parts = trimmed.split(':');
    if (parts.length < 3) return false;
    const [vendor, arch, board] = parts;
    if (!vendor || !arch || !board) return false;
    if (vendor.toLowerCase() === 'invalid' || board.toLowerCase() === 'test' && vendor.toLowerCase() === 'invalid') {
        return false;
    }
    return true;
}

export function getBaseFqbn(fqbn?: string | null): string {
    if (!fqbn || typeof fqbn !== 'string') return '';
    const parts = fqbn.trim().split(':');
    return parts.length >= 3 ? parts.slice(0, 3).join(':') : fqbn.trim();
}

export function resolveKnownFQBN(boardNameOrFqbn?: string, fallbackName?: string): string {
    const trimmed = typeof boardNameOrFqbn === 'string' ? boardNameOrFqbn.trim() : '';
    if (isPlausibleFqbn(trimmed)) return trimmed;
    if (!trimmed || trimmed.includes(':')) {
        if (fallbackName && fallbackName.trim() && !fallbackName.includes(':')) {
            return resolveKnownFQBN(fallbackName);
        }
        return 'arduino:avr:uno';
    }

    const lower = trimmed.toLowerCase();
    if (lower.includes('esp32-s3') || lower.includes('esp32s3')) return 'esp32:esp32:esp32s3';
    if (lower.includes('esp32-c3') || lower.includes('esp32c3')) return 'esp32:esp32:esp32c3';
    if (lower.includes('esp32')) return 'esp32:esp32:esp32';
    if (lower.includes('uno')) return 'arduino:avr:uno';
    if (lower.includes('nano')) return 'arduino:avr:nano';
    if (lower.includes('mega')) return 'arduino:avr:mega';
    if (lower.includes('esp8266') || lower.includes('nodemcu')) return 'esp8266:esp8266:nodemcuv2';
    if (lower.includes('pico') || lower.includes('rp2040')) return 'rp2040:rp2040:rpipico';
    if (lower.includes('stm32')) return 'STMicroelectronics:stm32:GenF1';
    if (lower.includes('leonardo')) return 'arduino:avr:leonardo';

    return 'arduino:avr:uno';
}

export interface BoardSummary {
    name: string;
    fqbn: string;
}

export function isSelectableBoardName(name?: string | null): boolean {
    if (!name || typeof name !== 'string') return false;
    const trimmed = name.trim();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase();
    return lower !== 'select board' && lower !== 'no board selected';
}

export function findInstalledBoard(
    boards: BoardSummary[],
    fqbn?: string | null,
    boardName?: string | null,
): BoardSummary | undefined {
    if (!boards.length) return undefined;

    if (isPlausibleFqbn(fqbn)) {
        const base = getBaseFqbn(fqbn).toLowerCase();
        const exact = boards.find(b => getBaseFqbn(b.fqbn).toLowerCase() === base);
        if (exact) return exact;
    }

    if (isSelectableBoardName(boardName)) {
        const target = boardName!.trim().toLowerCase();
        const exactName = boards.find(b => b.name.trim().toLowerCase() === target);
        if (exactName) return exactName;

        const partialName = boards.find(
            b => b.name.trim().toLowerCase().includes(target) || target.includes(b.name.trim().toLowerCase()),
        );
        if (partialName) return partialName;

        const inferredFqbn = getBaseFqbn(resolveKnownFQBN(boardName!)).toLowerCase();
        if (inferredFqbn) {
            const byInferred = boards.find(b => getBaseFqbn(b.fqbn).toLowerCase() === inferredFqbn);
            if (byInferred) return byInferred;
        }
    }

    return undefined;
}

export function resolveValidBoardSelection(
    boardName?: string | null,
    fqbn?: string | null,
    installedBoards: BoardSummary[] = [],
): { boardName: string; fqbn: string } {
    const cleanName = isSelectableBoardName(boardName) ? boardName!.trim() : '';

    if (installedBoards.length > 0) {
        const matched = findInstalledBoard(installedBoards, fqbn, cleanName);
        if (matched) {
            const resolvedFqbn = isPlausibleFqbn(fqbn) && getBaseFqbn(fqbn).toLowerCase() === getBaseFqbn(matched.fqbn).toLowerCase()
                ? fqbn!.trim()
                : matched.fqbn;
            return {
                boardName: cleanName || matched.name,
                fqbn: resolvedFqbn,
            };
        }
    }

    if (isPlausibleFqbn(fqbn)) {
        return {
            boardName: cleanName || 'ESP32 Dev Module',
            fqbn: fqbn!.trim(),
        };
    }

    const fallbackName = cleanName || 'ESP32 Dev Module';
    return {
        boardName: fallbackName,
        fqbn: resolveKnownFQBN(fallbackName),
    };
}

export function sanitizeBoardMemoryRegistry(
    rawMemory: Record<string, any>,
    installedBoards: BoardSummary[] = [],
): { memory: Record<string, any>; changed: boolean } {
    const next: Record<string, any> = { ...rawMemory };
    let changed = false;

    for (const [portKey, entry] of Object.entries(rawMemory)) {
        if (!entry || typeof entry !== 'object') {
            delete next[portKey];
            changed = true;
            continue;
        }

        const entryFqbn = typeof entry.fqbn === 'string' ? entry.fqbn.trim() : '';
        const entryName = typeof entry.boardName === 'string' ? entry.boardName.trim() : '';
        const matched = installedBoards.length > 0 ? findInstalledBoard(installedBoards, entryFqbn, entryName) : undefined;
        const fqbnInstalled = matched ? getBaseFqbn(entryFqbn).toLowerCase() === getBaseFqbn(matched.fqbn).toLowerCase() : true;

        if (!isPlausibleFqbn(entryFqbn) || (installedBoards.length > 0 && !fqbnInstalled)) {
            if (isSelectableBoardName(entryName)) {
                const repaired = resolveValidBoardSelection(entryName, undefined, installedBoards);
                next[portKey] = {
                    ...entry,
                    boardName: repaired.boardName,
                    fqbn: repaired.fqbn,
                };
            } else {
                delete next[portKey];
            }
            changed = true;
        }
    }

    return { memory: next, changed };
}

export async function createNewProject(
    customName?: string,
    selectedBoard?: string,
    selectedFQBN?: string,
): Promise<NewProjectResult> {
    try {
        const projectName = (customName || generateProjectName())
            .trim()
            .replace(/\s+/g, '_')
            .replace(/[\\/:*?"<>|]/g, '_');

        // ALWAYS use the canonical projects root — never a project subfolder
        const sketchbookPath = await invoke<string>('get_managed_projects_root');
        if (!sketchbookPath) {
            throw new Error('Could not resolve sketchbook path from backend');
        }

        const projectRoot = await joinPath(sketchbookPath, projectName);
        const srcDir = await joinPath(projectRoot, 'src');
        const specsDir = await joinPath(projectRoot, 'specs');
        const othersDir = await joinPath(projectRoot, 'others');
        const panelsDir = await joinPath(othersDir, 'control_panels');
        const connectionsDir = await joinPath(othersDir, 'connections');
        const circuitDir = await joinPath(othersDir, 'circuit');
        const threeDDir = await joinPath(othersDir, '3d');
        const threeDModelsDir = await joinPath(threeDDir, 'models');
        const threeDEnclosuresDir = await joinPath(threeDDir, 'enclosures');
        const officeDir = await joinPath(othersDir, 'office');
        const officeSheetsDir = await joinPath(officeDir, 'sheets');
        const officeDocsDir = await joinPath(officeDir, 'docs');
        const officeSlidesDir = await joinPath(officeDir, 'slides');
        const officePdfDir = await joinPath(officeDir, 'pdf');
        const docDir = await joinPath(othersDir, 'doc');
        const modulesDir = await joinPath(othersDir, 'modules');
        const testsDir = await joinPath(othersDir, 'tests');
        const buildDir = await joinPath(projectRoot, 'build');
        const buildHistoryDir = await joinPath(buildDir, 'history');
        const adkDir = await joinPath(projectRoot, '.adk');

        const exists = await safeFileExists(projectRoot);
        if (exists) {
            throw new Error(`Project "${projectName}" already exists at ${projectRoot}`);
        }

        for (const dir of [
            projectRoot,
            srcDir,
            specsDir,
            othersDir,
            panelsDir,
            connectionsDir,
            circuitDir,
            threeDDir,
            threeDModelsDir,
            threeDEnclosuresDir,
            officeDir,
            officeSheetsDir,
            officeDocsDir,
            officeSlidesDir,
            officePdfDir,
            docDir,
            modulesDir,
            testsDir,
            buildDir,
            buildHistoryDir,
            adkDir,
        ]) {
            await invoke('create_directory', { path: dir });
        }

        const now = new Date().toISOString();
        const metadata: ProjectMetadata = {
            name: projectName,
            created: now,
            updated: now,
            board: selectedBoard || '',
            framework: 'Arduino',
            description: '',
            version: '1.0.0',
            ide: 'Arc IDE',
            tags: [],
        };

        await invoke('write_file', {
            path: await joinPath(projectRoot, 'project.json'),
            content: JSON.stringify(metadata, null, 2),
        });

        const mainFile = await joinPath(projectRoot, `${projectName}.ino`);
        await invoke('write_file', {
            path: mainFile,
            content: DEFAULT_PROJECT_TEMPLATE
                .replace(/{{PROJECT_NAME}}/g, projectName)
                .replace(/{{CREATED_DATE}}/g, new Date().toISOString().split('T')[0]),
        });

        await invoke('write_file', {
            path: await joinPath(specsDir, 'hardware_desc.md'),
            content: [
                `# Hardware Description - ${projectName}`,
                '',
                '## Target Board',
                `- Board: ${selectedBoard || 'Unspecified'}`,
                '- Framework: Arduino',
                '',
                '## GPIO Assignments',
                '| Pin | Function | Notes |',
                '|-----|----------|-------|',
                '| 2   | LED      | Built-in |',
                '',
            ].join('\n'),
        });

        await invoke('write_file', {
            path: await joinPath(specsDir, 'system_spec.md'),
            content: [
                `# System Specification - ${projectName}`,
                '',
                '## Overview',
                'Project created with Arc IDE.',
                '',
                '## Features',
                '- [ ] Define project behavior',
                '',
                '## Architecture',
                `- Main loop in ${projectName}.ino`,
                '',
            ].join('\n'),
        });

        // specs/software_spec.md — AI uses this to understand software architecture
        await invoke('write_file', {
            path: await joinPath(specsDir, 'software_spec.md'),
            content: [
                `# Software Specification - ${projectName}`,
                '',
                '## Libraries',
                '| Library | Version | Purpose |',
                '|---------|---------|---------|',
                '| Arduino | built-in | Core framework |',
                '',
                '## State Machine',
                '- State: IDLE',
                '',
                '## Communication',
                '- Protocol: Serial (115200 baud)',
                '',
            ].join('\n'),
        });

        // specs/bom_manager.md — Bill of Materials SSOT
        await invoke('write_file', {
            path: await joinPath(specsDir, 'bom_manager.md'),
            content: [
                `# Bill of Materials - ${projectName}`,
                '',
                '| Component | Part Number | Quantity | Status |',
                '|-----------|-------------|----------|--------|',
                `| ${selectedBoard || 'MCU Board'} | ${selectedBoard || 'Unspecified'} | 1 | Already Have |`,
                '',
            ].join('\n'),
        });

        // others/connections/connections_manager.json — Circuit Netlist SSOT
        await invoke('write_file', {
            path: await joinPath(connectionsDir, 'connections_manager.json'),
            content: JSON.stringify({
                _legend: 'cmps=Components, nets=Connections, name=Name, iconName=Icon, pins=Grouped Pins (pwr, gnd, data, gpio), wid=Width, hgt=Height, col=Color, shp=Shape',
                cmps: [],
                nets: [],
            }, null, 2),
        });

        // others/circuit/kicad.json — Bidirectional KiCad Schematic IR (arc-kicad-v2)
        await invoke('write_file', {
            path: await joinPath(circuitDir, 'kicad.json'),
            content: JSON.stringify({
                $schema: 'arc-kicad-v2',
                project: projectName,
                title: projectName,
                paper: 'A3',
                sch_file: `${projectName}.kicad_sch`,
                power_flags: [],
                blocks: [],
            }, null, 2) + '\n',
        });

        // others/control_panels/control_panel.html — Primary USBP Control Panel SSOT
        await invoke('write_file', {
            path: await joinPath(panelsDir, 'control_panel.html'),
            content: `<!DOCTYPE html>
<html lang="en" data-arc-theme-aware>
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${projectName} Control Panel</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background-color: var(--arc-surface-0);
      color: var(--arc-text-1);
      font-family: var(--arc-font-sans, -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif);
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      padding: 24px;
      -webkit-font-smoothing: antialiased;
    }
    .header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 24px; }
    .title-group { display: flex; align-items: center; gap: 10px; }
    .status-dot { width: 8px; height: 8px; border-radius: 50%; background-color: var(--arc-success); }
    .project-name { font-size: 16px; font-weight: 600; color: var(--arc-text-1); letter-spacing: -0.2px; }
    .card {
      background-color: var(--arc-surface-2);
      border: none;
      border-radius: var(--arc-radius-card, 12px);
      padding: 36px 24px;
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      box-shadow: var(--arc-card-shadow);
      max-width: 520px;
      margin: 48px auto 0;
    }
    .icon-wrapper {
      width: 52px;
      height: 52px;
      border-radius: 12px;
      background-color: var(--arc-primary-soft);
      display: flex;
      align-items: center;
      justify-content: center;
      margin-bottom: 18px;
    }
    .icon-wrapper svg { width: 26px; height: 26px; color: var(--arc-primary); }
    .card-title { font-size: 16px; font-weight: 600; color: var(--arc-text-1); margin-bottom: 8px; letter-spacing: -0.2px; }
    .card-subtitle { font-size: 13px; color: var(--arc-text-2); line-height: 1.5; margin-bottom: 24px; max-width: 380px; }
    .ask-btn {
      background-color: var(--arc-primary);
      color: var(--arc-on-primary);
      border: none;
      border-radius: var(--arc-radius-control, 8px);
      padding: 10px 22px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      transition: background-color 0.15s ease, transform 0.12s ease;
      box-shadow: var(--arc-card-shadow);
    }
    .ask-btn:hover { background-color: var(--arc-primary-hover); }
    .ask-btn:active { transform: translateY(1px); }
  </style>
</head>
<body>
  <div class="header">
    <div class="title-group">
      <div class="status-dot"></div>
      <span class="project-name">${projectName}</span>
    </div>
  </div>
  <div class="card">
    <div class="icon-wrapper">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect>
        <line x1="8" y1="21" x2="16" y2="21"></line>
        <line x1="12" y1="17" x2="12" y2="21"></line>
      </svg>
    </div>
    <div class="card-title">Control Panel</div>
    <div class="card-subtitle">Generate interactive controls, gauges, and telemetry for ${projectName}</div>
    <button class="ask-btn" onclick="requestControlPanel()">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
      </svg>
      Build Panel
    </button>
  </div>
  <script>
    function requestControlPanel() {
      const prompt = 'Build the control panel for this project following the control_panel skill and USBP protocol.';
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'arc-agent-prompt', prompt: prompt }, '*');
      }
      try {
        window.dispatchEvent(new CustomEvent('arc-agent-prompt', { detail: { prompt } }));
      } catch (e) {}
    }
  </script>
</body>
</html>`,
        });

        // Create .gitkeep files to ensure empty directories are tracked in Git without README clutter.
        const gitKeepContent = '# Git placeholder to track empty directory\n';
        for (const emptyDir of [modulesDir, testsDir, docDir]) {
            await invoke('write_file', {
                path: await joinPath(emptyDir, '.gitkeep'),
                content: gitKeepContent,
            });
        }

        await invoke('write_file', {
            path: await joinPath(adkDir, 'config.json'),
            content: JSON.stringify({
                selectedBoard: selectedBoard || '',
                selectedBoardFQBN: (selectedFQBN && selectedFQBN.includes(':')) ? selectedFQBN : resolveKnownFQBN(selectedBoard),
                selectedBoardName: selectedBoard || '',
                selectedPort: '',
                baudRate: 115200,
                activeFile: mainFile,
                target: {
                    board: selectedBoard || '',
                    port: '',
                    baudRate: 115200,
                },
            }, null, 2),
        });

        projectMetaCache.delete(normalizeProjectMetaKey(projectRoot));
        invalidateProjectListCache();
        console.log(`[ProjectService] Created project: ${projectName} at ${projectRoot}`);

        try {
            await invoke<string>('git_init', { projectPath: projectRoot });
            await invoke<string>('git_commit', {
                projectPath: projectRoot,
                message: `Initial commit: ${projectName}`,
            });
            console.log('[ProjectService] Git repository initialized with initial commit');
        } catch (gitErr) {
            console.warn('[ProjectService] Git init failed (non-fatal):', gitErr);
        }

        return { success: true, projectPath: projectRoot, mainFile, metadata };
    } catch (error: any) {
        console.error('[ProjectService] Failed to create project:', error);
        return {
            success: false,
            projectPath: '',
            mainFile: '',
            error: error.message || 'Failed to create project',
        };
    }
}

const projectMetaCache = new Map<string, { data: ProjectMetadata | null; timestamp: number }>();
const projectMetaInflight = new Map<string, Promise<ProjectMetadata | null>>();
const PROJECT_META_TTL_MS = 5 * 60 * 1000;

function normalizeProjectMetaKey(projectPath: string): string {
    return (projectPath || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export async function readProjectMetadata(projectPath: string): Promise<ProjectMetadata | null> {
    const key = normalizeProjectMetaKey(projectPath);
    if (!key) return null;

    const cached = projectMetaCache.get(key);
    const ttl = cached?.data ? PROJECT_META_TTL_MS : 30_000;
    if (cached && (Date.now() - cached.timestamp < ttl)) {
        return cached.data;
    }

    const inflight = projectMetaInflight.get(key);
    if (inflight) {
        return inflight;
    }

    const req = (async () => {
        try {
            const metaPath = await joinPath(projectPath, 'project.json');
            const content = await invoke<string>('read_file', { path: metaPath });
            const parsed = JSON.parse(content) as ProjectMetadata;
            projectMetaCache.set(key, { data: parsed, timestamp: Date.now() });
            return parsed;
        } catch {
            projectMetaCache.set(key, { data: null, timestamp: Date.now() });
            return null;
        } finally {
            if (projectMetaInflight.get(key) === req) {
                projectMetaInflight.delete(key);
            }
        }
    })();

    projectMetaInflight.set(key, req);
    return req;
}

export async function updateProjectMetadata(
    projectPath: string,
    updates: Partial<ProjectMetadata>,
): Promise<boolean> {
    try {
        const existing = await readProjectMetadata(projectPath);
        if (!existing) {
            return false;
        }

        // Check if any actual values changed before updating the timestamp and writing to disk
        const hasChanges = Object.entries(updates).some(([key, value]) => {
            const k = key as keyof ProjectMetadata;
            if (Array.isArray(value)) {
                return JSON.stringify(value) !== JSON.stringify(existing[k]);
            }
            return existing[k] !== value;
        });

        if (!hasChanges) {
            return true; // No-op success
        }

        const merged: ProjectMetadata = {
            ...existing,
            ...updates,
            updated: new Date().toISOString(),
        };

        await invoke('write_file', {
            path: await joinPath(projectPath, 'project.json'),
            content: JSON.stringify(merged, null, 2),
        });
        projectMetaCache.set(normalizeProjectMetaKey(projectPath), { data: merged, timestamp: Date.now() });
        invalidateProjectListCache();
        return true;
    } catch {
        return false;
    }
}

export async function openProject(
    folderPath: string,
): Promise<{ success: boolean; mainFile?: string; metadata?: ProjectMetadata | null; error?: string }> {
    try {
        const normFolderPath = folderPath.replace(/\\/g, '/').replace(/\/+$/, '');
        const folderName = normFolderPath.split('/').filter(Boolean).pop();
        const projectName = folderName || 'sketch';
        const metadata = await readProjectMetadata(normFolderPath);

        const canonicalMain = await joinPath(normFolderPath, `${projectName}.ino`);
        if (await safeFileExists(canonicalMain)) {
            return { success: true, mainFile: canonicalMain, metadata };
        }

        const rootFiles = await invoke<string[]>('list_directory', { path: folderPath }).catch(() => []);
        const rootIno = rootFiles.find(file => file.endsWith('.ino'));
        if (rootIno) {
            return { success: true, mainFile: await joinPath(folderPath, rootIno), metadata };
        }

        return { success: false, error: 'No valid .ino file found in project root' };
    } catch (error: any) {
        return { success: false, error: error.message };
    }
}

let projectListCache: {
    data: { name: string; path: string; modified: number; metadata: ProjectMetadata | null }[];
    timestamp: number;
} | null = null;
let projectListInflight: Promise<{ name: string; path: string; modified: number; metadata: ProjectMetadata | null }[]> | null = null;

export function invalidateProjectListCache(): void {
    projectListCache = null;
    projectListInflight = null;
}

/**
 * Permanently deletes a project folder from disk and invalidates cached project lists.
 */
export async function deleteProject(
    projectPath: string,
    projectName?: string
): Promise<{ success: boolean; error?: string }> {
    try {
        if (!projectPath || projectPath === '/' || projectPath.trim().length < 3) {
            return { success: false, error: 'Invalid project path' };
        }

        const resolvedName = (
            projectName ||
            projectPath.replace(/\\/g, '/').split('/').filter(Boolean).pop() ||
            ''
        ).trim();

        // 1. Invalidate caches immediately
        projectMetaCache.delete(normalizeProjectMetaKey(projectPath));
        invalidateProjectListCache();

        // 2. Delete the project folder and all its contents on disk via Tauri delete_file
        await invoke('delete_file', { path: projectPath });

        // 3. Clear active project state if deleting current active project
        try {
            if (typeof window !== 'undefined') {
                const normTarget = projectPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
                const currentActive =
                    localStorage.getItem('arc-project-path') ||
                    localStorage.getItem('projectPath') ||
                    (window as any).__arcActiveProjectPath__;
                if (
                    currentActive &&
                    currentActive.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === normTarget
                ) {
                    localStorage.removeItem('projectPath');
                    localStorage.removeItem('arc-project-path');
                    (window as any).__arcActiveProjectPath__ = null;
                }
            }
        } catch {}

        // 4. Notify all subsystems that this project was deleted
        if (typeof window !== 'undefined') {
            window.dispatchEvent(
                new CustomEvent('arc:project-deleted', {
                    detail: { projectId: resolvedName, projectPath },
                })
            );
            window.dispatchEvent(
                new CustomEvent('app-delete-project', {
                    detail: { name: resolvedName, path: projectPath },
                })
            );
        }

        return { success: true };
    } catch (error: any) {
        console.error('[ProjectService] Failed to delete project:', error);
        return { success: false, error: error?.message || String(error) };
    }
}

export async function listProjects(forceRefresh = false): Promise<{
    name: string;
    path: string;
    modified: number;
    metadata?: ProjectMetadata | null;
}[]> {
    if (!forceRefresh && projectListCache && (Date.now() - projectListCache.timestamp < 15000)) {
        return projectListCache.data;
    }
    if (!forceRefresh && projectListInflight) {
        return projectListInflight;
    }

    projectListInflight = (async () => {
        try {
            // Always use the canonical projects root — no fallbacks
            const sketchbookPath = await invoke<string>('get_managed_projects_root');
            const entries = await invoke<{ name: string; type: 'file' | 'folder' }[]>(
                'expand_folder',
                { path: sketchbookPath },
            );

            // STRICT filter: only non-hidden folders
            const projectFolders = entries.filter(
                entry => entry.type === 'folder' && !entry.name.startsWith('.')
            );

            // Concurrent read using Promise.all (eliminates sequential waterfall & duplicate file checks)
            const results = await Promise.all(
                projectFolders.map(async (entry) => {
                    const projectPath = await joinPath(sketchbookPath, entry.name);
                    const metadata = await readProjectMetadata(projectPath);
                    const effectiveMeta: ProjectMetadata = metadata || {
                        name: entry.name,
                        created: '',
                        updated: '',
                        board: '',
                        framework: 'Arduino',
                        description: '',
                        version: '1.0.0',
                        ide: 'Arc IDE',
                        tags: [],
                    };
                    return { name: entry.name, path: projectPath, modified: 0, metadata: effectiveMeta };
                })
            );

            const validProjects = results.filter(Boolean) as {
                name: string;
                path: string;
                modified: number;
                metadata: ProjectMetadata | null;
            }[];

            // Always ensure the active project (if open in editor or stored in localStorage) is included
            try {
                const activePath = (typeof window !== 'undefined' && ((window as any).__arcActiveProjectPath__ || localStorage.getItem('arc-project-path') || localStorage.getItem('projectPath'))) || '';
                if (activePath) {
                    const normActive = activePath.replace(/\\/g, '/').replace(/\/+$/, '');
                    const activeName = normActive.split('/').filter(Boolean).pop();
                    if (activeName && !validProjects.some(p => p.name === activeName || p.path.replace(/\\/g, '/').toLowerCase() === normActive.toLowerCase()) && await safeFileExists(normActive)) {
                        const activeMeta = await readProjectMetadata(normActive).catch(() => null);
                        validProjects.unshift({
                            name: activeName,
                            path: normActive,
                            modified: 0,
                            metadata: activeMeta || {
                                name: activeName,
                                created: '',
                                updated: '',
                                board: '',
                                framework: 'Arduino',
                                description: '',
                                version: '1.0.0',
                                ide: 'Arc IDE',
                                tags: [],
                            },
                        });
                    }
                }
            } catch (err) {
                console.warn('[ProjectService] Active project inclusion check failed:', err);
            }

            projectListCache = { data: validProjects, timestamp: Date.now() };
            return validProjects;
        } catch (error) {
            console.error('[ProjectService] Failed to list projects:', error);
            return [];
        } finally {
            projectListInflight = null;
        }
    })();

    return projectListInflight;
}

export function getDefaultSketchTemplate(): string {
    return DEFAULT_PROJECT_TEMPLATE;
}
