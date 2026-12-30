/** Makes small Office files for the tests */
import {crc32, deflateRawSync, deflateSync} from 'node:zlib';

export const zip = (files: Record<string, string | Buffer>): Buffer => {
  const parts: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content as string);
    const packed = deflateRawSync(data);
    const title = Buffer.from(name);
    const head = Buffer.alloc(26);
    head.writeUInt16LE(20, 0);
    head.writeUInt16LE(8, 4);
    head.writeUInt32LE(crc32(data), 10);
    head.writeUInt32LE(packed.length, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt16LE(title.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), head, title, packed]);
    const entry = Buffer.alloc(16);
    entry.writeUInt32LE(at, 12);
    list.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), head.subarray(0, 26), Buffer.alloc(2), Buffer.alloc(8), entry.subarray(12), title]));
    parts.push(local);
    at += local.length;
  }
  const end = Buffer.alloc(18);
  end.writeUInt16LE(list.length, 4);
  end.writeUInt16LE(list.length, 6);
  end.writeUInt32LE(Buffer.concat(list).length, 8);
  end.writeUInt32LE(at, 12);
  return Buffer.concat([...parts, ...list, Buffer.from('PK\x05\x06', 'latin1'), end]);
};
const relations = (list: [id: string, type: string, to: string, mode?: string][]): string => `<Relationships>${list.map(([id, type, to, mode]) => `<Relationship Id="${id}" Type="http://x/${type}" Target="${to}"${mode ? ` TargetMode="${mode}"` : ''}/>`).join('')}</Relationships>`;
const chunk = (type: string, data: Buffer): Buffer => {
  const size = Buffer.alloc(4);
  const sum = Buffer.alloc(4);
  const body = Buffer.concat([Buffer.from(type), data]);
  size.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, sum]);
};
/** 64 × 64 points of all colors, so that it is not small */
export const PICTURE = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.from('00000040000000400802000000', 'hex')),
  chunk('IDAT', deflateSync(Buffer.from(Array.from({length: 64 * 193}, (_, i) => (i % 193 ? (i * i * 7919 >> 3) % 251 : 0))))), chunk('IEND', Buffer.alloc(0))
]);

const p = (text: string, about = ''): string => `<w:p>${about ? `<w:pPr>${about}</w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const list = (id: number, level: number): string => `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`;
export const docx = (extra = ''): Buffer => zip({
  '_rels/.rels': relations([['r1', 'officeDocument', 'word/document.xml']]),
  'word/_rels/document.xml.rels': relations([['r1', 'image', 'media/a.png'], ['r2', 'hyperlink', 'https://example.com/', 'External']]),
  'word/media/a.png': PICTURE,
  'word/styles.xml': '<w:styles><w:style w:styleId="H1"><w:name w:val="heading 1"/></w:style><w:style w:styleId="Own"><w:name w:val="หัวข้อย่อย"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style></w:styles>',
  'word/numbering.xml': '<w:numbering><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="ข้อ %1."/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="thaiLetters"/><w:lvlText w:val="%1.%2)"/></w:lvl></w:abstractNum>'
    + '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
  'word/footnotes.xml': `<w:footnotes><w:footnote w:id="-1" w:type="separator">${p('---')}</w:footnote><w:footnote w:id="3">${p('ดูภาคผนวก')}</w:footnote></w:footnotes>`,
  'word/header1.xml': `<w:hdr>${p('บริษัท ตัวอย่าง จำกัด')}</w:hdr>`,
  'word/document.xml': `<?xml version="1.0"?><w:document><w:body>${p('สัญญา &amp; เงื่อนไข', '<w:pStyle w:val="H1"/>')}${p('ขอบเขต', '<w:pStyle w:val="Own"/>')}`
    + `<w:p><w:r><w:t>ราคา</w:t></w:r><w:del><w:r><w:delText>เก่า</w:delText><w:t>เก่า</w:t></w:r></w:del><w:ins><w:r><w:t> 500</w:t></w:r></w:ins><w:r><w:footnoteReference w:id="3"/></w:r><w:hyperlink r:id="r2"><w:r><w:t> เว็บ</w:t></w:r></w:hyperlink></w:p>`
    + p('หนึ่ง', list(1, 0)) + p('ย่อย', list(1, 1)) + p('ย่อยสอง', list(1, 1)) + p('สอง', list(1, 0)) + p('จุด', list(2, 0))
    + `<w:tbl><w:tr><w:tc>${p('ชื่อ')}</w:tc><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${p('ก|ข')}</w:tc></w:tr><w:tr><w:tc>${p('ปากกา')}</w:tc><w:tc>${p('10')}</w:tc><w:tc>${p('บาท')}${p('รวมภาษี')}</w:tc></w:tr></w:tbl>`
    + `<w:p><w:r><mc:AlternateContent><mc:Choice><w:drawing><a:blip r:embed="r1"/></w:drawing></mc:Choice><mc:Fallback><w:pict><w:t>ซ้ำ</w:t></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>${extra}<w:sectPr/></w:body></w:document>`
});
export const xlsx = (rows = ''): Buffer => zip({
  'xl/_rels/workbook.xml.rels': relations([['r1', 'worksheet', 'worksheets/sheet1.xml'], ['r2', 'worksheet', '/xl/worksheets/sheet2.xml'], ['r3', 'sharedStrings', 'sharedStrings.xml'], ['r4', 'styles', 'styles.xml']]),
  'xl/workbook.xml': '<workbook><sheets><sheet name="ยอดขาย" sheetId="1" r:id="r1"/><sheet name="ลับ" state="hidden" sheetId="2" r:id="r2"/></sheets></workbook>',
  'xl/sharedStrings.xml': '<sst><si><t>วันที่</t></si><si><r><t>ยอด</t></r><r><t>รวม</t></r><rPh><t>x</t></rPh></si></sst>',
  'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="[$-41E]d\\ mmm\\ yyyy"/><numFmt numFmtId="165" formatCode="#,##0.00&quot; hour&quot;"/></numFmts><cellStyleXfs><xf numFmtId="0"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="9"/><xf numFmtId="165"/></cellXfs></styleSheet>',
  'xl/worksheets/sheet1.xml': `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="3"><c r="A3" s="1"><v>46386</v></c><c r="C3" s="3"><f>SUM(D1:D2)</f><v>1250.5</v></c><c r="D3" s="2"><v>0.07</v></c><c r="E3" t="b"><v>1</v></c></row>${rows}</sheetData></worksheet>`,
  'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>ซ่อน</t></is></c></row></sheetData></worksheet>'
});
const shape = (text: string, kind = ''): string => `<p:sp><p:nvSpPr><p:nvPr>${kind ? `<p:ph type="${kind}"/>` : ''}</p:nvPr></p:nvSpPr><p:txBody>${text.split('\n').map(t => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`;
export const pptx = (): Buffer => zip({
  'ppt/_rels/presentation.xml.rels': relations([['r1', 'slide', 'slides/slide1.xml'], ['r2', 'slide', 'slides/slide2.xml']]),
  'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="1" r:id="r2"/><p:sldId id="2" r:id="r1"/></p:sldIdLst></p:presentation>',
  'ppt/slides/slide1.xml': `<p:sld show="0"><p:cSld><p:spTree>${shape('สรุป', 'title')}<a:tbl><a:tr><a:tc><a:p><a:r><a:t>ก</a:t></a:r></a:p></a:tc><a:tc><a:p><a:r><a:t>1</a:t></a:r></a:p></a:tc></a:tr></a:tbl></p:spTree></p:cSld></p:sld>`,
  'ppt/slides/_rels/slide2.xml.rels': relations([['r1', 'notesSlide', '../notesSlides/notesSlide1.xml']]),
  'ppt/slides/slide2.xml': `<p:sld><p:cSld><p:spTree>${shape('แผนปี 2570', 'ctrTitle')}${shape('ข้อแรก\nข้อสอง')}${shape('9', 'sldNum')}</p:spTree></p:cSld></p:sld>`,
  'ppt/notesSlides/notesSlide1.xml': `<p:notes>${shape('พูดช้า ๆ', 'body')}</p:notes>`
});
