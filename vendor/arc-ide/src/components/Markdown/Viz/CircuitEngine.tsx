/**
 * CircuitEngine.tsx — Standardized Industry Schematic Visualizer
 *
 * Implements the Circuit Drafter philosophy natively in React & SVG:
 * - High-speed native SVG schematic rendering from compact JSON specifications (CIR v1)
 * - Manhattan orthogonal wire routing with automatic junction dots
 * - Interactive Pan, Zoom, Component Selection, and Net Highlighting
 * - 1-Click Simulation Launch (CircuitJS1) & Professional KiCad (.kicad_sch) export
 * - 1-Click synchronization to `others/connections/connections_manager.json`
 * - 100% Solid Opaque Dark Theme (#12151D, #161B24) matching Universal UI Standards
 */

import React, { useState, useCallback } from 'react';
import { SchematicCanvas } from '../../CircuitRenderer/schematic/SchematicCanvas';
import { toast } from 'sonner';

export interface CircuitEngineProps {
  spec: {
    type?: string;
    title?: string;
    c?: any[];
    n?: any[];
    components?: any[];
    cmps?: any[];
    nets?: string[][];
    connections?: Array<{ from: string; to: string }>;
    _legend?: string;
    viewport?: { x: number; y: number; zoom: number };
  };
  isFullscreen?: boolean;
  onTag?: () => void;
}

export const CircuitEngine: React.FC<CircuitEngineProps> = ({ spec, isFullscreen = false, onTag }) => {
  const [isSaved, setIsSaved] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Sync to others/connections/connections_manager.json on demand
  const handleSaveToProject = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsSaving(true);
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const projectPath =
        (typeof window !== 'undefined' ? (window as any).__arcActiveProjectPath__ : null) ||
        localStorage.getItem('arc-project-path') ||
        localStorage.getItem('projectPath') ||
        '';

      if (!projectPath) {
        toast.error('No active project found to save diagram');
        return;
      }

      const normalized = projectPath.replace(/\\/g, '/').replace(/\/+$/, '');
      const targetDir = `${normalized}/others/connections`;
      const targetFile = `${targetDir}/connections_manager.json`;

      await invoke('ensure_dir', { path: targetDir }).catch(() => {});
      await invoke('write_file', {
        path: targetFile,
        content: JSON.stringify(spec, null, 2)
      });

      setIsSaved(true);
      toast.success('Saved to others/connections/connections_manager.json');

      window.dispatchEvent(
        new CustomEvent('arc-circuit-saved', { detail: { path: targetFile } })
      );
      window.dispatchEvent(
        new CustomEvent('app-file-updated', { detail: { path: targetFile } })
      );

      setTimeout(() => setIsSaved(false), 3000);
    } catch (err: any) {
      console.warn('[CircuitEngine] Failed to save circuit to project:', err);
      toast.error(`Save failed: ${err?.message || String(err)}`);
    } finally {
      setIsSaving(false);
    }
  }, [spec]);

  return (
    <div className={`group/circuit w-full flex flex-col relative bg-card select-none ${isFullscreen ? 'h-full flex-1 min-h-0' : ''}`}>
      {/* Save to Project Button — Visible by default in fullscreen, on hover in normal view */}
      <div className={`absolute top-2.5 left-2.5 z-30 flex items-center gap-2 transition-opacity duration-200 ${isFullscreen ? 'opacity-100' : 'opacity-0 group-hover/circuit:opacity-100'}`}>
        <button
          type="button"
          onClick={handleSaveToProject}
          disabled={isSaving}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-all border-0 cursor-pointer shadow-md ${
            isSaved
              ? 'bg-elevated text-emerald-400'
              : 'bg-elevated hover:bg-elevated-hover text-text-secondary hover:text-text-primary'
          }`}
          title="Save diagram to others/connections/connections_manager.json"
        >
          <span className="material-symbols-outlined text-[13px]">
            {isSaved ? 'check' : 'save'}
          </span>
          <span>{isSaved ? 'Saved' : 'Save to Project'}</span>
        </button>
      </div>

      <SchematicCanvas
        spec={spec}
        height={isFullscreen ? '100%' : 420}
        interactive={true}
        onTag={onTag}
      />
    </div>
  );
};
