import React, { useState } from 'react';

/**
 * High-quality, original-colored SVG logos for specialized services and common external domains
 */
export const BRAND_LOGOS: Record<string, { svg: string; color?: string }> = {
    youtube: {
        svg: `<svg viewBox="0 0 24 24" fill="#FF0000"><path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/></svg>`
    },
    google: {
        svg: `<svg viewBox="0 0 24 24"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>`
    },
    github: {
        svg: `<svg viewBox="0 0 24 24" fill="#ffffff"><path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0 0 22 12.017C22 6.484 17.522 2 12 2z"/></svg>`
    },
    x: {
        svg: `<svg viewBox="0 0 24 24" fill="#ffffff"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>`
    },
    twitter: {
        svg: `<svg viewBox="0 0 24 24" fill="#1DA1F2"><path d="M23.953 4.57a10 10 0 01-2.825.775 4.958 4.958 0 002.163-2.723c-.951.555-2.005.959-3.127 1.184a4.92 4.92 0 00-8.384 4.482C7.69 8.095 4.067 6.13 1.64 3.162a4.822 4.822 0 00-.666 2.475c0 1.71.87 3.213 2.188 4.096a4.904 4.904 0 01-2.228-.616v.06a4.923 4.923 0 003.946 4.827 4.996 4.996 0 01-2.212.085 4.936 4.936 0 004.604 3.417 9.867 9.867 0 01-6.102 2.105c-.39 0-.779-.023-1.17-.067a13.995 13.995 0 007.557 2.209c9.053 0 13.998-7.496 13.998-13.985 0-.21 0-.42-.015-.63A9.936 9.936 0 0024 4.59z"/></svg>`
    },
    discord: {
        svg: `<svg viewBox="0 0 24 24" fill="#5865F2"><path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.929 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.894.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>`
    },
    stackoverflow: {
        svg: `<svg viewBox="0 0 24 24"><path fill="#BCBBBB" d="M18.986 21.865v-6.404h2.134V24H2.87v-8.539h2.134v6.404h13.982z"/><path fill="#F48024" d="m6.064 16.786 8.528 1.778.368-2.083-8.528-1.778-.368 2.083zm1.536-5.467 7.749 3.992.939-1.92-7.749-3.992-.939 1.92zm3.322-5.597 6.305 6.059 1.423-1.602-6.305-6.059-1.423 1.602zM15.706 0l-1.849 1.08 4.757 7.375 1.849-1.08L15.706 0zM5.596 20.8v-2.134h8.723V20.8H5.596z"/></svg>`
    },
    wikipedia: {
        svg: `<svg viewBox="0 0 24 24" fill="#ffffff"><path d="M12.09 13.067l-2.06-5.753h-.037l-2.062 5.753h4.159zm9.055 7.42h-3.968l-1.748-4.887h-5.83l-1.754 4.887H3.948L9.932 3.513h4.17l5.969 16.974h1.074z"/></svg>`
    },
    reddit: {
        svg: `<svg viewBox="0 0 24 24" fill="#FF4500"><path d="M12 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0zm5.01 4.744c.688 0 1.25.561 1.25 1.249a1.25 1.25 0 0 1-2.498.056l-2.597-.547-.8 3.747c1.824.07 3.48.632 4.674 1.488.308-.309.73-.491 1.207-.491.968 0 1.754.786 1.754 1.754 0 .716-.435 1.333-1.01 1.614a3.111 3.111 0 0 1 .042.52c0 2.694-3.13 4.87-7.004 4.87-3.874 0-7.004-2.176-7.004-4.87 0-.183.015-.366.043-.534A1.748 1.748 0 0 1 4.028 12c0-.968.786-1.754 1.754-1.754.463 0 .898.196 1.207.49 1.207-.883 2.878-1.43 4.744-1.487l.885-4.182a.342.342 0 0 1 .14-.197.35.35 0 0 1 .238-.042l2.906.617a1.214 1.214 0 0 1 1.108-.701zM9.25 12C8.561 12 8 12.562 8 13.25c0 .687.561 1.248 1.25 1.248.687 0 1.248-.561 1.248-1.249 0-.688-.561-1.249-1.249-1.249zm5.5 0c-.687 0-1.248.561-1.248 1.25 0 .687.561 1.248 1.249 1.248.688 0 1.249-.561 1.249-1.249 0-.687-.562-1.249-1.25-1.249zm-5.466 3.99a.327.327 0 0 0-.231.094.33.33 0 0 0 0 .463c.842.842 2.484.913 2.961.913.477 0 2.105-.056 2.961-.913a.361.361 0 0 0 .029-.463.33.33 0 0 0-.464 0c-.547.533-1.684.73-2.512.73-.828 0-1.979-.197-2.512-.73a.326.326 0 0 0-.232-.095z"/></svg>`
    },
    npm: {
        svg: `<svg viewBox="0 0 24 24" fill="#CB3837"><path d="M0 7.334v9.332h24V7.334H0zm4 8h-2.667V8.667H4v6.667zm6.667 0H8v-8h2.667v8zm9.333 0H12v-8h8v8zm-2.667-5.334h-2.666v2.667h2.666V10z"/></svg>`
    },
    pdf: {
        svg: `<svg viewBox="0 0 24 24" fill="#ef4444"><path d="M20 2H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-8.5 7.5c0 .83-.67 1.5-1.5 1.5H9v2H7.5V7H10c.83 0 1.5.67 1.5 1.5v1zm5 2c0 .83-.67 1.5-1.5 1.5h-2.5V7H15c.83 0 1.5.67 1.5 1.5v3zm4-3H19v1h1.5V11H19v2h-1.5V7h3v1.5zM9 10h1V8.5H9V10zm4.5 1.5h1V8.5h-1v3zM4 6H2v14c0 1.1.9 2 2 2h14v-2H4V6z"/></svg>`
    },
    arduino: {
        svg: `<svg viewBox="0 0 24 24" fill="#00979C"><path d="M17.5 7C15.8 7 14.3 7.8 13.4 9.1L13.1 9.5L12.8 9.1C11.9 7.8 10.3 7 8.5 7C5.5 7 3 9.2 3 12C3 14.8 5.5 17 8.5 17C10.3 17 11.9 16.2 12.8 14.9L13.1 14.5L13.4 14.9C14.3 16.2 15.8 17 17.5 17C20.5 17 23 14.8 23 12C23 9.2 20.5 7 17.5 7ZM8.5 15.6C6.4 15.6 4.7 14 4.7 12C4.7 10 6.4 8.4 8.5 8.4C9.8 8.4 10.9 9 11.6 10L12.2 10.8L11.5 11.7C10.9 12.6 9.8 13.2 8.5 13.2V13.6C8.5 13.6 8.5 13.6 8.5 13.6V15.6ZM17.5 15.6C16.2 15.6 15.1 15 14.4 14L13.8 13.2L14.5 12.3C15.1 11.4 16.2 10.8 17.5 10.8V10.4C17.5 10.4 17.5 10.4 17.5 10.4V8.4C19.6 8.4 21.3 10 21.3 12C21.3 14 19.6 15.6 17.5 15.6Z"/><path d="M7 11.3H10V12.7H7V11.3Z"/><path d="M16 11.3H19V12.7H16V11.3Z"/><path d="M17.5 9.8H17.5V14.2H17.5V9.8Z"/></svg>`
    },
    terminal: {
        svg: `<svg viewBox="0 0 24 24" fill="none" stroke="#4ade80" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="18" rx="2" ry="2"/><path d="m7 8 5 4-5 4"/><path d="M12 16h5"/></svg>`
    },
    problems: {
        svg: `<svg viewBox="0 0 24 24" fill="#fb923c"><path d="M12 2L1 21h22L12 2zm1 14h-2v-2h2v2zm0-4h-2V8h2v4z"/></svg>`
    },
    chat: {
        svg: `<svg viewBox="0 0 24 24" fill="#818cf8"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z"/></svg>`
    },
    designer: {
        svg: `<svg viewBox="0 0 24 24"><path d="M12 2C6.49 2 2 6.49 2 12s4.49 10 10 10c1.38 0 2.5-1.12 2.5-2.5 0-.61-.23-1.21-.64-1.67-.08-.09-.13-.21-.13-.33 0-.28.22-.5.5-.5H16c3.31 0 6-2.69 6-6 0-4.96-4.49-9-10-9zm-4.5 9c-.83 0-1.5-.67-1.5-1.5S6.67 8 7.5 8 9 8.67 9 9.5 8.33 11 7.5 11zm3-4c-.83 0-1.5-.67-1.5-1.5S9.67 4 10.5 4s1.5.67 1.5 1.5S11.33 7 10.5 7zm4 0c-.83 0-1.5-.67-1.5-1.5S13.67 4 14.5 4s1.5.67 1.5 1.5S15.33 7 14.5 7zm3 4c-.83 0-1.5-.67-1.5-1.5S16.67 8 17.5 8s1.5.67 1.5 1.5-.67 1.5-1.5 1.5z" fill="#fbbf24"/></svg>`
    },
    datasheet: {
        svg: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 6H2v14c0 1.1.9 2 2 2h14v-2H4V6zm16-4H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-1 9H9V9h10v2zm-4 4H9v-2h6v2zm4-8H9V5h10v2z"/></svg>`,
        color: '#22d3ee'
    },
    memory: {
        svg: `<svg viewBox="0 0 24 24" fill="#c084fc"><path d="M12 3C7.58 3 4 4.79 4 7c0 2 2.95 3.65 6.85 3.94l.15.06V11c0 1.66 1.34 3 3 3h1v2c0 1.1.9 2 2 2h4V5c0-1.1-.9-2-2-2h-1c-1.1 0-2 .9-2 2v2c0 1.1-.9 2-2 2h-1c-1.1 0-2-.9-2-2V5c0-1.1-.9-2-2-2H12z"/></svg>`
    },
    code: {
        svg: `<svg viewBox="0 0 24 24"><path d="M9.4 16.6L4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4z" fill="#3B82F6"/><path d="M14.6 16.6l4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z" fill="#60A5FA"/></svg>`
    },
    selection: {
        svg: `<svg viewBox="0 0 24 24"><path d="M7 2l12 11.2-5.8.5 3.3 7.3-2.2 1-3.2-7.4L7 19z" fill="#6366f1"/></svg>`
    },
    shoppee: {
        svg: `<svg viewBox="0 0 24 24"><path d="M19 6h-2c0-2.76-2.24-5-5-5S7 3.24 7 6H5c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zm-7-3c1.66 0 3 1.34 3 3H9c0-1.66 1.34-3 3-3zm0 10c-2.76 0-5-2.24-5-5h2c0 1.66 1.34 3 3 3s3-1.34 3-3h2c0 2.76-2.24 5-5 5z" fill="#ee4d2d"/></svg>`
    },
    arc: {
        svg: `<svg viewBox="0 0 24 24" fill="none"><path d="M12 2L2 7l10 5 10-5-10-5z" fill="#8B5CF6" fill-opacity="0.85"/><path d="M2 17l10 5 10-5M2 12l10 5 10-5" stroke="#C084FC" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="12" r="2" fill="#22D3EE"/></svg>`
    },
    web: {
        svg: `<svg viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`
    }
};

/**
 * Detect brand identifier from URL string
 */
export function detectUrlBrand(url: string): string | null {
    if (!url) return null;
    const lower = url.toLowerCase();
    if (lower.includes('youtube.com') || lower.includes('youtu.be')) return 'youtube';
    if (lower.includes('google.com') || lower.includes('googledrive.com') || lower.includes('drive.google.com')) return 'google';
    if (lower.includes('github.com') || lower.includes('raw.githubusercontent.com') || lower.includes('gist.github.com')) return 'github';
    if (lower.includes('x.com')) return 'x';
    if (lower.includes('twitter.com')) return 'twitter';
    if (lower.includes('discord.com') || lower.includes('discord.gg')) return 'discord';
    if (lower.includes('stackoverflow.com') || lower.includes('stackexchange.com')) return 'stackoverflow';
    if (lower.includes('wikipedia.org')) return 'wikipedia';
    if (lower.includes('reddit.com')) return 'reddit';
    if (lower.includes('npmjs.com')) return 'npm';
    if (lower.includes('arduino.cc')) return 'arduino';
    if (lower.endsWith('.pdf') || lower.includes('.pdf?')) return 'pdf';
    return null;
}

/**
 * Extract clean hostname from URL string for favicon resolution
 */
export function extractUrlHostname(url: string): string {
    try {
        const parsed = new URL(url.startsWith('http') ? url : `https://${url}`);
        return parsed.hostname;
    } catch {
        return '';
    }
}

/**
 * Open URL in user's default system browser (Chrome/Edge/Firefox)
 * Uses Tauri plugin-opener with graceful browser fallback
 */
export async function openExternalBrowser(url: string): Promise<void> {
    if (!url) return;
    try {
        if (typeof window !== 'undefined' && (window as any).__TAURI_INTERNALS__) {
            const { openUrl } = await import('@tauri-apps/plugin-opener');
            await openUrl(url);
            return;
        }
    } catch {
        // Fallback to window.open
    }
    window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * Smoothly truncate YouTube video titles, website names, and URLs to at most 2-3 words.
 * Trims extra punctuation and appends an elegant ellipsis without trailing hyphens/colons/pipes.
 */
export function truncateToWords(text: string, maxWords: number = 3): string {
    if (!text) return '';
    let clean = text.replace(/^[\[\("']+|[\]\)"']+$/g, '').trim();

    // Check words separated by spaces (e.g. YouTube titles or page titles)
    const rawWords = clean.split(/\s+/).filter(Boolean);
    if (rawWords.length > maxWords) {
        let chosen = rawWords.slice(0, maxWords).join(' ');
        chosen = chosen.replace(/[\s\-_|:,;.]+$/, '');
        return chosen + '…';
    }

    // Single token slug with hyphens or underscores (e.g. "how-to-build-autonomous-agent")
    if (rawWords.length === 1 && (clean.includes('-') || clean.includes('_'))) {
        const parts = clean.split(/[-_]+/).filter(Boolean);
        if (parts.length > maxWords) {
            return parts.slice(0, maxWords).join(' ') + '…';
        }
    }

    // URL path or domain with segments (e.g. "github.com/facebook/react/issues")
    if (rawWords.length === 1 && clean.includes('/')) {
        const parts = clean.split('/').filter(Boolean);
        if (parts.length > 2) {
            return parts.slice(0, 2).join('/') + '…';
        }
    }

    // Long single token fallback
    if (clean.length > 26) {
        return clean.slice(0, 24).replace(/[\s\-_|:,;.]+$/, '') + '…';
    }

    return clean;
}

interface BrandIconProps {
    brand: string;
    className?: string;
    style?: React.CSSProperties;
}

export const BrandIcon: React.FC<BrandIconProps> = ({ brand, className, style }) => {
    const key = (brand || '').toLowerCase();
    const logo = BRAND_LOGOS[key];
    
    if (!logo) {
        // High-contrast fallback material icon
        return (
            <span className={`material-symbols-outlined text-[14px] text-sky-400 opacity-80 ${className || ''}`} style={style}>
                {key === 'code' ? 'code' : key === 'terminal' ? 'terminal' : 'category'}
            </span>
        );
    }

    return (
        <span 
            className={`inline-flex items-center justify-center shrink-0 [&>svg]:w-full [&>svg]:h-full [&>svg]:block aspect-square ${className || ''}`}
            style={{ 
                color: logo.color,
                ...style 
            }}
            dangerouslySetInnerHTML={{ __html: logo.svg }}
        />
    );
};

/**
 * Smart Auto-Favicon component for external URLs:
 * 1. Native SVG for famous brands (YouTube, Google, GitHub, X, Discord, Stack Overflow, etc.)
 * 2. High-res Favicon from Google Favicon service for any web domain
 * 3. Graceful SVG globe fallback
 */
export const UrlFavicon: React.FC<{ url: string; className?: string }> = ({ url, className = 'w-3.5 h-3.5' }) => {
    const brand = detectUrlBrand(url);
    const [imgFailed, setImgFailed] = useState(false);

    if (brand && BRAND_LOGOS[brand]) {
        return <BrandIcon brand={brand} className={className} />;
    }

    const hostname = extractUrlHostname(url);
    if (hostname && !imgFailed) {
        return (
            <img 
                src={`https://www.google.com/s2/favicons?domain=${hostname}&sz=32`} 
                alt="" 
                className={`${className} rounded-[2px] object-contain shrink-0`} 
                loading="lazy"
                onError={() => setImgFailed(true)}
            />
        );
    }

    return <BrandIcon brand="web" className={className} />;
};
