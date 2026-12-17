export type ExportCell = string | number | boolean | null | undefined;

export interface ExportSheet {
    name: string;
    headers: string[];
    rows: ExportCell[][];
}

export function todayStamp(): string {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function triggerDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeCsvCell(val: ExportCell): string {
    if (val === null || val === undefined) return '';
    const str = typeof val === 'boolean' ? (val ? 'TRUE' : 'FALSE') : String(val);
    if (/[",\r\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

export function downloadCsv(
    filename: string,
    headers: string[],
    rows: ExportCell[][],
): void {
    const lines = [
        headers.map(escapeCsvCell).join(','),
        ...rows.map((row) => row.map(escapeCsvCell).join(',')),
    ];
    // Include UTF-8 BOM so Microsoft Excel on Windows renders Thai characters cleanly
    const content = `\uFEFF${lines.join('\r\n')}`;
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const finalName = filename.toLowerCase().endsWith('.csv') ? filename : `${filename}.csv`;
    triggerDownload(blob, finalName);
}

// ------------------------------------------------------------------------------
// Pure TypeScript Multi-Sheet OOXML (.xlsx) Builder (Zero External Dependencies)
// ------------------------------------------------------------------------------

const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32(bytes: Uint8Array): number {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function stripInvalidXmlChars(text: string): string {
    let out = '';
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
            out += text[i];
        }
    }
    return out;
}

function xmlEscape(text: string): string {
    return stripInvalidXmlChars(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function colLetter(colIdx: number): string {
    let out = '';
    let n = colIdx + 1;
    while (n > 0) {
        const rem = (n - 1) % 26;
        out = String.fromCharCode(65 + rem) + out;
        n = Math.floor((n - 1) / 26);
    }
    return out;
}

function sanitizeSheetNames(sheets: ExportSheet[]): string[] {
    const used = new Set<string>();
    return sheets.map((s, idx) => {
        const base =
            s.name
                .replace(/[\[\]:*?\/\\]/g, ' ')
                .trim()
                .slice(0, 31) || `Sheet${idx + 1}`;
        let candidate = base;
        let suffix = 2;
        while (used.has(candidate.toLowerCase())) {
            const tail = ` ${suffix}`;
            candidate = `${base.slice(0, 31 - tail.length)}${tail}`;
            suffix += 1;
        }
        used.add(candidate.toLowerCase());
        return candidate;
    });
}

function buildWorksheetXml(headers: string[], rows: ExportCell[][]): string {
    const widths = headers.map((h) => Math.max(10, Math.min(40, h.length + 4)));
    for (const row of rows) {
        for (let c = 0; c < headers.length; c++) {
            const val = row[c];
            if (val !== null && val !== undefined) {
                const len = String(val).length + 3;
                if (len > widths[c]) widths[c] = Math.min(44, len);
            }
        }
    }

    const colsXml = widths
        .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
        .join('');

    const headerCells = headers
        .map(
            (h, c) =>
                `<c r="${colLetter(c)}1" t="inlineStr" s="1"><is><t>${xmlEscape(h)}</t></is></c>`,
        )
        .join('');

    const rowXmls: string[] = [`<row r="1">${headerCells}</row>`];

    for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        const rowNum = r + 2;
        const cells: string[] = [];
        for (let c = 0; c < row.length; c++) {
            const val = row[c];
            if (val === null || val === undefined || val === '') continue;
            const ref = `${colLetter(c)}${rowNum}`;
            if (typeof val === 'number' && Number.isFinite(val)) {
                cells.push(`<c r="${ref}" t="n"><v>${val}</v></c>`);
            } else if (typeof val === 'boolean') {
                cells.push(`<c r="${ref}" t="inlineStr"><is><t>${val ? 'TRUE' : 'FALSE'}</t></is></c>`);
            } else {
                cells.push(`<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(String(val))}</t></is></c>`);
            }
        }
        rowXmls.push(`<row r="${rowNum}">${cells.join('')}</row>`);
    }

    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<sheetViews><sheetView workbookViewId="0">' +
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
        '</sheetView></sheetViews>' +
        `<cols>${colsXml}</cols>` +
        `<sheetData>${rowXmls.join('')}</sheetData>` +
        '</worksheet>'
    );
}

function buildZipStore(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
    const enc = new TextEncoder();
    const localChunks: Uint8Array[] = [];
    const centralChunks: Uint8Array[] = [];
    let offset = 0;

    for (const entry of entries) {
        const nameBytes = enc.encode(entry.name);
        const data = entry.data;
        const checksum = crc32(data);
        const size = data.length;

        const local = new Uint8Array(30 + nameBytes.length + size);
        const lv = new DataView(local.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0x0800, true); // UTF-8 flag
        lv.setUint16(8, 0, true); // STORE
        lv.setUint16(10, 0, true);
        lv.setUint16(12, 0, true);
        lv.setUint32(14, checksum, true);
        lv.setUint32(18, size, true);
        lv.setUint32(22, size, true);
        lv.setUint16(26, nameBytes.length, true);
        lv.setUint16(28, 0, true);
        local.set(nameBytes, 30);
        local.set(data, 30 + nameBytes.length);
        localChunks.push(local);

        const central = new Uint8Array(46 + nameBytes.length);
        const cv = new DataView(central.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, 0, true);
        cv.setUint16(12, 0, true);
        cv.setUint16(14, 0, true);
        cv.setUint32(16, checksum, true);
        cv.setUint32(20, size, true);
        cv.setUint32(24, size, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint16(30, 0, true);
        cv.setUint16(32, 0, true);
        cv.setUint16(34, 0, true);
        cv.setUint16(36, 0, true);
        cv.setUint32(38, 0, true);
        cv.setUint32(42, offset, true);
        central.set(nameBytes, 46);
        centralChunks.push(central);

        offset += local.length;
    }

    const centralSize = centralChunks.reduce((acc, c) => acc + c.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    const totalLen = offset + centralSize + eocd.length;
    const out = new Uint8Array(totalLen);
    let cursor = 0;
    for (const chunk of localChunks) {
        out.set(chunk, cursor);
        cursor += chunk.length;
    }
    for (const chunk of centralChunks) {
        out.set(chunk, cursor);
        cursor += chunk.length;
    }
    out.set(eocd, cursor);
    return out;
}

export function downloadXlsx(filename: string, sheets: ExportSheet[]): void {
    if (sheets.length === 0) return;
    const enc = new TextEncoder();
    const safeNames = sanitizeSheetNames(sheets);

    const sheetOverrides = sheets
        .map(
            (_, i) =>
                `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
        )
        .join('');

    const contentTypes =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        `${sheetOverrides}</Types>`;

    const rootRels =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>';

    const workbookSheets = safeNames
        .map(
            (name, i) =>
                `<sheet name="${xmlEscape(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
        )
        .join('');

    const workbookXml =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets>${workbookSheets}</sheets></workbook>`;

    const wbRelsItems =
        sheets
            .map(
                (_, i) =>
                    `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
            )
            .join('') +
        `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`;

    const workbookRels =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        `${wbRelsItems}</Relationships>`;

    const stylesXml =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<fonts count="2">' +
        '<font><sz val="11"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
        '</fonts>' +
        '<fills count="3">' +
        '<fill><patternFill patternType="none"/></fill>' +
        '<fill><patternFill patternType="gray125"/></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FF0064E0"/><bgColor indexed="64"/></patternFill></fill>' +
        '</fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2">' +
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
        '</cellXfs>' +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
        '</styleSheet>';

    const entries: Array<{ name: string; data: Uint8Array }> = [
        { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
        { name: '_rels/.rels', data: enc.encode(rootRels) },
        { name: 'xl/workbook.xml', data: enc.encode(workbookXml) },
        { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(workbookRels) },
        { name: 'xl/styles.xml', data: enc.encode(stylesXml) },
    ];

    sheets.forEach((s, i) => {
        entries.push({
            name: `xl/worksheets/sheet${i + 1}.xml`,
            data: enc.encode(buildWorksheetXml(s.headers, s.rows)),
        });
    });

    const zipBytes = buildZipStore(entries);
    const blob = new Blob([zipBytes as BlobPart], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const finalName = filename.toLowerCase().endsWith('.xlsx') ? filename : `${filename}.xlsx`;
    triggerDownload(blob, finalName);
}
