import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { invoke } from '@tauri-apps/api/core';
import { CapsuleInfo } from './vaultTypes';
import { type DatasheetItem, datasheetHunter } from '../../../services/DatasheetHunterService';
import { arcToast } from '../../../utils/toast';
import { emitArcEvent } from '../../../services/events/arcEvents';

export interface VaultDeleteModalsProps {
    capsuleToDelete: CapsuleInfo | null;
    setCapsuleToDelete: (c: CapsuleInfo | null) => void;
    isDeletingCapsule: boolean;
    setIsDeletingCapsule: (val: boolean) => void;
    setCapsules: React.Dispatch<React.SetStateAction<CapsuleInfo[]>>;
    datasheetToDelete: DatasheetItem | null;
    setDatasheetToDelete: (d: DatasheetItem | null) => void;
    isDeletingDatasheet: boolean;
    setIsDeletingDatasheet: (val: boolean) => void;
    setDatasheets: React.Dispatch<React.SetStateAction<DatasheetItem[]>>;
}

export const VaultDeleteModals: React.FC<VaultDeleteModalsProps> = React.memo(({
    capsuleToDelete,
    setCapsuleToDelete,
    isDeletingCapsule,
    setIsDeletingCapsule,
    setCapsules,
    datasheetToDelete,
    setDatasheetToDelete,
    isDeletingDatasheet,
    setIsDeletingDatasheet,
    setDatasheets,
}) => {
    return (
        <AnimatePresence>
            {/* Capsule Delete Confirmation */}
            {capsuleToDelete && (
                <div className="fixed inset-0 z-[1000000] flex items-center justify-center p-4">
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={() => !isDeletingCapsule && setCapsuleToDelete(null)}
                        className="absolute inset-0 bg-black/75 backdrop-blur-sm"
                    />
                    <motion.div
                        initial={{ opacity: 0, scale: 0.95, y: 8 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 8 }}
                        transition={{ duration: 0.15, ease: 'easeOut' }}
                        className="relative w-full max-w-sm bg-[#161B24] rounded-2xl shadow-[0_20px_60px_rgba(0,0,0,0.85)] p-5 border-0 flex flex-col gap-4 select-none z-10"
                    >
                        <div className="flex items-start gap-3.5">
                            <div className="w-10 h-10 rounded-xl bg-rose-500/15 flex items-center justify-center text-rose-400 shrink-0">
                                <span className="material-symbols-outlined text-[20px]">delete</span>
                            </div>
                            <div className="flex flex-col min-w-0">
                                <span className="text-sm font-semibold text-white tracking-tight">
                                    Delete Capsule?
                                </span>
                                <p className="text-xs text-slate-400 mt-1 line-clamp-2 leading-relaxed font-sans">
                                    {capsuleToDelete.title || capsuleToDelete.file_name}
                                </p>
                            </div>
                        </div>

                        <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.04]">
                            <button
                                type="button"
                                onClick={() => setCapsuleToDelete(null)}
                                disabled={isDeletingCapsule}
                                className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white bg-[#12151D] hover:bg-white/[0.06] transition-colors border-0 cursor-pointer disabled:opacity-50"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={async () => {
                                    if (!capsuleToDelete) return;
                                    setIsDeletingCapsule(true);
                                    try {
                                        await invoke('delete_file', { path: capsuleToDelete.file_path });
                                        setCapsules(prev => prev.filter(c => c.file_path !== capsuleToDelete.file_path));
                                        arcToast.success('Deleted capsule');
                                        setCapsuleToDelete(null);
                                    } catch (err: any) {
                                        console.error('[MemoryVault] Delete failed:', err);
                                        arcToast.error('Failed to delete capsule');
                                    } finally {
                                        setIsDeletingCapsule(false);
                                    }
                                }}
                                disabled={isDeletingCapsule}
                                className="px-4 py-1.5 rounded-lg text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 transition-colors border-0 cursor-pointer shadow-md disabled:opacity-50 flex items-center gap-1.5"
                            >
                                {isDeletingCapsule ? (
                                    <>
                                        <span className="material-symbols-outlined text-[14px] animate-spin">refresh</span>
                                        <span>Deleting...</span>
                                    </>
                                ) : (
                                    <span>Yes, Delete</span>
                                )}
                            </button>
                        </div>
                    </motion.div>
                </div>
            )}

            {/* Datasheet Delete Confirmation */}
            {datasheetToDelete && (
                <div className="fixed inset-0 z-[1000000] flex items-center justify-center p-4">
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={() => !isDeletingDatasheet && setDatasheetToDelete(null)}
                        className="absolute inset-0 bg-black/75 backdrop-blur-sm"
                    />
                    <motion.div
                        initial={{ opacity: 0, scale: 0.95, y: 8 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 8 }}
                        transition={{ duration: 0.15, ease: 'easeOut' }}
                        className="relative w-full max-w-sm bg-[#161B24] rounded-2xl shadow-[0_20px_60px_rgba(0,0,0,0.85)] p-5 border-0 flex flex-col gap-4 select-none z-10"
                    >
                        <div className="flex items-start gap-3.5">
                            <div className="w-10 h-10 rounded-xl bg-rose-500/15 flex items-center justify-center text-rose-400 shrink-0">
                                <span className="material-symbols-outlined text-[20px]">delete</span>
                            </div>
                            <div className="flex flex-col min-w-0">
                                <span className="text-sm font-semibold text-white tracking-tight font-sans">
                                    Remove from Data Vault?
                                </span>
                                <p className="text-xs text-slate-400 mt-1 line-clamp-2 leading-relaxed font-sans">
                                    {datasheetToDelete.name}
                                </p>
                            </div>
                        </div>

                        <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.04]">
                            <button
                                type="button"
                                onClick={() => setDatasheetToDelete(null)}
                                disabled={isDeletingDatasheet}
                                className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:text-white bg-[#12151D] hover:bg-white/[0.06] transition-colors border-0 cursor-pointer disabled:opacity-50"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={async () => {
                                    if (!datasheetToDelete) return;
                                    setIsDeletingDatasheet(true);
                                    try {
                                        await datasheetHunter.removeDatasheet(datasheetToDelete.id);
                                        setDatasheets(prev => prev.filter(d => d.id !== datasheetToDelete.id));
                                        arcToast.success('Removed', `${datasheetToDelete.name} removed from Data Vault.`);
                                        setDatasheetToDelete(null);
                                        emitArcEvent('arc-datasheets-updated');
                                    } catch (err: any) {
                                        console.error('[MemoryVault] Delete failed:', err);
                                        arcToast.error('Failed to remove datasheet');
                                    } finally {
                                        setIsDeletingDatasheet(false);
                                    }
                                }}
                                disabled={isDeletingDatasheet}
                                className="px-4 py-1.5 rounded-lg text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 transition-colors border-0 cursor-pointer shadow-md disabled:opacity-50 flex items-center gap-1.5"
                            >
                                {isDeletingDatasheet ? (
                                    <>
                                        <span className="material-symbols-outlined text-[14px] animate-spin">refresh</span>
                                        <span>Removing...</span>
                                    </>
                                ) : (
                                    <span>Yes, Remove</span>
                                )}
                            </button>
                        </div>
                    </motion.div>
                </div>
            )}
        </AnimatePresence>
    );
});
