import { isBlockedReadPath, resolveWorkspacePath, safeInvoke } from '../toolExecutorContext';

const MAX_PDF_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_LENGTH = 12_000;

export async function readOfficePdf(tool: string, args: Record<string, unknown>): Promise<string> {
    const requested = typeof args.path === 'string' ? args.path : '';
    if (!/\.pdf$/i.test(requested)) return `Error: ${tool} requires a local PDF file path.`;
    const path = await resolveWorkspacePath(requested);
    if (!path || isBlockedReadPath(path)) return 'Error: PDF path is unavailable or restricted.';

    const metadata = await safeInvoke<{ exists: boolean; is_dir: boolean; size_bytes?: number }>(
        'get_file_read_metadata', { path }
    );
    if (!metadata?.exists || metadata.is_dir) return 'Error: PDF file does not exist.';
    if ((metadata.size_bytes ?? 0) > MAX_PDF_BYTES) return 'Error: PDF exceeds the 32 MB read limit.';
    const bytes = await safeInvoke<number[]>('read_file_binary', { path });
    if (bytes.length > MAX_PDF_BYTES) return 'Error: PDF exceeds the 32 MB read limit.';

    const pdf = await import('pdfjs-dist');
    if (!pdf.GlobalWorkerOptions.workerPort) {
        pdf.GlobalWorkerOptions.workerPort = new Worker(
            new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url), { type: 'module' }
        );
    }
    const loading = pdf.getDocument({ data: Uint8Array.from(bytes) });
    try {
        const doc = await loading.promise;
        if (tool === 'get_outline') return JSON.stringify({ outline: await doc.getOutline() ?? [] });
        if (tool === 'list_form_fields') {
            const fields = await doc.getFieldObjects();
            return JSON.stringify({ fields: Object.keys(fields ?? {}).slice(0, 100) });
        }
        const search = tool === 'search_text';
        const start = Number(args.start ?? 1);
        const end = Number(args.end ?? start);
        const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
        if (search && !query) return 'Error: search_text requires a non-empty query.';
        if (!search && (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 ||
            start > doc.numPages || end < start)) return `Error: Invalid page range for PDF with ${doc.numPages} pages.`;
        const first = search ? 1 : start;
        const last = Math.min(search ? 200 : Math.min(end, start + 9), doc.numPages);
        const pages: Array<{ page: number; text: string }> = [];
        let remaining = MAX_TEXT_LENGTH;
        for (let page = first; page <= last && remaining > 0; page++) {
            const content = await (await doc.getPage(page)).getTextContent();
            const text = content.items.map(item => 'str' in item ? item.str : '').join(' ');
            const offset = search ? text.toLowerCase().indexOf(query) : 0;
            if (offset < 0) continue;
            const excerpt = search ? text.slice(Math.max(0, offset - 100), offset + query.length + 100) : text;
            pages.push({ page, text: excerpt.slice(0, remaining) });
            remaining -= excerpt.length;
        }
        return JSON.stringify({ total_pages: doc.numPages, pages, truncated: remaining <= 0 || last < (search ? doc.numPages : end) });
    } finally {
        await loading.destroy();
    }
}
