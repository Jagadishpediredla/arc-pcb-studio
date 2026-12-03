import * as THREE from 'three';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { OBJExporter } from 'three/examples/jsm/exporters/OBJExporter.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { handleMcpMcadTool } from '../../services/tools/executor/mcp/mcpMcadTools';
import type { McadModelStats } from './mcadMeshBatcher';

export type McadExportFormat = 'step' | 'stl' | 'glb' | 'obj';

export interface McadExportOutcome {
  ok: boolean;
  fileName: string;
  filePath?: string;
  byteLength: number;
  error?: string;
}

const STARTER_ENCLOSURE_BUILD123D_SCRIPT = `
import build123d as b3d

with b3d.BuildPart() as bottom_shell:
    b3d.Box(100, 60, 14)
    b3d.fillet(bottom_shell.edges().filter_by(b3d.Axis.Z), radius=3.0)
    with b3d.Locations((0, 0, 2)):
        b3d.Box(95.2, 55.2, 12, mode=b3d.Mode.SUBTRACT)
    for sx, sy in [(-38, -20), (38, -20), (-38, 20), (38, 20)]:
        with b3d.Locations((sx, sy, -1.5)):
            b3d.Cylinder(radius=2.3, height=7.0)

with b3d.BuildPart() as top_lid:
    with b3d.Locations((0, 0, 11.2)):
        b3d.Box(100, 60, 8.0)
        b3d.fillet(top_lid.edges().filter_by(b3d.Axis.Z), radius=3.0)
    with b3d.Locations((0, 0, 9.2)):
        b3d.Box(95.2, 55.2, 6.0, mode=b3d.Mode.SUBTRACT)

result = b3d.Compound(children=[bottom_shell.part, top_lid.part])
`.trim();

/**
 * Builds a clean clone of visible CAD meshes (excluding wireframe edge overlays & selection highlights)
 * baked into world space for accurate binary STL / GLB / OBJ export.
 */
export function buildCleanExportGroup(stats: McadModelStats): THREE.Group {
  const exportGroup = new THREE.Group();
  exportGroup.name = 'arc_mcad_export';
  stats.group.updateMatrixWorld(true);

  for (const part of stats.partList) {
    if (!part.mesh.visible || !part.mesh.geometry) continue;
    const clonedGeo = part.mesh.geometry.clone();
    clonedGeo.applyMatrix4(part.mesh.matrixWorld);

    const srcMat = Array.isArray(part.mesh.material)
      ? part.mesh.material[0]
      : part.mesh.material;
    const cleanMat = srcMat
      ? srcMat.clone()
      : new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.4, metalness: 0.25 });

    if ((cleanMat as THREE.MeshStandardMaterial).emissive) {
      (cleanMat as THREE.MeshStandardMaterial).emissive.setHex(
        part.mesh.userData.baseEmissiveHex ?? 0x000000
      );
      (cleanMat as THREE.MeshStandardMaterial).emissiveIntensity =
        part.mesh.userData.baseEmissiveIntensity ?? 0;
    }

    const cleanMesh = new THREE.Mesh(clonedGeo, cleanMat);
    cleanMesh.name = part.name;
    exportGroup.add(cleanMesh);
  }

  return exportGroup;
}

function disposeTemporaryExportGroup(group: THREE.Group): void {
  group.traverse((node: any) => {
    if (node.geometry && typeof node.geometry.dispose === 'function') {
      node.geometry.dispose();
    }
    if (node.material && typeof node.material.dispose === 'function') {
      node.material.dispose();
    }
  });
}

export function exportSceneToBinaryStlBytes(stats: McadModelStats): Uint8Array {
  const group = buildCleanExportGroup(stats);
  try {
    const exporter = new STLExporter();
    const out = exporter.parse(group, { binary: true });
    if (out instanceof DataView) {
      return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
    }
    return new TextEncoder().encode(String(out));
  } finally {
    disposeTemporaryExportGroup(group);
  }
}

export function exportSceneToObjBytes(stats: McadModelStats): Uint8Array {
  const group = buildCleanExportGroup(stats);
  try {
    const exporter = new OBJExporter();
    const objText = exporter.parse(group);
    return new TextEncoder().encode(objText);
  } finally {
    disposeTemporaryExportGroup(group);
  }
}

export async function exportSceneToGlbBytes(stats: McadModelStats): Promise<Uint8Array> {
  const group = buildCleanExportGroup(stats);
  try {
    const exporter = new GLTFExporter();
    const glb = await exporter.parseAsync(group, { binary: true });
    if (glb instanceof ArrayBuffer) {
      return new Uint8Array(glb);
    }
    return new TextEncoder().encode(JSON.stringify(glb));
  } finally {
    disposeTemporaryExportGroup(group);
  }
}

export async function writeCadExportBytes(
  bytes: Uint8Array,
  defaultFileName: string,
  targetPath?: string
): Promise<McadExportOutcome> {
  const isTauri =
    typeof window !== 'undefined' &&
    Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);

  if (isTauri && targetPath) {
    const { invoke } = await import('@tauri-apps/api/core');
    let res: { status: string; exported_file: string; file_size_bytes: number };
    try {
      // Zero-copy raw binary IPC body (avoids Array.from + JSON serialization bloat)
      res = await invoke<{ status: string; exported_file: string; file_size_bytes: number }>(
        'mcad_write_binary_file',
        bytes,
        { headers: { 'x-mcad-path': encodeURIComponent(targetPath) } }
      );
    } catch {
      // Backward-compatible fallback for older desktop binaries expecting JSON payload
      res = await invoke<{ status: string; exported_file: string; file_size_bytes: number }>(
        'mcad_write_binary_file',
        {
          path: targetPath,
          bytes: Array.from(bytes),
        }
      );
    }
    return {
      ok: true,
      fileName: res.exported_file.split(/[\\/]/).pop() || defaultFileName,
      filePath: res.exported_file,
      byteLength: res.file_size_bytes || bytes.byteLength,
    };
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const blob = new Blob([bytes.slice()], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = defaultFileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    return {
      ok: true,
      fileName: defaultFileName,
      byteLength: bytes.byteLength,
    };
  }

  return {
    ok: false,
    fileName: defaultFileName,
    byteLength: 0,
    error: 'No filesystem or browser download environment available.',
  };
}

/**
 * Unified production CAD export pipeline:
 * - Source-preserving OpenCASCADE export when exporting an on-disk STEP/STL to STEP/etc.
 * - Direct live Three.js binary STL / GLB / OBJ export when exporting Starter Enclosure, blob uploads, or mesh assemblies.
 * - Real build123d OpenCASCADE STEP generation when exporting Starter Enclosure as .STEP.
 */
export async function executeMcadExport(params: {
  format: McadExportFormat;
  stats: McadModelStats | null;
  modelUrl: string | null;
  targetPath?: string;
}): Promise<McadExportOutcome> {
  const { format, stats, modelUrl, targetPath } = params;
  const rawBase = modelUrl && !modelUrl.startsWith('blob:')
    ? modelUrl.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || 'enclosure'
    : 'starter_enclosure';
  const defaultFileName = `${rawBase}_export.${format}`;

  // 1. Direct disk-based STEP/CAD conversion via OpenCASCADE when exporting to STEP or from a native CAD path
  const isLocalFile = Boolean(modelUrl && !modelUrl.startsWith('blob:') && !/^https?:/i.test(modelUrl));
  if (format === 'step' && isLocalFile && /\.(step|stp|stl|brep)$/i.test(modelUrl!)) {
    const raw = await handleMcpMcadTool('mcad_export', {
      input_path: modelUrl,
      format: 'step',
      output_path: targetPath,
    });
    if (raw.startsWith('Error:')) {
      return { ok: false, fileName: defaultFileName, byteLength: 0, error: raw.replace(/^Error:\s*/i, '') };
    }
    const parsed = JSON.parse(raw);
    return {
      ok: true,
      fileName: parsed.exported_file?.split(/[\\/]/).pop() || defaultFileName,
      filePath: parsed.exported_file,
      byteLength: parsed.file_size_bytes || 0,
    };
  }

  // 2. Parametric OpenCASCADE STEP synthesis for the Starter Enclosure preview
  if (format === 'step' && !modelUrl) {
    const raw = await handleMcpMcadTool('mcad_build', {
      name: targetPath
        ? targetPath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || 'starter_enclosure'
        : 'starter_enclosure',
      script: STARTER_ENCLOSURE_BUILD123D_SCRIPT,
      export_glb: false,
    });
    if (raw.startsWith('Error:')) {
      return { ok: false, fileName: defaultFileName, byteLength: 0, error: raw.replace(/^Error:\s*/i, '') };
    }
    const parsed = JSON.parse(raw);
    const builtStepPath = parsed.step_path as string | undefined;
    if (targetPath && builtStepPath && builtStepPath !== targetPath) {
      const moved = await handleMcpMcadTool('mcad_export', {
        input_path: builtStepPath,
        format: 'step',
        output_path: targetPath,
      });
      if (moved.startsWith('Error:')) {
        return { ok: false, fileName: defaultFileName, byteLength: 0, error: moved.replace(/^Error:\s*/i, '') };
      }
      const movedParsed = JSON.parse(moved);
      return {
        ok: true,
        fileName: movedParsed.exported_file?.split(/[\\/]/).pop() || defaultFileName,
        filePath: movedParsed.exported_file,
        byteLength: movedParsed.file_size_bytes || 0,
      };
    }
    return {
      ok: true,
      fileName: builtStepPath?.split(/[\\/]/).pop() || defaultFileName,
      filePath: builtStepPath,
      byteLength: 0,
    };
  }

  // 3. Direct live WebGL geometry export (.STL / .OBJ / .GLB) — works everywhere (Desktop + Browser)
  if (!stats || stats.partList.length === 0) {
    return {
      ok: false,
      fileName: defaultFileName,
      byteLength: 0,
      error: 'No visible 3D mesh geometry is currently loaded in the viewport.',
    };
  }

  if (format === 'stl') {
    const bytes = exportSceneToBinaryStlBytes(stats);
    return await writeCadExportBytes(bytes, defaultFileName, targetPath);
  }
  if (format === 'obj') {
    const bytes = exportSceneToObjBytes(stats);
    return await writeCadExportBytes(bytes, defaultFileName, targetPath);
  }
  if (format === 'glb') {
    const bytes = await exportSceneToGlbBytes(stats);
    return await writeCadExportBytes(bytes, defaultFileName, targetPath);
  }

  // Fallback for STEP from GLB-only assemblies (e.g. KiCad PCB GLB -> OpenCASCADE STEP via active project or error)
  return {
    ok: false,
    fileName: defaultFileName,
    byteLength: 0,
    error: 'Mesh-only GLB cannot convert directly to NURBS STEP; use KiCad STEP or Export STL/GLB/OBJ.',
  };
}
