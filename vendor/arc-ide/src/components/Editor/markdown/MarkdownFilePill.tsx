/**
 * MarkdownFilePill.tsx
 * Monochromatic file and folder clickable pill with schematic circuit visualizer trigger.
 */

import React from 'react';
import { FileIcon } from '../../../utils/fileIcons';

export const FilePill: React.FC<{ filename: string; isFolder?: boolean }> = ({ filename, isFolder = false }) => {
  const cleanPath = filename.replace(/^(?:file|folder|dir):/i, '');
  const handleOpen = () => {
    if (isFolder) return;
    window.dispatchEvent(new CustomEvent('app-action-open_file', {
      detail: { path: cleanPath },
    }));
  };

  const isCircuit = !isFolder && cleanPath.toLowerCase().endsWith('.json') &&
    (cleanPath.toLowerCase().includes('circuit') || cleanPath.toLowerCase().includes('connection'));

  const handleVisualize = (e: React.MouseEvent) => {
    e.stopPropagation();
    window.dispatchEvent(new CustomEvent('app-action-visualize_circuit', {
      detail: { path: cleanPath },
    }));
  };

  return (
    <span className="inline-flex items-center gap-0.5 group/pill-container">
      <button
        type="button"
        onClick={handleOpen}
        className="inline-flex items-center gap-1 text-[12.5px] font-sans font-medium text-text-primary hover:text-primary-bright hover:underline underline-offset-2 cursor-pointer transition-colors bg-transparent p-0 border-0 align-middle group/pill"
        data-tooltip={isFolder ? `Folder: ${cleanPath}` : `Open in editor: ${cleanPath}`}
        title={isFolder ? `Folder: ${cleanPath}` : `Open in editor: ${cleanPath}`}
      >
        <FileIcon filename={cleanPath} isDirectory={isFolder} monochrome={true} className="w-3.5 h-3.5 opacity-80 group-hover/pill:opacity-100 transition-opacity" />
        <span className="translate-y-[0.5px]">
          {cleanPath}
        </span>
      </button>
      {isCircuit && (
        <button
          onClick={handleVisualize}
          className="flex items-center justify-center w-5 h-5 rounded-md hover:bg-emerald-500/20 text-emerald-400/40 hover:text-emerald-300 transition-all border-0 bg-transparent cursor-pointer"
          data-tooltip="Visualize Schematic"
        >
          <span className="material-symbols-outlined text-[14px]">auto_graph</span>
        </button>
      )}
    </span>
  );
};
