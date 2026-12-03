/**
 * imageResolver.ts
 * Robust, production-grade image resolution for Multimodal AI Agents & Chat Lightbox.
 * Reads image binaries directly from the local disk via Tauri IPC and converts them to
 * standard data:image/xxx;base64,... URLs so LLMs (OpenRouter, OpenAI, Gemini) receive
 * genuine pixel data instead of raw path strings.
 */

const EXT_MIME_MAP: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    bmp: 'image/bmp',
    ico: 'image/x-icon',
};

export function getMimeTypeFromPath(path: string): string {
    const ext = path.split('.').pop()?.toLowerCase() || 'png';
    return EXT_MIME_MAP[ext] || 'image/png';
}

/**
 * Converts a raw byte array or Uint8Array into a standard Base64 string safely without stack overflow.
 */
export function bytesToBase64(bytes: number[] | Uint8Array): string {
    const uint8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let binary = '';
    const len = uint8.byteLength;
    const chunkSize = 8192;
    for (let i = 0; i < len; i += chunkSize) {
        binary += String.fromCharCode.apply(null, uint8.subarray(i, Math.min(i + chunkSize, len)) as any);
    }
    return btoa(binary);
}

/**
 * Resolves an attachment or image input into a full data:image/...;base64,... URI.
 * Reads disk files via Tauri IPC `read_file_binary` or fetch fallback.
 */
export async function resolveImageAsBase64(
    input: { content?: string; path?: string; mimeType?: string; name?: string } | string
): Promise<string | null> {
    if (!input) return null;

    const raw = typeof input === 'string' ? input : (input.content || input.path || '');
    const explicitMime = typeof input === 'object' ? input.mimeType : undefined;

    if (!raw || typeof raw !== 'string') return null;

    const trimmed = raw.trim();

    // 1. Already a data URI
    if (trimmed.startsWith('data:image/')) {
        return trimmed;
    }

    // 2. Raw base64 string without data: prefix
    if (
        trimmed.length > 256 &&
        !trimmed.includes('/') &&
        !trimmed.includes('\\') &&
        !trimmed.includes('\n') &&
        !trimmed.startsWith('http')
    ) {
        const mime = explicitMime || 'image/png';
        return `data:${mime};base64,${trimmed}`;
    }

    // 3. Local filesystem path or asset:// URL
    let cleanPath = trimmed;
    if (cleanPath.startsWith('file:///')) {
        cleanPath = decodeURIComponent(cleanPath.slice(8));
        if (!cleanPath.match(/^[a-zA-Z]:\//) && !cleanPath.startsWith('/')) {
            cleanPath = '/' + cleanPath;
        }
    } else if (cleanPath.startsWith('file://')) {
        cleanPath = decodeURIComponent(cleanPath.slice(7));
    }

    // If it looks like a path (has slash, backslash, or ends with image extension)
    const isPathLike = cleanPath.includes('/') || cleanPath.includes('\\') || /\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(cleanPath);

    if (isPathLike) {
        const mime = explicitMime || getMimeTypeFromPath(cleanPath);

        // Try Tauri IPC read_file_binary
        try {
            if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
                const { invoke } = await import('@tauri-apps/api/core');
                const bytes = await invoke<number[]>('read_file_binary', { path: cleanPath });
                if (bytes && bytes.length > 0) {
                    const b64 = bytesToBase64(bytes);
                    return `data:${mime};base64,${b64}`;
                }
            }
        } catch (tauriErr) {
            console.warn('[imageResolver] read_file_binary IPC failed, attempting asset fetch fallback:', tauriErr);
        }

        // Fallback: fetch via convertFileSrc
        try {
            const { convertFileSrc } = await import('@tauri-apps/api/core');
            const assetUrl = convertFileSrc(cleanPath.replace(/\\/g, '/'));
            const res = await fetch(assetUrl);
            if (res.ok) {
                const blob = await res.blob();
                return await new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onloadend = () => resolve(reader.result as string);
                    reader.onerror = reject;
                    reader.readAsDataURL(blob);
                });
            }
        } catch (fetchErr) {
            console.warn('[imageResolver] convertFileSrc fetch failed for:', cleanPath, fetchErr);
        }
    }

    return null;
}

/**
 * Scans a user message string for local image file paths (Windows, POSIX, ~/ or file://)
 * and extracts them so multimodal agents can inspect them even when typed directly as text.
 */
export function extractImagePathsFromText(text: string): string[] {
    if (!text) return [];

    const matches: string[] = [];
    const ext = '(?:png|jpe?g|webp|gif|bmp)';

    // 1. Quoted paths (allows spaces inside quotes): "C:\...\img.png" or "/Users/.../my shot.png"
    const quotedRegex = new RegExp(`["']((?:[a-zA-Z]:[\\\\/]|file:\\/\\/|~\\/|\\/)[^"'\\n\\r\\t]+?\\.${ext})["']`, 'gi');
    // 2. Unquoted Windows drive paths: C:\folder\img.png
    const winRegex = new RegExp(`(?:^|[\\s(\\[,])([a-zA-Z]:[\\\\/][^\\s"'<>|\\n\\r\\t]+?\\.${ext})(?=$|[\\s)\\],;!?])`, 'gi');
    // 3. Unquoted POSIX / home paths: /Users/.../img.png or ~/Desktop/img.png (exclude http:// / https:// / data:)
    const posixRegex = new RegExp(`(?:^|[\\s(\\[,])((?:~\\/|\\/)[^\\s"'<>|\\n\\r\\t]+?\\.${ext})(?=$|[\\s)\\],;!?])`, 'gi');
    // 4. Unquoted file:// URIs
    const fileUriRegex = new RegExp(`(?:^|[\\s(\\[,])(file:\\/\\/[^\\s"'<>|\\n\\r\\t]+?\\.${ext})(?=$|[\\s)\\],;!?])`, 'gi');

    const collect = (regex: RegExp) => {
        let m: RegExpExecArray | null;
        while ((m = regex.exec(text)) !== null) {
            const candidate = (m[1] || '').trim();
            if (!candidate) continue;
            if (/^https?:\/\//i.test(candidate)) continue;
            matches.push(candidate);
        }
    };

    collect(quotedRegex);
    collect(winRegex);
    collect(posixRegex);
    collect(fileUriRegex);

    return Array.from(new Set(matches));
}

