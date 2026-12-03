import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { applyMcadVisualState, type McadDisplayMode, type McadModelStats } from './mcadMeshBatcher';
import { computeCadCameraPose, computeCadCameraPoseFromVector } from './mcadCadLoader';
import { updateExplodeGuideLines, updateSectionPlaneGuide } from './mcadSceneSetup';
import {
  registerMcadCaptureHandler,
  type McadCapturedViewSnapshot,
  type McadCaptureViewsRequest,
} from './mcadCaptureBridge';

export interface McadCaptureContext {
  getRenderer: () => THREE.WebGLRenderer | null;
  getScene: () => THREE.Scene | null;
  getCamera: () => THREE.PerspectiveCamera | THREE.OrthographicCamera | null;
  getControls: () => OrbitControls | null;
  getStats: () => McadModelStats | null;
  getSectionGuide: () => THREE.Mesh | null;
  getExplodeGuide: () => THREE.Group | null;
  getCurrentState: () => {
    displayMode: McadDisplayMode;
    selectedPartId: string | null;
    spotlightActive: boolean;
    clippingAxis: 'none' | 'x' | 'y' | 'z';
    clippingOffset: number;
    clippingInverted: boolean;
    explodeCurrent: number;
    explodeGuidesEnabled: boolean;
  };
  onRestoreDone: () => void;
}

const PRESET_LABELS: Record<string, string> = {
  iso_front: 'ISO FRONT',
  iso_rear: 'ISO REAR',
  top: 'TOP VIEW',
  bottom: 'BOTTOM VIEW',
  front: 'FRONT VIEW',
  back: 'BACK VIEW',
  rear: 'REAR VIEW',
  left: 'LEFT VIEW',
  right: 'RIGHT VIEW',
  xray: 'X-RAY INTERNAL',
  translucent: 'TRANSLUCENT SHELL',
  section_xz: 'SECTION XZ',
  section_yz: 'SECTION YZ',
  pcb_split_cutaway: 'PCB SPLIT CUTAWAY',
  exploded: 'EXPLODED ASSEMBLY',
  exploded_audit: 'EXPLODED AUDIT',
};

function renderLabeledPng(
  srcCanvas: HTMLCanvasElement,
  presetId: string,
  widthPx: number,
  heightPx: number
): string {
  const out = document.createElement('canvas');
  out.width = widthPx;
  out.height = heightPx;
  const ctx = out.getContext('2d');
  if (!ctx) return srcCanvas.toDataURL('image/png');

  ctx.fillStyle = '#12151d';
  ctx.fillRect(0, 0, widthPx, heightPx);
  ctx.drawImage(srcCanvas, 0, 0, widthPx, heightPx);

  const label = PRESET_LABELS[presetId] || presetId.toUpperCase();
  ctx.font = '700 13px ui-monospace, SFMono-Regular, Menlo, monospace';
  const metrics = ctx.measureText(label);
  const padX = 10;
  const boxW = Math.ceil(metrics.width) + padX * 2;
  const boxH = 26;

  ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
  ctx.fillRect(12, 12, boxW, boxH);
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
  ctx.lineWidth = 1;
  ctx.strokeRect(12, 12, boxW, boxH);
  ctx.fillStyle = '#f8fafc';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 12 + padX, 12 + boxH / 2 + 0.5);

  return out.toDataURL('image/png');
}

function applyExplodeLevel(stats: McadModelStats, factor: number): void {
  const maxShift = Math.max(stats.assemblySize.y * 1.15, 36);
  for (const meta of stats.partList) {
    meta.mesh.position.copy(meta.basePosition).addScaledVector(meta.explodeVector, factor * maxShift);
    meta.mesh.updateMatrix();
    meta.mesh.updateMatrixWorld(false);
  }
}

function matchesPartFilter(partName: string, partId: string, needle: string): boolean {
  const n = needle.toLowerCase().trim();
  if (!n) return false;
  return partName.toLowerCase().includes(n) || partId.toLowerCase().includes(n);
}

/**
 * Registers the live Three.js multi-view visual capture handler so agents can call
 * `mcad_capture_views` with presets, lid-off `hideParts`, `focusPart`, and custom angles.
 */
export function attachMcadCaptureRuntime(ctx: McadCaptureContext): () => void {
  if (typeof window === 'undefined') return () => {};

  return registerMcadCaptureHandler(window, async (req: McadCaptureViewsRequest) => {
    const renderer = ctx.getRenderer();
    const scene = ctx.getScene();
    const camera = ctx.getCamera();
    const controls = ctx.getControls();
    const stats = ctx.getStats();
    if (!renderer || !scene || !camera || !controls || !stats) {
      throw new Error('3D CAD viewport is not ready yet.');
    }

    const widthPx = Math.min(1280, Math.max(320, req.widthPx ?? 960));
    const heightPx = Math.min(960, Math.max(240, req.heightPx ?? 640));

    // Save exact viewer state + part visibility for lossless restoration
    const savedCamPos = camera.position.clone();
    const savedTarget = controls.target.clone();
    const saved = ctx.getCurrentState();
    const savedVisibility = new Map<string, boolean>();
    for (const meta of stats.partList) {
      savedVisibility.set(meta.id, meta.mesh.visible);
    }

    // Apply optional part hiding (e.g. hide ["Top_Lid"] to verify internal PCB seating)
    const hideFilters = Array.isArray(req.hideParts) ? req.hideParts : [];
    if (hideFilters.length > 0) {
      for (const meta of stats.partList) {
        if (hideFilters.some((f) => matchesPartFilter(meta.name, meta.id, f))) {
          meta.mesh.visible = false;
        }
      }
    }

    // Compute optional focus bounding box when zooming onto a specific component
    let targetBox = stats.assemblyBox;
    let focusPartId: string | null = null;
    if (req.focusPart) {
      const match = stats.partList.find((m) => matchesPartFilter(m.name, m.id, req.focusPart!));
      if (match) {
        focusPartId = match.id;
        const box = new THREE.Box3().setFromObject(match.mesh);
        if (!box.isEmpty()) targetBox = box;
      }
    }

    const snapshots: McadCapturedViewSnapshot[] = [];

    try {
      for (const rawPreset of req.presets.slice(0, 8)) {
        const preset = String(rawPreset || 'iso_front').toLowerCase().trim();
        let mode: McadDisplayMode = 'shaded-edges';
        let clipAxis: 'none' | 'x' | 'y' | 'z' = 'none';
        let clipOffset = 0;
        let explodeFrac = 0;
        let pose = computeCadCameraPose('iso', targetBox);

        if (preset === 'iso_rear') {
          pose = computeCadCameraPoseFromVector(new THREE.Vector3(-1, 0.8, -1), targetBox);
        } else if (preset === 'top') {
          pose = computeCadCameraPose('top', targetBox);
        } else if (preset === 'bottom') {
          pose = computeCadCameraPose('bottom', targetBox);
        } else if (preset === 'front') {
          pose = computeCadCameraPose('front', targetBox);
        } else if (preset === 'back' || preset === 'rear') {
          pose = computeCadCameraPose('back', targetBox);
        } else if (preset === 'left') {
          pose = computeCadCameraPose('left', targetBox);
        } else if (preset === 'right') {
          pose = computeCadCameraPose('right', targetBox);
        } else if (preset === 'xray') {
          mode = 'xray';
          pose = computeCadCameraPoseFromVector(new THREE.Vector3(1, 0.78, 1), targetBox);
        } else if (preset === 'translucent') {
          mode = 'translucent';
          pose = computeCadCameraPoseFromVector(new THREE.Vector3(1, 0.78, 1), targetBox);
        } else if (preset === 'section_xz') {
          clipAxis = 'z';
          clipOffset = 0;
          pose = computeCadCameraPoseFromVector(new THREE.Vector3(0.45, 0.45, 1), targetBox);
        } else if (preset === 'section_yz') {
          clipAxis = 'x';
          clipOffset = 0;
          pose = computeCadCameraPoseFromVector(new THREE.Vector3(1, 0.45, 0.45), targetBox);
        } else if (preset === 'pcb_split_cutaway') {
          clipAxis = 'y';
          clipOffset = 0;
          pose = computeCadCameraPoseFromVector(new THREE.Vector3(0.85, 0.95, 0.85), targetBox);
        } else if (preset === 'exploded' || preset === 'exploded_audit') {
          explodeFrac = 0.65;
          pose = computeCadCameraPoseFromVector(new THREE.Vector3(1.1, 0.75, 1.1), targetBox);
        }

        applyExplodeLevel(stats, explodeFrac);
        updateExplodeGuideLines(ctx.getExplodeGuide(), stats, explodeFrac, explodeFrac > 0);
        applyMcadVisualState(stats, mode, focusPartId, null, Boolean(focusPartId));
        updateSectionPlaneGuide(renderer, ctx.getSectionGuide(), stats, clipAxis, clipOffset, false);

        camera.position.copy(pose.pos);
        controls.target.copy(pose.center);
        camera.lookAt(pose.center);
        controls.update();
        renderer.render(scene, camera);

        const badgeSuffix = hideFilters.length > 0 ? ` (NO ${hideFilters[0].toUpperCase()})` : '';
        const dataUrlPng = renderLabeledPng(renderer.domElement, `${preset}${badgeSuffix}`, widthPx, heightPx);
        snapshots.push({
          presetId: preset,
          width: widthPx,
          height: heightPx,
          dataUrlPng,
          capturedAtMs: Date.now(),
        });
      }

      // Optional custom azimuth/elevation angles (capped so total <= 8 frames)
      const customAngles = Array.isArray(req.customAngles) ? req.customAngles : [];
      for (const ang of customAngles) {
        if (snapshots.length >= 8) break;
        const az = ((Number(ang.azimuth_deg) || 45) * Math.PI) / 180;
        const el = ((Number(ang.elevation_deg) || 30) * Math.PI) / 180;
        const dir = new THREE.Vector3(
          Math.cos(el) * Math.cos(az),
          Math.sin(el),
          Math.cos(el) * Math.sin(az)
        );
        const pose = computeCadCameraPoseFromVector(dir, targetBox);
        const mode: McadDisplayMode = (ang.mode as McadDisplayMode) || 'shaded-edges';
        applyExplodeLevel(stats, 0);
        updateExplodeGuideLines(ctx.getExplodeGuide(), stats, 0, false);
        applyMcadVisualState(stats, mode, focusPartId, null, Boolean(focusPartId));
        updateSectionPlaneGuide(renderer, ctx.getSectionGuide(), stats, 'none', 0, false);

        camera.position.copy(pose.pos);
        controls.target.copy(pose.center);
        camera.lookAt(pose.center);
        controls.update();
        renderer.render(scene, camera);

        const label = ang.label || `AZ${Math.round(ang.azimuth_deg)}_EL${Math.round(ang.elevation_deg)}`;
        const dataUrlPng = renderLabeledPng(renderer.domElement, label, widthPx, heightPx);
        snapshots.push({
          presetId: label,
          width: widthPx,
          height: heightPx,
          dataUrlPng,
          capturedAtMs: Date.now(),
        });
      }
    } finally {
      for (const meta of stats.partList) {
        const orig = savedVisibility.get(meta.id);
        if (orig !== undefined) meta.mesh.visible = orig;
      }
      applyExplodeLevel(stats, saved.explodeCurrent);
      updateExplodeGuideLines(ctx.getExplodeGuide(), stats, saved.explodeCurrent, saved.explodeGuidesEnabled);
      applyMcadVisualState(stats, saved.displayMode, saved.selectedPartId, null, saved.spotlightActive);
      updateSectionPlaneGuide(
        renderer,
        ctx.getSectionGuide(),
        stats,
        saved.clippingAxis,
        saved.clippingOffset,
        saved.clippingInverted
      );
      camera.position.copy(savedCamPos);
      controls.target.copy(savedTarget);
      camera.lookAt(savedTarget);
      controls.update();
      renderer.render(scene, camera);
      ctx.onRestoreDone();
    }

    return snapshots;
  });
}
