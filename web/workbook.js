// Optional, read-only view of the spreadsheet already returned by the official host.
// Parse only worksheet values. Never load embedded objects, external links,
// macros or styles. Never evaluate formulas or change the source document.
const MiB = 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });
const invalid = () => new Error('不支持此工作簿格式，或文件不完整。');
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
  return i;
});
function checkedText(bytes, size, checksum) {
  if (bytes.length !== size) throw invalid();
  let crc = 0xffffffff;
  for (let i = 0; i < size; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
  if ((~crc >>> 0) !== checksum) throw invalid();
  return decoder.decode(bytes);
}

export function workbookArchive(bytes) {
  if (bytes.length > 40 * MiB) throw invalid();
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = p => data.getUint16(p, true), u32 = p => data.getUint32(p, true);
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557) &&
         (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  if (end < Math.max(0, bytes.length - 65557) || u16(end + 4) || u16(end + 6)) throw invalid();
  const entries = new Map(), count = u16(end + 10), directory = u32(end + 16);
  if (count > 10000 || directory + u32(end + 12) > end) throw invalid();
  let pos = directory;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || u32(pos) !== 0x02014b50) throw invalid();
    const length = u16(pos + 28), next = pos + 46 + length + u16(pos + 30) + u16(pos + 32);
    if (next > end || length > 2048) throw invalid();
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + length));
    if (entries.has(name)) throw invalid();
    entries.set(name, pos);
    pos = next;
  }
  return async (name, limit = 2 * MiB) => {
    const p = entries.get(name);
    if (p == null) return null;
    const start = u32(p + 42), method = u16(p + 10), size = u32(p + 24), compressed = u32(p + 20);
    if (size > limit) throw new Error('此工作表解压后过大，无法使用轻量预览。');
    if (start + 30 > directory || u32(start) !== 0x04034b50 || u16(p + 8) & 1 ||
        u16(start + 8) !== method || ![0, 8].includes(method)) throw invalid();
    const offset = start + 30 + u16(start + 26) + u16(start + 28);
    if (offset + compressed > directory) throw invalid();
    const raw = bytes.subarray(offset, offset + compressed);
    if (method === 0) return checkedText(raw, size, u32(p + 16));
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader(), result = new Uint8Array(size);
    let used = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (used + value.length > size) throw invalid();
        result.set(value, used); used += value.length;
      }
    } finally { await reader.cancel().catch(() => {}); }
    return checkedText(result.subarray(0, used), size, u32(p + 16));
  };
}

function xml(text) {
  if (!text || /<!DOCTYPE|<!ENTITY/i.test(text)) throw invalid();
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw invalid();
  return doc;
}
const nodes = (el, name) => el.getElementsByTagNameNS('*', name);
const textOf = (el, name) => nodes(el, name)[0]?.textContent ?? '';
const plain = el => Array.from(nodes(el, 't'), t => t.textContent).join('');
export function columnName(n) {
  let name = '';
  while (n > 0) { n--; name = String.fromCharCode(65 + n % 26) + name; n = Math.floor(n / 26); }
  return name;
}

// Index logical records, not physical lines. The index pass skips cell
// materialization so large CSVs only create strings and cells for one page.
export function csvSheet(bytes) {
  if (bytes.length > 40 * MiB) throw new Error('CSV 文件过大。');
  let encoding = 'utf-8', source;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
  try { source = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch {
    if (encoding !== 'utf-8') throw new Error('CSV 的 UTF-16 编码不完整。');
    encoding = 'gb18030';
    try { source = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
    catch { throw new Error('无法识别 CSV 编码，请另存为 UTF-8。'); }
  }
  const hint = /^sep=([,;\t|])(?:\r\n|\r|\n)/i.exec(source);
  const delimiter = hint?.[1] ?? ',';
  const offsets = [];
  function record(pos, cells) {
    for (let col = 1; ; col++) {
      if (col > 512) throw new Error('CSV 超过 512 列，无法使用轻量预览。');
      if (source[pos] === '"') {
        const start = ++pos;
        for (;;) {
          pos = source.indexOf('"', pos);
          if (pos < 0) throw new Error('CSV 引号未闭合。');
          if (source[pos + 1] !== '"') break;
          pos += 2;
        }
        if (cells) cells.set(col, source.slice(start, pos).replaceAll('""', '"'));
        pos++;
        while (source[pos] === ' ') pos++;
        if (pos < source.length && source[pos] !== delimiter && source[pos] !== '\r' && source[pos] !== '\n')
          throw new Error('CSV 引号后的分隔符无效。');
      } else {
        const start = pos;
        while (pos < source.length && source[pos] !== delimiter && source[pos] !== '\r' && source[pos] !== '\n') pos++;
        if (cells) cells.set(col, source.slice(start, pos));
      }
      if (pos === source.length) return pos;
      const terminator = source[pos++];
      if (terminator === delimiter) continue;
      if (terminator === '\r' && source[pos] === '\n') pos++;
      return pos;
    }
  }
  for (let pos = hint?.[0].length ?? 0; pos < source.length;) {
    if (offsets.length >= 1048576) throw new Error('CSV 记录过多，无法使用轻量预览。');
    offsets.push(pos);
    pos = record(pos, null);
  }
  return { encoding, count: offsets.length, page(start, limit) {
    const rows = [], end = Math.min(start + limit, offsets.length);
    if ((offsets[end] ?? source.length) - offsets[start] > 4 * MiB) throw new Error('此页数据量过大。');
    for (let i = start; i < end; i++) {
      const cells = new Map();
      record(offsets[i], cells);
      rows.push({ number: i + 1, cells });
    }
    return rows;
  } };
}

// Keep the sheet as XML text, not hundreds of thousands of live DOM nodes.
// Only the requested page is parsed. Skip hidden rows and preserve cell addresses.
export function sheetIndex(source) {
  if (!source || /<!DOCTYPE|<!ENTITY/i.test(source)) throw invalid();
  const positions = [];
  const pattern = /<(?:[\w.-]+:)?row(?=[\s/>])/g;
  for (let match; (match = pattern.exec(source));) {
    if (positions.length >= 1048576) throw invalid();
    positions.push(match.index);
  }
  const header = source.match(/<(?:[\w.-]+:)?worksheet\b[^>]*>/)?.[0];
  if (!header) throw invalid();
  const namespaces = Array.from(header.matchAll(/\sxmlns(?::[\w.-]+)?=(?:"[^"]*"|'[^']*')/g), m => m[0]).join('');
  const last = source.search(/<\/(?:[\w.-]+:)?sheetData\s*>/);
  if (positions.length && last <= positions.at(-1)) throw invalid();
  let hidden;
  const columns = source.match(/<(?:[\w.-]+:)?cols\b[^>]*>[\s\S]*?<\/(?:[\w.-]+:)?cols>/)?.[0];
  function readHiddenColumns() {
    hidden = new Uint8Array(16385);
    if (!columns) return;
    if (columns.length > MiB) throw invalid();
    for (const col of nodes(xml('<root' + namespaces + '>' + columns + '</root>'), 'col')) {
      if (!/^(1|true)$/.test(col.getAttribute('hidden'))) continue;
      const lo = Number(col.getAttribute('min')), hi = Number(col.getAttribute('max'));
      if (lo > 0 && hi <= 16384) hidden.fill(1, lo, hi + 1);
    }
  }
  return { count: positions.length, page(start, limit, shared) {
    if (!positions.length) return [];
    if (!hidden) readHiddenColumns();
    const end = positions[start + limit] ?? last;
    if (end - positions[start] > 4 * MiB) throw new Error('此页数据量过大。');
    const page = xml('<rows' + namespaces + '>' + source.slice(positions[start], end) + '</rows>');
    const rows = [];
    let next = start + 1;
    for (const row of nodes(page, 'row')) {
      const number = Number(row.getAttribute('r')) || next;
      next = number + 1;
      if (/^(1|true)$/.test(row.getAttribute('hidden'))) continue;
      const cells = new Map();
      let column = 0;
      for (const cell of nodes(row, 'c')) {
        const letters = cell.getAttribute('r')?.match(/^[A-Z]{1,3}/)?.[0];
        column = letters ? [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) : column + 1;
        if (column > 16384 || hidden[column]) continue;
        const type = cell.getAttribute('t'), raw = textOf(cell, 'v');
        let value = raw;
        if (type === 'inlineStr') value = plain(cell);
        else if (raw === '' && nodes(cell, 'f').length) value = '（公式未缓存）';
        else if (type === 's' && raw !== '') value = shared[Number(raw)] ?? '';
        else if (type === 'b' && raw !== '') value = raw === '1' ? 'TRUE' : 'FALSE';
        if (value) cells.set(column, value);
      }
      rows.push({ number, cells });
    }
    return rows;
  } };
}

export async function openWorkbook(bytes) {
  const read = workbookArchive(bytes);
  const book = xml(await read('xl/workbook.xml')), rels = xml(await read('xl/_rels/workbook.xml.rels'));
  const files = new Map();
  for (const rel of nodes(rels, 'Relationship')) {
    if (rel.getAttribute('TargetMode') === 'External' || !rel.getAttribute('Type')?.endsWith('/worksheet')) continue;
    const target = rel.getAttribute('Target') || '';
    if (/^(?:\/xl\/)?worksheets\/[\w.-]+\.xml$/.test(target)) files.set(rel.getAttribute('Id'), 'xl/' + target.split('/').slice(-2).join('/'));
  }
  const sheets = [];
  for (const sheet of nodes(book, 'sheet')) {
    if (!['visible', null].includes(sheet.getAttribute('state'))) continue;
    const file = files.get(sheet.getAttribute('r:id'));
    if (file) sheets.push({ file, name: sheet.getAttribute('name') });
  }
  if (!sheets.length) throw invalid();
  const strings = await read('xl/sharedStrings.xml', 12 * MiB);
  const shared = strings ? Array.from(nodes(xml(strings), 'si'), plain) : [];
  return {
    sheets: sheets.map(s => s.name),
    async sheet(i) {
      const index = sheetIndex(await read(sheets[i].file, 48 * MiB));
      return { count: index.count, page: (start, limit) => index.page(start, limit, shared) };
    },
  };
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  return node;
}

// All values are text nodes. In particular a string starting with '=' or a
// hyperlink is not a command, and a black source fill cannot hide the text.
export async function showWorkbook(name, encoded) {
  const csv = /\.csv$/i.test(name);
  const dialog = element('dialog');
  dialog.className = 'codex2web-workbook';
  dialog.setAttribute('aria-label', csv ? 'CSV 只读表格' : 'Excel 只读表格');
  const close = element('button', '关闭'), title = element('strong', name);
  const heading = element('div'), controls = element('div'), viewport = element('div');
  const state = element('span', '正在读取工作表…'), tabs = element('select');
  tabs.setAttribute('aria-label', '工作表');
  state.setAttribute('role', 'status');
  heading.append(title, close);
  controls.append(state);
  dialog.append(heading, controls, viewport);
  close.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  const failed = error => { state.textContent = error.message || '无法读取表格。'; };
  try {
    const bytes = encoded instanceof Uint8Array ? encoded : Uint8Array.fromBase64 ? Uint8Array.fromBase64(encoded) :
      Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const book = csv ? null : await openWorkbook(bytes);
    let sheet = csv ? csvSheet(bytes) : null, start = 0;
    if (!dialog.open) return;
    if (book) for (const name of book.sheets) tabs.append(element('option', name));
    const prev = element('button', '上一页'), next = element('button', '下一页');
    const page = element('input');
    page.type = 'number'; page.min = 1; page.setAttribute('aria-label', '页码');
    controls.replaceChildren(prev, page, next, state);
    if (book) controls.prepend(tabs);
    const note = element('small', '只读 · 显示原始值和已缓存的公式结果，不套用填色或执行公式。');
    dialog.append(note);
    const size = 80;
    function render(at) {
      if (!sheet) return;
      try {
        const pages = Math.max(1, Math.ceil(sheet.count / size));
        start = Math.max(0, Math.min(pages - 1, at)) * size;
        const rows = sheet.page(start, size);
        const columns = [...new Set(rows.flatMap(row => [...row.cells.keys()]))].sort((a, b) => a - b);
        if (columns.length > 512) throw new Error('此页非空列过多，无法使用轻量预览。');
        const table = element('table'), header = table.createTHead().insertRow();
        header.append(element('th', '#'));
        for (const column of columns) header.append(element('th', columnName(column)));
        const body = table.createTBody();
        for (const row of rows) {
          const tr = body.insertRow();
          tr.append(element('th', row.number));
          for (const column of columns) tr.append(element('td', row.cells.get(column)));
        }
        viewport.replaceChildren(table); viewport.scrollTo(0, 0);
        page.value = String(start / size + 1); page.max = String(pages);
        state.textContent = columns.length ? '共 ' + pages + ' 页' : '本页无可见数据';
        prev.disabled = start === 0; next.disabled = start + size >= sheet.count;
      } catch (error) { viewport.replaceChildren(); failed(error); }
    }
    prev.onclick = () => render(start / size - 1);
    next.onclick = () => render(start / size + 1);
    page.onchange = () => render(Math.trunc(Number(page.value) || 1) - 1);
    if (csv) {
      note.textContent = 'CSV · ' + sheet.encoding.toUpperCase() + ' · ' + sheet.count + ' 条记录（含首行），按原文显示，不执行公式。';
      render(0);
      return;
    }
    tabs.onchange = async () => {
      sheet = null; viewport.replaceChildren();
      tabs.disabled = prev.disabled = next.disabled = page.disabled = true;
      state.textContent = '正在读取工作表…';
      try {
        sheet = await book.sheet(tabs.selectedIndex);
        if (dialog.open) { page.disabled = false; render(0); }
      } catch (error) { failed(error); }
      finally { tabs.disabled = false; }
    };
    await tabs.onchange();
  } catch (error) { failed(error); }
}
