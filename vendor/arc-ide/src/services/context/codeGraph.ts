/**
 * Code Knowledge Graph
 *
 * Stores cross-file relationships for a single project inside that project's
 * own `.rag` folder. This keeps graph data project-local and ensures deleting
 * the project removes the graph cache as well.
 *
 * Design rules:
 * - Never rebuild on every app startup.
 * - Persist one graph per project workspace.
 * - Rebuild only when the graph is first needed or after real file mutations.
 * - Keep graph storage local to the project, not in a global app database.
 */

import Database from '@tauri-apps/plugin-sql';
import { invoke } from '@tauri-apps/api/core';

export interface CodeEdge {
    id?: number;
    project_id: string;
    source_file: string;
    source_symbol: string;
    target_file: string;
    target_symbol: string;
    edge_type: 'calls' | 'includes' | 'extends';
    updated_at: number;
}

export interface GraphBuildStats {
    files_scanned: number;
    edges_found: number;
    duration_ms: number;
}

interface GraphStateRow {
    project_id: string;
    workspace_key: string;
    status: string;
    updated_at: number;
}

const MAX_GRAPH_TOKENS = 50;
const CHARS_PER_TOKEN = 4;
const MAX_GRAPH_CHARS = MAX_GRAPH_TOKENS * CHARS_PER_TOKEN;

const CODE_EXTENSIONS = ['.ino', '.cpp', '.c', '.h', '.hpp', '.ts', '.tsx', '.js', '.jsx', '.rs', '.go', '.py'];
const INCLUDE_REGEX = /#include\s*[<"]([^>"]+)[>"]/g;
const FUNCTION_CALL_REGEX = /\b([a-zA-Z_]\w+)\s*\(/g;

const REBUILD_DEBOUNCE_MS = 1500;
const INITIAL_BUILD_DELAY_MS = 2500;

function normalizePath(value: string): string {
    return value.replace(/\\/g, '/').replace(/\/+$/, '');
}

function workspaceKey(workspace: string): string {
    return normalizePath(workspace).toLowerCase();
}

function buildKey(projectId: string, workspace: string): string {
    return `${projectId}::${workspaceKey(workspace)}`;
}

function getProjectDbUrl(workspace: string): string {
    const base = normalizePath(workspace);
    return `sqlite:${base}/.rag/code_graph.sqlite`;
}

function toRelativePath(workspace: string, filePath: string): string {
    const base = normalizePath(workspace);
    const normalized = normalizePath(filePath);
    const withSlash = `${base}/`;
    if (normalized === base) return '.';
    if (normalized.startsWith(withSlash)) {
        return normalized.slice(withSlash.length);
    }
    return normalized;
}

function isCodeFile(filePath: string): boolean {
    const lower = filePath.toLowerCase();
    return CODE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function displayPath(filePath: string): string {
    const parts = normalizePath(filePath).split('/').filter(Boolean);
    return parts.slice(-2).join('/') || filePath;
}

export class CodeGraph {
    private dbPromises = new Map<string, Promise<Database>>();
    private buildTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private buildInFlight = new Map<string, Promise<GraphBuildStats>>();
    private lastBuildStats = new Map<string, GraphBuildStats>();
    private initialBuildQueued = new Set<string>();

    private async getDb(workspace: string): Promise<Database> {
        const key = workspaceKey(workspace);
        let dbPromise = this.dbPromises.get(key);
        if (!dbPromise) {
            dbPromise = Database.load(getProjectDbUrl(workspace)).then(async (db) => {
                await this.ensureSchema(db);
                return db;
            });
            this.dbPromises.set(key, dbPromise);
        }
        return dbPromise;
    }

    private async ensureSchema(db: Database): Promise<void> {
        await db.execute(`
            CREATE TABLE IF NOT EXISTS code_edges (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id TEXT NOT NULL,
                source_file TEXT NOT NULL,
                source_symbol TEXT NOT NULL,
                target_file TEXT NOT NULL,
                target_symbol TEXT NOT NULL,
                edge_type TEXT DEFAULT 'calls',
                updated_at INTEGER NOT NULL
            );
        `);
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_edges_project ON code_edges(project_id);`);
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_edges_target ON code_edges(target_symbol);`);
        await db.execute(`
            CREATE TABLE IF NOT EXISTS code_graph_state (
                project_id TEXT NOT NULL,
                workspace_key TEXT NOT NULL,
                status TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (project_id, workspace_key)
            );
        `);
    }

    private async getGraphState(projectId: string, workspace: string): Promise<GraphStateRow | null> {
        const db = await this.getDb(workspace);
        const rows = await db.select<GraphStateRow[]>(
            `SELECT project_id, workspace_key, status, updated_at
             FROM code_graph_state
             WHERE project_id = $1 AND workspace_key = $2
             LIMIT 1`,
            [projectId, workspaceKey(workspace)],
        );
        return rows[0] || null;
    }

    private async setGraphState(projectId: string, workspace: string, status: 'ready' | 'building'): Promise<void> {
        const db = await this.getDb(workspace);
        await db.execute(
            `INSERT OR REPLACE INTO code_graph_state (project_id, workspace_key, status, updated_at)
             VALUES ($1, $2, $3, $4)`,
            [projectId, workspaceKey(workspace), status, Date.now()],
        );
    }

    async ensureProjectGraph(projectId: string, workspace: string): Promise<boolean> {
        if (!projectId || !workspace) return false;

        const state = await this.getGraphState(projectId, workspace);
        if (state?.status === 'ready') {
            return true;
        }

        const key = buildKey(projectId, workspace);
        if (this.buildInFlight.has(key) || this.initialBuildQueued.has(key)) {
            return false;
        }

        this.initialBuildQueued.add(key);
        const timer = setTimeout(() => {
            this.initialBuildQueued.delete(key);
            this.buildGraph(projectId, workspace).catch((error) => {
                console.warn('[CodeGraph] Deferred initial build failed:', error);
            });
        }, INITIAL_BUILD_DELAY_MS);

        this.buildTimers.set(key, timer);
        return false;
    }

    async buildGraph(projectId: string, workspace: string): Promise<GraphBuildStats> {
        const key = buildKey(projectId, workspace);
        const inFlight = this.buildInFlight.get(key);
        if (inFlight) {
            return inFlight;
        }

        const buildPromise = this.runBuildGraph(projectId, workspace, key);
        this.buildInFlight.set(key, buildPromise);

        try {
            return await buildPromise;
        } finally {
            if (this.buildInFlight.get(key) === buildPromise) {
                this.buildInFlight.delete(key);
            }
        }
    }

    private async runBuildGraph(projectId: string, workspace: string, key: string): Promise<GraphBuildStats> {
        const startTime = Date.now();
        await this.setGraphState(projectId, workspace, 'building');

        let allSymbols: Array<{ name: string; kind: string; file: string; line: number }> = [];
        try {
            allSymbols = await invoke<any[]>('code_intel_search_symbols', {
                workspace,
                query: '',
            });
        } catch (error) {
            console.warn('[CodeGraph] AST indexer unavailable:', error);
            const emptyStats = { files_scanned: 0, edges_found: 0, duration_ms: Date.now() - startTime };
            this.lastBuildStats.set(key, emptyStats);
            return emptyStats;
        }

        const db = await this.getDb(workspace);
        const symbolMap = new Map<string, { file: string; line: number }>();
        for (const sym of allSymbols) {
            if (sym.kind === 'function' || sym.kind === 'class' || sym.kind === 'struct') {
                symbolMap.set(sym.name, { file: sym.file, line: sym.line });
            }
        }

        await db.execute(`DELETE FROM code_edges WHERE project_id = $1`, [projectId]);

        const uniqueFiles = [...new Set(allSymbols.map((symbol) => symbol.file))].filter(isCodeFile);
        let totalEdges = 0;
        const updatedAt = Date.now();

        for (const filePath of uniqueFiles) {
            totalEdges += await this.insertEdgesForFile(db, projectId, workspace, allSymbols, symbolMap, filePath, updatedAt);
        }

        await this.setGraphState(projectId, workspace, 'ready');

        const stats = {
            files_scanned: uniqueFiles.length,
            edges_found: totalEdges,
            duration_ms: Date.now() - startTime,
        };

        this.lastBuildStats.set(key, stats);
        console.log(`[CodeGraph] Built graph: ${uniqueFiles.length} files, ${totalEdges} edges in ${stats.duration_ms}ms`);
        return stats;
    }

    private async insertEdgesForFile(
        db: Database,
        projectId: string,
        workspace: string,
        allSymbols: Array<{ name: string; kind: string; file: string; line: number }>,
        symbolMap: Map<string, { file: string; line: number }>,
        filePath: string,
        updatedAt: number,
    ): Promise<number> {
        const relativeFile = toRelativePath(workspace, filePath);
        await db.execute(`DELETE FROM code_edges WHERE project_id = $1 AND source_file = $2`, [projectId, relativeFile]);

        if (!isCodeFile(relativeFile)) {
            return 0;
        }

        let content = '';
        try {
            content = await invoke<string>('read_file', { path: filePath });
        } catch {
            return 0;
        }

        // Optimized line counting: pre-calculate line start indices
        const lineStarts = [0];
        for (let i = 0; i < content.length; i++) {
            if (content[i] === '\n') lineStarts.push(i + 1);
        }
        const getLineAt = (pos: number) => {
            let low = 0, high = lineStarts.length - 1;
            while (low <= high) {
                const mid = (low + high) >> 1;
                if (lineStarts[mid] <= pos) low = mid + 1;
                else high = mid - 1;
            }
            return low;
        };

        const edgesToInsert: any[][] = [];

        let match;
        const includeRegex = new RegExp(INCLUDE_REGEX.source, 'g');
        while ((match = includeRegex.exec(content)) !== null) {
            edgesToInsert.push([projectId, relativeFile, 'file', match[1], 'file', 'includes', updatedAt]);
        }

        const fileSymbols = allSymbols.filter((sym) => sym.file === filePath && sym.kind === 'function');
        const callRegex = new RegExp(FUNCTION_CALL_REGEX.source, 'g');
        while ((match = callRegex.exec(content)) !== null) {
            const calledName = match[1];
            const target = symbolMap.get(calledName);
            if (!target || target.file === filePath) continue;

            const callLine = getLineAt(match.index);
            let caller = relativeFile;
            for (const fileSymbol of fileSymbols) {
                if (fileSymbol.line <= callLine) caller = fileSymbol.name;
            }

            edgesToInsert.push([
                projectId,
                relativeFile,
                caller,
                toRelativePath(workspace, target.file),
                calledName,
                'calls',
                updatedAt,
            ]);
        }

        if (edgesToInsert.length > 0) {
            await db.execute('BEGIN TRANSACTION');
            try {
                // Batch insert up to 40 edges per query to minimize IPC roundtrips (40 * 7 = 280 params, well under SQLite 999 limit)
                const BATCH_SIZE = 40;
                for (let i = 0; i < edgesToInsert.length; i += BATCH_SIZE) {
                    const chunk = edgesToInsert.slice(i, i + BATCH_SIZE);
                    const placeholders = chunk.map((_, rIdx) => {
                        const base = rIdx * 7;
                        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7})`;
                    }).join(', ');
                    const flatParams = chunk.flat();
                    await db.execute(
                        `INSERT INTO code_edges (project_id, source_file, source_symbol, target_file, target_symbol, edge_type, updated_at)
                         VALUES ${placeholders}`,
                        flatParams
                    );
                }
                await db.execute('COMMIT');
            } catch (e) {
                await db.execute('ROLLBACK').catch(() => {});
                throw e;
            }
        }

        return edgesToInsert.length;
    }

    scheduleRebuild(projectId: string, workspace: string): void {
        if (!projectId || !workspace) return;
        const key = buildKey(projectId, workspace);
        const existing = this.buildTimers.get(key);
        if (existing) {
            clearTimeout(existing);
        }

        const timer = setTimeout(() => {
            this.buildTimers.delete(key);
            this.buildGraph(projectId, workspace).catch((error) => {
                console.warn('[CodeGraph] Background rebuild failed:', error);
            });
        }, REBUILD_DEBOUNCE_MS);

        this.buildTimers.set(key, timer);
    }

    async removeFile(projectId: string, workspace: string, filePath: string): Promise<void> {
        if (!projectId || !workspace || !filePath) return;
        const db = await this.getDb(workspace);
        const relativeFile = toRelativePath(workspace, filePath);
        await db.execute(
            `DELETE FROM code_edges
             WHERE project_id = $1 AND (source_file = $2 OR target_file = $2)`,
            [projectId, relativeFile],
        );
    }

    async renameFile(projectId: string, workspace: string, oldPath: string, newPath: string): Promise<void> {
        await this.removeFile(projectId, workspace, oldPath);
        if (newPath) {
            this.scheduleRebuild(projectId, workspace);
        }
    }

    async getCallers(projectId: string, workspace: string, symbolName: string): Promise<CodeEdge[]> {
        if (!projectId || !workspace || !symbolName) return [];
        const db = await this.getDb(workspace);
        return db.select<CodeEdge[]>(
            `SELECT * FROM code_edges WHERE project_id = $1 AND target_symbol = $2 AND edge_type = 'calls'`,
            [projectId, symbolName],
        );
    }

    async getDependencies(projectId: string, workspace: string, fileName: string): Promise<CodeEdge[]> {
        if (!projectId || !workspace || !fileName) return [];
        const db = await this.getDb(workspace);
        return db.select<CodeEdge[]>(
            `SELECT * FROM code_edges WHERE project_id = $1 AND source_file = $2`,
            [projectId, fileName],
        );
    }

    async getGraphContext(projectId: string, workspace: string, symbolName: string): Promise<string> {
        const callers = await this.getCallers(projectId, workspace, symbolName);
        if (callers.length === 0) return '';

        const callerList = callers
            .slice(0, 3)
            .map((caller) => `${caller.source_symbol}() in ${displayPath(caller.source_file)}`)
            .join(', ');

        const hint = `## Cross-File References\n- ${symbolName}() is called by: ${callerList}\n`;
        if (hint.length > MAX_GRAPH_CHARS) {
            return `${hint.substring(0, MAX_GRAPH_CHARS)}...\n`;
        }
        return hint;
    }

    async getEdgeCount(projectId: string, workspace: string): Promise<number> {
        if (!projectId || !workspace) return 0;
        const db = await this.getDb(workspace);
        const rows = await db.select<any[]>(
            `SELECT COUNT(*) as count FROM code_edges WHERE project_id = $1`,
            [projectId],
        );
        return rows[0]?.count || 0;
    }
}

export const codeGraph = new CodeGraph();
