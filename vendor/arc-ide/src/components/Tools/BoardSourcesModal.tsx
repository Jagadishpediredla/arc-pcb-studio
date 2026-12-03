import React, { useState } from 'react';
import { toast } from 'sonner';
import { localADK } from '../../services/local_adk';
import type { ThirdPartyBoardCore } from '../../services/adk_modules/adkPackages';

interface BoardSourcesModalProps {
    isOpen: boolean;
    urls: string[];
    catalog: ThirdPartyBoardCore[];
    onClose: () => void;
    onUrlsChanged: () => Promise<void>;
}

export const BoardSourcesModal: React.FC<BoardSourcesModalProps> = ({
    isOpen,
    urls,
    catalog,
    onClose,
    onUrlsChanged,
}) => {
    const [newUrl, setNewUrl] = useState('');
    const [busyUrl, setBusyUrl] = useState<string | null>(null);

    if (!isOpen) return null;

    const handleAddUrl = async (targetUrl?: string) => {
        const clean = (targetUrl ?? newUrl).trim();
        if (!clean) return;
        if (!/^https?:\/\//i.test(clean)) {
            toast.error('URL must start with https:// or http://');
            return;
        }
        setBusyUrl(clean);
        try {
            await localADK.addBoardManagerUrl(clean);
            if (!targetUrl) setNewUrl('');
            await onUrlsChanged();
            toast.success('Board Manager URL added & index synced');
        } catch (err: any) {
            toast.error(`Failed to add URL: ${err?.message || err}`);
        } finally {
            setBusyUrl(null);
        }
    };

    const handleRemoveUrl = async (url: string) => {
        setBusyUrl(url);
        try {
            await localADK.removeBoardManagerUrl(url);
            await onUrlsChanged();
            toast.success('Board Manager URL removed');
        } catch (err: any) {
            toast.error(`Failed to remove URL: ${err?.message || err}`);
        } finally {
            setBusyUrl(null);
        }
    };

    // Deduplicate curated 3rd-party vendor URLs for quick toggles
    const vendorPresets = Array.from(
        new Map(
            catalog
                .filter((c) => c.indexUrl)
                .map((c) => [c.indexUrl!.toLowerCase(), { label: c.name, author: c.author, url: c.indexUrl! }])
        ).values()
    );

    return (
        <div
            className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
            onClick={onClose}
        >
            <div
                className="w-full max-w-2xl rounded-xl bg-panel shadow-[0_20px_60px_rgba(0,0,0,0.75)] border-0 overflow-hidden flex flex-col max-h-[82vh]"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="px-5 py-3.5 bg-card flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <span className="material-symbols-outlined text-[18px] text-text-primary">link</span>
                        <h3 className="text-sm font-semibold text-text-primary">Board Manager URLs</h3>
                        <span className="px-2 py-0.5 rounded-md bg-panel text-[10px] text-text-secondary">
                            {urls.length} active
                        </span>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-1 rounded-lg bg-transparent hover:bg-elevated text-text-secondary hover:text-text-primary border-0 cursor-pointer"
                    >
                        <span className="material-symbols-outlined text-[18px]">close</span>
                    </button>
                </div>

                <div className="p-5 overflow-y-auto custom-scrollbar space-y-5">
                    {/* Add Custom URL */}
                    <div className="flex items-center gap-2">
                        <input
                            type="url"
                            value={newUrl}
                            onChange={(e) => setNewUrl(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') void handleAddUrl();
                            }}
                            placeholder="https://.../package_vendor_index.json"
                            className="flex-1 px-3 py-2 rounded-lg bg-card text-xs text-text-primary placeholder-[#64748B] border-0 outline-none"
                        />
                        <button
                            type="button"
                            disabled={!!busyUrl || !newUrl.trim()}
                            onClick={() => void handleAddUrl()}
                            className="px-3.5 py-2 rounded-lg bg-primary hover:bg-primary-hover text-xs font-medium text-on-primary border-0 cursor-pointer disabled:opacity-50"
                        >
                            {busyUrl && busyUrl === newUrl.trim() ? 'Adding...' : 'Add URL'}
                        </button>
                    </div>

                    {/* Active URLs */}
                    <div className="space-y-2">
                        <div className="text-[11px] font-semibold text-text-secondary uppercase tracking-wider">
                            Configured Sources
                        </div>
                        {urls.length === 0 ? (
                            <div className="p-3 rounded-lg bg-card text-xs text-text-tertiary">
                                No additional Board Manager URLs configured yet.
                            </div>
                        ) : (
                            <div className="space-y-1.5">
                                {urls.map((url) => (
                                    <div
                                        key={url}
                                        className="px-3 py-2 rounded-lg bg-card flex items-center justify-between gap-3"
                                    >
                                        <span className="text-[11px] font-mono text-text-primary truncate" title={url}>
                                            {url}
                                        </span>
                                        <button
                                            type="button"
                                            disabled={busyUrl === url}
                                            onClick={() => void handleRemoveUrl(url)}
                                            className="px-2 py-1 rounded-md bg-elevated hover:bg-[#3A2026] text-[11px] text-text-primary hover:text-[#F87171] border-0 cursor-pointer shrink-0 disabled:opacity-50"
                                        >
                                            {busyUrl === url ? '...' : 'Remove'}
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Official 3rd-Party Vendor Presets */}
                    <div className="space-y-2">
                        <div className="text-[11px] font-semibold text-text-secondary uppercase tracking-wider">
                            Official 3rd-Party Ecosystem Indexes
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {vendorPresets.map((preset) => {
                                const isActive = urls.some((u) => u.toLowerCase() === preset.url.toLowerCase());
                                const isWorking = busyUrl === preset.url;
                                return (
                                    <div
                                        key={preset.url}
                                        className="p-2.5 rounded-lg bg-card flex items-center justify-between gap-2"
                                    >
                                        <div className="min-w-0">
                                            <div className="text-xs font-medium text-text-primary truncate">{preset.label}</div>
                                            <div className="text-[10px] text-text-tertiary truncate">{preset.author}</div>
                                        </div>
                                        <button
                                            type="button"
                                            disabled={isWorking}
                                            onClick={() =>
                                                isActive
                                                    ? void handleRemoveUrl(preset.url)
                                                    : void handleAddUrl(preset.url)
                                            }
                                            className={`px-2.5 py-1 rounded-md text-[11px] font-medium border-0 cursor-pointer shrink-0 disabled:opacity-50 ${
                                                isActive
                                                    ? 'bg-panel text-[#10B981]'
                                                    : 'bg-elevated hover:bg-primary text-text-primary hover:text-text-primary'
                                            }`}
                                        >
                                            {isWorking ? '...' : isActive ? 'Active' : 'Enable'}
                                        </button>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
};
