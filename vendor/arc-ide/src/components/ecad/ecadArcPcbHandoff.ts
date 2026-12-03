import { EcadProjectInfo } from '../../stores/ecadStore';
import { readFileBinaryFast } from '../../services/fs/binaryIpc';
import { setPendingArcPcbHandoff } from '../../services/ecommerce';
import { exportFabricationPackage, FabPackageExportResult } from './ecadExportService';

/**
 * Generates a full KiCad fabrication ZIP package for the active PCB project,
 * attaches the raw archive bytes + detected dimensions/layers to the Arc PCB Services
 * handoff buffer, and opens Arc Electronics directly in the PCB Services view.
 */
export async function sendFabPackageToArcPcbServices(
    project: EcadProjectInfo | null
): Promise<FabPackageExportResult> {
    const result = await exportFabricationPackage(project);
    const bytes = await readFileBinaryFast(result.zip_path);
    if (!bytes || bytes.byteLength === 0) {
        throw new Error('Generated PCB fabrication ZIP package is empty.');
    }

    const boardName =
        project?.name?.trim() ||
        result.zip_file_name.replace(/\.zip$/i, '') ||
        'Custom PCB';

    setPendingArcPcbHandoff({
        boardName,
        fileName: result.zip_file_name,
        bytes,
        fileSizeBytes: bytes.byteLength,
        layers: result.copper_layers || 2,
        widthMm: result.board_width_mm || 80,
        heightMm: result.board_height_mm || 60,
        componentCount: result.component_count || 0,
        includedFiles: result.included_files || [],
        createdAt: Date.now(),
    });

    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('arc-open-tile', { detail: { tileId: 'extensions' } }));
        window.dispatchEvent(new CustomEvent('arc-open-pcb-services', { detail: { fromEcad: true } }));
        window.setTimeout(() => {
            window.dispatchEvent(new CustomEvent('arc-open-pcb-services', { detail: { fromEcad: true } }));
        }, 120);
    }

    return result;
}
