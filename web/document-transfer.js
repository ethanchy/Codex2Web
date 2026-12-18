// Loaded only when the App Host has returned a large binary document.
// Tickets, CSRF values and filenames never go into request URLs or storage.
export function createDocumentReader(cfg, metrics) {
  const pdfSources = new Map();
  const stats = metrics.documents = { full: 0, ranges: 0, bytes: 0, failures: 0 };
  const endpoint = '/api/document-transfer';
  const rangeChunkSize = 256 * 1024;
  const headersFor = ref => ({ 'X-C2W-Client': cfg.clientId, 'X-C2W-CSRF': cfg.csrf, 'X-C2W-Document': ref.ticket });

  async function read(ref, signal, begin = 0, end = ref.size, partial = false, block = partial && begin === 0) {
    const headers = headersFor(ref);
    // Some clients turn Range: bytes=0-... into an empty HTTP 204. Use an
    // explicit first block, then normal ranges for the remaining PDF data.
    if (partial) headers[block ? 'X-C2W-Block' : 'Range'] = 'bytes=' + begin + '-' + (end - 1);
    const response = await fetch(endpoint, { headers, signal, cache: 'no-store', mode: 'same-origin',
      credentials: 'same-origin', redirect: 'error' });
    if (partial && !block && (response.status === 204 || response.status === 200)) {
      await response.body?.cancel();
      return read(ref, signal, begin, end, true, true);
    }
    if (response.status !== (partial && !block ? 206 : 200) ||
        (partial && response.headers.get(block ? 'X-C2W-Block' : 'Content-Range') !== 'bytes ' + begin + '-' + (end - 1) + '/' + ref.size))
      throw new Error('文档预览已失效，请关闭该标签页再重新打开。');
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.length !== end - begin) throw new Error('文档传输不完整，请重新打开。');
    stats.bytes += data.length;
    if (partial) stats.ranges++; else stats.full++;
    return data;
  }

  // Convert only the requested bytes for the native PDF.js range API.
  // Other consumers (including DOCX) still receive the normal RPC result.
  function pdfSource(key, pdfjs, onError) {
    const ref = pdfSources.get(key);
    if (!ref) return null;
    if (typeof pdfjs.PDFDataRangeTransport !== 'function') {
      return { url: new URL(endpoint, location.href).href, httpHeaders: headersFor(ref), disableRange: true };
    }
    const controller = new AbortController();
    const range = new pdfjs.PDFDataRangeTransport(ref.size, new Uint8Array(0));
    range.abort = () => controller.abort();
    range.requestDataRange = (begin, end) => {
      read(ref, controller.signal, begin, end, true).then(data => {
        if (!controller.signal.aborted) range.onDataRange(begin, data);
      }).catch(() => {
        if (controller.signal.aborted) return;
        stats.failures++;
        controller.abort();
        onError();
      });
    };
    return { range, rangeChunkSize, disableStream: true, disableAutoFetch: true };
  }

  globalThis.__C2W_PDF_SOURCE__ = pdfSource;
  return async (ref, useRanges) => {
    if (useRanges && ref.format === 'pdf') {
      // An opaque page-local key, not the server ticket. The guarded panel
      // adapter consumes it before the ordinary base64 decoder runs.
      const key = 'c2w-pdf:' + crypto.randomUUID();
      if (pdfSources.size >= 64) pdfSources.delete(pdfSources.keys().next().value);
      pdfSources.set(key, ref);
      return key;
    }
    try {
      const bytes = await read(ref);
      if (ref.field === 'bytes') return bytes;
      if (bytes.toBase64) return bytes.toBase64();
      // Avoid an unbounded spread or a byte-by-byte JS string on older browsers.
      return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(new Blob([bytes]));
      });
    } catch (error) { stats.failures++; throw error; }
  };
}
