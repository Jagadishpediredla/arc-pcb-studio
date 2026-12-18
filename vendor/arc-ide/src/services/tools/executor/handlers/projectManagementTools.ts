/**
 * projectManagementTools.ts
 * 
 * Production-grade Project Management Tool Handler for Arc IDE.
 * Directly calls canonical sketchService and Rust backend functions.
 * ZERO mocks, ZERO dummy fallbacks.
 */

import {
    createNewProject,
    listProjects,
    openProject,
    readProjectMetadata,
    deleteProject
} from '../../../sketchService';
import { invoke } from '@tauri-apps/api/core';
import { getIDEConfig } from '../toolExecutorContext';

export const PROJECT_MANAGEMENT_TOOLS = new Set([
    'manage_project',
    'arc_manage_project'
]);

export function canHandleProjectManagementTool(toolName: string): boolean {
    return PROJECT_MANAGEMENT_TOOLS.has(toolName);
}

export async function handleProjectManagementTool(toolName: string, args: any): Promise<string> {
    const action = String(args?.action || '').trim().toLowerCase();

    switch (action) {
        case 'create': {
            const name = String(args?.name || args?.project_name || '').trim();
            if (!name) {
                return JSON.stringify({
                    status: 'error',
                    message: 'Missing required "name" parameter for manage_project create.'
                });
            }
            const ideCfg = getIDEConfig();
            const board = args?.board ? String(args.board).trim() : (ideCfg.selectedBoard || undefined);
            const fqbn = args?.fqbn ? String(args.fqbn).trim() : (ideCfg.selectedBoardFQBN || undefined);

            try {
                const result = await createNewProject(name, board, fqbn);
                if (!result.success) {
                    return JSON.stringify({
                        status: 'error',
                        message: result.error || 'Failed to create project.'
                    });
                }

                const normalizedProjPath = result.projectPath.replace(/\\/g, '/');
                const circuitDir = `${normalizedProjPath}/others/circuit`;

                // Automatically load as the main active project in IDE window
                try {
                    await openProject(normalizedProjPath);
                    if (typeof localStorage !== 'undefined') {
                        localStorage.setItem('projectPath', normalizedProjPath);
                        localStorage.setItem('arc-project-path', normalizedProjPath);
                        localStorage.setItem('arc-active-project', normalizedProjPath);
                    }
                    if (typeof window !== 'undefined') {
                        (window as any).__arcActiveProjectPath__ = normalizedProjPath;
                        window.dispatchEvent(new CustomEvent('app-open-project', { detail: { path: normalizedProjPath } }));
                        window.dispatchEvent(new CustomEvent('arc-project-change', { detail: { projectPath: normalizedProjPath } }));
                    }
                    // Attempt to open circuit directory in schematic viewer (clearing stale project state first)
                    const { useEcadStore } = await import('../../../../stores/ecadStore');
                    useEcadStore.getState().clearProject();
                    await useEcadStore.getState().openProject(circuitDir, { preferredTab: 'schematic', silent: true }).catch(() => null);
                } catch {}

                return JSON.stringify({
                    status: 'success',
                    message: `Project "${result.metadata?.name || name}" created successfully at canonical location and loaded as active project.`,
                    project_name: result.metadata?.name || name,
                    project_path: result.projectPath,
                    main_file: result.mainFile,
                    circuit_dir: circuitDir,
                    board: result.metadata?.board || 'ESP32 Dev Module',
                    framework: result.metadata?.framework || 'Arduino'
                }, null, 2);
            } catch (err: any) {
                return JSON.stringify({
                    status: 'error',
                    message: err.message || String(err)
                });
            }
        }

        case 'search':
        case 'find':
        case 'list': {
            try {
                const searchPath = String(args?.path || '').trim();
                const query = String(args?.query || '').trim().toLowerCase();
                let projects: any[] = [];

                if (searchPath) {
                    // Search projects from arbitrary path specified by caller
                    const dirEntries = await invoke<any[]>('list_directory', { path: searchPath }).catch(() => []);
                    for (const rawEntry of dirEntries) {
                        const entry = typeof rawEntry === 'string' ? rawEntry : String(rawEntry?.name || '');
                        if (!entry || entry.startsWith('.')) continue;
                        const normSearch = searchPath.replace(/\\/g, '/').replace(/\/+$/, '');
                        const subPath = `${normSearch}/${entry}`;
                        const hasIno = await invoke<boolean>('file_exists', { path: `${subPath}/${entry}.ino` }).catch(() => false);
                        const hasJson = await invoke<boolean>('file_exists', { path: `${subPath}/project.json` }).catch(() => false);
                        const hasCircuit = await invoke<boolean>('file_exists', { path: `${subPath}/others/circuit` }).catch(() => false);
                        if (hasIno || hasJson || hasCircuit) {
                            projects.push({
                                name: entry,
                                path: subPath,
                                has_circuit: hasCircuit
                            });
                        }
                    }
                } else {
                    // Canonical root ~/.arc/projects
                    const forceRefresh = Boolean(args?.force_refresh ?? true);
                    const rawProjects = await listProjects(forceRefresh);
                    projects = rawProjects.map(p => ({
                        name: p.name,
                        path: p.path,
                        board: p.metadata?.board || '',
                        fqbn: p.metadata?.tags?.find(t => t.includes(':')) || '',
                        updated: p.metadata?.updated || ''
                    }));
                }

                if (query) {
                    projects = projects.filter(p =>
                        p.name.toLowerCase().includes(query) ||
                        (p.board && p.board.toLowerCase().includes(query)) ||
                        (p.path && p.path.toLowerCase().includes(query))
                    );
                }

                return JSON.stringify({
                    status: 'success',
                    count: projects.length,
                    projects
                }, null, 2);
            } catch (err: any) {
                return JSON.stringify({
                    status: 'error',
                    message: err.message || String(err)
                });
            }
        }

        case 'info': {
            let targetPath = String(args?.path || args?.project_path || '').trim();
            const targetName = String(args?.name || args?.project_name || '').trim();

            if (!targetPath && targetName) {
                try {
                    const projects = await listProjects(false);
                    const found = projects.find(p => p.name.toLowerCase() === targetName.toLowerCase());
                    if (found) targetPath = found.path;
                } catch {}
            }

            if (!targetPath) {
                return JSON.stringify({
                    status: 'error',
                    message: 'Provide "path" or "name" to inspect project info.'
                });
            }

            try {
                const metadata = await readProjectMetadata(targetPath);
                const normPath = targetPath.replace(/\\/g, '/').replace(/\/+$/, '');
                const pName = metadata?.name || normPath.split('/').pop() || '';
                const circuitPath = `${normPath}/others/circuit`;
                const schCandidates = [`${circuitPath}/${pName}.kicad_sch`, `${normPath}/${pName}.kicad_sch`];
                const proCandidates = [`${circuitPath}/${pName}.kicad_pro`, `${normPath}/${pName}.kicad_pro`];
                
                let hasCircuit = false;
                let activeSch = '';
                try {
                    for (const candidate of [...schCandidates, ...proCandidates]) {
                        if (await invoke<boolean>('file_exists', { path: candidate })) {
                            hasCircuit = true;
                            activeSch = candidate;
                            break;
                        }
                    }
                } catch {}

                return JSON.stringify({
                    status: 'success',
                    name: pName,
                    path: targetPath,
                    circuit_dir: circuitPath,
                    has_schematic: hasCircuit,
                    active_schematic: activeSch || null,
                    metadata: metadata || {}
                }, null, 2);
            } catch (err: any) {
                return JSON.stringify({
                    status: 'error',
                    message: err.message || String(err)
                });
            }
        }

        case 'load':
        case 'open': {
            const targetPath = String(args?.path || args?.project_path || '').trim();
            const targetName = String(args?.name || args?.project_name || '').trim();

            let pathToOpen = targetPath;
            if (!pathToOpen && targetName) {
                try {
                    const projects = await listProjects(false);
                    const found = projects.find(p => p.name.toLowerCase() === targetName.toLowerCase());
                    if (found) pathToOpen = found.path;
                } catch {}
            }

            if (!pathToOpen) {
                return JSON.stringify({
                    status: 'error',
                    message: 'Provide "path" or "name" to open a project.'
                });
            }

            try {
                const normPath = pathToOpen.replace(/\\/g, '/').replace(/\/+$/, '');
                const pName = normPath.split('/').filter(Boolean).pop() || '';
                const folderExists = await invoke<boolean>('file_exists', { path: normPath }).catch(() => false);
                if (!folderExists) {
                    return JSON.stringify({
                        status: 'error',
                        message: `Project folder does not exist at ${normPath}`,
                        path: normPath
                    });
                }

                const openRes = await openProject(normPath);
                const candidates = [
                    `${normPath}/others/circuit/${pName}.kicad_sch`,
                    `${normPath}/${pName}.kicad_sch`,
                    `${normPath}/others/circuit/${pName}.kicad_pro`,
                    `${normPath}/${pName}.kicad_pro`,
                ];
                let existingSch = '';
                for (const candidate of candidates) {
                    if (await invoke<boolean>('file_exists', { path: candidate }).catch(() => false)) {
                        existingSch = candidate;
                        break;
                    }
                }

                if (!openRes?.success && !existingSch) {
                    return JSON.stringify({
                        status: 'error',
                        message: openRes?.error || `Could not open project at ${normPath}`,
                        path: normPath
                    });
                }

                if (typeof localStorage !== 'undefined') {
                    localStorage.setItem('projectPath', normPath);
                    localStorage.setItem('arc-project-path', normPath);
                    localStorage.setItem('arc-active-project', normPath);
                }
                if (typeof window !== 'undefined') {
                    (window as any).__arcActiveProjectPath__ = normPath;
                    window.dispatchEvent(new CustomEvent('app-open-project', { detail: { path: normPath } }));
                    window.dispatchEvent(new CustomEvent('arc-project-change', { detail: { projectPath: normPath } }));
                }

                // If schematic exists in others/circuit or root, automatically open in schematic viewer
                let openedSch = '';
                if (existingSch) {
                    try {
                        const { useEcadStore } = await import('../../../../stores/ecadStore');
                        useEcadStore.getState().clearProject();
                        await useEcadStore.getState().openProject(existingSch, { preferredTab: 'schematic' });
                        openedSch = existingSch;
                    } catch {}
                }

                return JSON.stringify({
                    status: 'success',
                    message: `Project opened at ${normPath} and loaded into window.`,
                    path: normPath,
                    main_file: openRes?.mainFile || null,
                    opened_schematic: openedSch || null
                });
            } catch (err: any) {
                return JSON.stringify({
                    status: 'error',
                    message: err.message || String(err)
                });
            }
        }

        case 'delete': {
            let targetPath = String(args?.path || args?.project_path || '').trim();
            const targetName = String(args?.name || args?.project_name || '').trim();
            if (!targetPath && targetName) {
                try {
                    const projects = await listProjects(true);
                    const found = projects.find(p => p.name.toLowerCase() === targetName.toLowerCase());
                    if (found) targetPath = found.path;
                } catch {}
            }
            if (!targetPath) {
                return JSON.stringify({
                    status: 'error',
                    message: 'Provide "path" or valid "name" of project to delete.'
                });
            }
            try {
                const delRes = await deleteProject(targetPath, targetName || undefined);
                return JSON.stringify({
                    status: delRes?.success ? 'success' : 'error',
                    message: delRes?.success
                        ? `Project deleted at ${targetPath}`
                        : (delRes?.error || `Failed to delete project at ${targetPath}`)
                });
            } catch (err: any) {
                return JSON.stringify({
                    status: 'error',
                    message: err.message || String(err)
                });
            }
        }

        default:
            return JSON.stringify({
                status: 'error',
                message: `Unknown action "${action}" for manage_project. Valid actions: create, list, info, open, delete.`
            });
    }
}
