import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { SketchFile } from '../../types';
import { useFileZustandStore } from '../../store/FileStore';
import { useShallow } from 'zustand/react/shallow';
import { FileIcon } from '../../utils/fileIcons';
import { invoke } from '@tauri-apps/api/core';

interface SearchResultItem {
    file: string;
    line: number;
    content: string;
    matchStart?: number;
    matchEnd?: number;
}

interface GroupedFileResults {
    fileName: string;
    filePath: string;
    matches: SearchResultItem[];
}

interface SearchAreaProps {
    isActive?: boolean;
    onNavigate?: (fileName: string, line: number) => void;
    onReplace?: (fileName: string, oldText: string, newText: string) => void;
    onReplaceAll?: (oldText: string, newText: string, options: { caseSensitive: boolean; wholeWord: boolean; regex: boolean }) => number;
    onClose?: () => void;
}

const getDisplayFileName = (filePath: string): string => {
    const normalized = filePath.replace(/\\/g, '/');
    const idx = normalized.lastIndexOf('/');
    return idx >= 0 ? normalized.slice(idx + 1) : normalized;
};

export const SearchArea: React.FC<SearchAreaProps> = ({ isActive, onNavigate, onReplace, onReplaceAll, onClose }) => {
    const files = useFileZustandStore(useShallow(state => state.files));
    const projectPath = useFileZustandStore(state => state.projectPath);
    const updateFileContent = useFileZustandStore(state => state.updateFileContent);
    const saveFile = useFileZustandStore(state => state.saveFile);
    const searchInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (isActive) {
            requestAnimationFrame(() => searchInputRef.current?.focus());
        }
    }, [isActive]);

    const [query, setQuery] = useState('');
    const [replaceQuery, setReplaceQuery] = useState('');
    const [includeFilter, setIncludeFilter] = useState('');
    const [excludeFilter, setExcludeFilter] = useState('build, .git, node_modules');
    const [isCaseSensitive, setIsCaseSensitive] = useState(false);
    const [isWholeWord, setIsWholeWord] = useState(false);
    const [isRegex, setIsRegex] = useState(false);
    const [isReplaceOpen, setIsReplaceOpen] = useState(false);
    const [isFiltersOpen, setIsFiltersOpen] = useState(false);
    const [isSearching, setIsSearching] = useState(false);
    const [replaceCount, setReplaceCount] = useState<number | null>(null);
    const [results, setResults] = useState<SearchResultItem[]>([]);
    const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>({});
    const searchGenRef = useRef(0);

    const handleSearch = useCallback(async () => {
        const gen = ++searchGenRef.current;
        if (!query.trim()) {
            setResults([]);
            setIsSearching(false);
            return;
        }

        setIsSearching(true);
        setReplaceCount(null);

        try {
            // Try Rust multi-threaded native search first if projectPath is set
            if (projectPath) {
                try {
                    const rustResults = await invoke<any>('grep_search_structured', {
                        path: projectPath,
                        query,
                        case_insensitive: !isCaseSensitive,
                        head_limit: 250,
                    });
                    if (gen !== searchGenRef.current) return;

                    if (rustResults && Array.isArray(rustResults.matches)) {
                        const parsed: SearchResultItem[] = rustResults.matches.map((m: any) => ({
                            file: m.file || m.path,
                            line: m.line || 1,
                            content: (m.text || m.content || '').trim()
                        }));
                        setResults(parsed);
                        setIsSearching(false);
                        return;
                    }
                } catch {
                    if (gen !== searchGenRef.current) return;
                    // Fallback to in-memory workspace search
                }
            }

            // In-Memory Search Fallback
            const newResults: SearchResultItem[] = [];
            let flags = isCaseSensitive ? 'g' : 'gi';
            let pattern = isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

            if (isWholeWord && !isRegex) {
                pattern = `\\b${pattern}\\b`;
            }

            const regex = new RegExp(pattern, flags);
            const includes = includeFilter.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
            const excludes = excludeFilter.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

            Object.values(files).forEach((f) => {
                const file = f as SketchFile;
                if (typeof file.content !== 'string') return;

                const nameLower = (file.name || '').toLowerCase();
                const pathLower = (file.path || file.id || '').toLowerCase();

                // Apply includes filter
                if (includes.length > 0) {
                    const matchedInclude = includes.some(inc => nameLower.includes(inc) || pathLower.includes(inc));
                    if (!matchedInclude) return;
                }

                // Apply excludes filter
                if (excludes.length > 0) {
                    const matchedExclude = excludes.some(exc => nameLower.includes(exc) || pathLower.includes(exc));
                    if (matchedExclude) return;
                }

                const lines = file.content.split('\n');
                lines.forEach((lineContent, idx) => {
                    regex.lastIndex = 0;
                    if (regex.test(lineContent)) {
                        newResults.push({
                            file: file.path || file.id || file.name,
                            line: idx + 1,
                            content: lineContent.trim()
                        });
                    }
                });
            });

            if (gen !== searchGenRef.current) return;
            setResults(newResults);
        } catch (e) {
            if (gen === searchGenRef.current) console.error("Search error:", e);
        } finally {
            if (gen === searchGenRef.current) setIsSearching(false);
        }
    }, [query, isCaseSensitive, isWholeWord, isRegex, includeFilter, excludeFilter, files, projectPath]);

    // Debounced search trigger — skip background disk grep when Search panel is hidden
    useEffect(() => {
        if (isActive === false) return;
        const timer = setTimeout(() => {
            void handleSearch();
        }, 250);
        return () => clearTimeout(timer);
    }, [handleSearch, isActive]);

    // Group results by file
    const groupedResults = useMemo<GroupedFileResults[]>(() => {
        const groups: Record<string, SearchResultItem[]> = {};

        results.forEach(res => {
            if (!groups[res.file]) {
                groups[res.file] = [];
            }
            groups[res.file].push(res);
        });

        return Object.entries(groups).map(([filePath, matches]) => ({
            fileName: getDisplayFileName(filePath),
            filePath,
            matches
        }));
    }, [results]);

    const handleReplaceAll = () => {
        if (!query.trim() || !replaceQuery) return;

        let totalReplaced = 0;

        if (onReplaceAll) {
            totalReplaced = onReplaceAll(query, replaceQuery, {
                caseSensitive: isCaseSensitive,
                wholeWord: isWholeWord,
                regex: isRegex
            });
        } else {
            // Direct store replacement
            let flags = isCaseSensitive ? 'g' : 'gi';
            let pattern = isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (isWholeWord && !isRegex) pattern = `\\b${pattern}\\b`;
            const regex = new RegExp(pattern, flags);

            Object.values(files).forEach(f => {
                const file = f as SketchFile;
                if (typeof file.content === 'string' && regex.test(file.content)) {
                    const matchCount = (file.content.match(regex) || []).length;
                    totalReplaced += matchCount;
                    const updated = file.content.replace(regex, replaceQuery);
                    updateFileContent(file.id, updated);
                    saveFile(file.id);
                }
            });
        }

        setReplaceCount(totalReplaced);
        setTimeout(handleSearch, 150);
    };

    const toggleFileCollapse = (fileName: string) => {
        setCollapsedFiles(prev => ({
            ...prev,
            [fileName]: !prev[fileName]
        }));
    };

    const collapseAll = () => {
        const all: Record<string, boolean> = {};
        groupedResults.forEach(g => { all[g.filePath] = true; });
        setCollapsedFiles(all);
    };

    const expandAll = () => {
        setCollapsedFiles({});
    };

    return (
        <div className="flex flex-col h-full w-full min-w-0 bg-sidebar text-xs font-sans select-none overflow-hidden">
            {/* Header & Inputs */}
            <div className="p-3 border-b border-border-dim space-y-2 shrink-0">
                <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-bold text-text-secondary uppercase tracking-wider truncate">
                        Search
                    </span>
                    <div className="flex items-center gap-0.5 shrink-0">
                        <button
                            onClick={expandAll}
                            className="p-1 text-text-tertiary hover:text-text-primary rounded-md hover:bg-bg-hover transition-colors border-0 bg-transparent cursor-pointer"
                            data-tooltip="Expand All"
                        >
                            <span className="material-symbols-outlined text-sm">unfold_more</span>
                        </button>
                        <button
                            onClick={collapseAll}
                            className="p-1 text-text-tertiary hover:text-text-primary rounded-md hover:bg-bg-hover transition-colors border-0 bg-transparent cursor-pointer"
                            data-tooltip="Collapse All"
                        >
                            <span className="material-symbols-outlined text-sm">unfold_less</span>
                        </button>
                        <button
                            onClick={handleSearch}
                            className="p-1 text-text-tertiary hover:text-text-primary rounded-md hover:bg-bg-hover transition-colors border-0 bg-transparent cursor-pointer"
                            data-tooltip="Refresh Search"
                        >
                            <span className="material-symbols-outlined text-sm">refresh</span>
                        </button>
                        {onClose && (
                            <button
                                onClick={onClose}
                                className="p-1 text-text-tertiary hover:text-text-primary rounded-md hover:bg-bg-hover transition-colors ml-0.5 border-0 bg-transparent cursor-pointer"
                                data-tooltip="Back to Files"
                            >
                                <span className="material-symbols-outlined text-sm">close</span>
                            </button>
                        )}
                    </div>
                </div>

                {/* Search Box */}
                <div className="relative flex items-center bg-card border-0 rounded-lg overflow-hidden shadow-[0_4px_12px_rgba(0,0,0,0.28)]">
                    <input
                        ref={searchInputRef}
                        type="text"
                        value={query}
                        onChange={e => setQuery(e.target.value)}
                        onKeyDown={e => {
                            if (e.nativeEvent?.isComposing || (e as any).keyCode === 229) return;
                            if (e.key === 'Enter') handleSearch();
                        }}
                        placeholder="Search workspace..."
                        className="w-full min-w-0 bg-transparent px-2.5 py-1.5 text-xs text-text-primary placeholder:text-text-muted outline-none border-none"
                    />
                    <div className="flex items-center pr-1 gap-0.5 shrink-0">
                        <button
                            onClick={() => setIsCaseSensitive(!isCaseSensitive)}
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold transition-colors border-0 cursor-pointer ${
                                isCaseSensitive ? 'bg-elevated-hover text-text-primary' : 'bg-transparent text-text-muted hover:text-text-primary'
                            }`}
                            data-tooltip="Match Case (Alt+C)"
                        >
                            Aa
                        </button>
                        <button
                            onClick={() => setIsWholeWord(!isWholeWord)}
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold transition-colors border-0 cursor-pointer ${
                                isWholeWord ? 'bg-elevated-hover text-text-primary' : 'bg-transparent text-text-muted hover:text-text-primary'
                            }`}
                            data-tooltip="Match Whole Word (Alt+W)"
                        >
                            \b
                        </button>
                        <button
                            onClick={() => setIsRegex(!isRegex)}
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold transition-colors border-0 cursor-pointer ${
                                isRegex ? 'bg-elevated-hover text-text-primary' : 'bg-transparent text-text-muted hover:text-text-primary'
                            }`}
                            data-tooltip="Use Regular Expression (Alt+R)"
                        >
                            .*
                        </button>
                    </div>
                </div>

                {/* Replace Box */}
                {isReplaceOpen && (
                    <div className="flex items-center gap-1.5">
                        <div className="relative flex-1 min-w-0 flex items-center bg-card border-0 rounded-lg overflow-hidden shadow-[0_4px_12px_rgba(0,0,0,0.28)]">
                            <input
                                type="text"
                                value={replaceQuery}
                                onChange={e => setReplaceQuery(e.target.value)}
                                placeholder="Replace with..."
                                className="w-full min-w-0 bg-transparent px-2.5 py-1.5 text-xs text-text-primary placeholder:text-text-muted outline-none border-none"
                            />
                        </div>
                        <button
                            onClick={handleReplaceAll}
                            disabled={!query.trim() || !replaceQuery || results.length === 0}
                            className="px-2.5 py-1.5 bg-primary hover:bg-primary-hover text-on-primary border-0 rounded-lg text-xs font-medium disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center gap-1 shrink-0 cursor-pointer"
                            data-tooltip="Replace All in Files"
                        >
                            <span className="material-symbols-outlined text-[13px]">find_replace</span>
                            All
                        </button>
                    </div>
                )}

                {/* Sub-tools (Toggle Replace & Toggle Filters) */}
                <div className="flex items-center justify-between text-[11px] pt-0.5">
                    <button
                        onClick={() => setIsReplaceOpen(!isReplaceOpen)}
                        className={`flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-bg-hover transition-colors border-0 bg-transparent cursor-pointer ${isReplaceOpen ? 'text-text-primary font-semibold' : 'text-text-muted'}`}
                    >
                        <span className="material-symbols-outlined text-[13px]">
                            {isReplaceOpen ? 'expand_less' : 'find_replace'}
                        </span>
                        {isReplaceOpen ? 'Hide Replace' : 'Replace'}
                    </button>

                    <button
                        onClick={() => setIsFiltersOpen(!isFiltersOpen)}
                        className={`flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-bg-hover transition-colors border-0 bg-transparent cursor-pointer ${isFiltersOpen ? 'text-text-primary font-semibold' : 'text-text-muted'}`}
                    >
                        <span className="material-symbols-outlined text-[13px]">filter_alt</span>
                        {isFiltersOpen ? 'Hide Filters' : 'Filters'}
                    </button>
                </div>

                {/* File Filters (Include / Exclude) */}
                {isFiltersOpen && (
                    <div className="space-y-1.5 pt-1 border-t border-border-dim">
                        <div>
                            <span className="text-[10px] text-text-muted block mb-0.5">Include</span>
                            <input
                                type="text"
                                value={includeFilter}
                                onChange={e => setIncludeFilter(e.target.value)}
                                placeholder="*.ino, src/**"
                                className="w-full bg-card border-0 rounded-lg px-2 py-1 text-xs text-text-primary outline-none"
                            />
                        </div>
                        <div>
                            <span className="text-[10px] text-text-muted block mb-0.5">Exclude</span>
                            <input
                                type="text"
                                value={excludeFilter}
                                onChange={e => setExcludeFilter(e.target.value)}
                                placeholder="build, node_modules"
                                className="w-full bg-card border-0 rounded-lg px-2 py-1 text-xs text-text-primary outline-none"
                            />
                        </div>
                    </div>
                )}

                {/* Replaced Status Banner */}
                {replaceCount !== null && (
                    <div className="px-2.5 py-1 rounded-lg bg-card text-emerald-400 text-[10px] flex items-center justify-between">
                        <span>Replaced {replaceCount}</span>
                        <button onClick={() => setReplaceCount(null)} className="text-text-muted hover:text-text-primary border-0 bg-transparent cursor-pointer">✕</button>
                    </div>
                )}
            </div>

            {/* Results Tree */}
            <div className="flex-1 overflow-y-auto custom-scrollbar p-1">
                {isSearching ? (
                    <div className="flex items-center justify-center py-12 gap-2 text-text-muted">
                        <span className="material-symbols-outlined animate-spin text-base">progress_activity</span>
                        <span>Searching files...</span>
                    </div>
                ) : results.length === 0 && query ? (
                    <div className="py-12 text-center text-text-muted text-xs italic">
                        No matches found for "{query}".
                    </div>
                ) : (
                    groupedResults.map(group => {
                        const isCollapsed = collapsedFiles[group.filePath];
                        return (
                            <div key={group.filePath} className="mb-1 rounded-lg overflow-hidden">
                                {/* File Group Header */}
                                <div
                                    onClick={() => toggleFileCollapse(group.filePath)}
                                    title={group.filePath}
                                    className="flex items-center justify-between px-2 py-1.5 bg-card hover:bg-elevated cursor-pointer transition-colors rounded-lg"
                                >
                                    <div className="flex items-center gap-1.5 min-w-0">
                                        <span className="material-symbols-outlined text-[13px] text-text-muted transition-transform duration-150 shrink-0" style={{ transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)' }}>
                                            expand_more
                                        </span>
                                        <FileIcon filename={group.fileName} className="w-3.5 h-3.5 shrink-0" />
                                        <span className="font-semibold text-text-primary truncate">
                                            {group.fileName}
                                        </span>
                                    </div>
                                    <span className="text-[10px] font-sans px-1.5 py-0.5 rounded-md bg-elevated text-text-secondary shrink-0">
                                        {group.matches.length}
                                    </span>
                                </div>

                                {/* Line Matches */}
                                {!isCollapsed && (
                                    <div className="pl-4 pr-1 py-0.5 space-y-0.5">
                                        {group.matches.map((item, idx) => (
                                            <div
                                                key={idx}
                                                onClick={() => onNavigate && onNavigate(item.file, item.line)}
                                                className="px-2 py-1 rounded hover:bg-bg-hover cursor-pointer flex items-baseline gap-2 group transition-colors"
                                            >
                                                <span className="text-[10px] font-sans text-text-muted group-hover:text-primary-bright shrink-0 w-6 text-right">
                                                    {item.line}
                                                </span>
                                                <span className="text-[11px] text-text-secondary truncate group-hover:text-text-primary font-sans">
                                                    {item.content}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        );
                    })
                )}
            </div>

            {/* Footer Metrics */}
            {results.length > 0 && (
                <div data-tile-footer="true" className="px-3 py-1.5 border-t border-border-dim text-[10px] text-text-muted flex items-center justify-between bg-white/[0.01]">
                    <span>{results.length} matches in {groupedResults.length} files</span>
                    <span className="font-sans opacity-60">Ripgrep Engine</span>
                </div>
            )}
        </div>
    );
};
