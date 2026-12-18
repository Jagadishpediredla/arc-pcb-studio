/**
 * GenerativeUiFallback.tsx — Non-Intrusive In-Place Fallback UI for Broken Generative Blocks
 *
 * Provides a sleek, borderless, solid dark fallback when an AI-generated UI widget fails to render.
 * Adheres strictly to global UI design rules (solid opaque #161B24, borderless, soft elevation).
 * Features autonomous Auto-heal reporting and smart tag-to-chat with diagnostics.
 */

import React, { useState } from 'react';
import { copyToClipboard } from '../../utils/clipboard';
import { dispatchAutoHealRender } from '../../utils/generativeUiHealing';

export interface GenerativeUiFallbackProps {
    type: string;
    error: string;
    rawSnippet: string;
    title?: string;
    icon?: string;
    className?: string;
    onRetry?: () => void;
    onTag?: () => void;
}

export const GenerativeUiFallback: React.FC<GenerativeUiFallbackProps> = ({
    type,
    error,
    rawSnippet,
    title,
    icon = 'error_outline',
    className = '',
    onRetry,
    onTag,
}) => {
    const [showSource, setShowSource] = useState(false);
    const [copied, setCopied] = useState(false);
    const [reported, setReported] = useState(false);

    const handleCopy = () => {
        copyToClipboard(rawSnippet);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    const handleReport = () => {
        dispatchAutoHealRender({
            type,
            error,
            rawSnippet,
            manual: true,
        });
        setReported(true);
        setTimeout(() => setReported(false), 3000);
    };

    const handleTagError = () => {
        if (onTag) {
            onTag();
            return;
        }
        window.dispatchEvent(new CustomEvent('mention-to-ai', {
            detail: {
                type: 'ui-error',
                content: `Referencing UI Block "${title || type}" which failed to render.\nError: ${error}\n\nFailed specification snippet:\n\`\`\`\n${rawSnippet}\n\`\`\`\nPlease fix the error and provide an updated working implementation.`,
                label: `${title || type} [Error]`,
                icon: 'healing',
                metadata: {
                    source: 'chat-fallback',
                    type: 'ui-error',
                    title: title || type,
                    error,
                }
            }
        }));
    };

    return (
        <div className={`my-2.5 rounded-xl bg-card p-3 text-xs font-sans shadow-lg shadow-black/40 border-0 transition-all ${className}`}>
            {/* Header Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 select-none">
                <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-sm text-rose-400">{icon}</span>
                    <span className="font-semibold text-rose-300 text-[11px] tracking-tight">
                        {title || `${type} Error`}
                    </span>
                    <span className="px-2 py-0.5 rounded text-[9px] font-sans bg-elevated text-rose-300 border-0 font-medium">
                        {type}
                    </span>
                </div>

                <div className="flex items-center gap-1.5">
                    {/* View Source Toggle */}
                    <button
                        type="button"
                        onClick={() => setShowSource(prev => !prev)}
                        className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-medium transition-colors border-0 cursor-pointer ${
                            showSource
                                ? 'bg-white/15 text-white'
                                : 'text-zinc-400 hover:text-white bg-elevated hover:bg-elevated-hover'
                        }`}
                        aria-label="Toggle raw source code"
                    >
                        <span className="material-symbols-outlined text-[13px]">
                            {showSource ? 'visibility_off' : 'code'}
                        </span>
                        {showSource ? 'Hide Source' : 'View Source'}
                    </button>

                    {/* Report to Agent / Auto-Heal Button */}
                    <button
                        type="button"
                        onClick={handleReport}
                        disabled={reported}
                        className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-medium transition-all border-0 cursor-pointer ${
                            reported
                                ? 'bg-emerald-600/30 text-emerald-300'
                                : 'bg-rose-900/40 text-rose-200 hover:bg-rose-800/50'
                        }`}
                        aria-label="Dispatch error details to agent for autonomous healing"
                    >
                        <span className="material-symbols-outlined text-[13px]">
                            {reported ? 'check_circle' : 'auto_fix_high'}
                        </span>
                        {reported ? 'Reported' : 'Auto-heal'}
                    </button>

                    {/* Tag to Chat Button */}
                    <button
                        type="button"
                        onClick={handleTagError}
                        className="p-1.5 rounded-lg text-zinc-400 hover:text-rose-300 bg-elevated hover:bg-elevated-hover transition-colors border-0 cursor-pointer"
                        aria-label="Tag Error to Chat for AI Fix"
                    >
                        <span className="material-symbols-outlined text-[13px]">add_comment</span>
                    </button>

                    {/* Copy Source Button */}
                    <button
                        type="button"
                        onClick={handleCopy}
                        className="p-1.5 rounded-lg text-zinc-400 hover:text-white bg-elevated hover:bg-elevated-hover transition-colors border-0 cursor-pointer"
                        aria-label="Copy raw snippet"
                    >
                        <span className="material-symbols-outlined text-[13px]">
                            {copied ? 'check' : 'content_copy'}
                        </span>
                    </button>

                    {/* Optional Retry */}
                    {onRetry && (
                        <button
                            type="button"
                            onClick={onRetry}
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-white bg-elevated hover:bg-elevated-hover transition-colors border-0 cursor-pointer"
                            aria-label="Retry Rendering"
                        >
                            <span className="material-symbols-outlined text-[13px]">refresh</span>
                        </button>
                    )}
                </div>
            </div>

            {/* Error Diagnostics Content */}
            <div className="pt-2 text-[11px] text-rose-300/90 leading-relaxed break-words font-sans">
                {error}
            </div>

            {/* Expandable Source Code Viewer */}
            {showSource && (
                <div className="mt-2.5 pt-2 border-0 animate-in fade-in duration-150">
                    <div className="text-[10px] text-zinc-400 mb-1 font-medium">Failed Source Snippet:</div>
                    <pre className="max-h-48 overflow-auto p-2.5 rounded-lg bg-panel text-[10px] text-zinc-300 whitespace-pre-wrap break-all leading-normal border-0">
                        {rawSnippet}
                    </pre>
                </div>
            )}
        </div>
    );
};

export default GenerativeUiFallback;
