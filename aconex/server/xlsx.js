'use strict';
// Writes a plain Excel workbook. Small on purpose: the plugin uses no packages.
const zlib = require('zlib');
const { escapeXml } = require('./xml');

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zip(entries) {
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const raw = Buffer.from(content, 'utf8');
    const data = zlib.deflateRawSync(raw);
    const file = Buffer.from(name, 'utf8');
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); // version needed
    common.writeUInt16LE(0x0800, 2); // names are UTF-8
    common.writeUInt16LE(8, 4); // deflate
    common.writeUInt16LE(0x21, 8); // 1 January 1980, the earliest date a zip can hold
    common.writeUInt32LE(crc32(raw), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(raw.length, 18);
    common.writeUInt16LE(file.length, 22);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, file);
    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), common, file, data]);
    parts.push(local);
    offset += local.length;
  }
  const dir = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

function column(n) {
  let s = '';
  for (let i = n + 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}

// Excel stores local dates as days since 30 December 1899.
function serial(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()) / 86400000 + 25569;
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const STYLE = { header: 1, date: 2, datetime: 3, number: 0, link: 4, wrap: 5 };

// A sheet is { name, columns: [{ title, width, type }], rows: [[value, ...]] }.
// Types: text (default), date, datetime, number, link, url and wrap. A link is a path relative to the workbook,
// shown by its file name. A url is { text, href }: the text, linked to the web address href if there is one.
function sheetXml(sheet) {
  const links = [];
  const cell = (ref, value, type) => {
    if (type === 'url') return value?.href ? linked(ref, value.text || value.href, value.href) : cell(ref, value?.text);
    if (value === undefined || value === null || value === '') return '';
    if (type === 'date' || type === 'datetime') {
      const n = serial(value);
      if (n !== undefined) return `<c r="${ref}" s="${STYLE[type]}"><v>${type === 'date' ? Math.floor(n) : n}</v></c>`;
    }
    if (type === 'number' && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`;
    if (type === 'link') return linked(ref, value.split('/').pop(), value.split('/').map(encodeURIComponent).join('/'));
    return textCell(ref, value, STYLE[type] || 0);
  };
  const textCell = (ref, value, style) => `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value).slice(0, 32000))}</t></is></c>`;
  const linked = (ref, shown, target) => {
    if (links.length >= 60000) return textCell(ref, shown, 0); // Excel allows 65,530 on a sheet.
    links.push([ref, target]);
    return textCell(ref, shown, STYLE.link);
  };
  const row = (n, values, type) => `<row r="${n}">${values.map((v, i) => cell(`${column(i)}${n}`, v, type(i))).join('')}</row>`;
  const rows = [row(1, sheet.columns.map((c) => c.title), () => 'header'), ...sheet.rows.map((r, i) => row(i + 2, r, (c) => sheet.columns[c].type))];
  const range = `A1:${column(sheet.columns.length - 1)}${sheet.rows.length + 1}`;
  const xml = `${HEAD}<worksheet xmlns="${MAIN}" xmlns:r="${REL}">`
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + `<cols>${sheet.columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width || 14}" customWidth="1"/>`).join('')}</cols>`
    + `<sheetData>${rows.join('')}</sheetData>`
    + (sheet.plain ? '' : `<autoFilter ref="${range}"/>`)
    + (links.length ? `<hyperlinks>${links.map(([ref], i) => `<hyperlink ref="${ref}" r:id="rId${i + 1}"/>`).join('')}</hyperlinks>` : '')
    + '</worksheet>';
  const rels = links.length
    ? `${HEAD}<Relationships xmlns="${RELS}">${links.map(([, target], i) => `<Relationship Id="rId${i + 1}" Type="${REL}/hyperlink" Target="${escapeXml(target)}" TargetMode="External"/>`).join('')}</Relationships>`
    : '';
  return { xml, rels };
}

const xf = (numFmt, font, fill, align) => `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1">${align ? `<alignment ${align}/>` : ''}</xf>`;
const STYLES = `${HEAD}<styleSheet xmlns="${MAIN}">`
  + '<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/></numFmts>'
  + '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><u/><sz val="11"/><color rgb="FF0563C1"/><name val="Calibri"/></font></fonts>'
  + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F3864"/><bgColor indexed="64"/></patternFill></fill></fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + `<cellXfs count="6">${xf(0, 0, 0)}${xf(0, 1, 2, 'vertical="center"')}${xf(164, 0, 0, 'horizontal="left"')}${xf(165, 0, 0, 'horizontal="left"')}${xf(0, 2, 0)}${xf(0, 0, 0, 'vertical="top" wrapText="1"')}</cellXfs></styleSheet>`;

function workbook(sheets) {
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const filters = sheets.map((s, i) => (s.plain ? '' : `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${s.name}'!$A$1:$${column(s.columns.length - 1)}$${s.rows.length + 1}</definedName>`)).join('');
  const entries = [
    ['[Content_Types].xml', `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${type}.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `${HEAD}<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${sheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames>${filters}</definedNames></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${HEAD}<Relationships xmlns="${RELS}">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', STYLES],
  ];
  sheets.forEach((s, i) => {
    const { xml, rels } = sheetXml(s);
    entries.push([`xl/worksheets/sheet${i + 1}.xml`, xml]);
    if (rels) entries.push([`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, rels]);
  });
  return zip(entries);
}

module.exports = { workbook };
