// CodeBlock.tsx — High-Performance Syntax Highlighting with Vibrant Colors
// 100% Pure Black (#000000) Borderless Card
// Instant client-side vibrant tokenization + Rust syntect enhancement with boosted colors
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import './CodeBlock.css';
import { copyToClipboard } from '../../utils/clipboard';
import { FileIcon } from '../../utils/fileIcons';
import { useActiveTheme } from '../../hooks/useActiveTheme';
import {
    StyledSpan,
    HighlightedLine,
    vibrantTokenize,
    boostVibrantColor
} from '../../utils/vibrantHighlighter';

const LANGUAGE_META: Record<string, { label: string; filename: string }> = {
    javascript: { label: 'JavaScript', filename: 'index.js' },
    js: { label: 'JavaScript', filename: 'index.js' },
    typescript: { label: 'TypeScript', filename: 'index.ts' },
    ts: { label: 'TypeScript', filename: 'index.ts' },
    tsx: { label: 'React TSX', filename: 'component.tsx' },
    jsx: { label: 'React JSX', filename: 'component.jsx' },
    python: { label: 'Python', filename: 'main.py' },
    py: { label: 'Python', filename: 'main.py' },
    json: { label: 'JSON', filename: 'data.json' },
    rust: { label: 'Rust', filename: 'main.rs' },
    rs: { label: 'Rust', filename: 'main.rs' },
    cpp: { label: 'C++', filename: 'main.cpp' },
    'c++': { label: 'C++', filename: 'main.cpp' },
    c: { label: 'C', filename: 'main.c' },
    h: { label: 'C Header', filename: 'header.h' },
    hpp: { label: 'C++ Header', filename: 'header.hpp' },
    arduino: { label: 'Arduino', filename: 'sketch.ino' },
    ino: { label: 'Arduino', filename: 'sketch.ino' },
    go: { label: 'Go', filename: 'main.go' },
    golang: { label: 'Go', filename: 'main.go' },
    html: { label: 'HTML', filename: 'index.html' },
    css: { label: 'CSS', filename: 'style.css' },
    scss: { label: 'SCSS', filename: 'style.scss' },
    sass: { label: 'Sass', filename: 'style.sass' },
    less: { label: 'Less', filename: 'style.less' },
    sql: { label: 'SQL', filename: 'query.sql' },
    shell: { label: 'Shell', filename: 'script.sh' },
    sh: { label: 'Shell', filename: 'script.sh' },
    bash: { label: 'Bash', filename: 'script.sh' },
    zsh: { label: 'Zsh', filename: 'script.sh' },
    powershell: { label: 'PowerShell', filename: 'script.ps1' },
    ps1: { label: 'PowerShell', filename: 'script.ps1' },
    bat: { label: 'Batch', filename: 'script.bat' },
    cmd: { label: 'Command', filename: 'script.cmd' },
    yaml: { label: 'YAML', filename: 'config.yaml' },
    yml: { label: 'YAML', filename: 'config.yml' },
    toml: { label: 'TOML', filename: 'config.toml' },
    xml: { label: 'XML', filename: 'document.xml' },
    markdown: { label: 'Markdown', filename: 'doc.md' },
    md: { label: 'Markdown', filename: 'doc.md' },
    dockerfile: { label: 'Dockerfile', filename: 'Dockerfile' },
    docker: { label: 'Dockerfile', filename: 'Dockerfile' },
    makefile: { label: 'Makefile', filename: 'Makefile' },
    make: { label: 'Makefile', filename: 'Makefile' },
    lua: { label: 'Lua', filename: 'script.lua' },
    ruby: { label: 'Ruby', filename: 'script.rb' },
    rb: { label: 'Ruby', filename: 'script.rb' },
    java: { label: 'Java', filename: 'Main.java' },
    kotlin: { label: 'Kotlin', filename: 'Main.kt' },
    kt: { label: 'Kotlin', filename: 'Main.kt' },
    swift: { label: 'Swift', filename: 'main.swift' },
    csharp: { label: 'C#', filename: 'Program.cs' },
    cs: { label: 'C#', filename: 'Program.cs' },
    php: { label: 'PHP', filename: 'index.php' },
    graphql: { label: 'GraphQL', filename: 'query.graphql' },
    diff: { label: 'Diff', filename: 'patch.diff' },
};

function detectCodeLanguage(rawCode: string, declaredLang: string): { label: string; filename: string } {
    const cleanLang = declaredLang.toLowerCase().trim();
    if (cleanLang && cleanLang !== 'text' && cleanLang !== 'plaintext' && cleanLang !== 'code') {
        const meta = LANGUAGE_META[cleanLang];
        if (meta) return meta;
        return {
            label: cleanLang.toUpperCase(),
            filename: `file.${cleanLang}`,
        };
    }

    const trimmed = rawCode.trim();
    // JSON detection
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
        try {
            JSON.parse(trimmed);
            return LANGUAGE_META.json;
        } catch {}
    }
    // Python detection
    if (/^(import |from [\w.]+ import |def \w+\(.*\):|class \w+.*:|if __name__ == ['"]__main__['"]:)/m.test(trimmed)) {
        return LANGUAGE_META.py;
    }
    // TypeScript / React detection
    if (/^(import React|import .* from |export (default |const |function |interface |type )|interface \w+ \{|type \w+ =)/m.test(trimmed)) {
        return trimmed.includes('</') || trimmed.includes('/>') ? LANGUAGE_META.tsx : LANGUAGE_META.ts;
    }
    // Rust detection
    if (/^(fn \w+\(.*\)|pub (fn|struct|enum|trait|impl)|use std::|let mut \w+)/m.test(trimmed)) {
        return LANGUAGE_META.rs;
    }
    // C / C++ / Arduino detection
    if (/^(#include |void (setup|loop)\(\)|int main\(|std::cout|Serial\.begin)/m.test(trimmed)) {
        return trimmed.includes('void setup') || trimmed.includes('Serial.') ? LANGUAGE_META.ino : LANGUAGE_META.cpp;
    }
    // Go detection
    if (/^(package \w+|func \w+\(.*\)|import \()/m.test(trimmed)) {
        return LANGUAGE_META.go;
    }
    // Shell / Bash detection
    if (/^(#!|\$ |npm (install|run|test)|git (commit|push|pull|checkout)|curl |powershell )/m.test(trimmed)) {
        return LANGUAGE_META.sh;
    }
    // HTML detection
    if (/^(<!DOCTYPE html|<html|<div|<body|<head)/i.test(trimmed)) {
        return LANGUAGE_META.html;
    }

    return { label: 'Code', filename: 'file.txt' };
}

// ── Module-level LRU cache: prevents duplicate Rust calls for the same code block ──
const HIGHLIGHT_CACHE_MAX = 200;
const highlightCache = new Map<string, HighlightedLine[]>();

function getCacheKey(code: string, lang: string): string {
    return `${lang}::${code.length}::${code.slice(0, 64)}`;
}

function getFromCache(code: string, lang: string): HighlightedLine[] | null {
    return highlightCache.get(getCacheKey(code, lang)) ?? null;
}

function setInCache(code: string, lang: string, lines: HighlightedLine[]): void {
    if (highlightCache.size >= HIGHLIGHT_CACHE_MAX) {
        const firstKey = highlightCache.keys().next().value;
        if (firstKey) highlightCache.delete(firstKey);
    }
    highlightCache.set(getCacheKey(code, lang), lines);
}

// ── Render highlighted lines to React nodes ───────────────────────────────
function renderLines(lines: HighlightedLine[], isLight: boolean): React.ReactNode {
    return lines.map((spans, lineIdx) => (
        <div key={lineIdx} className="code-line">
            {spans.map((span, spanIdx) => (
                <span
                    key={spanIdx}
                    style={{
                        color: boostVibrantColor(span.color, span.text, isLight),
                        fontWeight: span.bold ? 700 : undefined,
                        fontStyle: span.italic ? 'italic' : undefined,
                    }}
                >
                    {span.text}
                </span>
            ))}
        </div>
    ));
}

// ── Helper: extract text from React children recursively ─────────────────
const extractText = (node: any): string => {
    if (typeof node === 'string') return node;
    if (typeof node === 'number') return String(node);
    if (!node) return '';
    if (Array.isArray(node)) return node.map(extractText).join('');
    if (node.props?.children) return extractText(node.props.children);
    return '';
};

interface CodeBlockProps {
    children?: React.ReactNode;
    className?: string;   // language-xxx from react-markdown
    inline?: boolean;
    onApply?: (code: string, language: string) => void;
}

export const CodeBlock: React.FC<CodeBlockProps> = ({
    children,
    className,
    inline = false,
}) => {
    const [copied, setCopied] = useState(false);
    const { isLight } = useActiveTheme();

    const match = /language-(\w+)/.exec(className || '');
    const declaredLang = match ? match[1] : '';
    const rawCode = extractText(children).replace(/\n$/, '');

    const langMeta = useMemo(() => detectCodeLanguage(rawCode, declaredLang), [rawCode, declaredLang]);
    const language = declaredLang || langMeta.label.toLowerCase();

    // ── Instant vibrant lines state (Synchronously ready on frame 0) ───────
    const [lines, setLines] = useState<HighlightedLine[]>(() => {
        const cached = getFromCache(rawCode, language);
        if (cached) return cached;
        return vibrantTokenize(rawCode);
    });

    useEffect(() => {
        if (!rawCode) {
            setLines([]);
            return;
        }

        const cached = getFromCache(rawCode, language);
        if (cached) {
            setLines(cached);
            return;
        }

        let cancelled = false;

        // Async Rust syntect call for deep grammar analysis
        invoke<HighlightedLine[]>('highlight_code', { code: rawCode, lang: language })
            .then(result => {
                if (!cancelled && Array.isArray(result) && result.length > 0) {
                    setInCache(rawCode, language, result);
                    setLines(result);
                }
            })
            .catch(() => {
                // Fallback already synchronously rendered by vibrantTokenize
            });

        return () => { cancelled = true; };
    }, [rawCode, language]);

    const handleCopy = useCallback(async () => {
        try {
            await copyToClipboard(rawCode);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch (err) {
            console.error('Failed to copy:', err);
        }
    }, [rawCode]);

    const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
        // Forward vertical scroll seamlessly to closest scroll container so wheel never traps inside code blocks
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            const scrollContainer = e.currentTarget.closest('.chat-scroll-container, .overflow-y-auto') as HTMLElement | null;
            if (scrollContainer) {
                scrollContainer.scrollTop += e.deltaY;
            }
        }
    }, []);

    const handleTag = useCallback(() => {
        window.dispatchEvent(new CustomEvent('mention-to-ai', {
            detail: {
                type: 'code',
                content: rawCode,
                label: `${langMeta.label || 'Code'} Snippet`,
                metadata: { language, source: 'chat' }
            }
        }));
    }, [rawCode, language, langMeta.label]);

    // ── Inline code: clean text, no dark box or border ────────────────────
    if (inline) {
        return (
            <code className="text-primary font-mono text-[13px] font-semibold bg-transparent border-0 px-0.5 tracking-tight break-all whitespace-normal">
                {children}
            </code>
        );
    }

    return (
        <div
            onWheel={handleWheel}
            className="code-block-wrapper group/code cursor-default select-text"
        >
            <div className="code-block-header">
                <div className="flex items-center min-w-0 select-none" title={langMeta.label}>
                    <FileIcon filename={langMeta.filename} className="w-3.5 h-3.5 shrink-0" />
                </div>

                <div className="code-actions">
                    <button
                        type="button"
                        onClick={handleTag}
                        className="code-action-btn tag-btn"
                        title="Tag in Chat"
                        aria-label="Tag in Chat"
                    >
                        <span className="material-symbols-outlined text-[15px]">add_comment</span>
                    </button>

                    <button
                        type="button"
                        onClick={handleCopy}
                        className="code-action-btn copy-btn"
                        title={copied ? 'Copied!' : 'Copy Code'}
                        aria-label="Copy Code"
                    >
                        <span className="material-symbols-outlined text-[15px]">
                            {copied ? 'check' : 'content_copy'}
                        </span>
                    </button>
                </div>
            </div>

            <div className="relative overflow-hidden">
                {/* Top smooth shadow fade (matching main source tab) */}
                <div className="code-shadow-top pointer-events-none" />

                <div className="code-block-content custom-scrollbar">
                    <pre>
                        <code className={`language-${language}`}>
                            {renderLines(lines, isLight)}
                        </code>
                    </pre>
                </div>

                {/* Bottom smooth shadow fade (matching main source tab) */}
                <div className="code-shadow-bottom pointer-events-none" />

                {/* Right edge smooth shadow fade for code overflow */}
                <div className="code-shadow-right pointer-events-none" />
            </div>
        </div>
    );
};
