import test from 'node:test';
import assert from 'node:assert/strict';
import { columnName, workbookArchive, sheetIndex, csvSheet } from '../web/workbook.js';
import { workbookFixture } from './helpers/workbook-fixture.mjs';

test('CSV preserves quoted records, literals and empty columns across page boundaries', () => {
  const lines = Array.from({ length: 79 }, (_, i) => i + ',text');
  const sheet = csvSheet(Buffer.from('\ufeff' + lines.join('\r\n') +
    '\r\n0007,"a,b","line 1\r\nline 2","a ""quote""",,\r\n,=1+2,<img>, 42 ,\n\nlast,'));
  assert.equal(sheet.count, 83);
  const values = row => [...row.cells.values()];
  assert.deepEqual(values(sheet.page(0, 80).at(-1)), ['0007', 'a,b', 'line 1\r\nline 2', 'a "quote"', '', '']);
  const next = sheet.page(80, 80);
  assert.deepEqual(next.map(r => r.number), [81, 82, 83]);
  assert.deepEqual(next.map(values), [['', '=1+2', '<img>', ' 42 ', ''], [''], ['last', '']]);
  assert.equal(csvSheet(Buffer.alloc(0)).count, 0);
});

test('CSV supports Excel separator hints, Chinese encodings and bounded, unambiguous records', () => {
  const read = bytes => [...csvSheet(bytes).page(0, 80)[0].cells.values()];
  assert.deepEqual(read(Buffer.from('sep=;\r\n"中文";"1,25"\r\n')), ['中文', '1,25']);
  assert.deepEqual(read(Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 44, 49])), ['中文', '1']);
  assert.deepEqual(read(Buffer.from('\ufeff中文,001', 'utf16le')), ['中文', '001']);
  assert.deepEqual(read(Buffer.from('\ufeff中文,001', 'utf16le').swap16()), ['中文', '001']);
  assert.throws(() => csvSheet(Buffer.from('unclosed,"text')), /引号/);
  assert.throws(() => csvSheet(Buffer.from('a,'.repeat(513))), /列/);
});

test('XLSX text view bounds ZIP reads and indexes one sheet at a time', async () => {
  const bytes = workbookFixture(), read = workbookArchive(bytes);
  assert.equal((await read('xl/workbook.xml')).includes('First'), true);
  assert.equal(await read('xl/unknown.xml'), null);
  await assert.rejects(read('xl/worksheets/sheet3.xml', 128));
  assert.equal(sheetIndex(await read('xl/worksheets/sheet1.xml')).count, 3);
  assert.equal(sheetIndex(await read('xl/worksheets/sheet3.xml')).count, 90);
  assert.equal(columnName(1), 'A');
  assert.equal(columnName(27), 'AA');
  assert.equal(columnName(16384), 'XFD');
});

test('XLSX text view rejects truncated or encrypted entries, dishonest sizes and entities', async () => {
  assert.throws(() => workbookArchive(Buffer.alloc(4)));
  assert.throws(() => workbookArchive(workbookFixture().subarray(0, -1)));
  for (const [offset, value] of [[8, 1], [10, 17], [16, 0], [24, 4], [42, 0xffffffff]]) {
    const bytes = workbookFixture();
    const central = bytes.readUInt32LE(bytes.length - 6);
    bytes.writeUInt32LE(value, central + offset);
    await assert.rejects(workbookArchive(bytes)('xl/workbook.xml'));
  }
  assert.throws(() => sheetIndex('<!DOCTYPE x><worksheet><sheetData/></worksheet>'));
});
