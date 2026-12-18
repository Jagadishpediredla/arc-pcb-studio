import { invoke } from '@tauri-apps/api/core';
import { DataSessionStats, RhaiAnalysisResult } from '../../types';
import { isTauri, activeMonitorState, getCompatStorage, formatAutoCommitMessage } from './adkCommon';
import { serialService } from '../SerialService';

export const adkToolsVcs = {
    manageSerial: async (params: {
        action: string;
        port?: string;
        baud_rate?: number;
        duration_ms?: number;
        delay_ms?: number;
        max_lines?: number;
        data?: any;
        description?: string;
    }): Promise<string> => {
        const action = params.action.toLowerCase();
        const port = params.port;
        const baud = params.baud_rate || 115200;

        if (action === 'write') {
            if (!port) return 'Error: Port required for write';
            const data = String(params.data || '');
            if (!serialService.isActive(port)) {
                await serialService.connect(port, baud, 'agent-tool');
                activeMonitorState.set(port, baud);
            }
            const ok = await serialService.send(data, port, {
                source: 'agent',
                lineEnding: 'auto',
                dedupeWindowMs: 80
            });
            return ok ? `OK: Sent '${data}' to ${port}` : `Error: Failed to send '${data}' to ${port}`;
        }

        if (action === 'read') {
            if (!port) return 'Error: Port required for read';
            const duration = params.duration_ms || 5000;
            const delay = params.delay_ms || 0;

            if (!serialService.isActive(port)) {
                await serialService.connect(port, baud, 'agent-tool');
                activeMonitorState.set(port, baud);
            }

            if (delay > 0) await new Promise((r) => setTimeout(r, delay));

            // Non-destructive monotonic cursor read so Serial Monitor & Control Panel never lose lines.
            const cursor = serialService.getReadCursor(port);
            await new Promise((r) => setTimeout(r, duration));

            const { lines } = serialService.readSince(cursor, port);
            const sliced = lines.slice(-(params.max_lines || 100));
            return sliced.length > 0 ? sliced.join('\n') : '(No data captured)';
        }

        return `Unknown serial action: ${action}`;
    },

    sendMonitor: async (port: string, data: string): Promise<boolean> => {
        try {
            if (!serialService.isActive(port)) {
                await serialService.connect(port, 115200, 'agent-tool');
                activeMonitorState.set(port, 115200);
            }
            return await serialService.send(data, port, {
                source: 'agent',
                lineEnding: 'auto',
                dedupeWindowMs: 80
            });
        } catch {
            return false;
        }
    },

    saveBuildArtifact: async (
        sketchPath: string,
        boardFQBN: string,
        boardName: string,
        compileOutput: string,
        success: boolean,
        projectPath?: string
    ): Promise<any> => {
        if (!isTauri) return null;
        try {
            return await invoke('save_build_artifact', {
                sketchPath,
                projectPath: projectPath || null,
                boardFqbn: boardFQBN,
                boardName,
                compileOutput,
                success
            });
        } catch (e) {
            return null;
        }
    },

    listBuildArtifacts: async (projectPath?: string): Promise<any[]> => {
        if (!isTauri) return [];
        try {
            return await invoke<any[]>('list_build_artifacts', { projectPath: projectPath || null });
        } catch (e) {
            return [];
        }
    },

    flashBuildArtifact: async (
        artifactId: string,
        port: string,
        projectPath?: string
    ): Promise<{ success: boolean; stdout: string; stderr: string }> => {
        if (!isTauri) return { success: false, stdout: '', stderr: 'Not in Tauri environment' };
        try {
            return await invoke('flash_build_artifact', { artifactId, port, projectPath: projectPath || null });
        } catch (e) {
            return { success: false, stdout: '', stderr: String(e) };
        }
    },

    flashBinary: async (port: string, binPath: string, board?: string): Promise<{ success: boolean; log?: string }> => {
        if (!isTauri) return { success: false, log: 'Not in Tauri environment' };
        try {
            return await invoke<{ success: boolean; log?: string }>('flash_binary', { port, binPath, board: board || null });
        } catch (e: any) {
            console.error('[ADK] flashBinary error:', e);
            return { success: false, log: String(e) };
        }
    },

    getDataRoot: async (_projectRoot?: string): Promise<any | null> => null,
    createDataSession: async (_args: any): Promise<any | null> => null,
    startDataSession: async (_args: any, _projectRoot?: string): Promise<any | null> => null,
    stopDataSession: async (_sessionId: string, _projectRoot?: string): Promise<boolean> => false,
    renameDataSession: async (_sessionId: string, _newName: string, _projectRoot?: string): Promise<boolean> => false,
    exportDataSessionParquet: async (_sessionId: string, _projectRoot?: string): Promise<string | null> => null,
    deleteDataSession: async (_sessionId: string, _projectRoot?: string): Promise<boolean> => false,
    listDataSessionFiles: async (_sessionId: string, _projectRoot?: string): Promise<any[]> => [],
    importDataCsvSession: async (_args: { projectRoot: string; name: string; csvPath: string }): Promise<any | null> => null,
    listDataSessions: async (_projectRoot?: string): Promise<any[]> => [],
    getDataSessionStats: async (_sessionId: string, _projectRoot?: string): Promise<DataSessionStats | null> => null,
    getDataSessionSamples: async (_sessionId: string, _projectRoot?: string, _limit: number = 1000): Promise<any[]> => [],
    runDataRhaiScript: async (_sessionId: string, _script: string, _projectRoot?: string): Promise<RhaiAnalysisResult | null> => null,
    getDataPythonEnv: async (): Promise<any | null> => null,
    runDataPythonScript: async (_sessionId: string, _script: string, _projectRoot?: string): Promise<any | null> => null,

    initArtifactSession: async (): Promise<string | null> => {
        if (!isTauri) return null;
        try {
            const projectRoot = getCompatStorage('projectPath') || '';
            if (!projectRoot) return null;
            return await invoke<string>('artifact_create_session', { projectRoot });
        } catch (e) {
            return null;
        }
    },

    saveArtifact: async (name: string, content: string, type: string, summary: string): Promise<boolean> => {
        if (!isTauri) return false;
        try {
            const projectRoot = getCompatStorage('projectPath') || '';
            const sessionId = getCompatStorage('activeSessionId') || '';
            await invoke('artifact_save', { projectRoot, sessionId, name, content, artifactType: type, summary });
            return true;
        } catch (e) {
            return false;
        }
    },

    vcsAutoCommit: async (
        projectPath: string,
        userMessage: string
    ): Promise<{ success: boolean; snapshotId?: string; committed?: boolean; changedFiles?: string[]; error?: string }> => {
        if (!isTauri || !projectPath) {
            return { success: false, error: 'Not in Tauri environment or no project path' };
        }
        const commitMessage = formatAutoCommitMessage(userMessage);
        try {
            const hasRepo = await invoke<boolean>('git_is_repo', { projectPath }).catch(() => false);
            if (!hasRepo) {
                await invoke<string>('git_init', { projectPath }).catch(() => {});
                await invoke<string>('git_commit', {
                    projectPath,
                    message: 'Initial commit (Arc IDE)'
                }).catch(() => {});
            }
            const statusResult = await invoke<{ path: string; status: string }[]>('git_status', { projectPath });
            const hasChanges = statusResult && statusResult.length > 0;
            const changedFiles = statusResult.map((entry) => entry.path);
            if (hasChanges) {
                const commitHash = await invoke<string>('git_commit', {
                    projectPath,
                    message: commitMessage
                });
                return { success: true, snapshotId: commitHash, committed: true, changedFiles };
            } else {
                try {
                    const res = await adkToolsVcs.runShellCommand(`git -C "${projectPath}" commit --allow-empty -m "${commitMessage}"`);
                    if (res.success) {
                        const headHash = await invoke<string>('git_head', { projectPath });
                        return { success: true, snapshotId: headHash, committed: true, changedFiles: [] };
                    } else {
                        const headHash = await invoke<string>('git_head', { projectPath });
                        return { success: true, snapshotId: headHash, committed: false, changedFiles: [] };
                    }
                } catch {
                    const headHash = await invoke<string>('git_head', { projectPath });
                    return { success: true, snapshotId: headHash, committed: false, changedFiles: [] };
                }
            }
        } catch (e: any) {
            return { success: false, error: String(e) };
        }
    },

    copyPath: async (src: string, dest: string): Promise<boolean> => {
        if (!isTauri) return false;
        try {
            await invoke('copy_file', { from: src, to: dest });
            return true;
        } catch (e) {
            console.error('[ADK] copyPath error:', e);
            return false;
        }
    },

    osZip: async (sourcePath: string, outputPath: string): Promise<boolean> => {
        if (!isTauri) return false;
        try {
            await invoke('os_zip', { sourcePath, outputPath });
            return true;
        } catch (e) {
            return false;
        }
    },

    osUnzip: async (zipPath: string, outputDir: string): Promise<boolean> => {
        if (!isTauri) return false;
        try {
            await invoke('os_unzip', { zipPath, outputDir });
            return true;
        } catch (e) {
            return false;
        }
    },

    runShellCommand: async (command: string, cwd?: string, timeoutMs?: number, shell?: string): Promise<any> => {
        const isWin = typeof navigator !== 'undefined'
            ? navigator.platform?.startsWith('Win')
            : (typeof process !== 'undefined' && process.platform === 'win32');
        const hasPowerShellSyntax = /\$(?:[a-zA-Z_]|\{[^}]+\})|\b(?:Get|Set|New|Remove|Test|Start|Stop|Select-Object|Where-Object|ForEach-Object)\b|-(?:eq|ne|gt|lt|ge|le|match|notmatch|like|notlike)\b/i.test(command);
        const effectiveShell = shell || (isWin ? (hasPowerShellSyntax ? 'powershell' : 'cmd') : undefined);

        if (!isTauri) {
            if (typeof process !== 'undefined' && process.versions?.node) {
                try {
                    let cp: any;
                    if (typeof (process as any).getBuiltinModule === 'function') {
                        cp = (process as any).getBuiltinModule('child_process');
                    }
                    if (!cp && (process as any).mainModule?.require) {
                        cp = (process as any).mainModule.require('child_process');
                    }
                    if (!cp) {
                        const cpMod = await import('node:child_process');
                        cp = (cpMod as any).default || cpMod;
                    }
                    const stdout = cp.execSync(command, { cwd: cwd || undefined, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: timeoutMs || undefined });
                    return { success: true, stdout, stderr: '' };
                } catch (e: any) {
                    return {
                        success: false,
                        stdout: e?.stdout ? String(e.stdout) : '',
                        stderr: e?.stderr ? String(e.stderr) : (e?.message || String(e))
                    };
                }
            }
            return { success: false, stdout: '', stderr: 'Not in Tauri' };
        }
        try {
            return await invoke('run_shell_command', { 
                command, 
                cwd: cwd || null, 
                timeout_ms: timeoutMs || null,
                shell: effectiveShell || null
            });
        } catch (e) {
            return { success: false, stdout: '', stderr: String(e) };
        }
    },

    webChunker: {
        searchAndChunk: async (query: string, options?: any): Promise<any> => {
            const { searchAndChunk } = await import('../webChunker');
            return searchAndChunk(query, options);
        }
    }
};
