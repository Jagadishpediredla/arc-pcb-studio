/**
 * ArtifactManager - project specs + session-scoped artifact service.
 *
 * Canonical storage:
 * - Session artifacts: <project>/.adk/sessions/<chat-session-id>/chat_artifacts/
 * - Project spec artifacts: <project>/specs/
 */

import { invoke } from '@tauri-apps/api/core';
import { localADK } from './local_adk';

// ============================================================================
// TYPES
// ============================================================================

export type ArtifactType =
    | 'ARTIFACT_TYPE_TASK'
    | 'ARTIFACT_TYPE_IMPLEMENTATION_PLAN'
    | 'ARTIFACT_TYPE_HARDWARE_DESC'
    | 'ARTIFACT_TYPE_SYSTEM_SPEC'
    | 'ARTIFACT_TYPE_SOFTWARE_SPEC'
    | 'ARTIFACT_TYPE_WALKTHROUGH'
    | 'ARTIFACT_TYPE_BOM'
    | 'ARTIFACT_TYPE_CONNECTIONS'
    | 'ARTIFACT_TYPE_OTHER';

export interface ArtifactMetadata {
    artifactType: ArtifactType;
    summary: string;
    updatedAt: string;
    version: number;
}

export interface Artifact {
    name: string;
    content: string;
    metadata: ArtifactMetadata;
    path: string;
}

export interface ArtifactListItem {
    name: string;
    artifact_type: string;
    summary: string;
    updated_at: string;
    version: number;
}

export interface SessionInfo {
    id: string;
    projectRoot: string | null;
    projectName: string | null;
    createdAt: string;
}

// ============================================================================
// ARTIFACT MANAGER
// ============================================================================

export class ArtifactManager {
    private sessionId: string | null = null;
    private projectPath: string | null = null;

    /**
     * Set the current project path for context-aware artifacts
     */
    setProjectPath(path: string | null) {
        this.projectPath = path;
        if (path) {
            console.log('[ArtifactManager] Project path set:', path);
        }
    }

    /**
     * Get the current project path
     */
    getProjectPath(): string | null {
        return this.projectPath;
    }

    private getSafeProjectPath(overridePath?: string | null): string | null {
        const resolved = (overridePath ?? this.projectPath ?? '').trim();
        return resolved ? resolved : null;
    }

    getSessionRoot(projectPath: string, sessionId: string): string {
        // Always normalize to forward slashes — hardcoding \\ causes mixed-separator paths
        // when projectPath already uses / (e.g. from normalizePath() in the rest of the app).
        const normalized = projectPath.replace(/\\/g, '/').replace(/\/$/, '');
        return `${normalized}/.adk/sessions/${sessionId}`;
    }

    /**
     * Initialize the artifact manager for the current project/session.
     */
    async initialize(): Promise<string> {
        if (this.sessionId) {
            return this.sessionId;
        }
        return this.createSession();
    }

    /**
     * Get current session ID
     */
    getSessionId(): string | null {
        return this.sessionId;
    }

    /**
     * List all sessions with project binding metadata
     */
    async listSessions(projectPath?: string): Promise<SessionInfo[]> {
        try {
            return await invoke<SessionInfo[]>('artifact_list_sessions', {
                projectRoot: this.getSafeProjectPath(projectPath ?? null)
            });
        } catch (e) {
            console.error('[ArtifactManager] List sessions error:', e);
            return [];
        }
    }

    /**
     * Categorize sessions into Bound vs External
     */
    categorizeSessions(sessions: SessionInfo[], currentProjectRoot: string | null): { 
        bound: SessionInfo[], 
        otherProject: SessionInfo[],
        external: SessionInfo[] 
    } {
        const bound: SessionInfo[] = [];
        const otherProject: SessionInfo[] = [];
        const external: SessionInfo[] = [];

        const normalizedCurrent = currentProjectRoot?.replace(/\\/g, '/').toLowerCase();

        for (const session of sessions) {
            if (!session.projectRoot) {
                external.push(session);
            } else {
                const normalizedSession = session.projectRoot.replace(/\\/g, '/').toLowerCase();
                if (normalizedCurrent && normalizedSession === normalizedCurrent) {
                    bound.push(session);
                } else {
                    otherProject.push(session);
                }
            }
        }

        return { bound, otherProject, external };
    }

    /**
     * Switch to a different session
     */
    async switchSession(sessionId: string): Promise<void> {
        await this.bindToSession(sessionId);
        console.log('[ArtifactManager] Switched to session:', sessionId);
    }

    /**
     * Create a new session
     */
    async createSession(projectPath?: string, forcedSessionId?: string): Promise<string> {
        const resolvedProjectPath = this.getSafeProjectPath(projectPath ?? null);
        const sessionId = await invoke<string>('artifact_create_session', { 
            sessionId: forcedSessionId || null,
            projectRoot: resolvedProjectPath 
        });
        if (resolvedProjectPath) {
            await this.bindToProjectSession(resolvedProjectPath, sessionId);
        } else {
            this.sessionId = sessionId;
        }
        console.log('[ArtifactManager] Created new session:', sessionId);
        return sessionId;
    }

    async bindToProjectSession(projectPath: string, sessionId: string): Promise<void> {
        this.projectPath = projectPath;
        this.sessionId = sessionId;
    }

    async bindToSession(sessionId: string): Promise<void> {
        const path = this.getSafeProjectPath();
        if (path) {
            await this.bindToProjectSession(path, sessionId);
        } else {
            this.sessionId = sessionId;
        }
    }

    async deleteSession(sessionId: string, projectPath?: string): Promise<void> {
        await invoke('artifact_delete_session', {
            projectRoot: this.getSafeProjectPath(projectPath ?? null),
            sessionId,
        });
        if (this.sessionId === sessionId) {
            this.sessionId = null;
        }
    }

    async deleteProjectSessions(projectPath: string, sessionIds: string[]): Promise<void> {
        const unique = Array.from(new Set(sessionIds.filter(Boolean)));
        await Promise.allSettled(unique.map((sessionId) => this.deleteSession(sessionId, projectPath)));
    }

    /**
     * Determine storage strategy based on artifact type
     */
    private isProjectArtifact(type: string, name: string): boolean {
        return type === 'ARTIFACT_TYPE_HARDWARE_DESC' ||
            type === 'ARTIFACT_TYPE_SYSTEM_SPEC' ||
            type === 'ARTIFACT_TYPE_SOFTWARE_SPEC' ||
            type === 'ARTIFACT_TYPE_BOM' ||
            type === 'ARTIFACT_TYPE_CONNECTIONS' ||
            name === 'hardware_desc.md' ||
            name === 'system_spec.md' ||
            name === 'software_spec.md' ||
            name === 'bom_manager.md' ||
            name === 'connections_manager.json';
    }

    /**
     * List markdown artifacts stored for the active chat session.
     */
    async list(): Promise<ArtifactListItem[]> {
        if (!this.sessionId) {
            await this.initialize();
        }
        try {
            return await invoke<ArtifactListItem[]>('artifact_list', {
                projectRoot: this.getSafeProjectPath(),
                sessionId: this.sessionId
            });
        } catch (e) {
            console.error('[ArtifactManager] List session artifacts error:', e);
            return [];
        }
    }

    /**
     * Get a specific artifact (Routes to Session or Project)
     */
    async get(name: string): Promise<Artifact | null> {
        if (!this.sessionId) {
            await this.initialize();
        }

        // Check if it's a known project artifact
        const isProject = name === 'hardware_desc.md' || 
                         name === 'system_spec.md' || 
                         name === 'software_spec.md' ||
                         name === 'bom_manager.md' ||
                         name === 'connections_manager.json';

        if (isProject && this.projectPath) {
            try {
                // Normalize projectPath to forward slashes before joining.
                // Previously used raw \\ in template strings, creating mixed paths
                // like 'C:/project\\specs\\file.md' that confused file lookups.
                const normalizedRoot = this.projectPath.replace(/\\/g, '/').replace(/\/$/, '');
                const subDir = name === 'connections_manager.json' ? 'others/connections' : 'specs';
                const path = `${normalizedRoot}/${subDir}/${name}`;
                
                if (await localADK.fileExists(path)) {
                    const content = await localADK.readFile(path);
                    if (content) {
                        return {
                            name,
                            content,
                            path,
                            metadata: {
                                artifactType: 'ARTIFACT_TYPE_OTHER',
                                summary: 'Loaded from project',
                                updatedAt: new Date().toISOString(),
                                version: 1
                            }
                        };
                    }
                }
                return null;
            } catch (e) {
                return null;
            }
        }

        // Fallback to Session Storage
        try {
            return await invoke<Artifact>('artifact_get', {
                projectRoot: this.getSafeProjectPath(),
                sessionId: this.sessionId,
                name
            });
        } catch (e: any) {
            const errorMessage = String(e).toLowerCase();
            if (errorMessage.includes('not found') || errorMessage.includes('does not exist')) {
                return null;
            }
            console.error('[ArtifactManager] Get error:', e);
            return null;
        }
    }

    /**
     * Save an artifact (Routes to Session or Project)
     */
    async save(
        name: string,
        content: string,
        artifactType: ArtifactType = 'ARTIFACT_TYPE_OTHER',
        summary: string = ''
    ): Promise<number> {
        if (!this.sessionId) {
            await this.initialize();
        }

        // Check routing
        // Check routing
        if (this.isProjectArtifact(artifactType, name) && this.projectPath) {
            try {
                // Normalize projectPath to forward slashes before joining.
                const normalizedRoot = this.projectPath.replace(/\\/g, '/').replace(/\/$/, '');
                const subDir = name === 'connections_manager.json' ? 'others/connections' : 'specs';
                const targetDir = `${normalizedRoot}/${subDir}`;

                if (!(await localADK.fileExists(targetDir))) {
                    if (name === 'connections_manager.json') {
                        await localADK.createFile(`${normalizedRoot}/others`, 'folder');
                    }
                    await localADK.createFile(targetDir, 'folder');
                }

                const path = `${targetDir}/${name}`;
                await localADK.saveFile(path, content);
                console.log('[ArtifactManager] Saved project artifact:', path);
                window.dispatchEvent(new CustomEvent('artifact-updated', { detail: { name, sessionId: this.sessionId } }));
                return 1;
            } catch (e) {
                console.error('[ArtifactManager] Save project artifact error:', e);
                throw e;
            }
        }

        // Default: Session Storage
        try {
            const version = await invoke<number>('artifact_save', {
                projectRoot: this.getSafeProjectPath(),
                sessionId: this.sessionId,
                name,
                content,
                artifactType,
                summary
            });
            console.log('[ArtifactManager] Saved session artifact:', name, 'v' + version);
            window.dispatchEvent(new CustomEvent('artifact-updated', { detail: { name, sessionId: this.sessionId } }));
            return version;
        } catch (e) {
            console.error('[ArtifactManager] Save session artifact error:', e);
            throw e;
        }
    }

    /**
     * Delete an artifact
     */
    async delete(name: string): Promise<void> {
        if (!this.sessionId) {
            await this.initialize();
        }

        // Check routing (Project types)
        const isProject = name === 'hardware_desc.md' || 
                         name === 'system_spec.md' || 
                         name === 'software_spec.md' ||
                         name === 'bom_manager.md' ||
                         name === 'connections_manager.json';

        if (isProject && this.projectPath) {
            try {
                const normalizedRoot = this.projectPath.replace(/\\/g, '/').replace(/\/$/, '');
                const subDir = name === 'connections_manager.json' ? 'others/connections' : 'specs';
                const path = `${normalizedRoot}/${subDir}/${name}`;
                await localADK.deleteFile(path);
                console.log('[ArtifactManager] Deleted project artifact:', path);
                return;
            } catch (e) {
                console.error('[ArtifactManager] Delete project artifact error:', e);
            }
        }

        // Session Storage
        try {
            await invoke('artifact_delete', {
                projectRoot: this.getSafeProjectPath(),
                sessionId: this.sessionId,
                name
            });
            console.log('[ArtifactManager] Deleted session artifact:', name);
        } catch (e) {
            console.error('[ArtifactManager] Delete error:', e);
            throw e;
        }
    }

    // ========================================================================
    // VERSION HISTORY (ADK-Style)
    // ========================================================================

    /**
     * List all versions of an artifact
     */
    async listVersions(name: string): Promise<number[]> {
        if (!this.sessionId) {
            await this.initialize();
        }
        // Local files don't support versioning yet
        if (this.isProjectArtifact('ARTIFACT_TYPE_OTHER', name) && this.projectPath) {
            return [1];
        }

        try {
            return await invoke<number[]>('artifact_list_versions', {
                projectRoot: this.getSafeProjectPath(),
                sessionId: this.sessionId,
                name
            });
        } catch (e) {
            console.error('[ArtifactManager] List versions error:', e);
            return [];
        }
    }

    /**
     * Get a specific version of an artifact
     */
    async getVersion(name: string, version: number): Promise<string | null> {
        if (!this.sessionId) {
            await this.initialize();
        }

        // Local files don't support versioning yet, just return current
        if (this.isProjectArtifact('ARTIFACT_TYPE_OTHER', name) && this.projectPath) {
            const artifact = await this.get(name);
            return artifact ? artifact.content : null;
        }

        try {
            return await invoke<string>('artifact_get_version', {
                projectRoot: this.getSafeProjectPath(),
                sessionId: this.sessionId,
                name,
                version
            });
        } catch (e) {
            console.error('[ArtifactManager] Get version error:', e);
            return null;
        }
    }

    /**
     * Rollback an artifact to a specific version
     * Returns the new version number after rollback
     */
    async rollback(name: string, version: number): Promise<number> {
        if (!this.sessionId) {
            await this.initialize();
        }

        if (this.isProjectArtifact('ARTIFACT_TYPE_OTHER', name) && this.projectPath) {
            console.warn('[ArtifactManager] Rollback not supported for local project files');
            return 1;
        }

        try {
            const newVersion = await invoke<number>('artifact_rollback', {
                projectRoot: this.getSafeProjectPath(),
                sessionId: this.sessionId,
                name,
                version
            });
            console.log('[ArtifactManager] Rolled back:', name, 'to v' + version, '=> v' + newVersion);
            return newVersion;
        } catch (e) {
            console.error('[ArtifactManager] Rollback error:', e);
            throw e;
        }
    }

    // ========================================================================
    // CONVENIENCE METHODS (ADK-Style)
    // ========================================================================

    /**
     * Save a task checklist artifact
     */
    async saveTask(content: string, summary: string = 'Current task checklist'): Promise<number> {
        return this.save('task.md', content, 'ARTIFACT_TYPE_TASK', summary);
    }

    /**
     * Save an implementation plan artifact
     */
    async saveImplementationPlan(content: string, summary: string = 'Implementation plan'): Promise<number> {
        return this.save('implementation_plan.md', content, 'ARTIFACT_TYPE_IMPLEMENTATION_PLAN', summary);
    }

    async saveWalkthrough(content: string, summary: string = 'Walkthrough and validation notes'): Promise<number> {
        return this.save('walkthrough.md', content, 'ARTIFACT_TYPE_WALKTHROUGH', summary);
    }

    async ensureSessionScaffold(projectName: string = 'Project'): Promise<void> {
        if (!this.sessionId) {
            await this.initialize();
        }
        const existing = await this.list();
        const existingNames = new Set(existing.map((item) => item.name.toLowerCase()));
        const missing = [
            { name: 'task.md', type: 'ARTIFACT_TYPE_TASK' as ArtifactType, summary: 'Current task checklist', content: `# Task Checklist - ${projectName}

- [ ] Define the current goal
- [ ] Execute the task
- [ ] Verify the outcome
` },
            { name: 'implementation_plan.md', type: 'ARTIFACT_TYPE_IMPLEMENTATION_PLAN' as ArtifactType, summary: 'Implementation plan', content: `# Implementation Plan - ${projectName}

> This file is maintained per chat session.
` },
            { name: 'walkthrough.md', type: 'ARTIFACT_TYPE_WALKTHROUGH' as ArtifactType, summary: 'Walkthrough and validation notes', content: `# Walkthrough - ${projectName}

> This file is maintained per chat session.
` },
        ];

        for (const artifact of missing) {
            if (!existingNames.has(artifact.name.toLowerCase())) {
                await this.save(artifact.name, artifact.content, artifact.type, artifact.summary);
            }
        }
    }

    /**
     * Get task artifact
     */
    async getTask(): Promise<Artifact | null> {
        return this.get('task.md');
    }

    /**
     * Get implementation plan artifact
     */
    async getImplementationPlan(): Promise<Artifact | null> {
        return this.get('implementation_plan.md');
    }

    // ========================================================================
    // HARDWARE & SYSTEM SPEC ARTIFACTS (Project Context)
    // ========================================================================

    /**
     * Save hardware description artifact
     * Contains: Board info, components, wiring, pins
     */
    async saveHardwareDesc(content: string, summary: string = 'Hardware configuration'): Promise<number> {
        return this.save('hardware_desc.md', content, 'ARTIFACT_TYPE_HARDWARE_DESC', summary);
    }

    /**
     * Save system specification artifact
     * Contains: Project purpose, goals, features, architecture
     */
    async saveSystemSpec(content: string, summary: string = 'System specification'): Promise<number> {
        return this.save('system_spec.md', content, 'ARTIFACT_TYPE_SYSTEM_SPEC', summary);
    }

    /**
     * Save software specification artifact
     * Contains: Libraries, algorithms, data structures, implementation details
     */
    async saveSoftwareSpec(content: string, summary: string = 'Software specification'): Promise<number> {
        return this.save('software_spec.md', content, 'ARTIFACT_TYPE_SOFTWARE_SPEC', summary);
    }

    /**
     * Get hardware description artifact
     */
    async getHardwareDesc(): Promise<Artifact | null> {
        return this.get('hardware_desc.md');
    }

    /**
     * Get system specification artifact
     */
    async getSystemSpec(): Promise<Artifact | null> {
        return this.get('system_spec.md');
    }

    /**
     * Get software specification artifact
     */
    async getSoftwareSpec(): Promise<Artifact | null> {
        return this.get('software_spec.md');
    }

    /**
     * Save BOM manager artifact
     */
    async saveBOM(content: string, summary: string = 'Bill of Materials'): Promise<number> {
        return this.save('bom_manager.md', content, 'ARTIFACT_TYPE_BOM', summary);
    }

    /**
     * Save connections manager artifact
     */
    async saveConnections(content: string, summary: string = 'Hardware Connections'): Promise<number> {
        return this.save('connections_manager.json', content, 'ARTIFACT_TYPE_CONNECTIONS', summary);
    }

    /**
     * Get BOM manager artifact
     */
    async getBOM(): Promise<Artifact | null> {
        return this.get('bom_manager.md');
    }

    /**
     * Get connections manager artifact
     */
    async getConnections(): Promise<Artifact | null> {
        return this.get('connections_manager.json');
    }

    /**
     * Get context for AI agent - list of current artifacts
     */
    async getAgentContext(): Promise<string> {
        const artifacts = await this.list();

        if (artifacts.length === 0) {
            return 'No artifacts in current session.';
        }

        const projectContext = this.projectPath ? ` (Project: ${this.projectPath})` : '';

        return `Current Artifacts (Session: ${this.sessionId})${projectContext}:\n` +
            artifacts.map(a => `- ${a.name}: ${a.summary || 'No summary'} (v${a.version})${a.artifact_type === 'PROJECT_FILE' ? ' [Local]' : ''}`).join('\n');
    }
}

// ============================================================================
// SINGLETON INSTANCE
// ============================================================================

export const artifactManager = new ArtifactManager();

export default artifactManager;

