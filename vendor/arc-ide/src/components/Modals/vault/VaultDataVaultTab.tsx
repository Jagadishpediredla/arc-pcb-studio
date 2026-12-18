import React from 'react';
import { type DatasheetItem } from '../../../services/DatasheetHunterService';
import { FileIcon } from '../../../utils/fileIcons';
import { YouTubeIcon } from './VaultIcons';

export interface VaultDataVaultTabProps {
    datasheets: DatasheetItem[];
    isLoadingDatasheets: boolean;
    datasheetCategoryGroups: Array<{
        key: string;
        label: string;
        iconComponent?: React.ReactNode;
        iconName?: string;
        color?: string;
        items: DatasheetItem[];
    }>;
    searchQuery: string;
    handleUploadToDataVault: () => void;
    handleOpenDatasheetInEditor: (ds: DatasheetItem) => void;
    handleMentionDatasheet: (e: React.MouseEvent, ds: DatasheetItem) => void;
    setDatasheetToDelete: (ds: DatasheetItem) => void;
    isHighlighted: (name: string) => boolean;
}

export const VaultDataVaultTab: React.FC<VaultDataVaultTabProps> = React.memo(({
    datasheets,
    isLoadingDatasheets,
    datasheetCategoryGroups,
    searchQuery,
    handleUploadToDataVault,
    handleOpenDatasheetInEditor,
    handleMentionDatasheet,
    setDatasheetToDelete,
    isHighlighted,
}) => {
    return (
        <div className="flex-1 flex flex-col overflow-hidden space-y-4">
            {/* Action Bar */}
            <div className="bg-card p-4 rounded-xl shadow-md border-0 shrink-0 flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-cyan-500/10 flex items-center justify-center text-cyan-400">
                        <span className="material-symbols-outlined text-[18px]">library_books</span>
                    </div>
                    <div>
                        <div className="text-xs font-bold text-text-primary tracking-tight">Datasheets & Technical Assets</div>
                        <div className="text-[11px] text-text-secondary font-sans">
                            {datasheets.length} total files stored locally
                        </div>
                    </div>
                </div>

                <button
                    type="button"
                    onClick={handleUploadToDataVault}
                    className="px-3.5 h-8 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white transition-colors flex items-center gap-1.5 border-0 cursor-pointer shadow-md"
                >
                    <span className="material-symbols-outlined text-[15px]">upload_file</span>
                    <span>Import Document</span>
                </button>
            </div>

            {/* Files Grid / List */}
            <div className="flex-1 overflow-y-auto custom-scrollbar">
                {isLoadingDatasheets && datasheets.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-16 text-text-secondary">
                        <span className="material-symbols-outlined text-3xl animate-spin text-cyan-400 mb-2">refresh</span>
                        <span className="text-xs font-sans">Loading Data Vault...</span>
                    </div>
                ) : datasheetCategoryGroups.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-16 text-center text-text-tertiary">
                        <div className="w-12 h-12 rounded-xl bg-white/[0.02] flex items-center justify-center mb-3 text-text-secondary">
                            <span className="material-symbols-outlined text-2xl">library_books</span>
                        </div>
                        <div className="text-xs font-semibold text-text-secondary mb-1">
                            {searchQuery.trim() ? 'No matching assets found' : 'No Data Vault files yet'}
                        </div>
                        <div className="text-[11px] text-text-secondary max-w-sm font-sans mb-4">
                            Right-click any editor tab or project file and choose &quot;Add to Data Vault&quot;, or click Import Document.
                        </div>
                        <button
                            type="button"
                            onClick={handleUploadToDataVault}
                            className="px-3.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-semibold text-white transition-colors border-0 cursor-pointer shadow-md inline-flex items-center gap-1.5"
                        >
                            <span className="material-symbols-outlined text-[15px]">upload_file</span>
                            <span>Import Document</span>
                        </button>
                    </div>
                ) : (
                    <div className="space-y-7 pb-6">
                        {datasheetCategoryGroups.map((group) => (
                            <div key={group.key} className="space-y-3">
                                <div className="flex items-center gap-2.5 px-1 pb-1.5 border-b border-white/[0.04]">
                                    {group.iconComponent || (
                                        <span className={`material-symbols-outlined text-[17px] ${group.color || 'text-text-secondary'}`}>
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
                                    {group.items.map((ds) => {
                                        const isYouTube = group.key === 'youtube';
                                        const ext = isYouTube ? 'YT' : (ds.extension || (ds.id.startsWith('img_') ? 'png' : 'pdf'));
                                        const filename = `${ds.name}.${ds.extension || 'pdf'}`;
                                        const highlighted = isHighlighted(ds.name || ds.id);
                                        return (
                                            <div
                                                key={ds.id}
                                                ref={(el) => {
                                                    if (el && highlighted) {
                                                        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                                                    }
                                                }}
                                                onClick={() => handleOpenDatasheetInEditor(ds)}
                                                className={`group p-3.5 rounded-xl shadow-md border-0 flex items-center justify-between gap-3.5 transition-all cursor-pointer select-none ${
                                                    highlighted
                                                        ? 'ring-2 ring-emerald-400 shadow-[0_0_24px_rgba(52,211,153,0.4)] bg-primary-soft animate-pulse'
                                                        : 'bg-card hover:bg-card-hover'
                                                }`}
                                            >
                                                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                                    <div className="w-4 h-4 flex items-center justify-center shrink-0 [&>div]:w-4 [&>div]:h-4 [&>svg]:w-4 [&>svg]:h-4">
                                                        {isYouTube ? (
                                                            <YouTubeIcon size={16} />
                                                        ) : (
                                                            <FileIcon filename={filename} className="w-4 h-4" />
                                                        )}
                                                    </div>
                                                    <span className="text-xs font-semibold text-text-primary truncate font-sans group-hover:text-cyan-300 transition-colors" title={ds.name}>
                                                        {ds.name}
                                                    </span>
                                                    <span className={`px-1.5 py-0.2 rounded text-[9px] font-bold uppercase tracking-wider shrink-0 font-sans ${
                                                        isYouTube
                                                            ? 'bg-red-500/10 text-red-400'
                                                            : 'bg-white/[0.06] text-cyan-400'
                                                    }`}>
                                                        {ext}
                                                    </span>
                                                </div>

                                                <div className="flex items-center gap-1 shrink-0">
                                                    <div className="w-16 text-left shrink-0">
                                                        <span className="text-[10px] text-text-tertiary font-sans truncate block text-left">
                                                            {ds.savedAt ? new Date(ds.savedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''}
                                                        </span>
                                                    </div>
                                                    <div className="w-11 flex items-center justify-end gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity duration-150 shrink-0">
                                                        <button
                                                            type="button"
                                                            onClick={(e) => handleMentionDatasheet(e, ds)}
                                                            title="Mention in Arc Chat"
                                                            className="p-1 text-cyan-400 hover:text-cyan-300 font-bold text-xs bg-transparent border-0 cursor-pointer"
                                                        >
                                                            @
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setDatasheetToDelete(ds);
                                                            }}
                                                            title="Delete from Data Vault"
                                                            className="p-1 text-rose-400 hover:text-rose-300 bg-transparent border-0 cursor-pointer flex items-center justify-center"
                                                        >
                                                            <span className="material-symbols-outlined text-[15px]">delete</span>
                                                        </button>
                                                    </div>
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
