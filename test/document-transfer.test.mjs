import test from 'node:test';
import assert from 'node:assert/strict';
import { DocumentTransfers, byteRange } from '../src/document-transfer.mjs';
import { adaptPdfPanel } from '../src/pdf-range.mjs';
import { createDocumentReader } from '../web/document-transfer.js';

test('document ranges reject multiple ranges, overflow and empty intervals', () => {
  for (const bad of ['bytes=0-5,9-10', 'bytes=9-7', 'bytes=-', 'bytes=-0', 'bytes=100-', 'bytes=1-9007199254740993', 'items=2-']) {
    assert.equal(byteRange(bad, 100), null);
  }
  assert.deepEqual(byteRange('bytes=-4', 100), { start: 96, end: 99 });
  assert.deepEqual(byteRange('bytes=20-', 100), { start: 20, end: 99 });
  assert.deepEqual(byteRange('bytes=99-150', 100), { start: 99, end: 99 });
});

test('snapshot budgets are bounded; small files, other clients and unrelated events stay unchanged', t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const store = new DocumentTransfers({ threshold: 5, perClient: 20, total: 30, idleMs: 100 });
  const a = { id: 'a' }, b = { id: 'b' };
  const file = (client, size, mimeType = 'application/pdf') => ({ type: 'port', clientId: client.id,
    data: ['resolve', 22, { contentsBase64: Buffer.alloc(size, 66).toString('base64'), mimeType }] });
  for (const original of [file(a, 4), file(b, 10), file(a, 10, 'image/png'), { ...file(a, 10), type: 'event' }]) {
    assert.equal(store.detach(a, original), original);
  }
  assert.equal(store.bytes, 0);
  const key = store.detach(a, file(a, 10)).documentTransfer.ticket;
  store.detach(a, file(a, 15));
  assert.equal(store.entries.has(key), false);
  assert.equal(store.bytes, 15);
  store.detach(b, file(b, 20));
  assert.equal(store.bytes, 20);
  assert.equal(store.detach(a, file(a, 21)).data[0], 'reject');
  now += 101;
  store.sweep();
  assert.equal(store.bytes, 0);
});

test('large XLSX and PPTX snapshots bypass the chat queue and keep every byte intact', () => {
  const store = new DocumentTransfers(), client = { id: 'office' };
  for (const [format, suffix] of [['xlsx', 'spreadsheetml.sheet'], ['pptx', 'presentationml.presentation']]) {
    const mimeType = 'application/vnd.openxmlformats-officedocument.' + suffix;
    const send = buffer => store.detach(client, { type: 'port', clientId: client.id, portId: 'host', ports: [],
      data: ['resolve', 8, { contentsBase64: buffer.toString('base64'), mimeType }] });
    assert.equal(send(Buffer.alloc(1024 * 1024 - 1)).documentTransfer, undefined);
    const bytes = Buffer.alloc(1024 * 1024 + 1, 0xff);
    bytes.write('PK\x03\x04');
    const reply = send(bytes);
    assert.equal(reply.documentTransfer?.format, format);
    assert.deepEqual(reply.data, ['resolve', 8, { contentsBase64: null, mimeType }]);
    assert.deepEqual(store.entries.get(reply.documentTransfer.ticket).bytes, bytes);
    assert.ok(JSON.stringify(reply).length < 512);
  }
});

test('only a matching CSV read detaches the typed bytes, preserving the native etag', () => {
  const store = new DocumentTransfers({ threshold: 8 }), client = { id: 'csv-tab' };
  const value = Buffer.from('id,description\n0001,"A,B"');
  const bytes = ['bytes', { __c2w: 'bytes', type: 'Uint8Array', data: value.toString('base64') }];
  const msg = { type: 'port', portId: 'a', clientId: client.id, data: ['resolve', 12, { bytes, etag: 'v1' }] };
  store.expectCsv(client, 'a', [12]);
  const other = { ...msg, portId: 'b' };
  assert.equal(store.detach(client, other), other);
  assert.equal(store.detach({ id: 'other' }, msg), msg);
  const reply = store.detach(client, msg);
  assert.deepEqual(reply.data[2], { bytes: null, etag: 'v1' });
  assert.equal(reply.documentTransfer.format, 'csv');
  assert.equal(reply.documentTransfer.field, 'bytes');
  assert.deepEqual(store.entries.get(reply.documentTransfer.ticket).bytes, value);
  assert.equal(store.detach(client, msg), msg, 'a hint is consumed exactly once');
  store.expectCsv(client, 'a', [12]);
  store.detach(client, { ...msg, data: ['reject', 12, 'denied'] });
  assert.equal(store.detach(client, msg), msg, 'a rejected request leaves no stale hint');
});

test('browser rebuilds exact Office bytes; PDF.js receives only explicitly requested ranges', async t => {
  const cfg = { clientId: 'test-only', csrf: 'test-csrf' }, metrics = {};
  const reader = createDocumentReader(cfg, metrics);
  t.after(() => { delete globalThis.__C2W_PDF_SOURCE__; });
  const file = Buffer.from([0, 255, 1, 17, 10, 56, 100]);
  const ref = { format: 'pdf', size: file.length, ticket: 'example' };
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (url, { headers, cache, redirect }) => {
    assert.equal(url, '/api/document-transfer');
    assert.equal(cache, 'no-store');
    assert.equal(redirect, 'error');
    assert.equal(headers['X-C2W-CSRF'], cfg.csrf);
    assert.equal(headers['X-C2W-Document'], ref.ticket);
    if (!headers.Range) return new Response(file);
    assert.equal(headers.Range, 'bytes=1-3');
    return new Response(file.subarray(1, 4), { status: 206, headers: { 'Content-Range': fail ? 'bytes 2-4/7' : 'bytes 1-3/7' } });
  });
  if (!Uint8Array.prototype.toBase64 && !globalThis.FileReader) {
    globalThis.FileReader = class {
      async readAsDataURL(blob) {
        this.result = 'data:;base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64');
        this.onload();
      }
    };
    t.after(() => { delete globalThis.FileReader; });
  }
  for (const format of ['docx', 'pptx', 'xlsx']) {
    assert.equal(await reader({ ...ref, format }, true), file.toString('base64'));
  }
  assert.deepEqual(Buffer.from(await reader({ ...ref, format: 'csv', field: 'bytes' }, false)), file);
  assert.equal(await reader(ref, false), file.toString('base64'));
  const key = await reader(ref, true);
  assert.equal(await globalThis.__C2W_PDF_SOURCE__('normal-base64'), null);
  const pdfjs = { PDFDataRangeTransport: class {} };
  let errors = 0;
  const options = await globalThis.__C2W_PDF_SOURCE__(key, pdfjs, () => errors++);
  assert.equal(options.disableAutoFetch && options.disableStream, true);
  assert.equal(metrics.documents.ranges, 0);
  options.range.onDataRange = (offset, data) => {
    assert.equal(offset, 1);
    assert.deepEqual(Buffer.from(data), file.subarray(1, 4));
  };
  options.range.requestDataRange(1, 4);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(metrics.documents.bytes, file.length * 5 + 3);
  assert.equal(errors, 0);
  fail = true;
  options.range.requestDataRange(1, 4);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(errors, 1);
});

test('PDF hook refuses unknown, ambiguous or incorrectly linked components', () => {
  const panel = '/*PdfPreviewPanel: artifact-pdf-preview-panel*/ async function load(o){let a=function(e){try{return decode(e)}catch{return null}}(o);if(null==a)return void h("error");let c=ea.pdfWorkerSrc;(r=new Worker(c,{type:"module"})).addEventListener("error",u),l=t.PDFWorker.create({port:r}),(n=t.getDocument({data:a,worker:l})).onPassword=prompt}';
  const patched = adaptPdfPanel(Buffer.from(panel)).toString();
  assert.match(patched, /__C2W_PDF_SOURCE__/);
  assert.doesNotThrow(() => new Function(patched));
  for (const source of [panel + panel, panel.replace('data:a', 'data:b'), panel.replace('pdfWorkerSrc', 'workerSource'), patched]) {
    const bytes = Buffer.from(source);
    assert.equal(adaptPdfPanel(bytes), bytes);
  }
});

test('PDF.js keeps its versioned wasmUrl and worker with both bytes and range inputs', () => {
  const panel = '/*PdfPreviewPanel: artifact-pdf-preview-panel*/function open(input){let task,worker,port;' +
    'let buf=function(v){try{return decode(v)}catch{return null}}(input);if(null==buf)return void fail("error");let src=ui.pdfWorkerSrc;' +
    '(port=new Worker(src)).addEventListener("error",fail),worker=lib.PDFWorker.create({port:port}),' +
    '(task=lib.getDocument({data:buf,wasmUrl:`/assets/pdfjs/${lib.version}/`,worker:worker})).onPassword=fail}';
  const patched = adaptPdfPanel(Buffer.from(panel)).toString();
  const worker = {}, range = {}, bytes = new Uint8Array([17]);
  const seen = [];
  const lib = { version: '5.4.296', PDFWorker: { create: () => worker },
    getDocument(options) { seen.push(options); return {}; } };
  // Execute only this synthetic component, not the installed App bundle.
  const open = new Function('globalThis', 'lib', 'ui', 'Worker', 'fail', 'decode', patched + ';return open')(
    { __C2W_PDF_SOURCE__: input => input === 'ticket' ? { range, disableStream: true } : null },
    lib, { pdfWorkerSrc: 'fixture' }, class { addEventListener() {} }, assert.fail, () => bytes);
  open('ticket');
  open('bytes');
  const wasmUrl = '/assets/pdfjs/5.4.296/';
  assert.deepEqual(seen, [{ range, disableStream: true, wasmUrl, worker }, { data: bytes, wasmUrl, worker }]);
  for (const source of [panel.replace('lib.version', 'other.version'), panel.replace('/assets/', '/unknown/'),
    panel.replace('worker:worker', 'worker:other'), panel + panel, patched]) {
    const raw = Buffer.from(source);
    assert.equal(adaptPdfPanel(raw), raw);
  }
});

test('a first block and a stripped Range are both verified without falling back to a whole download', async t => {
  const metrics = {}, calls = [];
  const reader = createDocumentReader({ clientId: 'c', csrf: 'token' }, metrics);
  t.after(() => { delete globalThis.__C2W_PDF_SOURCE__; });
  const key = await reader({ ticket: 'opaque', size: 12, format: 'pdf' }, true);
  const chunks = [];
  t.mock.method(globalThis, 'fetch', async (_, { headers }) => {
    calls.push(headers.Range || headers['X-C2W-Block']);
    if (headers.Range) return new Response(null, { status: 204 });
    const span = headers['X-C2W-Block'].slice(6);
    return new Response('test', { headers: { 'X-C2W-Block': 'bytes ' + span + '/12' } });
  });
  const { range } = globalThis.__C2W_PDF_SOURCE__(key, { PDFDataRangeTransport: class {} }, () => assert.fail());
  range.onDataRange = (start, value) => chunks.push([start, value.length]);
  range.requestDataRange(0, 4);
  await new Promise(resolve => setImmediate(resolve));
  range.requestDataRange(8, 12);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['bytes=0-3', 'bytes=8-11', 'bytes=8-11']);
  assert.deepEqual(chunks, [[0, 4], [8, 4]]);
  assert.equal(metrics.documents.bytes, 8);
  assert.equal(metrics.documents.full, 0);
});
