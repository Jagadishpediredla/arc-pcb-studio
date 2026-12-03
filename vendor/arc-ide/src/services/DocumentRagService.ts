// Document RAG Service for Arc IDE
// Orchestrates local on-device extraction (PDF, DOCX, MD, TXT), structured chunking,
// local storage, and stateless cloud vector inference.

import { invoke } from '@tauri-apps/api/core';
import { useFileZustandStore } from '../store/FileStore';

export interface DocumentChunk {
    id: string;
    doc_id: string;
    chunk_index: usize;
    section_title: string;
    page_number?: number;
    parent_ref: string;
    content: string;
    char_start: number;
    char_end: number;
    detected_type: string;
    vector?: number[];
}

export interface IngestDocumentResult {
    success: boolean;
    doc_id: string;
    title: string;
    filename: string;
    file_path: string;
    markdown_path: string;
    markdown: string;
    total_pages: number;
    total_chunks: number;
    chunks: DocumentChunk[];
    images_count: number;
    error?: string;
}

export interface DocumentIndexItem {
    doc_id: string;
    title: string;
    filename: string;
    original_path: string;
    total_chunks: number;
    total_pages: number;
    detected_type: string;
    created_at: number;
    is_vectorized: boolean;
}

type usize = number;

export const DocumentRagService = {
    /**
     * Ingests a local PDF, Word, Markdown, or text document on-device.
     * Extracts clean Markdown, tables, and images, and creates structured chunks stored locally.
     */
    async ingestDocument(filePath: string, projectPath?: string): Promise<IngestDocumentResult> {
        return await invoke<IngestDocumentResult>('ingest_document', {
            filePath,
            projectPath: projectPath || undefined
        });
    },

    /**
     * Retrieves locally stored structured chunks for a document.
     */
    async getChunks(docId: string): Promise<DocumentChunk[]> {
        return await invoke<DocumentChunk[]>('get_document_chunks', { docId });
    },

    /**
     * Lists all locally ingested documents in the knowledge index.
     */
    async listDocuments(): Promise<DocumentIndexItem[]> {
        return await invoke<DocumentIndexItem[]>('list_ingested_documents');
    },

    /**
     * Stateless Cloud Vector Inference Hook:
     * Sends pre-extracted chunks to an embedding endpoint (OpenAI, Cloud RAG, or custom).
     * Cloud only generates vectors — zero document extraction or table processing in the cloud!
     */
    async vectorizeDocumentChunks(
        docId: string,
        endpoint: string,
        apiKey?: string,
        model?: string
    ): Promise<number> {
        return await invoke<number>('vectorize_document_chunks', {
            docId,
            endpoint,
            apiKey: apiKey || undefined,
            model: model || undefined
        });
    },

    /**
     * Complete In-IDE workflow:
     * Ingests document locally, saves Markdown artifact, opens in source tab,
     * and mentions document knowledge into the active AI chat context.
     */
    async ingestAndOpenDocument(
        filePath: string,
        projectPath?: string,
        targetSidebarId?: string
    ): Promise<IngestDocumentResult> {
        const result = await this.ingestDocument(filePath, projectPath);

        if (!result.success) {
            throw new Error(result.error || 'Document ingestion failed');
        }

        // 1. Sync project files and open markdown directly in editor
        try {
            await useFileZustandStore.getState().syncFiles();
        } catch { /* ignore */ }

        if (result.markdown_path) {
            useFileZustandStore.getState().setActiveFile(result.markdown_path);
            window.dispatchEvent(new CustomEvent('arc-open-tile', { detail: { tileId: 'code' } }));
        }

        // 2. Mention knowledge into AI chat context
        window.dispatchEvent(new CustomEvent('mention-to-ai', {
            detail: {
                type: 'document',
                path: result.markdown_path || result.file_path,
                label: result.title,
                content: result.markdown,
                source: 'document-rag',
                target: targetSidebarId,
                metadata: {
                    doc_id: result.doc_id,
                    filename: result.filename,
                    total_chunks: result.total_chunks,
                    total_pages: result.total_pages,
                    images_count: result.images_count,
                    chunks: result.chunks
                }
            }
        }));

        return result;
    }
};

export default DocumentRagService;
