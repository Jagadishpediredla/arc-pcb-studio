import React, { useState, useEffect, useRef, useMemo } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { Search, Download, FileText, ImageIcon, Loader2, Save, ExternalLink, Database, Zap, Activity, CheckCircle2, AlertCircle, ChevronRight, Cpu, Globe, FileSearch, Home } from 'lucide-react';
import { datasheetService, ComponentResult } from '../../services/datasheetService';
import { datasheetHunter, DatasheetItem } from '../../services/DatasheetHunterService';
import { ComponentImages } from './ComponentImages';
import { HardwareSmartImage } from './HardwareImageFallback';
import { arcToast } from '../../utils/toast';
import { emitArcEvent, onArcEvent } from '../../services/events/arcEvents';
import { memxFactory } from '../../services/MemxFactoryService';
import { Brain } from 'lucide-react';
import { BrandIcon } from '../../utils/brandIcons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { isDirectPdfUrl, unwrapSearchRedirectUrl } from '../../services/web/pdfLinkUtils';

const YouTubeIcon: React.FC<{ className?: string; size?: number }> = ({ className = '', size = 16 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className}>
        <rect width="24" height="24" rx="5" fill="#EF4444" />
        <path d="M10 8.5L16 12L10 15.5V8.5Z" fill="white" />
    </svg>
);

const isYouTubeItem = (item: DatasheetItem): boolean => {
    const id = (item.id || '').toLowerCase();
    const name = (item.name || '').toLowerCase();
    const manufacturer = (item.manufacturer || '').toLowerCase();
    const category = (item.category || '').toLowerCase();
    const desc = (item.description || '').toLowerCase();
    
    return manufacturer === 'youtube' ||
           category.includes('youtube') ||
           category.includes('yt') ||
           id.startsWith('yt_') ||
           name.startsWith('yt_') ||
           desc.includes('youtube');
};

export const DatasheetVault: React.FC = () => {
    const [query, setQuery] = useState('');
    const [searchTerms, setSearchTerms] = useState('');
    const [results, setResults] = useState<ComponentResult[]>([]);
    const [stats, setStats] = useState<Record<string, number>>({});
    const [saved, setSaved] = useState<DatasheetItem[]>([]);
    const [loading, setLoading] = useState(false);
    const [hasSearched, setHasSearched] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [providerHealth, setProviderHealth] = useState<Record<string, 'pending' | 'active' | 'error' | 'idle'>>({
        'Global Web': 'idle',
        'DuckDuckGo': 'idle',
        'Bing': 'idle',
        'SparkFun': 'idle',
        'Analog Devices': 'idle',
        'Datasheet Archive': 'idle'
    });

    useEffect(() => {
        loadSaved();
        const handler = () => loadSaved();
        const offDatasheets = onArcEvent('arc-datasheets-updated', handler);
        
        // Process any queued offline capsules when network is restored
        const handleOnline = () => {
            void invoke('memx_process_pending_queue').catch(() => {});
        };
        window.addEventListener('online', handleOnline);
        void invoke('memx_process_pending_queue').catch(() => {});

        return () => {
            offDatasheets();
            window.removeEventListener('online', handleOnline);
        };
    }, []);

    // Return to homepage instantly when search is cleared
    useEffect(() => {
        if (!query.trim()) {
            setHasSearched(false);
            setResults([]);
            setStats({});
        }
    }, [query]);

    const searchReqIdRef = useRef(0);
    const handleSearchRef = useRef<(e?: React.FormEvent, forcedQuery?: string, bypassCache?: boolean) => Promise<void>>(async () => {});

    // Handle external search triggers
    useEffect(() => {
        const handleTrigger = (e: any) => {
            if (e.detail?.query) {
                setQuery(e.detail.query);
                void handleSearchRef.current(undefined, e.detail.query);
            }
        };
        window.addEventListener('trigger-datasheet-search', handleTrigger);
        return () => window.removeEventListener('trigger-datasheet-search', handleTrigger);
    }, []);

    const loadSaved = async () => {
        const data = await datasheetHunter.loadDatasheets(true);
        setSaved(data);
    };

    const handleSearch = async (e?: React.FormEvent, forcedQuery?: string, bypassCache = false) => {
        if (e) e.preventDefault();
        const searchTermsToUse = (forcedQuery || query).trim();
        if (!searchTermsToUse) return;
        const reqId = ++searchReqIdRef.current;
        
        setLoading(true);
        setError(null);
        setHasSearched(true);
        setSearchTerms(searchTermsToUse);
        if (forcedQuery) setQuery(forcedQuery);

        // Reset health for fresh search
        setProviderHealth({
            'Global Web': 'pending',
            'DuckDuckGo': 'pending',
            'Bing': 'pending',
            'SparkFun': 'pending',
            'Analog Devices': 'pending',
            'Datasheet Archive': 'pending'
        });

        try {
            console.log('[Vault] Executing live streaming intelligence search for:', searchTermsToUse);
            
            let resultCount = 0;
            await datasheetService.searchStreaming(searchTermsToUse, (latestResults) => {
                if (reqId !== searchReqIdRef.current) return;
                setResults(latestResults);
                resultCount = latestResults.length;
                
                // Extract which providers have returned results from the source strings
                setProviderHealth(prev => {
                    const next = { ...prev };
                    latestResults.forEach(r => {
                        if (r.source?.includes('Web') || r.source?.includes('Google')) next['Global Web'] = 'active';
                        if (r.source?.includes('DuckDuckGo')) next['DuckDuckGo'] = 'active';
                        if (r.source?.includes('Bing')) next['Bing'] = 'active';
                        if (r.source?.includes('SparkFun')) next['SparkFun'] = 'active';
                        if (r.source?.includes('Analog')) next['Analog Devices'] = 'active';
                        if (r.source?.includes('Archive')) next['Datasheet Archive'] = 'active';
                    });
                    return next;
                });

                // Once we have some results, we can stop the initial spinner
                if (latestResults.length > 0) {
                    setLoading(false);
                }
            }, bypassCache);
            
            if (reqId !== searchReqIdRef.current) return;
            // Mark remaining as idle/done
            setProviderHealth(prev => {
                const final = { ...prev };
                Object.keys(final).forEach(k => {
                    if (final[k] === 'pending') final[k] = 'idle';
                });
                return final;
            });

            if (resultCount === 0) {
                console.warn('[Vault] Search returned zero results for:', searchTermsToUse);
                setLoading(false);
            }
        } catch (error) {
            if (reqId !== searchReqIdRef.current) return;
            console.error('Search failed:', error);
            setError('Search failed. Intelligence engine timeout.');
            setLoading(false);
        }
    };
    handleSearchRef.current = handleSearch;

    const allResultLinks = useMemo(() => results.map(r => r.link), [results]);

    const suggestions = ['ESP32', 'LM324', 'NE555', 'ATmega328', 'STM32F103', 'MPU6050', 'DHT22', 'SSD1306'];

    const handleClearSearch = () => {
        searchReqIdRef.current++;
        setQuery('');
        setHasSearched(false);
        setResults([]);
        setStats({});
        setLoading(false);
    };

    return (
        <div className="flex flex-col h-full overflow-hidden bg-panel text-text-primary font-sans selection:bg-blue-600/30 animate-in fade-in duration-300">
            {/* Premium Header */}
            <header className="shrink-0 bg-card sticky top-0 z-50 py-3 shadow-md border-0">
                <div className="max-w-5xl mx-auto px-6 flex items-center justify-between gap-6">
                    <div className="text-sm font-bold tracking-tight text-text-primary flex items-center gap-2 shrink-0 cursor-pointer select-none" onClick={handleClearSearch}>
                        <span className="font-semibold tracking-tight text-text-primary">Data Vault</span>
                    </div>
                    
                    <div className="flex-1 max-w-lg relative group flex items-center gap-2">
                        <form onSubmit={(e) => handleSearch(e)} className="relative flex items-center gap-2 w-full">
                            {hasSearched && (
                                <button
                                    type="button"
                                    onClick={handleClearSearch}
                                    className="p-2 bg-panel hover:bg-elevated border-0 rounded-xl text-text-secondary hover:text-text-primary transition-colors shadow-sm cursor-pointer"
                                    title="Back to Home"
                                >
                                    <Home className="w-4 h-4" />
                                </button>
                            )}
                            <div className="relative flex-1">
                                <input
                                    type="text"
                                    value={query}
                                    onChange={(e) => setQuery(e.target.value)}
                                    placeholder="Search component, datasheet, chip pinout..."
                                    className="w-full bg-panel border-0 rounded-xl pl-4 pr-10 py-2.5 text-xs text-text-primary placeholder-text-secondary outline-none focus:bg-elevated focus:ring-2 focus:ring-blue-500/30 transition-all font-sans"
                                />
                                <div className="absolute right-1 top-1 bottom-1 w-8 bg-primary hover:bg-primary-hover rounded-lg flex items-center justify-center text-on-primary transition-all cursor-pointer shadow-sm" onClick={(e) => handleSearch()}>
                                    {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                                </div>
                            </div>
                        </form>
                    </div>
                </div>
            </header>

            {/* Main Content Area */}
            <main className="flex-1 overflow-y-auto custom-scrollbar">
                <div className="max-w-5xl mx-auto px-6 py-6">
                    {error && (
                        <div className="mb-6 p-3.5 rounded-xl bg-rose-950/40 text-rose-300 flex items-center gap-3 border-0 text-xs font-semibold shadow-md">
                            <AlertCircle className="w-4 h-4 flex-shrink-0" />
                            <p>{error}</p>
                        </div>
                    )}

                    {!hasSearched ? (
                        <div className="py-4 flex flex-col items-center justify-center text-center">
                            <h1 className="text-2xl font-bold text-text-primary mb-4 tracking-tight">
                                Technical Data Vault
                            </h1>

                            {/* Popular Suggestions */}
                            <div className="flex flex-col items-center gap-2.5 mb-8">
                                <span className="text-[11px] font-semibold uppercase tracking-wider text-text-secondary">Popular Searches</span>
                                <div className="flex flex-wrap items-center justify-center gap-2 max-w-xl">
                                    {suggestions.map(s => (
                                        <button
                                            key={s}
                                            onClick={() => {
                                                setQuery(s);
                                                handleSearch(undefined, s);
                                            }}
                                            className="px-3.5 py-1.5 bg-card hover:bg-bg-active text-xs font-semibold text-text-secondary hover:text-text-primary rounded-lg transition-all border-0 shadow-sm cursor-pointer"
                                        >
                                            {s}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* Vaulted Library Grid */}
                            {saved.length > 0 ? (
                                <div className="text-left w-full mt-2 space-y-6">
                                    <div className="flex items-center justify-between pb-1">
                                        <h2 className="text-xs font-bold uppercase tracking-wider text-text-secondary flex items-center gap-2">
                                            <Cpu className="w-4 h-4 text-accent-cyan" />
                                            Vaulted Assets ({saved.length})
                                        </h2>
                                    </div>
                                    
                                    {/* Images Section - Visual Preview Thumbnails */}
                                    {saved.filter(item => item.id.startsWith('img_') || ['png', 'jpg', 'jpeg', 'svg', 'webp'].includes(item.extension || '')).length > 0 && (
                                        <div className="space-y-3">
                                            <span className="text-[11px] uppercase text-text-secondary font-bold tracking-wider">Image Previews & Diagrams</span>
                                            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                                                {saved.filter(item => item.id.startsWith('img_') || ['png', 'jpg', 'jpeg', 'svg', 'webp'].includes(item.extension || '')).map(item => (
                                                    <VaultedImageItem 
                                                        key={item.id} 
                                                        item={item} 
                                                        onDelete={async () => {
                                                            await datasheetHunter.removeDatasheet(item.id);
                                                            loadSaved();
                                                            arcToast.success('Removed', `${item.name} deleted.`);
                                                        }}
                                                    />
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    {/* PDF / Document Section - Simple Clean List Rows */}
                                    {saved.filter(item => !item.id.startsWith('img_') && !['png', 'jpg', 'jpeg', 'svg', 'webp'].includes(item.extension || '')).length > 0 && (
                                        <div className="space-y-3">
                                            <span className="text-[11px] uppercase text-text-secondary font-bold tracking-wider">Datasheets & Specs</span>
                                            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                                                {saved.filter(item => !item.id.startsWith('img_') && !['png', 'jpg', 'jpeg', 'svg', 'webp'].includes(item.extension || '')).map(item => (
                                                    <div 
                                                        key={item.id}
                                                        className="px-4 py-3 rounded-xl bg-card bg-[image:var(--gradient-card)] hover:bg-none hover:bg-elevated transition-colors flex items-center justify-between group cursor-pointer border-0 shadow-md"
                                                        onClick={async () => {
                                                            const path = await datasheetHunter.getFilePath(item.id, item.extension || 'pdf');
                                                            window.dispatchEvent(new CustomEvent('app-open-file', { detail: path }));
                                                        }}
                                                    >
                                                        <div className="flex items-center gap-3 min-w-0 pr-2">
                                                            {isYouTubeItem(item) ? (
                                                                <YouTubeIcon size={16} className="shrink-0" />
                                                            ) : (
                                                                <FileText className="w-4 h-4 text-rose-400 shrink-0" />
                                                            )}
                                                            <span className="text-xs font-semibold text-text-primary group-hover:text-text-primary truncate" title={item.name}>
                                                                {item.name}
                                                            </span>
                                                        </div>
                                                        <button
                                                            onClick={async (e) => {
                                                                e.stopPropagation();
                                                                await datasheetHunter.removeDatasheet(item.id);
                                                                loadSaved();
                                                                arcToast.success('Removed', `${item.name} deleted.`);
                                                            }}
                                                            className="p-1 text-text-secondary hover:text-accent-rose rounded transition-colors opacity-0 group-hover:opacity-100 shrink-0 border-0 bg-transparent cursor-pointer"
                                                            title="Delete"
                                                        >
                                                            <span className="material-symbols-outlined text-[16px]">delete</span>
                                                        </button>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <div className="p-8 bg-card rounded-xl max-w-md w-full text-center text-text-secondary text-xs shadow-md border-0">
                                    <FileSearch className="w-8 h-8 mx-auto mb-2 text-text-tertiary" />
                                    No local datasheets in your project vault yet.
                                </div>
                            )}
                        </div>
                    ) : (
                        <div className="space-y-6 animate-in fade-in duration-300">
                            {/* Header row with search meta and home navigation */}
                            <div className="bg-card rounded-xl px-4 py-3 flex items-center justify-between shadow-md border-0">
                                <div className="flex items-center gap-3">
                                    <button
                                        onClick={handleClearSearch}
                                        className="text-xs font-semibold text-text-primary hover:text-text-primary flex items-center gap-1.5 bg-elevated hover:bg-elevated-hover px-3 py-1.5 rounded-lg border-0 transition-colors cursor-pointer"
                                    >
                                        <Home className="w-3.5 h-3.5" />
                                        Home
                                    </button>
                                    <span className="text-text-secondary text-xs font-semibold">Results for &quot;{searchTerms}&quot;</span>
                                </div>
                                <span className="text-xs font-semibold text-text-secondary font-mono">{results.length} files located</span>
                            </div>

                            {/* TOP 8 IMAGES SECTION - Exact requirement */}
                            <div>
                                <ComponentImages query={searchTerms} limit={8} />
                            </div>

                            {/* RESULTS LIST - Horizontal Cards */}
                            <div className="space-y-3">
                                <h2 className="text-xs font-bold uppercase tracking-wider text-text-secondary flex items-center gap-2">
                                    <Cpu className="w-4 h-4 text-accent-cyan" />
                                    Available Documents
                                </h2>

                                {loading ? (
                                    <div className="py-16 flex flex-col items-center justify-center text-text-secondary bg-card rounded-xl border-0 shadow-md">
                                        <Loader2 className="w-8 h-8 animate-spin text-blue-500 mb-3" />
                                        <p className="font-semibold text-text-secondary text-xs">Sourcing global databases...</p>
                                    </div>
                                ) : results.length === 0 ? (
                                    <div className="text-center py-16 text-text-secondary bg-card rounded-xl border-0 shadow-md">
                                        <Search className="w-10 h-10 mx-auto mb-3 text-text-tertiary" />
                                        <h3 className="text-xs font-bold text-text-primary mb-1">No documents found</h3>
                                    </div>
                                ) : (
                                    <div className="bg-card border-0 rounded-xl p-3 shadow-lg space-y-2.5">
                                        {results.map((item, idx) => {
                                            const fallbacks = allResultLinks.filter(link => link !== item.link);
                                            return (
                                                <div 
                                                    key={item.id || item.link || idx} 
                                                    className="animate-in fade-in duration-300"
                                                >
                                                    <HorizontalResultCard 
                                                        item={item} 
                                                        onRefreshSaved={loadSaved}
                                                        fallbacks={fallbacks}
                                                    />
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            </main>
        </div>
    );
};

const HorizontalResultCard: React.FC<{ 
    item: ComponentResult; 
    onRefreshSaved: () => void;
    fallbacks?: string[];
}> = ({ item, onRefreshSaved, fallbacks = [] }) => {
    const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
    const [viewLoading, setViewLoading] = useState(false);
    const [memoryStatus, setMemoryStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [statusLine, setStatusLine] = useState('');

    const getSourceIcon = (source: string) => {
        const s = source.toLowerCase();
        if (s.includes('sparkfun')) return <Zap className="w-4 h-4 text-amber-500" />;
        if (s.includes('analog')) return <Activity className="w-4 h-4 text-indigo-500" />;
        if (s.includes('bing')) return <Globe className="w-4 h-4 text-accent-blue" />;
        if (s.includes('duckduckgo')) return <Globe className="w-4 h-4 text-accent-cyan" />;
        if (s.includes('web')) return <Globe className="w-4 h-4 text-accent-blue" />;
        if (s.includes('archive')) return <Database className="w-4 h-4 text-text-secondary" />;
        return <FileText className="w-4 h-4 text-text-tertiary" />;
    };

    const getBrandedSource = (source: string) => {
        const s = source.toLowerCase();
        if (s.includes('bing')) return { name: 'Bing', sub: source.match(/\((.*?)\)/)?.[1] || 'Web' };
        if (s.includes('duckduckgo')) return { name: 'DuckDuckGo', sub: source.match(/\((.*?)\)/)?.[1] || 'Web' };
        if (s.includes('sparkfun')) return { name: 'SparkFun', sub: 'CDN' };
        if (s.includes('analog')) return { name: 'Analog Devices', sub: 'Verified' };
        if (s.includes('archive')) return { name: 'Datasheet Archive', sub: 'Index' };
        return { name: source, sub: 'Web' };
    };

    const handleDownload = async () => {
        if (status === 'loading') return;
        setStatus('loading');
        setErrorMessage(null);

        try {
            const res = await datasheetService.download(item.id, fallbacks, item);
            if (res.success) {
                setStatus('success');
                arcToast.success(
                    'Datasheet Vaulted',
                    `${item.title} has been successfully verified and saved.`,
                    {
                        label: 'Open Vault',
                        onClick: () => {
                            window.dispatchEvent(new CustomEvent('app-open-memory-vault', {
                                detail: { tab: 'data-vault', highlightTitle: item.title }
                            }));
                        }
                    },
                    6000
                );
                onRefreshSaved();
                emitArcEvent('arc-datasheets-updated');
                window.dispatchEvent(new CustomEvent('arc-vault-item-added', { detail: { type: 'pdf', title: item.title } }));
                setTimeout(() => setStatus('idle'), 3000);
            } else {
                setStatus('error');
                setErrorMessage(res.error || 'Failed to write file to disk.');
                arcToast.error('Download Failed', res.error || 'The intelligence engine could not write the file.');
            }
        } catch (error: any) {
            console.error('Download failed:', error);
            setStatus('error');
            setErrorMessage(error.message || 'Network error or intelligence engine timeout.');
            arcToast.error('System Error', error.message || 'An unexpected error occurred during the sourcing process.');
        }
    };

    const handleCreateMemory = async () => {
        if (memoryStatus === 'loading') return;
        setMemoryStatus('loading');
        setErrorMessage(null);
        setStatusLine('1/3 Sourcing PDF...');

        try {
            // 1. Ensure the PDF is downloaded locally with exact file path resolution
            let localPdfPath = '';

            // Check if already in local manifest
            const localManifest = await datasheetHunter.loadDatasheets();
            const existing = localManifest.find(d => d.id === item.id || d.name === item.title || (item.localPath && d.id === item.localPath));
            if (existing) {
                const checkPath = await datasheetHunter.getFilePath(existing.id, existing.extension || 'pdf');
                const fileOnDisk = await invoke<boolean>('file_exists', { path: checkPath }).catch(() => false);
                if (fileOnDisk) {
                    localPdfPath = checkPath;
                }
            }

            if (!localPdfPath && item.localPath) {
                const fileOnDisk = await invoke<boolean>('file_exists', { path: item.localPath }).catch(() => false);
                if (fileOnDisk) {
                    localPdfPath = item.localPath;
                }
            }

            if (!localPdfPath) {
                setStatusLine('1/3 Downloading PDF...');
                const dlRes = await datasheetService.download(item.id, fallbacks, item);
                if (!dlRes.success || !dlRes.path) {
                    throw new Error(dlRes.error || 'Failed to download datasheet PDF.');
                }
                localPdfPath = dlRes.path;
                onRefreshSaved();
                emitArcEvent('arc-datasheets-updated');
                window.dispatchEvent(new CustomEvent('arc-vault-item-added', { detail: { type: 'pdf', title: item.title } }));
            }

            // Verify localPdfPath exists before passing to Rust
            const existsOnDisk = await invoke<boolean>('file_exists', { path: localPdfPath }).catch(() => false);
            if (!existsOnDisk) {
                throw new Error(`Downloaded datasheet not found on disk at: ${localPdfPath}`);
            }

            // 2. Ingest via Native Rust MEMX Engine (decompiles PDF, generates 30s/hierarchical chunks, creates companion .md and registers in DataVault)
            setStatusLine('2/3 Decompiling & Chunks...');
            const res = await invoke<any>('memx_ingest_source', {
                source: localPdfPath,
                outputPath: undefined,
            });

            // 3. Vectorize document chunks into embeddings (immediate if online, queued if offline)
            setStatusLine('3/3 Embedding Vectors...');
            try {
                const vecRes = await invoke<any>('memx_vectorize_capsule', {
                    capsulePath: res.capsule_path,
                    model: 'perplexity/pplx-embed-v1-0.6b',
                });
                if (vecRes?.is_queued) {
                    console.log('[DatasheetVault] Offline mode: capsule queued for vectorization when online');
                }
            } catch (vErr) {
                console.warn('[DatasheetVault] Background vectorization note:', vErr);
            }

            setMemoryStatus('success');
            arcToast.success(
                'MEMX Capsule Ready',
                `Created memory and vector index for ${item.title}`,
                {
                    label: 'Open Vault',
                    onClick: () => {
                        window.dispatchEvent(new CustomEvent('app-open-memory-vault', {
                            detail: { tab: 'memories', highlightTitle: item.title }
                        }));
                    }
                },
                6000
            );
            window.dispatchEvent(new CustomEvent('memex-vault-updated'));
            emitArcEvent('arc-datasheets-updated');
            window.dispatchEvent(new CustomEvent('arc-vault-item-added', { detail: { type: 'memory', title: item.title } }));

            // Auto-tag capsule chip into AI Chat input so user can directly ask questions without searching
            const cleanTitle = item.title || (item as any).name || 'Datasheet';
            const virtualFilename = cleanTitle.toLowerCase().endsWith('.pdf') ? cleanTitle : `${cleanTitle}.pdf`;
            window.dispatchEvent(
                new CustomEvent('mention-to-ai', {
                    detail: {
                        type: 'file',
                        label: cleanTitle,
                        content: `[Knowledge Capsule: ${item.title}]\nPath: ${res.capsule_path}\nType: Datasheet Spec\nDirective: Query this capsule via 'memx_tool' for specific parameters, pinouts, or technical questions: memx_tool(action="query", capsule_path="${res.capsule_path}", query="<question>")`,
                        source: 'capsule',
                        path: virtualFilename,
                        metadata: {
                            path: virtualFilename,
                            filePath: res.capsule_path,
                            capsulePath: res.capsule_path,
                            sourceType: 'pdf',
                            category: 'datasheet',
                            isMemx: true,
                            chunks: res.total_chunks,
                        },
                    },
                })
            );
            window.dispatchEvent(new CustomEvent('arc-focus-chat-input'));

            setTimeout(() => setMemoryStatus('idle'), 3000);
        } catch (error: any) {
            console.error('Memory creation failed:', error);
            setMemoryStatus('error');
            setErrorMessage(error.message || 'MEMX pipeline failed.');
            arcToast.error('Memory Failed', error.message || 'Could not generate knowledge capsule.');
            // Automatically reset back to idle so button is not stuck on failed
            setTimeout(() => {
                setMemoryStatus('idle');
                setErrorMessage(null);
            }, 3500);
        } finally {
            setStatusLine('');
        }
    };

    const handleView = async () => {
        if (viewLoading) return;
        setViewLoading(true);
        try {
            // Resolve and verify the direct PDF URL before handing off to external browser
            const directUrl = unwrapSearchRedirectUrl(
                await datasheetService.resolveLink(item.id, item)
            );
            if (!directUrl || !isDirectPdfUrl(directUrl)) {
                arcToast.error('Direct PDF Unavailable', 'This result did not resolve to a direct PDF link.');
                return;
            }
            await openUrl(directUrl);
        } catch (error) {
            console.error('View failed:', error);
            const fallbackUrl = unwrapSearchRedirectUrl(item.link);
            if (fallbackUrl && isDirectPdfUrl(fallbackUrl)) {
                try {
                    await openUrl(fallbackUrl);
                } catch (innerError) {
                    console.error('Final view fallback failed:', innerError);
                    arcToast.error('Open Failed', 'Could not open PDF in external browser.');
                }
            } else {
                arcToast.error('Direct PDF Unavailable', 'Could not resolve a direct PDF link.');
            }
        } finally {
            setViewLoading(false);
        }
    };

    return (
        <div className="flex flex-col gap-3 p-4 bg-panel hover:bg-elevated rounded-xl border-0 transition-all shadow-sm hover:shadow-md group relative">
            {/* Main Row */}
            <div className="flex flex-col md:flex-row md:items-center gap-4">
                {/* Left: Source Indicator */}
                <div className="flex-shrink-0 flex items-center justify-center w-9 h-9 rounded-xl bg-elevated text-accent-cyan transition-colors">
                    {getSourceIcon(item.source)}
                </div>

                {/* Center: Name and Description */}
                <div className="flex-1 min-w-0 py-0.5">
                    <div className="flex items-center gap-2 mb-1">
                        {(() => {
                            const branded = getBrandedSource(item.source);
                            const isSearchEngine = branded.name === 'DuckDuckGo' || branded.name === 'Bing';
                            return (
                                <span className="bg-elevated text-accent-cyan font-semibold px-2 py-0.5 rounded-md text-[10px] tracking-wide uppercase inline-flex items-center">
                                    {isSearchEngine ? branded.sub : branded.name}
                                </span>
                            );
                        })()}
                    </div>
                    <h3 className="text-sm font-semibold text-text-primary group-hover:text-text-primary transition-colors tracking-tight truncate" title={item.title}>
                        {item.title}
                    </h3>
                </div>
                
                {/* Right: Action Buttons */}
                <div className="flex-shrink-0 flex items-center gap-2">
                    <button 
                        onClick={handleView}
                        disabled={viewLoading}
                        className="flex items-center justify-center gap-1.5 h-8 px-3.5 bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary text-xs font-semibold rounded-lg transition-colors border-0 cursor-pointer"
                    >
                        {viewLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ExternalLink className="w-3.5 h-3.5" />}
                        <span>View</span>
                    </button>
                    
                    <button 
                        onClick={handleDownload}
                        disabled={status === 'loading'}
                        className={`min-w-[100px] flex items-center justify-center gap-1.5 h-8 px-4 rounded-lg text-xs font-semibold transition-all border-0 cursor-pointer ${
                            status === 'success' ? 'bg-status-success-bg text-accent-emerald' :
                            status === 'error' ? 'bg-status-error-bg text-accent-rose' :
                            status === 'loading' ? 'bg-elevated text-text-secondary' :
                            'bg-primary hover:bg-primary-hover text-on-primary shadow-md'
                        }`}
                    >
                        {status === 'idle' && <><Download className="w-3.5 h-3.5" /> <span>Get PDF</span></>}
                        {status === 'loading' && <><Loader2 className="w-3.5 h-3.5 animate-spin" /> <span>Saving...</span></>}
                        {status === 'success' && <><CheckCircle2 className="w-3.5 h-3.5" /> <span>Saved</span></>}
                        {status === 'error' && <><AlertCircle className="w-3.5 h-3.5" /> <span>Retry</span></>}
                    </button>

                    <button 
                        onClick={handleCreateMemory}
                        disabled={memoryStatus === 'loading'}
                        title="Download memory capsule for Arc Agent to answer questions directly from this PDF"
                        className={`min-w-[115px] flex items-center justify-center gap-1.5 h-8 px-4 rounded-lg text-xs font-semibold transition-all border-0 cursor-pointer ${
                            memoryStatus === 'success' ? 'bg-status-success-bg text-accent-emerald' :
                            memoryStatus === 'error' ? 'bg-status-error-bg text-accent-rose' :
                            memoryStatus === 'loading' ? 'bg-elevated text-accent-violet' :
                            'bg-primary hover:bg-primary-hover text-on-primary shadow-md'
                        }`}
                    >
                        {memoryStatus === 'idle' && <><Brain className="w-3.5 h-3.5" /> <span>Get Memory</span></>}
                        {memoryStatus === 'loading' && <><Loader2 className="w-3.5 h-3.5 animate-spin text-purple-400" /> <span>{statusLine.replace(/^[0-9]\/[0-9]\s*/, '')}</span></>}
                        {memoryStatus === 'success' && <><CheckCircle2 className="w-3.5 h-3.5" /> <span>Ready</span></>}
                        {memoryStatus === 'error' && <><AlertCircle className="w-3.5 h-3.5" /> <span>Retry</span></>}
                    </button>
                </div>
            </div>

            {/* Live MEMX Pipeline Step Indicator */}
            {memoryStatus === 'loading' && (
                <div className="flex items-center gap-2.5 px-3 py-2 bg-card rounded-xl text-xs text-text-secondary font-sans border-0 shadow-inner animate-in fade-in slide-in-from-top-1">
                    <div className="flex items-center gap-1.5">
                        <span className={`w-2 h-2 rounded-full ${statusLine.includes('1/3') ? 'bg-amber-400 animate-ping' : 'bg-emerald-400'}`} />
                        <span className={statusLine.includes('1/3') ? 'text-accent-amber font-semibold' : 'text-text-secondary'}>1. Source PDF</span>
                    </div>
                    <span className="text-text-tertiary">→</span>
                    <div className="flex items-center gap-1.5">
                        <span className={`w-2 h-2 rounded-full ${statusLine.includes('2/3') ? 'bg-sky-400 animate-ping' : statusLine.includes('3/3') ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                        <span className={statusLine.includes('2/3') ? 'text-primary-bright font-semibold' : statusLine.includes('3/3') ? 'text-text-secondary' : 'text-text-secondary'}>2. Decompile & Chunks</span>
                    </div>
                    <span className="text-text-tertiary">→</span>
                    <div className="flex items-center gap-1.5">
                        <span className={`w-2 h-2 rounded-full ${statusLine.includes('3/3') ? 'bg-purple-400 animate-ping' : 'bg-slate-600'}`} />
                        <span className={statusLine.includes('3/3') ? 'text-accent-violet font-semibold' : 'text-text-secondary'}>3. Vector Embeddings</span>
                    </div>
                </div>
            )}

            {/* Error Message for download and memory */}
            {(status === 'error' || memoryStatus === 'error') && errorMessage && (
                <div className="p-3 bg-rose-950/40 text-rose-300 rounded-xl text-xs border-0 animate-in slide-in-from-top-1">
                    {errorMessage}
                </div>
            )}
        </div>
    );
};

const VaultedImageItem: React.FC<{ item: DatasheetItem; onDelete: () => void }> = ({ item, onDelete }) => {
    const [imgSrc, setImgSrc] = useState<string | null>(null);

    useEffect(() => {
        const loadPreview = async () => {
            try {
                const ext = item.extension || 'png';
                const filePath = await datasheetHunter.getFilePath(item.id, ext);
                if (filePath) {
                    const src = convertFileSrc(filePath);
                    setImgSrc(src);
                }
            } catch (e) {
                console.error('Failed to load image preview:', e);
            }
        };
        loadPreview();
    }, [item]);

    const handleOpen = async () => {
        const ext = item.extension || 'png';
        const path = await datasheetHunter.getFilePath(item.id, ext);
        window.dispatchEvent(new CustomEvent('app-open-file', { detail: path }));
    };

    return (
        <div 
            onClick={handleOpen}
            className="flex flex-col rounded-xl overflow-hidden bg-card hover:bg-card-hover border-0 transition-all group cursor-pointer shadow-md hover:shadow-xl"
        >
            <div className="h-28 w-full bg-panel overflow-hidden relative flex items-center justify-center">
                <HardwareSmartImage
                    src={imgSrc}
                    name={item.name}
                    description={item.description}
                    className="group-hover:scale-105 transition-transform duration-300"
                />
            </div>
            <div className="p-2.5 flex items-center justify-between gap-2 min-w-0">
                <span className="text-xs font-semibold text-text-primary group-hover:text-text-primary truncate" title={item.name}>
                    {item.name}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                    <button
                        onClick={async (e) => {
                            e.stopPropagation();
                            const ext = item.extension || 'png';
                            const filePath = await datasheetHunter.getFilePath(item.id, ext);
                            window.dispatchEvent(new CustomEvent('mention-to-ai', {
                                detail: {
                                    type: 'image',
                                    label: item.name,
                                    path: filePath,
                                    content: filePath,
                                    source: 'vault',
                                    metadata: {
                                        source: 'vault',
                                        title: item.name,
                                        path: filePath
                                    }
                                }
                            }));
                            window.dispatchEvent(new CustomEvent('arc-open-chat'));
                            window.dispatchEvent(new CustomEvent('arc-focus-chat-input'));
                            arcToast.success('Tagged to Arc', `Added "${item.name}" to chat.`);
                        }}
                        className="p-1 text-text-secondary hover:text-accent-cyan rounded transition-colors opacity-0 group-hover:opacity-100 border-0 bg-transparent cursor-pointer"
                        title="Mention to Arc"
                    >
                        <span className="material-symbols-outlined text-[16px]">forum</span>
                    </button>
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            onDelete();
                        }}
                        className="p-1 text-text-secondary hover:text-accent-rose rounded transition-colors opacity-0 group-hover:opacity-100 border-0 bg-transparent cursor-pointer"
                        title="Delete"
                    >
                        <span className="material-symbols-outlined text-[16px]">delete</span>
                    </button>
                </div>
            </div>
        </div>
    );
};
