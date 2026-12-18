import React from 'react';
import { FileIcon } from '../../../utils/fileIcons';

export const FilePill: React.FC<{ filename: string; isFolder?: boolean }> = ({ filename, isFolder = false }) => {
    const cleanPath = filename.replace(/^(?:file|folder|dir):/i, '');

    const handleOpen = () => {
        if (isFolder || typeof window === "undefined") return;
        window.dispatchEvent(new CustomEvent('app-action-open_file', {
            detail: { path: cleanPath }
        }));
    };

    const isCircuit = !isFolder && cleanPath.toLowerCase().endsWith('.json') && (cleanPath.toLowerCase().includes('circuit') || cleanPath.toLowerCase().includes('connection'));

    const handleVisualize = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (typeof window === "undefined") return;
        window.dispatchEvent(new CustomEvent('app-action-visualize_circuit', {
            detail: { path: cleanPath }
        }));
    };

    return (
        <span className="inline-flex items-baseline gap-1 mx-0.5 align-baseline">
            <button
                type="button"
                onClick={handleOpen}
                className="inline-flex items-center gap-1 text-[12.5px] font-sans font-medium text-text-primary hover:text-primary-bright hover:underline underline-offset-2 cursor-pointer transition-colors bg-transparent p-0 border-0 align-baseline group/pill"
                data-tooltip={isFolder ? `Folder: ${cleanPath}` : `Open in editor: ${cleanPath}`}
                title={isFolder ? `Folder: ${cleanPath}` : `Open in editor: ${cleanPath}`}
            >
                <FileIcon filename={cleanPath} isDirectory={isFolder} monochrome={false} className="w-3.5 h-3.5 shrink-0 translate-y-[1px]" />
                <span className="truncate max-w-[280px]">
                    {cleanPath}
                </span>
            </button>
            {isCircuit && (
                <button
                    onClick={handleVisualize}
                    className="inline-flex items-center justify-center w-4 h-4 text-emerald-400 hover:text-emerald-300 transition-colors bg-transparent border-0 p-0 cursor-pointer align-middle ml-0.5"
                    data-tooltip="Visualize Schematic"
                >
                    <span className="material-symbols-outlined text-[13px]">auto_graph</span>
                </button>
            )}
        </span>
    );
};
