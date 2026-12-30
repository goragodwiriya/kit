import assert from 'node:assert/strict';
import {test} from 'node:test';
import {convert, hasOffice, readDocument, readText} from '../src/main/documents.ts';
import {docx, pptx, xlsx} from './office.ts';

test('Word: headings, numbers as Word shows them, tables, notes and pictures, without what was deleted', async () => {
  const {text, pictures, left} = await readDocument('a.docx', docx());
  assert.equal(text, `# สัญญา & เงื่อนไข

## ขอบเขต

ราคา 500[^3][ เว็บ](https://example.com/)

ข้อ 1. หนึ่ง
  1.ก) ย่อย
  1.ข) ย่อยสอง
ข้อ 2. สอง
- จุด

| ชื่อ | ก\\|ข |  |
| --- | --- | --- |
| ปากกา | 10 | บาท<br>รวมภาษี |

[รูป 1]

[^3]: ดูภาคผนวก

หัวหรือท้ายกระดาษ: บริษัท ตัวอย่าง จำกัด
`);
  assert.deepEqual([pictures.length, pictures[0].type, left], [1, 'png', '']);
  const long = await readDocument('long.docx', docx('<w:p><w:r><w:t>ข้อความยาว ๆ</w:t></w:r></w:p>'.repeat(20000)));
  assert.ok(Buffer.byteLength(long.text) < 291_000);
  assert.match(long.left, /ส่วนท้าย/);
});

test('Excel: every sheet, with the places of its cells, dates, percents and formulas', async () => {
  const {text} = await readDocument('a.xlsx', xlsx());
  assert.equal(text, `## ชีต ยอดขาย
|  | A | C | D | E |
| --- | --- | --- | --- | --- |
| 1 | วันที่ | ยอดรวม |  |  |
| 3 | 2026-12-30 | 1250.5 {=SUM(D1:D2)} | 7% | TRUE |

## ชีต ลับ (ซ่อนไว้)
|  | A |
| --- | --- |
| 1 | ซ่อน |
`);
  const long = await readDocument('long.xlsx', xlsx(Array.from({length: 20000}, (_, i) => `<row r="${i + 4}"><c r="A${i + 4}"><v>${i}</v></c><c r="B${i + 4}" t="str"><v>สินค้า</v></c></row>`).join('')));
  assert.ok(Buffer.byteLength(long.text) < 291_000);
  assert.match(long.left, /^ชีต ยอดขาย ตั้งแต่แถว \d+, ชีต ลับ$/);
});

test('PowerPoint: slides in their order, tables and notes', async () => {
  const {text} = await readDocument('a.pptx', pptx());
  assert.equal(text, `## สไลด์ 1: แผนปี 2570
ข้อแรก
ข้อสอง
บันทึกผู้บรรยาย: พูดช้า ๆ

## สไลด์ 2: สรุป (ซ่อนไว้)

| ก | 1 |
| --- | --- |
`);
});

test('broken files and files with a password say so; old text comes out right', async () => {
  await assert.rejects(readDocument('a.docx', Buffer.from('nothing')), /อาจเสีย/);
  await assert.rejects(readDocument('a.xlsx', Buffer.from('d0cf11e0a1b11ae1', 'hex')), /รหัสผ่าน/);
  assert.equal(readText(Buffer.from([0xca, 0xc7, 0xd1, 0xca, 0xb4, 0xd5, 0x20, 0x41])), 'สวัสดี A');
  assert.equal(readText(Buffer.from('\ufeffสวัสดี', 'utf16le')), 'สวัสดี');
  assert.equal(readText(Buffer.from('ปกติ')), 'ปกติ');
  assert.equal(readText(Buffer.from([0, 1, 2, 0xff, 0xfe, 9])), null);
});

test('other kinds go through LibreOffice', {skip: !hasOffice(process.env.PATH!) && 'LibreOffice is not here'}, async () => {
  const rtf = await readDocument('a.rtf', Buffer.from('{\\rtf1\\ansi Hello \\b World\\b0\\par}'));
  assert.equal(rtf.text, 'Hello World\n');
  const word = await convert('<h1>หัวเรื่อง</h1><p>เนื้อหา</p><table border="1"><tr><td>ก</td><td>1</td></tr></table>', 'html', 'docx:MS Word 2007 XML', process.env.PATH!, ['--writer', '--infilter=HTML (StarWriter)']);
  const {text} = await readDocument('b.docx', word);
  assert.match(text, /^# หัวเรื่อง\n\nเนื้อหา\n\n\| ก \| 1 \|/);
});
