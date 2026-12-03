/**
 * studioEcadExport.ts — 100% Standalone ECAD Export Actions for ARC Circuit.
 *
 * Zero external KiCad CLI dependency: uses pure-Rust fabrication export,
 * embedded GLB 3D export, multi-sheet hierarchical ZIP bundling, high-DPI
 * vector/canvas image & PDF capture, raw PCB export, and XLSX BOM generation.
 */

import JSZip from 'jszip';
import type { EcadActiveTab, EcadProjectInfo, EcadRenderResult } from '@arc-ide/stores/ecadStore';
import { useEcadStore } from '@arc-ide/stores/ecadStore';
import { isTauriRuntime, tauriInvoke } from '@arc-ide/services/ipc/tauriClient';
import {
  exportFabricationPackage,
  exportPcb2d,
  exportPcb3d,
  exportSchematicToImages,
  exportSchematicToPdf,
  getEcadProjectStem,
  saveFileToDownloads,
} from '@arc-ide/components/ecad/ecadExportService';
import { exportBomAsExcel } from '@arc-ide/components/ecad/bomExportService';

function normalizeSep(p: string): string {
  return p.replace(/\\/g, '/');
}

function relativeUnderRoot(filePath: string, projectRoot: string): string {
  const normFile = normalizeSep(filePath);
  const normRoot = normalizeSep(projectRoot).replace(/\/+$/, '');
  if (normRoot && normFile.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) {
    return normFile.slice(normRoot.length + 1);
  }
  return normFile.split('/').pop() || 'sheet.kicad_sch';
}

async function readBinaryOrTextBytes(filePath: string): Promise<Uint8Array> {
  if (!isTauriRuntime()) {
    throw new Error('Desktop runtime required to read project files.');
  }
  try {
    const raw = await tauriInvoke<number[] | Uint8Array>('read_file_binary', { path: filePath });
    if (raw instanceof Uint8Array) return raw;
    if (Array.isArray(raw)) return new Uint8Array(raw);
  } catch {
    // Fallback to text read for UTF-8 S-expression files
  }
  const text = await tauriInvoke<string>('read_file', { path: filePath });
  return new TextEncoder().encode(text || '');
}

/**
 * Exports the currently active view (Schematic / PCB / 3D) as a high-res PNG image.
 */
export async function exportActiveViewAsImage(
  project: EcadProjectInfo | null,
  activeTab: EcadActiveTab,
  schematicSvgs: string[]
): Promise<string> {
  if (!project) throw new Error('No active circuit project.');
  const stem = getEcadProjectStem(project);
  if (activeTab === 'schematic') {
    await exportSchematicToImages(project, schematicSvgs);
    return `${stem}_Schematic.png`;
  }
  if (activeTab === 'pcb_2d') {
    await exportPcb2d('png', project);
    return `${stem}_PCB.png`;
  }
  await exportPcb3d('png', project);
  return `${stem}_3D_View.png`;
}

/**
 * Exports the currently active view (or all hierarchical schematic sheets) as PDF.
 */
export async function exportActiveViewAsPdf(
  project: EcadProjectInfo | null,
  activeTab: EcadActiveTab,
  schematicSvgs: string[]
): Promise<string> {
  if (!project) throw new Error('No active circuit project.');
  const stem = getEcadProjectStem(project);
  if (activeTab === 'schematic') {
    await exportSchematicToPdf(project, schematicSvgs);
    return `${stem}_Schematic.pdf`;
  }
  if (activeTab === 'pcb_2d') {
    await exportPcb2d('pdf', project);
    return `${stem}_PCB.pdf`;
  }
  await exportPcb3d('pdf', project);
  return `${stem}_3D_View.pdf`;
}

/**
 * Bundles the full schematic file hierarchy (all hierarchical `.kicad_sch` sheets
 * plus `.kicad_pro`) into a clean ZIP archive in Downloads.
 */
export async function exportSchematicHierarchyArchive(
  project: EcadProjectInfo | null
): Promise<{ fileName: string; sheetCount: number }> {
  if (!project) throw new Error('No active circuit project.');
  const candidates = new Set<string>();
  if (project.pro_path) candidates.add(project.pro_path);
  if (project.root_sch_path) candidates.add(project.root_sch_path);
  for (const s of project.sheets || []) {
    if (s) candidates.add(s);
  }
  const files = [...candidates];
  if (files.length === 0) {
    throw new Error('No schematic files found in this project.');
  }

  const zip = new JSZip();
  let sheetCount = 0;
  for (const filePath of files) {
    const bytes = await readBinaryOrTextBytes(filePath);
    const relName = relativeUnderRoot(filePath, project.project_root || '');
    zip.file(relName, bytes);
    if (relName.toLowerCase().endsWith('.kicad_sch')) {
      sheetCount++;
    }
  }

  const stem = getEcadProjectStem(project);
  const fileName = `${stem}_schematic_hierarchy.zip`;
  const zipBytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  await saveFileToDownloads(fileName, zipBytes, 'application/zip');
  return { fileName, sheetCount };
}

/**
 * Exports the `.kicad_pcb` board layout file directly to Downloads.
 */
async function copyNativeFileToDownloads(sourcePath: string, fileName: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    const destPath = await tauriInvoke<string>('copy_file_to_downloads', {
      sourcePath,
      fileName,
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('arc-download-completed', {
          detail: { fileName, filePath: destPath || '' },
        })
      );
    }
    return true;
  } catch {
    return false;
  }
}

export async function exportPcbSourceFile(
  project: EcadProjectInfo | null
): Promise<string> {
  if (!project?.pcb_path) {
    throw new Error('No PCB layout file found in this project.');
  }
  const stem = getEcadProjectStem(project);
  const fileName = `${stem}.kicad_pcb`;
  if (await copyNativeFileToDownloads(project.pcb_path, fileName)) {
    return fileName;
  }
  const bytes = await readBinaryOrTextBytes(project.pcb_path);
  await saveFileToDownloads(fileName, bytes, 'application/octet-stream');
  return fileName;
}

/**
 * Exports RS-274X Gerber layers, Excellon drill files, BOM, and CPL as a ZIP package
 * using ARC Circuit's embedded pure-Rust fabrication exporter.
 */
export async function exportGerberFabPackage(
  project: EcadProjectInfo | null
) {
  return exportFabricationPackage(project);
}

/**
 * Exports the 3D PCB model (`.glb`) generated by ARC Circuit's standalone Rust 3D engine.
 */
export async function exportPcb3dModelFile(
  project: EcadProjectInfo | null
): Promise<string> {
  if (!project?.pcb_path) {
    throw new Error('No PCB layout file found to export as 3D model.');
  }
  const store = useEcadStore.getState();
  let glbPath = store.pcb3dGlbPath;

  if (!glbPath && isTauriRuntime()) {
    const res = await tauriInvoke<EcadRenderResult>('ecad_render_pcb_3d', {
      projectRoot: project.project_root,
      pcbPath: project.pcb_path,
      force: false,
    });
    glbPath = res?.artifact_paths?.[0] || null;
  }

  if (!glbPath) {
    throw new Error('3D model is still preparing. Try again in a moment.');
  }

  const stem = getEcadProjectStem(project);
  const fileName = `${stem}_3d.glb`;
  if (await copyNativeFileToDownloads(glbPath, fileName)) {
    return fileName;
  }
  const bytes = await readBinaryOrTextBytes(glbPath);
  await saveFileToDownloads(fileName, bytes, 'model/gltf-binary');
  return fileName;
}

/**
 * Exports the structured Bill of Materials as Excel (`.xlsx`).
 */
export async function exportBomSpreadsheet(project: EcadProjectInfo | null) {
  if (!project) throw new Error('No active circuit project.');
  const netlist = useEcadStore.getState().netlist;
  return exportBomAsExcel(project, netlist);
}
