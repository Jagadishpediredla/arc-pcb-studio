import { EcadNetlistData, EcadPinConnection, EcadProjectInfo } from '../../stores/ecadStore';

export interface MentionCircuitComponentInput {
    reference: string;
    value?: string;
    footprint?: string;
    libId?: string;
    pins?: EcadPinConnection[];
    project: EcadProjectInfo | null;
    netlist: EcadNetlistData | null;
    activeTab: 'schematic' | 'pcb_2d' | 'pcb_3d' | string;
    activeSheetIndex: number;
    pcb2dStack3d: boolean;
}

/**
 * Builds structured circuit debug metadata for a component and dispatches
 * `mention-to-ai` (opening/focusing Arc chat input) as a `circuit-component` token.
 */
export function mentionCircuitComponentToArc(input: MentionCircuitComponentInput): void {
    const {
        reference,
        value = '',
        footprint = '',
        libId = '',
        pins,
        project,
        netlist,
        activeTab,
        activeSheetIndex,
        pcb2dStack3d,
    } = input;

    const upper = reference.trim().toUpperCase();
    const netComp = netlist?.components?.find((c) => c.reference.toUpperCase() === upper);
    const fp = project?.pcb_footprints?.find((f) => f.reference.toUpperCase() === upper);
    const sym = project?.sch_symbols?.find((s) => s.reference.toUpperCase() === upper);

    const resolvedRef = netComp?.reference || fp?.reference || sym?.reference || reference;
    const resolvedVal = value || netComp?.value || fp?.value || sym?.value || '';
    const resolvedFp = footprint || netComp?.footprint || '';
    const resolvedLibId = libId || netComp?.lib_id || sym?.lib_id || '';
    const resolvedPins = pins ?? netComp?.pins ?? [];

    const totalSheets = project?.sheets?.length || 1;
    const viewLabel =
        activeTab === 'schematic'
            ? `Schematic (Sheet ${activeSheetIndex + 1}/${totalSheets})`
            : activeTab === 'pcb_3d'
            ? 'PCB 3D'
            : pcb2dStack3d
            ? 'PCB (3D Stack)'
            : 'PCB';

    const fpName = resolvedFp ? resolvedFp.split(':').pop() || resolvedFp : 'unknown';
    const sideText = fp ? (fp.side === 'bottom' ? 'Bottom (B.Cu)' : 'Top (F.Cu)') : 'Schematic only';
    const posParts: string[] = [];
    if (fp) posParts.push(`PCB (${fp.x.toFixed(2)}, ${fp.y.toFixed(2)}) mm`);
    if (sym) posParts.push(`Sch P${sym.sheet_index + 1} (${sym.x.toFixed(1)}, ${sym.y.toFixed(1)})`);

    const pinSummary =
        resolvedPins.length > 0
            ? resolvedPins
                  .slice(0, 6)
                  .map((p) => `${p.pin_num}:${p.net_name || p.pin_name || 'NC'}`)
                  .join(', ') + (resolvedPins.length > 6 ? ` (+${resolvedPins.length - 6} more)` : '')
            : 'none';

    const sourcePath =
        activeTab === 'schematic'
            ? project?.sheets?.[activeSheetIndex] || project?.root_sch_path || ''
            : project?.pcb_path || project?.pro_path || '';

    const debugInfo = [
        `Component: ${resolvedRef}${resolvedVal ? ` | Value: ${resolvedVal}` : ''}`,
        `Tagged From: ${viewLabel} | Side: ${sideText}`,
        `Footprint: ${fpName}${posParts.length > 0 ? ` | ${posParts.join(' / ')}` : ''}`,
        `Pins (${resolvedPins.length}): ${pinSummary}`,
        ...(sourcePath ? [`File: ${sourcePath}`] : []),
    ].join('\n');

    const tokenLabel = resolvedVal ? `${resolvedRef} ${resolvedVal}` : resolvedRef;

    window.dispatchEvent(new CustomEvent('arc-open-chat'));
    requestAnimationFrame(() => {
        window.dispatchEvent(
            new CustomEvent('mention-to-ai', {
                detail: {
                    type: 'circuit-component',
                    label: tokenLabel,
                    content: debugInfo,
                    source: 'ecad',
                    icon: 'developer_board',
                    color: '#38BDF8',
                    metadata: {
                        reference: resolvedRef,
                        value: resolvedVal,
                        footprint: resolvedFp,
                        libId: resolvedLibId,
                        taggedFrom: viewLabel,
                        activeTab,
                        side: fp?.side || null,
                        layer: fp?.layer || null,
                        pcbCoords: fp ? { x: fp.x, y: fp.y } : null,
                        schCoords: sym
                            ? { sheetIndex: sym.sheet_index, sheetName: sym.sheet_name, x: sym.x, y: sym.y }
                            : null,
                        filePath: sourcePath,
                        path: sourcePath,
                        icon: 'developer_board',
                        color: '#38BDF8',
                    },
                },
            })
        );
        window.dispatchEvent(new CustomEvent('arc-focus-chat-input'));
    });
}

/**
 * Opens Arc chat and dispatches an instruction asking AI to build the PCB from
 * the active schematic footprints and nets and start the PCB design stages.
 */
export function askAiToCreatePcb(project: EcadProjectInfo | null): void {
    const schPath = project?.root_sch_path || project?.sheets?.[0] || '';
    const projName = project?.name || 'this schematic';
    const promptText = schPath
        ? `Please create the PCB layout for ${projName} from schematic (${schPath}): load all schematic footprints and nets, set up the board outline, and start the PCB design stages.`
        : `Please make the PCB layout: load schematic footprints and nets and start the PCB design stages.`;

    window.dispatchEvent(new CustomEvent('arc-open-chat'));
    requestAnimationFrame(() => {
        setTimeout(() => {
            window.dispatchEvent(
                new CustomEvent('chat-prefill-input', {
                    detail: {
                        text: promptText,
                        replace: true,
                        autoSend: true,
                    },
                })
            );
            window.dispatchEvent(new CustomEvent('arc-focus-chat-input'));
        }, 80);
    });
}
