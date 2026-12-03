/**
 * Professional OOXML (.xlsx) Bill of Materials workbook generator using JSZip.
 * Produces a richly styled, multi-sheet Microsoft Excel workbook with:
 * - Merged main banner ("ARC ELECTRONICS — BILL OF MATERIALS (BOM)")
 * - Project metadata grid (Project Name, Export Date, Schematic & PCB Versions, Board Size, Totals)
 * - Styled table header, zebra rows, frozen header pane, AutoFilter, and live =SUM()/=IF() formulas
 * - Second sheet ("Project Details") with full project stackup and file paths
 */
import JSZip from 'jszip';
import type { BomRow } from './bomDataModel';
import type { ArcBomMatch } from './bomArcMatcher';

export interface BomWorkbookMetadata {
    projectName: string;
    exportDateIso: string;
    exportDateDisplay: string;
    schematicVersion: string;
    pcbVersion: string;
    boardDimensions: string;
    copperLayers: string;
    projectRoot: string;
    schPath: string;
    pcbPath: string;
    sheetCount: number;
}

const COL_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M'];

function xmlEsc(v: unknown): string {
    return String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function cellRef(colIdx: number, rowNum: number): string {
    return `${COL_LETTERS[colIdx]}${rowNum}`;
}

function strCell(colIdx: number, rowNum: number, value: string, styleIdx: number): string {
    return `<c r="${cellRef(colIdx, rowNum)}" t="inlineStr" s="${styleIdx}"><is><t xml:space="preserve">${xmlEsc(value)}</t></is></c>`;
}

function numCell(colIdx: number, rowNum: number, value: number, styleIdx: number): string {
    return `<c r="${cellRef(colIdx, rowNum)}" s="${styleIdx}"><v>${Number.isFinite(value) ? value : 0}</v></c>`;
}

function formulaCell(colIdx: number, rowNum: number, formula: string, cachedVal: number, styleIdx: number): string {
    return `<c r="${cellRef(colIdx, rowNum)}" s="${styleIdx}"><f>${xmlEsc(formula)}</f><v>${Number.isFinite(cachedVal) ? cachedVal : 0}</v></c>`;
}

function emptyCell(colIdx: number, rowNum: number, styleIdx: number): string {
    return `<c r="${cellRef(colIdx, rowNum)}" s="${styleIdx}"/>`;
}

// Style indices matching xl/styles.xml below:
// 0: default
// 1: Main Banner Title (Navy #0F172A, White Bold 15pt, left)
// 2: Subtitle Bar (Slate #1E293B, #CBD5E1 10pt, left)
// 3: Meta Label (#F1F5F9, Bold #334155 10pt, bordered)
// 4: Meta Value (#FFFFFF, #0F172A 10pt, bordered)
// 5: Table Header (#1E293B, White Bold 10pt, centered/left, bordered)
// 6: Data Left (white, bordered, wrap)
// 7: Data Left Zebra (#F8FAFC, bordered, wrap)
// 8: Data Center (white, bordered)
// 9: Data Center Zebra (#F8FAFC, bordered)
// 10: Data Int Right (white, bordered, #,##0)
// 11: Data Int Right Zebra (#F8FAFC, bordered, #,##0)
// 12: Data Currency (white, bordered, "₹"#,##0.00)
// 13: Data Currency Zebra (#F8FAFC, bordered, "₹"#,##0.00)
// 14: Status Available (mint tint #ECFDF5, bold #047857, center, bordered)
// 15: Status Out of Stock (amber tint #FFFBEB, bold #B45309, center, bordered)
// 16: Status Muted (gray #F8FAFC, #64748B, center, bordered)
// 17: Total Row Label (#EFF6FF, Bold #0F172A 10.5pt, bordered)
// 18: Total Row Int (#EFF6FF, Bold #0F172A 10.5pt, #,##0, bordered)
// 19: Total Row Currency (#EFF6FF, Bold #0F172A 10.5pt, "₹"#,##0.00, bordered)
// 20: Section Subheader (#E2E8F0, Bold #0F172A 11pt, left)

function buildStylesXml(): string {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="#,##0"/>
    <numFmt numFmtId="165" formatCode="&quot;₹&quot;#,##0.00"/>
  </numFmts>
  <fonts count="10">
    <font><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><b/><sz val="15"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><sz val="10"/><color rgb="FFCBD5E1"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF334155"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF047857"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFB45309"/><name val="Calibri"/></font>
    <font><sz val="10"/><color rgb="FF64748B"/><name val="Calibri"/></font>
    <font><b/><sz val="10.5"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
  </fonts>
  <fills count="10">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1E293B"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFECFDF5"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFBEB"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEFF6FF"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill>
  </fills>
  <borders count="3">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFE2E8F0"/></left>
      <right style="thin"><color rgb="FFE2E8F0"/></right>
      <top style="thin"><color rgb="FFE2E8F0"/></top>
      <bottom style="thin"><color rgb="FFE2E8F0"/></bottom>
    </border>
    <border>
      <left style="thin"><color rgb="FFCBD5E1"/></left>
      <right style="thin"><color rgb="FFCBD5E1"/></right>
      <top style="medium"><color rgb="FF1E293B"/></top>
      <bottom style="double"><color rgb="FF1E293B"/></bottom>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="21">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1"/></xf>
    <xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="4" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="5" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="6" fillId="7" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="7" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="8" fillId="8" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1" wrapText="1"/></xf>
    <xf numFmtId="164" fontId="8" fillId="8" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="8" fillId="8" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="9" fillId="9" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" indent="1" wrapText="1"/></xf>
  </cellXfs>
</styleSheet>`;
}

function estimateWrappedLines(rawText: string, colWidth: number): number {
    const text = String(rawText ?? '').trim();
    if (!text) return 1;
    // Conservative chars/line for Calibri 10pt KiCad identifiers (caps, underscores, colons, DPI scaling)
    const cap = Math.max(8, Math.floor((colWidth - 4) / 1.18));
    let total = 0;
    for (const para of text.split(/\r?\n/)) {
        const t = para.trim();
        if (!t) { total += 1; continue; }
        let lines = 1;
        let cur = 0;
        for (const tok of t.split(/(?<=\s|-)/).filter(Boolean)) {
            const len = tok.length;
            if (cur > 0 && cur + len <= cap) {
                cur += len;
            } else {
                if (cur > 0) lines += 1;
                lines += Math.max(0, Math.ceil(len / cap) - 1);
                cur = len > cap ? (len % cap || cap) : len;
            }
        }
        total += Math.max(lines, Math.ceil(t.length / cap));
    }
    return Math.max(1, total);
}

function computeWrappedRowHeight(cells: Array<[string, number]>, minH = 24, maxH = 180): number {
    let maxLines = 1;
    for (const [txt, w] of cells) {
        const n = estimateWrappedLines(txt, w);
        if (n > maxLines) maxLines = n;
    }
    return maxLines <= 1 ? minH : Math.min(maxH, Math.max(minH, maxLines * 17 + 10));
}

function buildBomSheetXml(
    rows: BomRow[],
    meta: BomWorkbookMetadata,
    arcMatches: Record<string, ArcBomMatch>
): string {
    const totalParts = rows.reduce((acc, r) => acc + r.qty, 0);
    let matchedLineCount = 0;
    let estimatedTotalInr = 0;
    for (const r of rows) {
        const m = arcMatches[r.key];
        if (m?.product && (m.status === 'available' || m.status === 'out_of_stock')) {
            matchedLineCount += 1;
            estimatedTotalInr += (m.product.numericPrice || 0) * r.qty;
        }
    }

    const arcSummary =
        matchedLineCount > 0
            ? `${matchedLineCount}/${rows.length} matched · Est. ₹${estimatedTotalInr.toFixed(2)}`
            : 'Run Check ARC Stock in BOM Tab';

    const xmlRows: string[] = [];
    const merges: string[] = [
        'A1:M1',
        'A2:M2',
        // Metadata paired merges across 13 columns (A-B label, C-D value | E-F label, G-H value | I-J label, K-M value)
        'A4:B4', 'C4:D4', 'E4:F4', 'G4:H4', 'I4:J4', 'K4:M4',
        'A5:B5', 'C5:D5', 'E5:F5', 'G5:H5', 'I5:J5', 'K5:M5',
        'A6:B6', 'C6:D6', 'E6:F6', 'G6:H6', 'I6:J6', 'K6:M6',
    ];

    // Row 1: Main Title Banner
    xmlRows.push(
        `<row r="1" ht="34" customHeight="1">${strCell(0, 1, 'ARC ELECTRONICS — BILL OF MATERIALS (BOM)', 1)}${Array.from({ length: 12 }, (_, i) => emptyCell(i + 1, 1, 1)).join('')}</row>`
    );

    // Row 2: Subtitle Bar
    const subtitle = `${meta.projectName}  ·  Exported ${meta.exportDateDisplay}  ·  Schematic ${meta.schematicVersion}  ·  PCB ${meta.pcbVersion}`;
    xmlRows.push(
        `<row r="2" ht="20" customHeight="1">${strCell(0, 2, subtitle, 2)}${Array.from({ length: 12 }, (_, i) => emptyCell(i + 1, 2, 2)).join('')}</row>`
    );

    // Row 3: Spacer
    xmlRows.push(`<row r="3" ht="8" customHeight="1"/>`);

    const headers = [
        'Item #', 'Component', 'Value', 'Designators', 'Qty',
        'KiCad Symbol', 'Footprint / Package', 'Side', 'Category',
        'ARC Electronics Match', 'Availability', 'Unit Price (INR)', 'Extended (INR)',
    ];

    const preparedRows = rows.map((row, idx) => {
        const sideLabel =
            row.topCount > 0 && row.bottomCount > 0
                ? `Top (${row.topCount}) / Bot (${row.bottomCount})`
                : row.bottomCount > 0 ? 'Bottom' : 'Top';
        const match = arcMatches[row.key];
        const matchedTitle = match?.product?.title || '—';
        let availLabel = 'Not Checked';
        let availStyle = 16;
        if (match?.status === 'available') { availLabel = 'In Stock'; availStyle = 14; }
        else if (match?.status === 'out_of_stock') { availLabel = 'Out of Stock'; availStyle = 15; }
        else if (match?.status === 'not_found') { availLabel = 'Not Listed'; availStyle = 16; }
        const unitPrice = match?.product?.numericPrice || 0;
        const extPrice = Number((unitPrice * row.qty).toFixed(2));
        return {
            idx, row, refList: row.refs.join(', '),
            kicadSymbol: row.libId || row.shortLibId || '—',
            footprint: row.footprint || row.shortFootprint || '—',
            sideLabel, matchedTitle, availLabel, availStyle, unitPrice, extPrice,
        };
    });

    // Content-aware bounded column widths so symbols/footprints fit cleanly without cutting off
    const widthBounds: Array<[number, number]> = [
        [8, 10], [24, 38], [16, 26], [24, 40], [9, 12],
        [32, 48], [40, 58], [15, 24], [16, 24], [34, 48],
        [16, 20], [17, 20], [18, 22],
    ];
    const colWidths = widthBounds.map(([minW, maxW], colIdx) => {
        let best = Math.ceil(headers[colIdx].length * 1.15 + 4);
        for (const pr of preparedRows) {
            const txt =
                colIdx === 1 ? pr.row.displayName :
                colIdx === 2 ? pr.row.value :
                colIdx === 3 ? pr.refList :
                colIdx === 5 ? pr.kicadSymbol :
                colIdx === 6 ? pr.footprint :
                colIdx === 7 ? pr.sideLabel :
                colIdx === 8 ? pr.row.category :
                colIdx === 9 ? pr.matchedTitle :
                colIdx === 10 ? pr.availLabel : '';
            if (txt) best = Math.max(best, Math.ceil(txt.length * 1.12 + 4));
        }
        return Math.max(minW, Math.min(maxW, best));
    });

    // Helper for 3-pair metadata rows with auto-sized wrapped height
    const pushMetaRow = (rowNum: number, pairs: [string, string, string, string, string, string]) => {
        const metaHt = computeWrappedRowHeight([
            [pairs[0], colWidths[0] + colWidths[1]],
            [pairs[1], colWidths[2] + colWidths[3]],
            [pairs[2], colWidths[4] + colWidths[5]],
            [pairs[3], colWidths[6] + colWidths[7]],
            [pairs[4], colWidths[8] + colWidths[9]],
            [pairs[5], colWidths[10] + colWidths[11] + colWidths[12]],
        ], 23, 64);
        const cells = [
            strCell(0, rowNum, pairs[0], 3), emptyCell(1, rowNum, 3),
            strCell(2, rowNum, pairs[1], 4), emptyCell(3, rowNum, 4),
            strCell(4, rowNum, pairs[2], 3), emptyCell(5, rowNum, 3),
            strCell(6, rowNum, pairs[3], 4), emptyCell(7, rowNum, 4),
            strCell(8, rowNum, pairs[4], 3), emptyCell(9, rowNum, 3),
            strCell(10, rowNum, pairs[5], 4), emptyCell(11, rowNum, 4), emptyCell(12, rowNum, 4),
        ].join('');
        xmlRows.push(`<row r="${rowNum}" ht="${metaHt}" customHeight="1">${cells}</row>`);
    };

    pushMetaRow(4, ['Project Name', meta.projectName, 'Export Date', meta.exportDateIso, 'Schematic Version', meta.schematicVersion]);
    pushMetaRow(5, ['PCB Version', meta.pcbVersion, 'Board Size', meta.boardDimensions, 'Copper Layers', meta.copperLayers]);
    pushMetaRow(6, ['Unique Line Items', String(rows.length), 'Total Components', String(totalParts), 'ARC Electronics', arcSummary]);
    xmlRows.push(`<row r="7" ht="10" customHeight="1"/>`);
    xmlRows.push(`<row r="8" ht="30" customHeight="1">${headers.map((h, i) => strCell(i, 8, h, 5)).join('')}</row>`);

    // Rows 9..N: BOM Data Rows (dynamic row height across ALL wrapped text columns)
    const firstDataRow = 9;
    preparedRows.forEach((pr) => {
        const { idx, row, refList, kicadSymbol, footprint, sideLabel, matchedTitle, availLabel, availStyle, unitPrice, extPrice } = pr;
        const rNum = firstDataRow + idx;
        const zebra = idx % 2 === 1;
        const leftS = zebra ? 7 : 6;
        const centerS = zebra ? 9 : 8;
        const intS = zebra ? 11 : 10;
        const currS = zebra ? 13 : 12;

        const rowHt = computeWrappedRowHeight([
            [row.displayName, colWidths[1]],
            [row.value, colWidths[2]],
            [refList, colWidths[3]],
            [kicadSymbol, colWidths[5]],
            [footprint, colWidths[6]],
            [sideLabel, colWidths[7]],
            [row.category, colWidths[8]],
            [matchedTitle, colWidths[9]],
            [availLabel, colWidths[10]],
        ]);

        const cells = [
            numCell(0, rNum, idx + 1, centerS),
            strCell(1, rNum, row.displayName, leftS),
            strCell(2, rNum, row.value, leftS),
            strCell(3, rNum, refList, leftS),
            numCell(4, rNum, row.qty, intS),
            strCell(5, rNum, kicadSymbol, leftS),
            strCell(6, rNum, footprint, leftS),
            strCell(7, rNum, sideLabel, centerS),
            strCell(8, rNum, row.category, centerS),
            strCell(9, rNum, matchedTitle, leftS),
            strCell(10, rNum, availLabel, availStyle),
            numCell(11, rNum, unitPrice, currS),
            formulaCell(12, rNum, `E${rNum}*L${rNum}`, extPrice, currS),
        ].join('');
        xmlRows.push(`<row r="${rNum}" ht="${rowHt}" customHeight="1">${cells}</row>`);
    });

    const lastDataRow = rows.length > 0 ? firstDataRow + rows.length - 1 : firstDataRow;
    const totalRowNum = lastDataRow + 1;
    merges.push(`A${totalRowNum}:D${totalRowNum}`);
    merges.push(`F${totalRowNum}:L${totalRowNum}`);

    const totalRowCells = [
        strCell(0, totalRowNum, `TOTAL (${rows.length} Unique Line Items)`, 17),
        emptyCell(1, totalRowNum, 17), emptyCell(2, totalRowNum, 17), emptyCell(3, totalRowNum, 17),
        rows.length > 0
            ? formulaCell(4, totalRowNum, `SUM(E${firstDataRow}:E${lastDataRow})`, totalParts, 18)
            : numCell(4, totalRowNum, 0, 18),
        strCell(5, totalRowNum, 'Estimated ARC Electronics Subtotal (matched items)', 17),
        emptyCell(6, totalRowNum, 17), emptyCell(7, totalRowNum, 17), emptyCell(8, totalRowNum, 17),
        emptyCell(9, totalRowNum, 17), emptyCell(10, totalRowNum, 17), emptyCell(11, totalRowNum, 17),
        rows.length > 0
            ? formulaCell(12, totalRowNum, `SUM(M${firstDataRow}:M${lastDataRow})`, Number(estimatedTotalInr.toFixed(2)), 19)
            : numCell(12, totalRowNum, 0, 19),
    ].join('');
    xmlRows.push(`<row r="${totalRowNum}" ht="26" customHeight="1">${totalRowCells}</row>`);

    const colsXml = colWidths
        .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
        .join('');

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews>
    <sheetView tabSelected="1" workbookViewId="0">
      <pane ySplit="8" topLeftCell="A9" activePane="bottomLeft" state="frozen"/>
    </sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="24"/>
  <cols>${colsXml}</cols>
  <sheetData>${xmlRows.join('')}</sheetData>
  <autoFilter ref="A8:M${lastDataRow}"/>
  <mergeCells count="${merges.length}">${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>
  <pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.2" footer="0.2"/>
  <pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;
}

function buildDetailsSheetXml(rows: BomRow[], meta: BomWorkbookMetadata): string {
    const entries: Array<[string, string]> = [
        ['Project Name', meta.projectName],
        ['Export Date (ISO)', meta.exportDateIso],
        ['Export Timestamp', meta.exportDateDisplay],
        ['Schematic Version', meta.schematicVersion],
        ['PCB Version', meta.pcbVersion],
        ['Schematic Sheets', String(meta.sheetCount)],
        ['Board Dimensions', meta.boardDimensions],
        ['Copper Stackup', meta.copperLayers],
        ['Unique BOM Groups', String(rows.length)],
        ['Total Placed Components', String(rows.reduce((a, r) => a + r.qty, 0))],
        ['Project Root', meta.projectRoot || '—'],
        ['Root Schematic', meta.schPath || '—'],
        ['PCB Layout File', meta.pcbPath || '—'],
    ];

    const xmlRows: string[] = [
        `<row r="1" ht="30" customHeight="1">${strCell(0, 1, 'ARC ELECTRONICS — PROJECT SPECIFICATION & BOM NOTES', 1)}${emptyCell(1, 1, 1)}</row>`,
        `<row r="2" ht="10" customHeight="1"/>`,
        `<row r="3" ht="22" customHeight="1">${strCell(0, 3, 'Attribute', 5)}${strCell(1, 3, 'Value', 5)}</row>`,
    ];
    entries.forEach(([k, v], i) => {
        const r = 4 + i;
        const detHt = computeWrappedRowHeight([[k, 30], [v, 84]], 24, 96);
        xmlRows.push(
            `<row r="${r}" ht="${detHt}" customHeight="1">${strCell(0, r, k, 3)}${strCell(1, r, v, i % 2 === 1 ? 7 : 6)}</row>`
        );
    });

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView workbookViewId="0"/></sheetViews>
  <sheetFormatPr defaultRowHeight="24"/>
  <cols>
    <col min="1" max="1" width="30" customWidth="1"/>
    <col min="2" max="2" width="84" customWidth="1"/>
  </cols>
  <sheetData>${xmlRows.join('')}</sheetData>
  <mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>
</worksheet>`;
}

export async function buildArcBomExcelBytes(
    rows: BomRow[],
    meta: BomWorkbookMetadata,
    arcMatches: Record<string, ArcBomMatch> = {}
): Promise<Uint8Array> {
    const zip = new JSZip();

    zip.file(
        '[Content_Types].xml',
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`
    );

    zip.file(
        '_rels/.rels',
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`
    );

    zip.file(
        'xl/workbook.xml',
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="BOM" sheetId="1" r:id="rId1"/>
    <sheet name="Project Details" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`
    );

    zip.file(
        'xl/_rels/workbook.xml.rels',
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
    );

    zip.file('xl/styles.xml', buildStylesXml());
    zip.file('xl/worksheets/sheet1.xml', buildBomSheetXml(rows, meta, arcMatches));
    zip.file('xl/worksheets/sheet2.xml', buildDetailsSheetXml(rows, meta));

    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
