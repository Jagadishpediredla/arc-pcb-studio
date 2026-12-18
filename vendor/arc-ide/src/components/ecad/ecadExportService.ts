import { writeFileBinaryFast } from "../../services/fs/binaryIpc";
import { jsPDF } from 'jspdf';
import type { EcadProjectInfo } from '../../stores/ecadStore';
import { decodeSvgToCanvas, parseSvgViewBox, readSvgTexts } from './svgCanvasUtils';

/**
 * Extracts a clean, sanitized project name stem from project metadata.
 */
export function getEcadProjectStem(project: EcadProjectInfo | null): string {
    if (!project) return 'Circuit';
    const rawPath = project.pro_path || project.root_sch_path || project.pcb_path || '';
    const name = rawPath.split(/[\\/]/).pop()?.replace(/\.(kicad_pro|kicad_sch|kicad_pcb|pro|sch|pcb)$/i, '');
    return name && name.trim() ? name.trim().replace(/[^a-zA-Z0-9_\-]/g, '_') : 'Circuit';
}

/**
 * Saves binary or blob data directly to the user's Downloads directory.
 * Uses native Tauri `write_file_binary` first, falling back to browser `<a download>` trigger.
 * Dispatches 'arc-download-completed' with the resolved file path so the UI can prompt the user to Open.
 */
export async function saveFileToDownloads(
    fileName: string,
    data: Uint8Array | Blob,
    mimeType = 'application/octet-stream'
): Promise<{ success: boolean; filePath?: string }> {
    const isTauri = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);

    let resolvedPath = '';
    if (isTauri) {
        try {
            const { downloadDir, join } = await import('@tauri-apps/api/path');
            const { invoke } = await import('@tauri-apps/api/core');
            const dDir = await downloadDir();
            const destPath = await join(dDir, fileName);
            const uint8 = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data;
            await writeFileBinaryFast(destPath, uint8);
            resolvedPath = destPath;
        } catch (err) {
            console.warn('[ecadExportService] Native Tauri download save failed, falling back to browser link:', err);
        }
    }

    if (!resolvedPath && typeof window !== 'undefined' && typeof document !== 'undefined') {
        const blob = data instanceof Blob ? data : new Blob([data], { type: mimeType });
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
    }

    if (typeof window !== 'undefined') {
        window.dispatchEvent(
            new CustomEvent('arc-download-completed', {
                detail: {
                    fileName,
                    filePath: resolvedPath,
                },
            })
        );
    }

    return { success: true, filePath: resolvedPath || undefined };
}

/**
 * Helper to convert a dataURL string to a Uint8Array.
 */
function dataUrlToUint8Array(dataUrl: string): Uint8Array {
    const base64 = dataUrl.split(',')[1] || '';
    const binary = atob(base64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

/**
 * Creates an opaque canvas rendering with a solid background color, eliminating transparency.
 */
function createOpaqueCanvas(source: HTMLCanvasElement, bgColor = '#FFFFFF'): HTMLCanvasElement {
    const opaque = document.createElement('canvas');
    opaque.width = Math.max(1, source.width);
    opaque.height = Math.max(1, source.height);
    const ctx = opaque.getContext('2d', { alpha: false });
    if (ctx) {
        ctx.fillStyle = bgColor;
        ctx.fillRect(0, 0, opaque.width, opaque.height);
        ctx.drawImage(source, 0, 0);
    }
    return opaque;
}

/**
 * Captures an image dataURL from the active DOM canvas for a given tab.
 */
async function captureViewerCanvas(tab: 'pcb_2d' | 'pcb_3d' | 'schematic'): Promise<string> {
    const eventName = tab === 'pcb_3d'
        ? 'arc-ecad-capture-3d-view'
        : tab === 'pcb_2d'
        ? 'arc-ecad-capture-pcb2d-view'
        : 'arc-ecad-capture-schematic-view';

    const eventResult = await new Promise<string | null>((resolve) => {
        let done = false;
        const timer = setTimeout(() => {
            if (!done) {
                done = true;
                resolve(null);
            }
        }, 180);

        const customEvent = new CustomEvent(eventName, {
            detail: {
                resolve: (dataUrl: string) => {
                    if (!done) {
                        done = true;
                        clearTimeout(timer);
                        resolve(dataUrl);
                    }
                },
            },
        });
        window.dispatchEvent(customEvent);
    });

    if (eventResult) return eventResult;

    const container = document.querySelector(`[data-ecad-tab="${tab}"]`);
    if (!container) throw new Error(`Active ${tab} viewer tab not found.`);

    const canvas = container.querySelector('canvas') as HTMLCanvasElement | null;
    if (!canvas || canvas.width === 0 || canvas.height === 0) {
        throw new Error(`Active ${tab} canvas is empty or not yet initialized.`);
    }

    if (tab === 'schematic') {
        const solid = createOpaqueCanvas(canvas, '#FFFFFF');
        return solid.toDataURL('image/png');
    }

    return canvas.toDataURL('image/png');
}

/**
 * Exports all schematic sheets to a combined multi-page PDF document with solid white background.
 * Renders sheets at ultra-high 400+ DPI vector resolution with lossless embedding.
 */
export async function exportSchematicToPdf(
    project: EcadProjectInfo | null,
    schematicSvgs: string[]
): Promise<void> {
    const stem = getEcadProjectStem(project);

    if (schematicSvgs.length === 0) {
        const dataUrl = await captureViewerCanvas('schematic');
        const img = new Image();
        await new Promise<void>((res, rej) => {
            img.onload = () => res();
            img.onerror = rej;
            img.src = dataUrl;
        });
        const w = img.naturalWidth || 1920;
        const h = img.naturalHeight || 1080;
        const orient = w >= h ? 'landscape' : 'portrait';
        const pageW = orient === 'landscape' ? 297 : 210;
        const pageH = orient === 'landscape' ? 210 : 297;
        const pdf = new jsPDF({
            orientation: orient,
            unit: 'mm',
            format: [pageW, pageH],
            compress: true,
        });
        const margin = 8;
        const availW = pageW - margin * 2;
        const availH = pageH - margin * 2;
        const imgAspect = w / h;
        const pageAspect = availW / availH;
        let drawW = availW;
        let drawH = availH;
        if (imgAspect > pageAspect) {
            drawH = availW / imgAspect;
        } else {
            drawW = availH * imgAspect;
        }
        const drawX = margin + (availW - drawW) / 2;
        const drawY = margin + (availH - drawH) / 2;
        pdf.addImage(dataUrl, 'PNG', drawX, drawY, drawW, drawH, undefined, 'FAST');
        const bytes = new Uint8Array(pdf.output('arraybuffer'));
        const fileName = `${stem}_Schematic.pdf`;
        await saveFileToDownloads(fileName, bytes, 'application/pdf');
        return;
    }

    const svgTexts = await readSvgTexts(schematicSvgs);
    let pdf: jsPDF | null = null;
    let renderedCount = 0;

    for (let i = 0; i < svgTexts.length; i++) {
        const text = svgTexts[i];
        if (!text) continue;
        const vb = parseSvgViewBox(text);
        // Ultra-high 400+ DPI vector rasterization (min 4800px width) for crystal-clear zoom
        const targetWidth = Math.max(4800, Math.round(vb.width * 16.0));
        const targetHeight = Math.round(targetWidth * (vb.height / vb.width));
        const rawCanvas = await decodeSvgToCanvas(text, vb, targetWidth, targetHeight, undefined, '#FFFFFF');
        const solidCanvas = createOpaqueCanvas(rawCanvas, '#FFFFFF');
        // Lossless PNG encoding eliminates all JPEG compression blur and mosquito artifacts around thin lines
        const dataUrl = solidCanvas.toDataURL('image/png');
        const orient = vb.width >= vb.height ? 'landscape' : 'portrait';

        if (!pdf) {
            pdf = new jsPDF({
                orientation: orient,
                unit: 'mm',
                format: [vb.width, vb.height],
                compress: true,
            });
            pdf.addImage(dataUrl, 'PNG', 0, 0, vb.width, vb.height, undefined, 'FAST');
        } else {
            pdf.addPage([vb.width, vb.height], orient);
            pdf.addImage(dataUrl, 'PNG', 0, 0, vb.width, vb.height, undefined, 'FAST');
        }
        renderedCount++;
    }

    if (!pdf || renderedCount === 0) {
        throw new Error('Failed to rasterize schematic sheets.');
    }

    const bytes = new Uint8Array(pdf.output('arraybuffer'));
    const fileName = `${stem}_Schematic.pdf`;
    await saveFileToDownloads(fileName, bytes, 'application/pdf');
}

/**
 * Exports all schematic sheets as individual ultra-high-resolution PNG images
 * with crystal-clear vector line sharpness to the Downloads folder.
 */
export async function exportSchematicToImages(
    project: EcadProjectInfo | null,
    schematicSvgs: string[]
): Promise<void> {
    const stem = getEcadProjectStem(project);

    if (schematicSvgs.length === 0) {
        const dataUrl = await captureViewerCanvas('schematic');
        const bytes = dataUrlToUint8Array(dataUrl);
        const fileName = `${stem}_Schematic.png`;
        await saveFileToDownloads(fileName, bytes, 'image/png');
        return;
    }

    const svgTexts = await readSvgTexts(schematicSvgs);

    for (let i = 0; i < svgTexts.length; i++) {
        const text = svgTexts[i];
        if (!text) continue;
        const vb = parseSvgViewBox(text);
        // Ultra-high 400+ DPI vector rasterization (min 4800px width) for crystal-clear zoom
        const targetWidth = Math.max(4800, Math.round(vb.width * 16.0));
        const targetHeight = Math.round(targetWidth * (vb.height / vb.width));
        const rawCanvas = await decodeSvgToCanvas(text, vb, targetWidth, targetHeight, undefined, '#FFFFFF');
        const solidCanvas = createOpaqueCanvas(rawCanvas, '#FFFFFF');
        const dataUrl = solidCanvas.toDataURL('image/png');
        const bytes = dataUrlToUint8Array(dataUrl);

        const fileName = svgTexts.length === 1
            ? `${stem}_Schematic.png`
            : `${stem}_Schematic_Sheet_${i + 1}.png`;

        await saveFileToDownloads(fileName, bytes, 'image/png');
    }
}

/**
 * Exports the 2D PCB view to PDF or PNG in the Downloads folder.
 */
export async function exportPcb2d(
    format: 'pdf' | 'png',
    project: EcadProjectInfo | null
): Promise<void> {
    const stem = getEcadProjectStem(project);
    const dataUrl = await captureViewerCanvas('pcb_2d');

    if (format === 'png') {
        const bytes = dataUrlToUint8Array(dataUrl);
        const fileName = `${stem}_PCB.png`;
        await saveFileToDownloads(fileName, bytes, 'image/png');
        return;
    }

    const img = new Image();
    await new Promise<void>((res, rej) => {
        img.onload = () => res();
        img.onerror = rej;
        img.src = dataUrl;
    });
    const w = img.naturalWidth || 1920;
    const h = img.naturalHeight || 1080;
    const orient = w >= h ? 'landscape' : 'portrait';
    const pageW = orient === 'landscape' ? 297 : 210;
    const pageH = orient === 'landscape' ? 210 : 297;
    const pdf = new jsPDF({
        orientation: orient,
        unit: 'mm',
        format: [pageW, pageH],
        compress: true,
    });
    const margin = 8;
    const availW = pageW - margin * 2;
    const availH = pageH - margin * 2;
    const imgAspect = w / h;
    const pageAspect = availW / availH;
    let drawW = availW;
    let drawH = availH;
    if (imgAspect > pageAspect) {
        drawH = availW / imgAspect;
    } else {
        drawW = availH * imgAspect;
    }
    const drawX = margin + (availW - drawW) / 2;
    const drawY = margin + (availH - drawH) / 2;
    pdf.addImage(dataUrl, 'PNG', drawX, drawY, drawW, drawH, undefined, 'FAST');
    const bytes = new Uint8Array(pdf.output('arraybuffer'));
    const fileName = `${stem}_PCB.pdf`;
    await saveFileToDownloads(fileName, bytes, 'application/pdf');
}

/**
 * Exports the 3D PCB View to PDF or PNG in the Downloads folder.
 * Preserves the exact user camera orientation and zoom.
 */
export async function exportPcb3d(
    format: 'pdf' | 'png',
    project: EcadProjectInfo | null
): Promise<void> {
    const stem = getEcadProjectStem(project);
    const dataUrl = await captureViewerCanvas('pcb_3d');

    if (format === 'png') {
        const bytes = dataUrlToUint8Array(dataUrl);
        const fileName = `${stem}_3D_View.png`;
        await saveFileToDownloads(fileName, bytes, 'image/png');
        return;
    }

    const img = new Image();
    await new Promise<void>((res, rej) => {
        img.onload = () => res();
        img.onerror = rej;
        img.src = dataUrl;
    });
    const w = img.naturalWidth || 1920;
    const h = img.naturalHeight || 1080;
    const orient = w >= h ? 'landscape' : 'portrait';
    const pageW = orient === 'landscape' ? 297 : 210;
    const pageH = orient === 'landscape' ? 210 : 297;
    const pdf = new jsPDF({
        orientation: orient,
        unit: 'mm',
        format: [pageW, pageH],
        compress: true,
    });
    const margin = 8;
    const availW = pageW - margin * 2;
    const availH = pageH - margin * 2;
    const imgAspect = w / h;
    const pageAspect = availW / availH;
    let drawW = availW;
    let drawH = availH;
    if (imgAspect > pageAspect) {
        drawH = availW / imgAspect;
    } else {
        drawW = availH * imgAspect;
    }
    const drawX = margin + (availW - drawW) / 2;
    const drawY = margin + (availH - drawH) / 2;
    pdf.addImage(dataUrl, 'PNG', drawX, drawY, drawW, drawH, undefined, 'FAST');
    const bytes = new Uint8Array(pdf.output('arraybuffer'));
    const fileName = `${stem}_3D_View.pdf`;
    await saveFileToDownloads(fileName, bytes, 'application/pdf');
}

export interface FabPackageExportResult {
    zip_path: string;
    zip_file_name: string;
    file_count: number;
    gerber_file_count: number;
    copper_layers: number;
    board_width_mm: number | null;
    board_height_mm: number | null;
    component_count: number;
    included_files: string[];
    warnings: string[];
}

/**
 * Exports a complete PCB fabrication & assembly package (.zip) via native KiCad CLI:
 * RS-274X Gerbers, Excellon Drills, ready-to-upload inner Gerber ZIP, BOM,
 * Pick-and-Place CPL (KiCad POS + JLCPCB format), Engineering PDFs, 3D STEP, and FAB_README.txt.
 */
export async function exportFabricationPackage(
    project: EcadProjectInfo | null
): Promise<FabPackageExportResult> {
    if (!project) {
        throw new Error('No active ECAD project to export.');
    }
    if (!project.pcb_path) {
        throw new Error('No PCB file found in this project. Generate or save the PCB layout first.');
    }

    const { invoke } = await import('@tauri-apps/api/core');
    let outputDir: string | undefined;
    try {
        const { downloadDir } = await import('@tauri-apps/api/path');
        outputDir = await downloadDir();
    } catch {
        outputDir = undefined;
    }

    const result = await invoke<FabPackageExportResult>('ecad_export_fab_package', {
        projectRoot: project.project_root,
        pcbPath: project.pcb_path,
        schPath: project.root_sch_path || null,
        outputDir: outputDir || null,
    });

    if (typeof window !== 'undefined') {
        window.dispatchEvent(
            new CustomEvent('arc-download-completed', {
                detail: {
                    fileName: result.zip_file_name,
                    filePath: result.zip_path,
                },
            })
        );
    }

    return result;
}

export { sendFabPackageToArcPcbServices } from './ecadArcPcbHandoff';
