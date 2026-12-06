import { convertFileSrc } from '@tauri-apps/api/core';
import { resolveUserHomeDirSync } from '../../../utils/lifecycleDisposable';

/**
 * resolveLocalSrc — industry-standard Tauri image path resolver.
 * Converts any local filesystem path (absolute Windows/Unix, relative project,
 * or agent brain/artifacts) to a secure asset:// URL that Tauri's webview CSP allows.
 * Web URLs, data URIs, and blob URLs are passed through directly.
 */
export function resolveLocalSrc(src: string): string {
    if (!src) return src;

    // Already directly renderable as-is
    if (
        src.startsWith('http://') ||
        src.startsWith('https://') ||
        src.startsWith('data:') ||
        src.startsWith('blob:') ||
        src.startsWith('asset://')
    ) return src;

    let path = src.trim();

    // Strip file:// and file:/// prefixes
    if (path.startsWith('file:///')) {
        path = decodeURIComponent(path.slice(8));
        if (!path.match(/^[a-zA-Z]:\//) && !path.startsWith('/')) {
            path = '/' + path;
        }
    } else if (path.startsWith('file://')) {
        path = decodeURIComponent(path.slice(7));
    }

    // Expand ~/ or ~\ home-relative paths (e.g. ~/.arc/sessions/<id>/images/snip_*.jpg)
    if (path.startsWith('~/') || path.startsWith('~\\')) {
        const homeDir = resolveUserHomeDirSync();
        if (homeDir) {
            path = `${homeDir}/${path.slice(2)}`;
        }
    }

    // Handle relative paths (e.g. ./assets/img.png, images/photo.jpg, media_..., brain/...)
    if (!path.startsWith('/') && !path.match(/^[a-zA-Z]:[/\\]/)) {
        const homeDir = resolveUserHomeDirSync();
        const activeSession = typeof window !== 'undefined'
            ? ((window as any).__arcActiveSessionId__ || localStorage.getItem('arc_active_session_id') || localStorage.getItem('arc-active-session-id') || '')
            : '';
        const cleanRel = path.replace(/^(\.\/|\/)/, '');
        if (cleanRel.startsWith('images/') || cleanRel.startsWith('snip_')) {
            const fname = cleanRel.split(/[/\\]/).pop() || cleanRel;
            if (homeDir && activeSession) {
                path = `${homeDir}/.arc/sessions/${activeSession}/images/${fname}`;
            } else if (homeDir) {
                path = `${homeDir}/.arc/sessions/spec_pico_primary/images/${fname}`;
            }
        } else if (cleanRel.startsWith('chat_artifacts/') || cleanRel.startsWith('logs/')) {
            if (homeDir && activeSession) {
                path = `${homeDir}/.arc/sessions/${activeSession}/${cleanRel}`;
            }
        } else if (path.includes('media_') || path.includes('user_uploaded')) {
            const clean = path.split(/[/\\]/).pop() || path;
            if (homeDir && activeSession) {
                path = `${homeDir}/.arc/sessions/${activeSession}/user_uploaded/${clean}`;
            } else if (homeDir) {
                path = `${homeDir}/.arc/user_uploaded/${clean}`;
            }
        } else if (homeDir && (path.includes('.user_uploaded') || path.startsWith('brain/'))) {
            const clean = path.replace(/^(\.\/|\/)/, '');
            path = `${homeDir}/.arc/${clean}`;
        } else {
            const projectPath = typeof localStorage !== 'undefined' ? localStorage.getItem('arc_project_path') : null;
            if (projectPath) {
                const normProject = projectPath.replace(/\\/g, '/').replace(/\/$/, '');
                path = `${normProject}/${path.replace(/^(\.\/|\/)/, '')}`;
            }
        }
    }

    // Normalize backslashes to forward slashes for Tauri asset loader
    path = path.replace(/\\/g, '/');

    // Convert local filesystem path to asset://localhost/...
    try {
        return convertFileSrc(path);
    } catch {
        return src;
    }
}

/**
 * Resolves the renderable image `src` URL for any ContentBlock image (supports data URIs,
 * thumbnails, raw base64 payloads, remote URLs, and local filesystem paths).
 * Never returns an empty string so React `<img>` elements avoid `src=""` warnings.
 */
export function resolveImageBlockSrc(block: any): string | null {
    if (!block) return null;
    const meta = block.metadata || {};
    const content = typeof block.content === 'string' ? block.content.trim() : '';
    const fullContent = typeof meta.fullContent === 'string' ? meta.fullContent.trim() : '';
    const isMissingOrTruncated = (s: string) => !s || s.includes('[image truncated');

    const candidates = [
        meta.thumbnail,
        meta.image,
        meta.path,
        isMissingOrTruncated(content) ? '' : content,
        isMissingOrTruncated(fullContent) ? '' : fullContent,
    ];

    for (const raw of candidates) {
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim();
        if (!trimmed) continue;

        const looksLikeBase64 =
            trimmed.length > 64 &&
            !trimmed.startsWith('http://') &&
            !trimmed.startsWith('https://') &&
            !trimmed.startsWith('data:') &&
            !trimmed.startsWith('blob:') &&
            !trimmed.startsWith('asset://') &&
            !trimmed.startsWith('file://') &&
            !/^[a-zA-Z]:[\\/]/.test(trimmed) &&
            !trimmed.startsWith('/') &&
            !trimmed.startsWith('\\');

        const normalized = looksLikeBase64
            ? `data:${meta.mimeType || 'image/png'};base64,${trimmed}`
            : resolveLocalSrc(trimmed);

        if (normalized) return normalized;
    }

    return null;
}
