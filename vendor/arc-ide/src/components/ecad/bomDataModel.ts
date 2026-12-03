import type { EcadNetlistData, EcadProjectInfo } from '../../stores/ecadStore';
import { getEcadProjectStem } from './ecadExportService';

export type BomSideFilter = 'all' | 'top' | 'bottom';

export interface BomRow {
    key: string;
    displayName: string;
    value: string;
    libId: string;
    shortLibId: string;
    footprint: string;
    shortFootprint: string;
    packageCode: string;
    category: string;
    refs: string[];
    qty: number;
    topCount: number;
    bottomCount: number;
}

export function compactKiCadId(raw: string): string {
    if (!raw) return '—';
    const colon = raw.lastIndexOf(':');
    return colon >= 0 ? raw.slice(colon + 1) : raw;
}

export function naturalRefSort(a: string, b: string): number {
    const ma = a.match(/^([A-Za-z_]+)(\d+)$/);
    const mb = b.match(/^([A-Za-z_]+)(\d+)$/);
    if (ma && mb && ma[1] === mb[1]) {
        return Number(ma[2]) - Number(mb[2]);
    }
    return a.localeCompare(b);
}

export function extractPackageCode(footprint: string): string {
    const short = compactKiCadId(footprint);
    if (!short || short === '—') return '';
    const metricMatch = short.match(/(?:^|[^A-Za-z0-9])(0201|0402|0603|0805|1206|1210|1812|2010|2512)(?:_\d+Metric)?(?:$|[^A-Za-z0-9])/i);
    if (metricMatch) return metricMatch[1].toUpperCase();
    const pkgMatch = short.match(
        /(?:^|[^A-Za-z0-9])(SOT-?\d+(?:-\d+)?|SOIC-?\d+|SOP-?\d+|SSOP-?\d+|TSSOP-?\d+|MSOP-?\d+|LQFP-?\d+|TQFP-?\d+|QFP-?\d+|QFN-?\d+|DFN-?\d+|BGA-?\d+|DIP-?\d+|TO-?\d+(?:-\d+)?|SMA|SMB|SMC|SOD-?\d+|DO-?\d+|HC-?49|USB[_-]?C|JST[_-]?[A-Z]{2})(?:$|[^A-Za-z0-9])/i
    );
    if (pkgMatch) return pkgMatch[1].toUpperCase().replace(/_/g, '-');
    return '';
}

export function inferComponentCategory(ref: string, libId: string, value: string): string {
    const lib = libId.toLowerCase();
    const val = value.toLowerCase();
    const prefix = ref.replace(/[^A-Za-z]/g, '').toUpperCase();

    if (lib.includes(':led') || lib.includes('led_') || prefix === 'LED' || /\bled\b/.test(val)) return 'LED';
    if (prefix === 'R' || prefix === 'RN' || prefix === 'RV' || lib.includes(':r') || lib.includes('resistor')) return 'Resistor';
    if (prefix === 'C' || prefix === 'CP' || lib.includes(':c') || lib.includes('capacitor')) return 'Capacitor';
    if (prefix === 'L' || prefix === 'FB' || lib.includes(':l') || lib.includes('inductor') || lib.includes('ferrite')) return 'Inductor';
    if (prefix === 'D' || lib.includes('diode') || lib.includes('schottky') || lib.includes('zener') || lib.includes('tvs')) return 'Diode';
    if (prefix === 'Q' || lib.includes('transistor') || lib.includes('mosfet') || lib.includes('bjt')) return 'Transistor';
    if (prefix === 'Y' || prefix === 'X' || lib.includes('crystal') || lib.includes('oscillator')) return 'Crystal';
    if (prefix === 'SW' || prefix === 'S' || lib.includes('switch')) return 'Switch';
    if (prefix === 'J' || prefix === 'P' || prefix === 'CN' || lib.includes('connector') || lib.includes('usb') || lib.includes('header')) return 'Connector';
    if (prefix === 'K' || lib.includes('relay')) return 'Relay';
    if (prefix === 'F' || lib.includes('fuse')) return 'Fuse';
    if (prefix === 'U' || prefix === 'IC' || lib.includes('mcu') || lib.includes('regulator') || lib.includes('rf_module') || lib.includes('sensor')) return 'IC / Module';
    return 'Component';
}

export function buildHumanComponentName(value: string, category: string, libId: string): string {
    const cleanVal = (value || '').trim();
    const shortLib = compactKiCadId(libId);
    const valLower = cleanVal.toLowerCase();

    if (!cleanVal || cleanVal === '—' || cleanVal === '~') {
        return shortLib !== '—' ? shortLib.replace(/_/g, ' ') : category;
    }

    if (category === 'Resistor') {
        return valLower.includes('resistor') ? cleanVal : `${cleanVal} Resistor`;
    }
    if (category === 'Capacitor') {
        return valLower.includes('capacitor') || valLower.includes('cap') ? cleanVal : `${cleanVal} Capacitor`;
    }
    if (category === 'Inductor') {
        return valLower.includes('inductor') || valLower.includes('bead') ? cleanVal : `${cleanVal} Inductor`;
    }
    if (category === 'LED') {
        return valLower.includes('led') ? cleanVal : `${cleanVal} LED`;
    }
    if (category === 'Diode') {
        return valLower.includes('diode') ? cleanVal : `${cleanVal} Diode`;
    }
    if (category === 'Crystal') {
        return valLower.includes('crystal') || valLower.includes('osc') ? cleanVal : `${cleanVal} Crystal`;
    }
    if (category === 'Fuse') {
        return valLower.includes('fuse') ? cleanVal : `${cleanVal} Fuse`;
    }
    if (category === 'Switch') {
        if (/^sw[_-]?push$/i.test(cleanVal)) return 'Tactile Push Switch';
        return valLower.includes('switch') ? cleanVal : `${cleanVal.replace(/_/g, ' ')} Switch`;
    }
    if (category === 'Connector') {
        const pretty = cleanVal.replace(/_/g, ' ');
        return /conn|header|usb|jst|jack|terminal|plug|socket/i.test(pretty) ? pretty : `${pretty} Connector`;
    }

    return cleanVal.replace(/_/g, ' ');
}

export function isBottomSideFootprint(fp?: { side?: string; layer?: string } | null): boolean {
    if (!fp) return false;
    const s = String(fp.side || '').trim().toLowerCase();
    const l = String(fp.layer || '').trim().toUpperCase();
    return (
        s === 'bottom' ||
        s === 'b.cu' ||
        s.startsWith('b.') ||
        l === 'B.CU' ||
        l.startsWith('B.') ||
        l === 'BOTTOM'
    );
}

export function parsePcbSideMapFromFiles(
    pcbJsonText?: string | null,
    kicadPcbText?: string | null
): Map<string, 'top' | 'bottom'> {
    const map = new Map<string, 'top' | 'bottom'>();

    if (kicadPcbText && kicadPcbText.includes('(')) {
        const fpStartRe = /\((?:footprint|module)\b/g;
        let match: RegExpExecArray | null;
        while ((match = fpStartRe.exec(kicadPcbText)) !== null) {
            const startIdx = match.index;
            let depth = 0;
            let inStr = false;
            let endIdx = startIdx;
            for (let i = startIdx; i < kicadPcbText.length; i++) {
                const ch = kicadPcbText[i];
                if (ch === '"' && kicadPcbText[i - 1] !== '\\') {
                    inStr = !inStr;
                } else if (!inStr) {
                    if (ch === '(') depth++;
                    else if (ch === ')') {
                        depth--;
                        if (depth === 0) {
                            endIdx = i + 1;
                            break;
                        }
                    }
                }
            }
            if (endIdx > startIdx) {
                const block = kicadPcbText.slice(startIdx, endIdx);
                const refMatch =
                    block.match(/\(property\s+"Reference"\s+"([^"]+)"/i) ||
                    block.match(/\(fp_text\s+reference\s+"?([^"\s)]+)"?/i);
                const layerMatch = block.match(/\(layer\s+"?([^"\s)]+)"?/i);
                const ref = refMatch?.[1]?.trim().toUpperCase();
                if (ref && !ref.startsWith('#')) {
                    map.set(ref, isBottomSideFootprint({ layer: layerMatch?.[1] }) ? 'bottom' : 'top');
                }
            }
        }
    }

    if (pcbJsonText && pcbJsonText.trim().startsWith('{')) {
        try {
            const parsed = JSON.parse(pcbJsonText);
            const list = Array.isArray(parsed?.components)
                ? parsed.components
                : Array.isArray(parsed?.footprints)
                  ? parsed.footprints
                  : Array.isArray(parsed?.pcb_footprints)
                    ? parsed.pcb_footprints
                    : [];
            for (const c of list) {
                const ref = String(c?.ref || c?.reference || '').trim().toUpperCase();
                if (ref && !ref.startsWith('#')) {
                    map.set(ref, isBottomSideFootprint({ side: c?.side, layer: c?.layer }) ? 'bottom' : 'top');
                }
            }
        } catch {
            // ignore malformed JSON while user/agent is editing
        }
    }

    return map;
}

export function buildGroupedBomRows(
    netlist: EcadNetlistData | null,
    project: EcadProjectInfo | null,
    sideFilter: BomSideFilter = 'all',
    extraSideMap?: ReadonlyMap<string, 'top' | 'bottom'>
): BomRow[] {
    const sideMap = new Map<string, 'top' | 'bottom'>();
    if (extraSideMap) {
        for (const [k, v] of extraSideMap.entries()) {
            sideMap.set(k.toUpperCase(), v);
        }
    }
    for (const fp of project?.pcb_footprints || []) {
        sideMap.set(fp.reference.toUpperCase(), isBottomSideFootprint(fp) ? 'bottom' : 'top');
    }

    const schLibMap = new Map<string, string>();
    for (const sym of project?.sch_symbols || []) {
        if (sym.reference && sym.lib_id) {
            schLibMap.set(sym.reference.toUpperCase(), sym.lib_id);
        }
    }

    const combined: Array<{
        ref: string;
        value: string;
        libId: string;
        footprint: string;
        side: 'top' | 'bottom';
    }> = [];
    const seen = new Set<string>();

    for (const c of netlist?.components || []) {
        const upper = c.reference.toUpperCase();
        if (seen.has(upper) || upper.startsWith('#')) continue;
        seen.add(upper);
        combined.push({
            ref: c.reference,
            value: (c.value || '').trim() || '—',
            libId: (c.lib_id || schLibMap.get(upper) || '').trim(),
            footprint: (c.footprint || '').trim(),
            side: sideMap.get(upper) || 'top',
        });
    }

    for (const fp of project?.pcb_footprints || []) {
        const upper = fp.reference.toUpperCase();
        if (seen.has(upper) || upper.startsWith('#')) continue;
        seen.add(upper);
        combined.push({
            ref: fp.reference,
            value: (fp.value || '').trim() || '—',
            libId: (schLibMap.get(upper) || '').trim(),
            footprint: fp.layer || '',
            side: sideMap.get(upper) || (isBottomSideFootprint(fp) ? 'bottom' : 'top'),
        });
    }

    const groups = new Map<string, BomRow>();
    for (const item of combined) {
        if (sideFilter !== 'all' && item.side !== sideFilter) continue;
        const shortFp = compactKiCadId(item.footprint);
        const key = `${item.value.toLowerCase()}||${shortFp.toLowerCase()}||${compactKiCadId(item.libId).toLowerCase()}`;
        let row = groups.get(key);
        if (!row) {
            const category = inferComponentCategory(item.ref, item.libId, item.value);
            row = {
                key,
                displayName: buildHumanComponentName(item.value, category, item.libId),
                value: item.value,
                libId: item.libId,
                shortLibId: compactKiCadId(item.libId),
                footprint: item.footprint,
                shortFootprint: shortFp,
                packageCode: extractPackageCode(item.footprint),
                category,
                refs: [],
                qty: 0,
                topCount: 0,
                bottomCount: 0,
            };
            groups.set(key, row);
        }
        row.refs.push(item.ref);
        row.qty = row.refs.length;
        if (item.side === 'bottom') row.bottomCount += 1;
        else row.topCount += 1;
    }

    return Array.from(groups.values())
        .map((r) => ({ ...r, refs: [...r.refs].sort(naturalRefSort), qty: r.refs.length }))
        .sort((a, b) => b.qty - a.qty || a.displayName.localeCompare(b.displayName));
}

export function formatBomDateStamp(date = new Date()): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

export function buildBomFileBaseName(project: EcadProjectInfo | null, date = new Date()): string {
    const stem = getEcadProjectStem(project);
    return `${stem}-${formatBomDateStamp(date)}-BOM`;
}
