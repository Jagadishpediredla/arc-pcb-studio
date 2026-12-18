import { invoke } from '@tauri-apps/api/core';

// ─── Types ───────────────────────────────────────────────────

export interface KnowledgeItem {
    id: string;
    project_id: string;
    title: string;
    content: string;
    tags: string[];
    source: 'auto' | 'manual';
    created_at: number;
    updated_at: number;
}

// ─── Constants ───────────────────────────────────────────────

/** Max tokens for the KI summary block injected into the LLM prompt */
const MAX_KI_SUMMARY_TOKENS = 200;
/** Approximate chars per token */
const CHARS_PER_TOKEN = 4;
const MAX_KI_SUMMARY_CHARS = MAX_KI_SUMMARY_TOKENS * CHARS_PER_TOKEN;

const VECTOR_SEARCH_TIMEOUT_MS = 400;
const VECTOR_SEARCH_BACKOFF_MS = 15_000;
const RUST_MEMORY_CACHE_TTL_MS = 15_000;
const RUST_LIST_CHUNKS_TIMEOUT_MS = 1_200;

// ─── KnowledgeItemStore ──────────────────────────────────────

const inMemoryKIs = new Map<string, KnowledgeItem>();

function checkHasTauri(): boolean {
    return typeof window !== 'undefined' && Boolean(
        (window as any).__TAURI__?.core?.invoke ||
        (window as any).__TAURI_INTERNALS__?.invoke ||
        (window as any).__TAURI__?.invoke
    );
}

export class KnowledgeItemStore {
    private rustMemoryCache: KnowledgeItem[] | null = null;
    private rustMemoryCacheAt = 0;
    private rustMemoryInflight: Promise<KnowledgeItem[]> | null = null;
    private vectorSearchBlockedUntil = 0;

    /** Invalidate cached Rust memory chunks after local mutations. */
    public invalidateCache(): void {
        this.rustMemoryCache = null;
        this.rustMemoryCacheAt = 0;
    }

    /** Reset all in-memory state (for unit tests). */
    public resetForTesting(): void {
        inMemoryKIs.clear();
        this.rustMemoryCache = null;
        this.rustMemoryCacheAt = 0;
        this.rustMemoryInflight = null;
        this.vectorSearchBlockedUntil = 0;
    }

    private async fetchRustMemories(projectId: string): Promise<KnowledgeItem[]> {
        if (!checkHasTauri()) return [];

        const now = Date.now();
        if (this.rustMemoryCache !== null && now - this.rustMemoryCacheAt < RUST_MEMORY_CACHE_TTL_MS) {
            return this.rustMemoryCache.map(item => ({ ...item, project_id: projectId }));
        }

        if (!this.rustMemoryInflight) {
            this.rustMemoryInflight = (async () => {
                let timeoutId: ReturnType<typeof setTimeout> | undefined;
                try {
                    const listPromise = invoke<any[]>('list_chunks');
                    listPromise.catch(() => {});
                    const timeoutPromise = new Promise<never>((_, reject) => {
                        timeoutId = setTimeout(() => reject(new Error('list_chunks timeout')), RUST_LIST_CHUNKS_TIMEOUT_MS);
                    });
                    const chunks = await Promise.race([listPromise, timeoutPromise]);
                    const memoryChunks = (chunks || []).filter(c =>
                        c.kind === 'memory' ||
                        c.current_path === '__memory__.txt' ||
                        (typeof c.qualified_symbol === 'string' && c.qualified_symbol.startsWith('memory:'))
                    );
                    const mapped: KnowledgeItem[] = memoryChunks.map(c => ({
                        id: c.chunk_uid,
                        project_id: projectId,
                        title: c.symbol,
                        content: c.content,
                        tags: c.signature_hint ? c.signature_hint.split(',').map((t: string) => t.trim()).filter(Boolean) : [],
                        source: 'manual',
                        created_at: Date.now(),
                        updated_at: Date.now()
                    }));
                    this.rustMemoryCache = mapped;
                    this.rustMemoryCacheAt = Date.now();
                    return mapped;
                } catch (err) {
                    console.warn('[KI] list_chunks failed:', err);
                    return this.rustMemoryCache ?? [];
                } finally {
                    if (timeoutId !== undefined) clearTimeout(timeoutId);
                    this.rustMemoryInflight = null;
                }
            })();
        }

        const cached = await this.rustMemoryInflight;
        return cached.map(item => ({ ...item, project_id: projectId }));
    }

    /**
     * Save a new Knowledge Item
     * Called automatically after successful AI tasks (auto-distillation)
     * or manually by the user via UI.
     */
    async saveKI(
        projectId: string,
        title: string,
        content: string,
        tags: string[] = [],
        source: 'auto' | 'manual' = 'auto'
    ): Promise<string> {
        const id = `mem_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
        const item: KnowledgeItem = {
            id,
            project_id: projectId,
            title,
            content,
            tags,
            source,
            created_at: Date.now(),
            updated_at: Date.now()
        };
        inMemoryKIs.set(id, item);
        this.invalidateCache();

        if (checkHasTauri()) {
            invoke<string>('add_memory', { title, content, tags })
                .then(rustId => {
                    if (rustId && rustId !== id) {
                        inMemoryKIs.delete(id);
                        item.id = rustId;
                        inMemoryKIs.set(rustId, item);
                    }
                    this.invalidateCache();
                })
                .catch(err => {
                    console.warn('[KI] Failed to save to Rust indexer, retained in memory:', err);
                });
        }
        return id;
    }

    /**
     * Get all Knowledge Items for a project
     */
    async getKIsForProject(projectId: string): Promise<KnowledgeItem[]> {
        const results = new Map<string, KnowledgeItem>();
        for (const [id, item] of inMemoryKIs.entries()) {
            if (!projectId || item.project_id === projectId) {
                results.set(id, item);
            }
        }

        if (checkHasTauri()) {
            const rustItems = await this.fetchRustMemories(projectId);
            for (const item of rustItems) {
                if (!results.has(item.id)) {
                    results.set(item.id, item);
                }
            }
        }
        return Array.from(results.values());
    }

    /**
     * Search Knowledge Items using Hybrid Retrieval (Vector + Keyword)
     */
    async searchKIs(projectId: string, query: string): Promise<KnowledgeItem[]> {
        if (checkHasTauri() && Date.now() >= this.vectorSearchBlockedUntil) {
            let timeoutId: ReturnType<typeof setTimeout> | undefined;
            let timedOut = false;
            try {
                const vectorPromise = invoke<any>('search_memories', {
                    request: { query, top_k: 10 }
                });
                vectorPromise.catch(() => {});
                const timeoutPromise = new Promise<never>((_, reject) => {
                    timeoutId = setTimeout(() => {
                        timedOut = true;
                        reject(new Error('Vector embedder timeout'));
                    }, VECTOR_SEARCH_TIMEOUT_MS);
                });
                const response = await Promise.race([vectorPromise, timeoutPromise]) as any;

                const items: KnowledgeItem[] = [];
                if (response && Array.isArray(response.files)) {
                    for (const file of response.files) {
                        for (const span of (file.spans || [])) {
                            items.push({
                                id: `search_${Date.now()}_${Math.random()}`,
                                project_id: projectId,
                                title: span.symbols?.[0] || "Memory Match",
                                content: span.content,
                                tags: [],
                                source: 'manual',
                                created_at: Date.now(),
                                updated_at: Date.now()
                            });
                        }
                    }
                }
                if (items.length > 0) return items;
            } catch (err) {
                if (timedOut) {
                    this.vectorSearchBlockedUntil = Date.now() + VECTOR_SEARCH_BACKOFF_MS;
                }
                console.warn('[KI] search_memories vector lookup fallback to project items:', err);
            } finally {
                if (timeoutId !== undefined) clearTimeout(timeoutId);
            }
        }

        // Seamless Fallback: search across project memory items by keyword/token matching with relevance ranking
        try {
            const all = await this.getKIsForProject(projectId);
            const q = query.trim().toLowerCase();
            if (!q) return all;
            const tokens = q.split(/\s+/).filter(Boolean);
            const scored = all
                .map(k => {
                    const fullText = `${k.title} ${k.content} ${k.tags.join(' ')}`.toLowerCase();
                    let score = 0;
                    if (fullText.includes(q)) score += 10;
                    for (const t of tokens) {
                        if (fullText.includes(t)) score += 2;
                    }
                    return { item: k, score };
                })
                .filter(entry => entry.score > 0)
                .sort((a, b) => b.score - a.score);
            return scored.map(entry => entry.item);
        } catch {
            return [];
        }
    }

    /**
     * Delete a Knowledge Item
     */
    async deleteKI(id: string): Promise<void> {
        let fullId = id;
        for (const k of inMemoryKIs.keys()) {
            if (k === id || k.startsWith(id)) {
                fullId = k;
                break;
            }
        }
        inMemoryKIs.delete(fullId);
        inMemoryKIs.delete(id);
        this.invalidateCache();
        if (checkHasTauri()) {
            try {
                await invoke('delete_memory', { chunkUid: fullId });
            } catch {}
        }
        console.log(`[KI] Deleted semantic memory: ${fullId}`);
    }

    /**
     * 🎯 CORE METHOD: Generate a compact, token-budgeted summary
     * for injection into the LLM system prompt.
     *
     * @returns Empty string if no KIs exist (saves tokens)
     */
    async getKISummary(projectId: string): Promise<string> {
        const kis = await this.getKIsForProject(projectId);
        if (kis.length === 0) return '';

        let summary = '## Project Memory (Knowledge Items)\n';
        let currentChars = summary.length;

        for (const ki of kis) {
            const tagStr = ki.tags.length > 0 ? ` (tags: ${ki.tags.join(', ')})` : '';
            const shortContent = ki.content.split(/[.!?\n]/)[0].trim().substring(0, 80);
            const line = `- [${ki.title}] ${shortContent}${tagStr}\n`;

            if (currentChars + line.length > MAX_KI_SUMMARY_CHARS) {
                summary += `- ... and ${kis.length - kis.indexOf(ki)} more items (use search for details)\n`;
                break;
            }

            summary += line;
            currentChars += line.length;
        }

        return summary;
    }

    /**
     * Get count of KIs for a project (for harness audit)
     */
    async getCount(projectId: string): Promise<number> {
        if (!checkHasTauri()) {
            return (await this.getKIsForProject(projectId)).length;
        }
        const stats = await invoke<any>('get_stats');
        return stats.project_memories || 0;
    }
}

// ─── Singleton Export ────────────────────────────────────────

export const kiStore = new KnowledgeItemStore();
