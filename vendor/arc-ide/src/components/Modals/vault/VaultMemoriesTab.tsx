import React from 'react';
import { CapsuleInfo, CategoryGroup } from './vaultTypes';
import { VaultIcon, YouTubeIcon } from './VaultIcons';
import { FileIcon } from '../../../utils/fileIcons';

export interface VaultMemoriesTabProps {
    capsules: CapsuleInfo[];
    categoryGroups: CategoryGroup[];
    sourceMode: 'file' | 'youtube';
    setSourceMode: (m: 'file' | 'youtube') => void;
    isConverting: boolean;
    selectedFilePath: string;
    youtubeUrlInput: string;
    setYoutubeUrlInput: (v: string) => void;
    statusMessage: string;
    isLoadingCapsules: boolean;
    handleStartConversion: () => void;
    handleSelectFile: () => void;
    handleMentionInChat: (cap: CapsuleInfo, groupLabel: string) => void;
    handleOpenInEditor: (cap: CapsuleInfo) => void;
    setCapsuleToDelete: (cap: CapsuleInfo) => void;
    isHighlighted: (name: string) => boolean;
}

export const VaultMemoriesTab: React.FC<VaultMemoriesTabProps> = React.memo(({
    capsules,
    categoryGroups,
    sourceMode,
    setSourceMode,
    isConverting,
    selectedFilePath,
    youtubeUrlInput,
    setYoutubeUrlInput,
    statusMessage,
    isLoadingCapsules,
    handleStartConversion,
    handleSelectFile,
    handleMentionInChat,
    handleOpenInEditor,
    setCapsuleToDelete,
    isHighlighted,
}) => {
    return (
        <div className="flex-1 flex flex-col overflow-hidden space-y-3">
            {/* Section Header */}
            <div className="flex items-center justify-between px-1 shrink-0">
                <div className="flex items-center gap-2.5">
                    <span className="text-xs font-semibold text-text-primary tracking-tight font-sans">
                        Knowledge Capsules
                    </span>
                    <span className="text-[10px] font-mono font-medium text-purple-300 bg-elevated px-2 py-0.5 rounded-md">
                        .memx ArcIDE custom memory format
                    </span>
                </div>
                <span className="text-[11px] text-text-secondary font-sans">
                    {capsules.length} {capsules.length === 1 ? 'capsule' : 'capsules'}
                </span>
            </div>

            {/* Ingestion Pickup Card */}
            <div className="bg-card p-4 rounded-xl shadow-md border-0 shrink-0 space-y-3">
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <button
                            onClick={() => setSourceMode('file')}
                            disabled={isConverting}
                            className={`flex items-center gap-2 px-3.5 h-8 rounded-lg text-xs font-semibold cursor-pointer border-0 transition-all ${
                                sourceMode === 'file'
                                    ? 'bg-purple-600 text-white'
                                    : 'bg-panel text-text-secondary hover:text-text-primary'
                            }`}
                        >
                            <span className="material-symbols-outlined text-[15px]">upload_file</span>
                            <span>Document</span>
                        </button>

                        <button
                            onClick={() => setSourceMode('youtube')}
                            disabled={isConverting}
                            className={`flex items-center gap-2 px-3.5 h-8 rounded-lg text-xs font-semibold cursor-pointer border-0 transition-all ${
                                sourceMode === 'youtube'
                                    ? 'bg-purple-600 text-white'
                                    : 'bg-panel text-text-secondary hover:text-text-primary'
                            }`}
                        >
                            <YouTubeIcon size={15} />
                            <span>YouTube URL</span>
                        </button>
                    </div>

                    <button
                        onClick={handleStartConversion}
                        disabled={isConverting || (sourceMode === 'file' ? !selectedFilePath : !youtubeUrlInput.trim())}
                        className="px-4 h-8 rounded-lg bg-purple-600 hover:bg-purple-500 disabled:opacity-40 disabled:hover:bg-purple-600 text-xs font-semibold text-white transition-colors flex items-center gap-2 border-0 cursor-pointer shadow-md"
                    >
                        {isConverting ? (
                            <>
                                <span className="material-symbols-outlined text-[15px] animate-spin">refresh</span>
                                <span>Processing...</span>
                            </>
                        ) : (
                            <>
                                <span className="material-symbols-outlined text-[15px]">add_circle</span>
                                <span>Ingest Capsule</span>
                            </>
                        )}
                    </button>
                </div>

                {/* Ingestion Inputs - Fixed Height h-12 to guarantee ZERO layout shift */}
                <div className="h-12 w-full flex items-center">
                    {sourceMode === 'file' ? (
                        <div
                            onClick={!isConverting ? handleSelectFile : undefined}
                            className="flex items-center justify-between w-full h-full px-3.5 bg-panel hover:bg-card-hover rounded-lg cursor-pointer transition-colors border-0"
                        >
                            <div className="flex items-center gap-3 min-w-0">
                                <div className="w-7 h-7 rounded-md bg-purple-500/10 flex items-center justify-center shrink-0 text-purple-400">
                                    <span className="material-symbols-outlined text-[17px]">
                                        {selectedFilePath ? 'description' : 'folder_open'}
                                    </span>
                                </div>
                                <span className="text-xs font-medium text-text-primary truncate font-sans">
                                    {selectedFilePath ? selectedFilePath.split(/[\/\\]/).pop() : 'Click to select document'}
                                </span>
                            </div>
                            <span className="text-xs text-purple-400 font-semibold shrink-0">Browse</span>
                        </div>
                    ) : (
                        <div className="flex items-center gap-2.5 w-full h-full px-3.5 bg-panel rounded-lg border-0">
                            <YouTubeIcon size={18} className="shrink-0" />
                            <input
                                type="text"
                                value={youtubeUrlInput}
                                onChange={(e) => setYoutubeUrlInput(e.target.value)}
                                placeholder="Paste YouTube video or playlist URL"
                                disabled={isConverting}
                                className="flex-1 bg-transparent text-xs text-text-primary placeholder-slate-500 outline-none border-0 font-sans"
                            />
                        </div>
                    )}
                </div>

                {statusMessage && (
                    <div className="text-[11px] text-purple-300 font-medium animate-pulse px-1 font-sans">
                        {statusMessage}
                    </div>
                )}
            </div>

            {/* Capsules List */}
            <div className="flex-1 overflow-y-auto custom-scrollbar space-y-4 pr-1">
                {isLoadingCapsules ? (
                    <div className="flex items-center justify-center py-16 text-text-secondary text-xs font-sans">
                        <span className="material-symbols-outlined text-[20px] animate-spin mr-2">refresh</span>
                        Loading Capsules...
                    </div>
                ) : categoryGroups.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-16 text-text-secondary">
                        <VaultIcon size={28} className="text-slate-600 mb-2" />
                        <span className="text-xs font-medium text-text-secondary font-sans">No Knowledge Capsules</span>
                    </div>
                ) : (
                    <div className="space-y-7 pb-6">
                        {categoryGroups.map((group) => (
                            <div key={group.key} className="space-y-3">
                                <div className="flex items-center gap-2.5 px-1 pb-1.5 border-b border-white/[0.04]">
                                    {group.iconComponent || (
                                        <span className="material-symbols-outlined text-[17px] text-text-secondary">
                                            {group.iconName || 'folder'}
                                        </span>
                                    )}
                                    <span className="text-xs font-semibold text-text-primary tracking-tight">
                                        {group.label}
                                    </span>
                                    <span className="px-2 py-0.5 rounded-full bg-card text-text-secondary font-sans text-[10px]">
                                        {group.items.length}
                                    </span>
                                </div>

                                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                                    {group.items.map((cap) => {
                                        const highlighted = isHighlighted(cap.title || cap.file_name);
                                        return (
                                            <div
                                                key={cap.file_path}
                                                ref={(el) => {
                                                    if (el && highlighted) {
                                                        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                                                    }
                                                }}
                                                className={`group p-3.5 rounded-xl shadow-md border-0 flex flex-col justify-between transition-all cursor-pointer ${
                                                    highlighted
                                                        ? 'ring-2 ring-emerald-400 shadow-[0_0_24px_rgba(52,211,153,0.4)] bg-primary-soft animate-pulse'
                                                        : 'bg-card hover:bg-card-hover'
                                                }`}
                                                onClick={() => void handleOpenInEditor(cap)}
                                            >
                                                <div className="flex items-center justify-between gap-2 min-w-0">
                                                    <div className="flex items-center gap-2 min-w-0 flex-1">
                                                        <div className="w-4 h-4 flex items-center justify-center shrink-0 [&>div]:w-4 [&>div]:h-4 [&>svg]:w-4 [&>svg]:h-4">
                                                            {group.key === 'youtube' ? (
                                                                <YouTubeIcon size={16} />
                                                            ) : group.fileIconFilename ? (
                                                                <FileIcon filename={group.fileIconFilename} className="w-4 h-4" />
                                                            ) : (
                                                                <VaultIcon size={16} />
                                                            )}
                                                        </div>
                                                        <span className="text-xs font-semibold text-text-primary truncate font-sans" title={cap.title || cap.file_name}>
                                                            {cap.title || cap.file_name}
                                                        </span>
                                                    </div>

                                                    {/* Actions on right */}
                                                    <div className="opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center gap-1 shrink-0">
                                                        <button
                                                            type="button"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                handleMentionInChat(cap, group.label);
                                                            }}
                                                            title="Mention in Chat"
                                                            className="p-1 text-purple-400 hover:text-purple-300 font-bold text-xs bg-transparent border-0 cursor-pointer"
                                                        >
                                                            @
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                void handleOpenInEditor(cap);
                                                            }}
                                                            title="Open in Editor"
                                                            className="p-1 text-text-secondary hover:text-text-primary bg-transparent border-0 cursor-pointer"
                                                        >
                                                            <span className="material-symbols-outlined text-[14px]">open_in_new</span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setCapsuleToDelete(cap);
                                                            }}
                                                            title="Delete Capsule"
                                                            className="p-1 text-text-secondary hover:text-rose-400 bg-transparent border-0 cursor-pointer"
                                                        >
                                                            <span className="material-symbols-outlined text-[14px]">delete</span>
                                                        </button>
                                                    </div>
                                                </div>

                                                {/* Chunks/Size on Bottom */}
                                                <div className="flex items-center gap-1.5 text-[10px] text-text-secondary font-sans mt-2.5">
                                                    <span>{cap.chunk_count} chunks</span>
                                                    <span>•</span>
                                                    <span>{(cap.file_size_bytes / 1024).toFixed(1)} KB</span>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
});
