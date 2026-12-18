/**
 * Project Memory Store — Unified Storage Layer (Native Rust Tauri + Persistent Web/Test Fallback)
 *
 * Manages `<project_root>/.adk/memory/` via `src-tauri/src/project_memory/` with
 * automatic fallback via `memorySearchFallback.ts` outside Tauri.
 */

import { invoke } from '@tauri-apps/api/core';
import {
    fallbackList,
    fallbackRead,
    fallbackSearch,
    getFallbackBucket,
    normalizeProjectKey,
    normalizeRelPath,
    persistFallbackBucket,
} from './memorySearchFallback';
import { redactSecrets, sanitizeSlug } from './secretRedactor';

export interface MemoryEntry {
    path: string;
    entry_type: 'file' | 'directory';
    size_bytes: number;
    modified_ms: number;
}

export interface ListMemoriesResponse {
    path?: string | null;
    entries: MemoryEntry[];
    next_cursor?: string | null;
    truncated: boolean;
}

export interface ReadMemoryResponse {
    path: string;
    start_line_number: number;
    total_lines: number;
    content: string;
    truncated: boolean;
}

export type SearchMatchMode =
    | { type: 'any' }
    | { type: 'all_on_same_line' }
    | { type: 'all_within_lines'; line_count: number };

export interface MemorySearchMatch {
    path: string;
    match_line_number: number;
    content_start_line_number: number;
    content: string;
    matched_queries: string[];
}

export interface SearchMemoriesResponse {
    queries: string[];
    match_mode: SearchMatchMode;
    path?: string | null;
    matches: MemorySearchMatch[];
    next_cursor?: string | null;
    truncated: boolean;
}

export interface StageOneRecord {
    sessionId: string;
    rolloutFilename: string;
    rolloutSlug: string;
    rawMemory: string;
    summaryPreview: string;
    contentHash: string;
    sourceMessageCount: number;
    sourceUpdatedAt: number;
    generatedAt: number;
    usageCount: number;
    lastUsageAt?: number;
}

export interface ArchiveRecord {
    path: string;
    sessionId: string;
    sequence: number;
    createdAt: number;
    messageCount: number;
    estimatedTokens: number;
    summary: string;
}

export interface ProjectMemoryState {
    version: number;
    projectRoot: string;
    lastPhase2At: number;
    lastPhase2Fingerprint: string;
    sessions: Record<string, StageOneRecord>;
    archives: ArchiveRecord[];
}

function isTauriRuntime(): boolean {
    if (typeof window === 'undefined') return false;
    return Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
}

export class ProjectMemoryStore {
    async list(
        projectRoot: string,
        options?: { path?: string; cursor?: string; maxResults?: number }
    ): Promise<ListMemoriesResponse> {
        if (!projectRoot?.trim()) {
            return { path: options?.path ?? null, entries: [], next_cursor: null, truncated: false };
        }
        if (isTauriRuntime()) {
            try {
                return await invoke<ListMemoriesResponse>('project_memory_list', {
                    projectRoot,
                    path: options?.path ?? null,
                    cursor: options?.cursor ?? null,
                    maxResults: options?.maxResults ?? null,
                });
            } catch (err) {
                console.warn('[ProjectMemoryStore] Tauri list failed, using fallback:', err);
            }
        }
        return fallbackList(projectRoot, options);
    }

    async read(
        projectRoot: string,
        path: string,
        options?: { lineOffset?: number; maxLines?: number; maxChars?: number }
    ): Promise<ReadMemoryResponse | null> {
        if (!projectRoot?.trim() || !path?.trim()) return null;
        if (isTauriRuntime()) {
            try {
                return await invoke<ReadMemoryResponse>('project_memory_read', {
                    projectRoot,
                    path,
                    lineOffset: options?.lineOffset ?? 1,
                    maxLines: options?.maxLines ?? null,
                    maxChars: options?.maxChars ?? null,
                });
            } catch {
                return null;
            }
        }
        return fallbackRead(projectRoot, path, options);
    }

    async search(
        projectRoot: string,
        options: {
            queries: string[];
            matchMode?: SearchMatchMode;
            path?: string;
            cursor?: string;
            contextLines?: number;
            caseSensitive?: boolean;
            normalized?: boolean;
            maxResults?: number;
        }
    ): Promise<SearchMemoriesResponse> {
        const mode: SearchMatchMode = options.matchMode || { type: 'any' };
        if (!projectRoot?.trim() || !options.queries?.length) {
            return { queries: options.queries || [], match_mode: mode, path: options.path ?? null, matches: [], next_cursor: null, truncated: false };
        }
        if (isTauriRuntime()) {
            try {
                return await invoke<SearchMemoriesResponse>('project_memory_search', {
                    projectRoot,
                    queries: options.queries,
                    matchMode: mode,
                    path: options.path ?? null,
                    cursor: options.cursor ?? null,
                    contextLines: options.contextLines ?? 2,
                    caseSensitive: options.caseSensitive ?? false,
                    normalized: options.normalized ?? false,
                    maxResults: options.maxResults ?? 25,
                });
            } catch (err) {
                console.warn('[ProjectMemoryStore] Tauri search failed, using fallback:', err);
            }
        }
        return fallbackSearch(projectRoot, options);
    }

    async writeFile(
        projectRoot: string,
        relPath: string,
        content: string,
        createOnly = false
    ): Promise<string> {
        const safeRel = normalizeRelPath(relPath);
        if (isTauriRuntime()) {
            return await invoke<string>('project_memory_write_file', {
                projectRoot,
                relPath: safeRel,
                content,
                createOnly,
            });
        }
        const bucket = getFallbackBucket(projectRoot);
        if (createOnly && bucket.has(safeRel)) {
            throw new Error(`Memory file '${safeRel}' already exists`);
        }
        bucket.set(safeRel, { content, modifiedMs: Date.now() });
        persistFallbackBucket(projectRoot, bucket);
        return safeRel;
    }

    async deleteFile(projectRoot: string, relPath: string): Promise<boolean> {
        const safeRel = normalizeRelPath(relPath);
        if (isTauriRuntime()) {
            return await invoke<boolean>('project_memory_delete_file', {
                projectRoot,
                relPath: safeRel,
            });
        }
        const bucket = getFallbackBucket(projectRoot);
        const existed = bucket.delete(safeRel);
        if (existed) persistFallbackBucket(projectRoot, bucket);
        return existed;
    }

    async readState(projectRoot: string): Promise<ProjectMemoryState> {
        const res = await this.read(projectRoot, 'state.json', { maxChars: 120_000 });
        if (res?.content) {
            try {
                const parsed = JSON.parse(res.content);
                return {
                    version: 1,
                    projectRoot: normalizeProjectKey(projectRoot),
                    lastPhase2At: Number(parsed.lastPhase2At || 0),
                    lastPhase2Fingerprint: String(parsed.lastPhase2Fingerprint || ''),
                    sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
                    archives: Array.isArray(parsed.archives) ? parsed.archives : [],
                };
            } catch {
                // Reset corrupt state cleanly
            }
        }
        return {
            version: 1,
            projectRoot: normalizeProjectKey(projectRoot),
            lastPhase2At: 0,
            lastPhase2Fingerprint: '',
            sessions: {},
            archives: [],
        };
    }

    async writeState(projectRoot: string, state: ProjectMemoryState): Promise<void> {
        await this.writeFile(projectRoot, 'state.json', JSON.stringify(state, null, 2), false);
    }

    async readMemorySummary(projectRoot: string): Promise<string> {
        const res = await this.read(projectRoot, 'memory_summary.md', { maxChars: 16_000 });
        return res?.content?.trim() || '';
    }

    async writeMemorySummary(projectRoot: string, content: string): Promise<void> {
        const safeContent = redactSecrets(content).trim();
        await this.writeFile(projectRoot, 'memory_summary.md', safeContent + '\n', false);
    }

    async appendAdHocNote(
        projectRoot: string,
        title: string,
        content: string,
        tags: string[] = []
    ): Promise<string> {
        const now = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const ts = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}T${pad(now.getUTCHours())}-${pad(now.getUTCMinutes())}-${pad(now.getUTCSeconds())}`;
        const slug = sanitizeSlug(title, 'note');
        const suffix = Math.random().toString(36).slice(2, 6);
        const relPath = `extensions/ad_hoc/notes/${ts}-${slug}-${suffix}.md`;

        const safeTitle = redactSecrets(title.trim());
        const safeBody = redactSecrets(content.trim());
        const tagLine = tags.length > 0 ? `\nTags: ${tags.join(', ')}\n` : '\n';
        const markdown = `# ${safeTitle}\nCreated: ${now.toISOString()}${tagLine}\n${safeBody}\n`;

        return await this.writeFile(projectRoot, relPath, markdown, true);
    }

    async saveCompactionArchive(params: {
        projectRoot: string;
        sessionId: string;
        messages: Array<{ role: string; content: string; timestamp?: number; toolCalls?: string[] }>;
        estimatedTokens: number;
        summaryHeadline: string;
    }): Promise<ArchiveRecord | null> {
        if (!params.projectRoot?.trim() || params.messages.length === 0) return null;

        const state = await this.readState(params.projectRoot);
        const safeSession = sanitizeSlug(params.sessionId, 'session');
        const existingForSession = state.archives.filter(a => a.sessionId === params.sessionId);
        const sequence = existingForSession.length + 1;
        const seqStr = String(sequence).padStart(3, '0');
        const ts = Date.now();
        const relPath = `archives/${safeSession}/chunk_${seqStr}_${ts}.md`;

        const header = [
            `# Archived Uncompressed Conversation Span`,
            `- Session ID: ${params.sessionId}`,
            `- Archive Chunk: #${sequence}`,
            `- Archived At: ${new Date(ts).toISOString()}`,
            `- Messages Archived: ${params.messages.length}`,
            `- Estimated Tokens: ~${params.estimatedTokens}`,
            `- Summary: ${redactSecrets(params.summaryHeadline).slice(0, 220)}`,
            '',
            '---',
            '',
        ].join('\n');

        const body = params.messages.map((m, idx) => {
            const roleLabel = m.role.toUpperCase();
            const timeLabel = m.timestamp ? ` (${new Date(m.timestamp).toISOString()})` : '';
            const toolsLine = m.toolCalls && m.toolCalls.length > 0 ? `\nTools: ${m.toolCalls.join(', ')}` : '';
            const safeText = redactSecrets(m.content || '').trim();
            return `## [${idx + 1}] ${roleLabel}${timeLabel}${toolsLine}\n\n${safeText}`;
        }).join('\n\n---\n\n');

        await this.writeFile(params.projectRoot, relPath, header + body + '\n', false);

        const record: ArchiveRecord = {
            path: relPath,
            sessionId: params.sessionId,
            sequence,
            createdAt: ts,
            messageCount: params.messages.length,
            estimatedTokens: params.estimatedTokens,
            summary: redactSecrets(params.summaryHeadline).slice(0, 220),
        };

        state.archives.push(record);
        if (state.archives.length > 100) {
            state.archives = state.archives.slice(-100);
        }
        await this.writeState(params.projectRoot, state);
        return record;
    }
}

export const projectMemoryStore = new ProjectMemoryStore();
