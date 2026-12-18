import { invoke } from '@tauri-apps/api/core';
import { useFileZustandStore } from '../store/FileStore';
import { serverConfig } from './serverConfig';

export interface IngestYouTubeOptions {
    url: string;
    projectPath?: string;
    sidebarId?: string;
    onProgress?: (status: string) => void;
    ensureSessionForContext: (title: string) => Promise<string>;
    showToast: (message: string, type: 'error' | 'warning' | 'success') => void;
}

export interface IngestYouTubeResult {
    artifactName: string;
    artifactPath?: string;
    warnings?: string;
}

export async function ingestYouTubeContext(options: IngestYouTubeOptions): Promise<IngestYouTubeResult> {
    const { url, projectPath, sidebarId, onProgress, ensureSessionForContext, showToast } = options;

    try {
        const sessionId = await ensureSessionForContext('YouTube Context');

        if (onProgress) onProgress('Extracting video metadata & transcript...');

        // In-IDE Local Extraction: Native engine extracts metadata & transcript, builds standard yt_*.md, and saves to project
        const res = await invoke<{
            success: boolean;
            title: string;
            filename: string;
            file_path: string;
            markdown: string;
            video_id: string;
            error?: string;
        }>('extract_youtube_markdown', {
            url,
            projectPath: projectPath || undefined
        });

        if (!res.success) {
            throw new Error(res.error || 'Failed to extract YouTube transcript');
        }

        const title = res.title || 'YouTube Video';
        const filename = res.filename || 'yt_context.md';
        const filePath = res.file_path;

        console.log(`[YouTube] Extracted and saved ${filename} at ${filePath}`);

        if (onProgress) onProgress('Opening transcript in editor...');

        // 1. Immediately open transcript in editor (0ms Optimistic UI)
        try {
            await useFileZustandStore.getState().syncFiles();
        } catch { /* ignore */ }

        const normPath = filePath.replace(/\\/g, '/');
        if (res.markdown) {
            useFileZustandStore.getState().updateFileContent(normPath, res.markdown);
        }
        useFileZustandStore.getState().setActiveFile(normPath);
        window.dispatchEvent(new CustomEvent('arc-open-tile', { detail: { tileId: 'code' } }));

        // 2. Build & Vectorize .memx Capsule asynchronously in background without blocking UI
        let capsulePath: string | undefined = undefined;
        try {
            const memxRes = await invoke<any>('memx_ingest_source', {
                source: url,
                outputPath: undefined,
            });
            capsulePath = memxRes?.capsule_path;
            if (capsulePath) {
                await invoke('vectorize_document_chunks', {
                    docId: capsulePath,
                    endpoint: `${serverConfig.getActiveBaseUrl()}/v1/embeddings`,
                    model: 'perplexity/pplx-embed-v1-0.6b',
                }).catch(() => {});
            }
        } catch (memxErr) {
            console.warn('[YouTube] Background vectorization notice:', memxErr);
        }

        // Dispatch events for UI updates & session context
        window.dispatchEvent(new CustomEvent('arc-session-context-changed', {
            detail: { sessionId }
        }));

        // 3. Extract lightweight summary (top overview lines without transcript flood)
        const mdLines = (res.markdown || '').split('\n').filter(l => !l.startsWith('### ['));
        const summaryPreview = mdLines.slice(0, 16).join('\n').trim();

        const promptInjection = capsulePath ?
`[YouTube Knowledge Capsule: ${title}]
Capsule Path: ${capsulePath}
Transcript File: ${filePath}

Summary:
${summaryPreview}

System Instruction: You have access to the full video content via 'memx_tool'. Answer broad overview questions using the summary above. For specific code, timestamps, circuit connections, or deep technical questions, invoke:
memx_tool(action="query", capsule_path="${capsulePath}", query="<your technical question>")`
            : (res.markdown || '');

        // Mention to AI so it immediately knows about the new capsule with zero token bloat
        window.dispatchEvent(new CustomEvent('mention-to-ai', {
            detail: {
                type: 'youtube',
                path: capsulePath || filePath,
                label: title,
                content: promptInjection,
                source: 'youtube-memx',
                target: sidebarId,
                metadata: { 
                    path: capsulePath || filePath, 
                    transcriptPath: filePath,
                    source: 'youtube-memx', 
                    isMemx: Boolean(capsulePath),
                    isSummary: true,
                    videoId: res.video_id
                }
            }
        }));

        showToast(`Ingested YouTube MEMX Capsule & opened transcript in editor`, 'success');
        return { artifactName: filename, artifactPath: capsulePath || filePath };
    } catch (err: any) {
        console.error('[YouTube] Ingestion failed:', err);
        showToast(`Failed to extract YouTube video: ${err.message}`, 'error');
        throw err;
    }
}
