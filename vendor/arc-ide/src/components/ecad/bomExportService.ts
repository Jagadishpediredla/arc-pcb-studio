/**
 * Multi-format Bill of Materials (BOM) exporter for ARC IDE ECAD projects:
 * - Professional styled Excel workbook (.xlsx) with ARC Electronics template & live formulas
 * - Industry-standard grouped CSV (.csv) for DigiKey / Mouser / Octopart / ERP
 * - JLCPCB / PCBWay SMT assembly CSV (.csv)
 * - Standalone searchable & printable Interactive HTML BOM checklist (.html)
 */
import type { EcadNetlistData, EcadProjectInfo } from '../../stores/ecadStore';
import { fetchEcadGitHistory } from '../../services/ecad/ecadGitVcsService';
import { saveFileToDownloads } from './ecadExportService';
import { buildBomFileBaseName, buildGroupedBomRows, formatBomDateStamp, type BomRow } from './bomDataModel';
import { buildArcBomExcelBytes, type BomWorkbookMetadata } from './bomExcelTemplate';
import type { ArcBomMatch } from './bomArcMatcher';

export type BomExportFormat = 'xlsx' | 'csv' | 'jlcpcb_csv' | 'html';

function csvEsc(val: unknown): string {
    const s = String(val ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
        return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
}

function htmlEsc(val: unknown): string {
    return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

async function resolveWorkbookMetadata(
    project: EcadProjectInfo | null
): Promise<BomWorkbookMetadata> {
    const now = new Date();
    const exportDateIso = formatBomDateStamp(now);
    const exportDateDisplay = now.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
    const projectName = project?.name?.trim() || 'Circuit';

    let schematicVersion = 'v1';
    let pcbVersion = project?.pcb_path ? 'v1' : '—';

    if (project?.project_root) {
        const [schHist, pcbHist] = await Promise.all([
            fetchEcadGitHistory(project.project_root, 'schematic', false).catch(() => null),
            project.pcb_path
                ? fetchEcadGitHistory(project.project_root, 'pcb', false).catch(() => null)
                : Promise.resolve(null),
        ]);
        if (schHist?.current_tag) {
            const hash = schHist.current_commit_hash ? ` (${schHist.current_commit_hash.slice(0, 7)})` : '';
            schematicVersion = `${schHist.current_tag}${hash}`;
        }
        if (pcbHist?.current_tag) {
            const hash = pcbHist.current_commit_hash ? ` (${pcbHist.current_commit_hash.slice(0, 7)})` : '';
            pcbVersion = `${pcbHist.current_tag}${hash}`;
        }
    }

    const bounds = project?.pcb_board_bounds;
    let boardDimensions = '—';
    if (bounds) {
        const w = Math.abs(bounds.max_x - bounds.min_x);
        const h = Math.abs(bounds.max_y - bounds.min_y);
        if (w > 0 && h > 0) {
            boardDimensions = `${w.toFixed(2)} mm × ${h.toFixed(2)} mm`;
        }
    }

    const cuLayers = (project?.pcb_layers || []).filter((l) => l.canonical_name.endsWith('.Cu')).length;
    const copperLayers = cuLayers > 0 ? `${cuLayers} Layers` : (project?.pcb_path ? '2 Layers' : '—');

    return {
        projectName,
        exportDateIso,
        exportDateDisplay,
        schematicVersion,
        pcbVersion,
        boardDimensions,
        copperLayers,
        projectRoot: project?.project_root || '',
        schPath: project?.root_sch_path || '',
        pcbPath: project?.pcb_path || '',
        sheetCount: project?.sheets?.length || (project?.root_sch_path ? 1 : 0),
    };
}

function getExportRows(
    project: EcadProjectInfo | null,
    netlist: EcadNetlistData | null,
    overrideRows?: BomRow[]
): BomRow[] {
    const rows = overrideRows && overrideRows.length > 0 ? overrideRows : buildGroupedBomRows(netlist, project, 'all');
    if (rows.length === 0) {
        throw new Error('No BOM components found in the active project.');
    }
    return rows;
}

export async function exportBomAsExcel(
    project: EcadProjectInfo | null,
    netlist: EcadNetlistData | null,
    arcMatches: Record<string, ArcBomMatch> = {},
    overrideRows?: BomRow[]
): Promise<{ fileName: string; filePath?: string; rowCount: number; totalParts: number }> {
    const rows = getExportRows(project, netlist, overrideRows);
    const meta = await resolveWorkbookMetadata(project);
    const bytes = await buildArcBomExcelBytes(rows, meta, arcMatches);
    const fileName = `${buildBomFileBaseName(project)}.xlsx`;
    const saved = await saveFileToDownloads(
        fileName,
        bytes,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    return {
        fileName,
        filePath: saved.filePath,
        rowCount: rows.length,
        totalParts: rows.reduce((a, r) => a + r.qty, 0),
    };
}

export async function exportBomAsCsv(
    project: EcadProjectInfo | null,
    netlist: EcadNetlistData | null,
    arcMatches: Record<string, ArcBomMatch> = {},
    overrideRows?: BomRow[]
): Promise<{ fileName: string; filePath?: string; rowCount: number; totalParts: number }> {
    const rows = getExportRows(project, netlist, overrideRows);
    const meta = await resolveWorkbookMetadata(project);
    const header = [
        'Item #',
        'Component',
        'Value',
        'Designators',
        'Qty',
        'KiCad Symbol',
        'Footprint',
        'Side',
        'Category',
        'ARC Electronics Match',
        'Availability',
        'Unit Price (INR)',
        'Extended (INR)',
    ].join(',');

    const lines = rows.map((r, i) => {
        const m = arcMatches[r.key];
        const unit = m?.product?.numericPrice || 0;
        const side =
            r.topCount > 0 && r.bottomCount > 0
                ? `Top:${r.topCount} Bot:${r.bottomCount}`
                : r.bottomCount > 0
                ? 'Bottom'
                : 'Top';
        const avail =
            m?.status === 'available'
                ? 'In Stock'
                : m?.status === 'out_of_stock'
                ? 'Out of Stock'
                : m?.status === 'not_found'
                ? 'Not Listed'
                : 'Not Checked';
        return [
            i + 1,
            csvEsc(r.displayName),
            csvEsc(r.value),
            csvEsc(r.refs.join(', ')),
            r.qty,
            csvEsc(r.libId || r.shortLibId),
            csvEsc(r.footprint || r.shortFootprint),
            csvEsc(side),
            csvEsc(r.category),
            csvEsc(m?.product?.title || ''),
            csvEsc(avail),
            unit > 0 ? unit.toFixed(2) : '',
            unit > 0 ? (unit * r.qty).toFixed(2) : '',
        ].join(',');
    });

    const preamble = [
        `# ARC ELECTRONICS BOM | Project: ${meta.projectName} | Date: ${meta.exportDateIso} | Schematic: ${meta.schematicVersion} | PCB: ${meta.pcbVersion}`,
        header,
        ...lines,
    ].join('\n');

    const bytes = new TextEncoder().encode('\uFEFF' + preamble);
    const fileName = `${buildBomFileBaseName(project)}.csv`;
    const saved = await saveFileToDownloads(fileName, bytes, 'text/csv;charset=utf-8');
    return {
        fileName,
        filePath: saved.filePath,
        rowCount: rows.length,
        totalParts: rows.reduce((a, r) => a + r.qty, 0),
    };
}

export async function exportBomAsJlcpcbCsv(
    project: EcadProjectInfo | null,
    netlist: EcadNetlistData | null,
    overrideRows?: BomRow[]
): Promise<{ fileName: string; filePath?: string; rowCount: number; totalParts: number }> {
    const rows = getExportRows(project, netlist, overrideRows);
    const header = 'Comment,Designator,Footprint,Quantity';
    const lines = rows.map((r) =>
        [csvEsc(r.value), csvEsc(r.refs.join(',')), csvEsc(r.shortFootprint), r.qty].join(',')
    );
    const bytes = new TextEncoder().encode([header, ...lines].join('\n'));
    const fileName = `${buildBomFileBaseName(project)}-JLCPCB.csv`;
    const saved = await saveFileToDownloads(fileName, bytes, 'text/csv;charset=utf-8');
    return {
        fileName,
        filePath: saved.filePath,
        rowCount: rows.length,
        totalParts: rows.reduce((a, r) => a + r.qty, 0),
    };
}

export async function exportBomAsHtml(
    project: EcadProjectInfo | null,
    netlist: EcadNetlistData | null,
    arcMatches: Record<string, ArcBomMatch> = {},
    overrideRows?: BomRow[]
): Promise<{ fileName: string; filePath?: string; rowCount: number; totalParts: number }> {
    const rows = getExportRows(project, netlist, overrideRows);
    const meta = await resolveWorkbookMetadata(project);
    const totalParts = rows.reduce((a, r) => a + r.qty, 0);

    const trHtml = rows
        .map((r, i) => {
            const m = arcMatches[r.key];
            const price = m?.product?.numericPrice ? `₹${(m.product.numericPrice * r.qty).toFixed(2)}` : '—';
            const status =
                m?.status === 'available'
                    ? '<span class="pill ok">In Stock</span>'
                    : m?.status === 'out_of_stock'
                    ? '<span class="pill warn">Out of Stock</span>'
                    : '<span class="pill muted">—</span>';
            return `<tr>
  <td><input type="checkbox" aria-label="Placed ${htmlEsc(r.displayName)}"></td>
  <td>${i + 1}</td>
  <td><strong>${htmlEsc(r.displayName)}</strong></td>
  <td>${htmlEsc(r.value)}</td>
  <td class="mono">${htmlEsc(r.refs.join(', '))}</td>
  <td class="num">${r.qty}</td>
  <td class="mono">${htmlEsc(r.libId || r.shortLibId)}</td>
  <td class="mono">${htmlEsc(r.shortFootprint)}</td>
  <td>${status}</td>
  <td class="num">${price}</td>
</tr>`;
        })
        .join('\n');

    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>${htmlEsc(meta.projectName)} — ARC Electronics BOM</title>
<style>
  body{font-family:Inter,Segoe UI,Arial,sans-serif;background:#0f172a;color:#e2e8f0;margin:0;padding:24px}
  .wrap{max-width:1280px;margin:0 auto;background:#161b24;border-radius:14px;padding:24px;box-shadow:0 12px 32px rgba(0,0,0,.45)}
  h1{margin:0 0 4px;font-size:20px;color:#fff;letter-spacing:.02em}
  .sub{color:#94a3b8;font-size:13px;margin-bottom:18px}
  .meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin-bottom:18px}
  .card{background:#12161f;border-radius:10px;padding:10px 12px}
  .card label{display:block;font-size:11px;color:#94a3b8;margin-bottom:3px}
  .card div{font-size:13px;font-weight:600;color:#fff}
  .bar{display:flex;gap:10px;margin-bottom:14px}
  input[type=search]{flex:1;padding:8px 12px;border-radius:8px;border:0;background:#12161f;color:#fff;font-size:13px;outline:none}
  button{padding:8px 14px;border-radius:8px;border:0;background:#2563eb;color:#fff;font-weight:600;cursor:pointer}
  table{width:100%;border-collapse:collapse;font-size:12.5px}
  th{background:#1e293b;color:#fff;text-align:left;padding:9px 10px;position:sticky;top:0}
  td{padding:8px 10px;border-bottom:1px solid rgba(255,255,255,.06);vertical-align:middle}
  tr:hover td{background:#1c2331}
  .mono{font-family:ui-monospace,Consolas,monospace;font-size:11.5px;color:#cbd5e1}
  .num{text-align:right;font-variant-numeric:tabular-nums}
  .pill{padding:2px 8px;border-radius:6px;font-size:11px;font-weight:600}
  .ok{background:#064e3b;color:#34d399}.warn{background:#78350f;color:#fbbf24}.muted{color:#64748b}
  @media print{body{background:#fff;color:#0f172a;padding:0}.wrap{box-shadow:none;background:#fff}.card{background:#f1f5f9}.card div,h1{color:#0f172a}th{background:#0f172a}.bar{display:none}}
</style>
</head>
<body>
<div class="wrap">
  <h1>ARC ELECTRONICS — BILL OF MATERIALS (BOM)</h1>
  <div class="sub">${htmlEsc(meta.projectName)} · Exported ${htmlEsc(meta.exportDateDisplay)}</div>
  <div class="meta">
    <div class="card"><label>Project</label><div>${htmlEsc(meta.projectName)}</div></div>
    <div class="card"><label>Date</label><div>${htmlEsc(meta.exportDateIso)}</div></div>
    <div class="card"><label>Schematic Version</label><div>${htmlEsc(meta.schematicVersion)}</div></div>
    <div class="card"><label>PCB Version</label><div>${htmlEsc(meta.pcbVersion)}</div></div>
    <div class="card"><label>Board Size</label><div>${htmlEsc(meta.boardDimensions)}</div></div>
    <div class="card"><label>Total Parts</label><div>${rows.length} lines · ${totalParts} pcs</div></div>
  </div>
  <div class="bar">
    <input type="search" id="q" placeholder="Filter component, designator, footprint..." oninput="filterRows(this.value)"/>
    <button onclick="window.print()">Print / Save PDF</button>
  </div>
  <table>
    <thead><tr><th>✓</th><th>#</th><th>Component</th><th>Value</th><th>Designators</th><th class="num">Qty</th><th>KiCad Symbol</th><th>Footprint</th><th>ARC Stock</th><th class="num">Est. Price</th></tr></thead>
    <tbody id="rows">${trHtml}</tbody>
  </table>
</div>
<script>
function filterRows(v){const q=v.toLowerCase();for(const tr of document.querySelectorAll('#rows tr')){tr.style.display=tr.textContent.toLowerCase().includes(q)?'':'none';}}
</script>
</body>
</html>`;

    const bytes = new TextEncoder().encode(html);
    const fileName = `${buildBomFileBaseName(project)}.html`;
    const saved = await saveFileToDownloads(fileName, bytes, 'text/html;charset=utf-8');
    return {
        fileName,
        filePath: saved.filePath,
        rowCount: rows.length,
        totalParts,
    };
}
