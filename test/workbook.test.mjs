import test from 'node:test';
import assert from 'node:assert/strict';
import { columnName, workbookArchive, sheetIndex } from '../web/workbook.js';
import { workbookFixture } from './helpers/workbook-fixture.mjs';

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
