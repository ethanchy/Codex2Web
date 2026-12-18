import { crc32, deflateRawSync } from 'node:zlib';

// Minimal, synthetic OOXML archive. No user documents are bundled in tests.
export function workbookFixture() {
  const parts = {
    'xl/workbook.xml': '<workbook xmlns:r="urn:relationships"><sheets><sheet name="First" r:id="r1"/><sheet name="Private" state="hidden" r:id="r2"/><sheet name="Second" r:id="r3"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships>' + [1, 2, 3].map(n =>
      `<Relationship Type="urn:office/worksheet" Id="r${n}" Target="worksheets/sheet${n}.xml"/>`).join('') + '</Relationships>',
    'xl/sharedStrings.xml': '<sst><si><r><t>Text</t></r><r><t> only</t></r></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><cols><col min="2" max="2" hidden="1"/></cols><sheetData>' +
      '<row r="1"><c r="A1" t="s" s="9"><v>0</v></c><c r="B1"><v>777</v></c><c r="C1"><f>1+2</f><v>3</v></c></row>' +
      '<row r="2" hidden="1"><c r="A2"><v>456</v></c></row>' +
      '<row r="4"><c r="AA4" t="inlineStr"><is><t>&lt;img src=x&gt;</t></is></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet3.xml': '<worksheet><sheetData>' +
      Array.from({ length: 90 }, (_, i) => `<row r="${i + 1}"><c t="b"><v>1</v></c><c><v>${i}</v></c></row>`).join('') +
      '</sheetData></worksheet>',
  };
  const data = [], directory = [];
  let offset = 0;
  for (const [path, source] of Object.entries(parts)) {
    const name = Buffer.from(path), raw = Buffer.from(source), body = deflateRawSync(raw);
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(raw), 14); local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50); local.copy(central, 6, 4); central.writeUInt32LE(offset, 42);
    data.push(local, name, body); directory.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const end = Buffer.alloc(22), entries = Buffer.concat(directory);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8); end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(entries.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...data, entries, end]);
}
