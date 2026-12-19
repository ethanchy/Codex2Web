export const pdfVariant = 'pdf-range-2';

// Adapt the browser copy of the official PDF panel only. Demand both a
// unique decoder and its matching PDF.js call, in the same loader function.
export function adaptPdfPanel(bytes) {
  if (!bytes.includes('PdfPreviewPanel:') || !bytes.includes('artifact-pdf-preview-panel') ||
      !bytes.includes('pdfWorkerSrc') || bytes.includes('__C2W_PDF_SOURCE__')) return bytes;
  const source = bytes.toString('utf8');
  const decoder = /let ([\w$]+)=function\(([\w$]+)\)\{try\{return [\w$]+\(\2\)\}catch\{return null\}\}\(([\w$]+)\);if\(null==\1\)return void [\w$]+\("error"\);let [\w$]+=[\w$]+\.pdfWorkerSrc;/g;
  const load = /addEventListener\("error",([\w$]+)\),([\w$]+)=([\w$]+)\.PDFWorker\.create\(\{port:[\w$]+\}\),\([\w$]+=\3\.getDocument\((\{data:([\w$]+),(?:wasmUrl:`\/assets\/pdfjs\/\$\{\3\.version\}\/`,)?worker:\2\})\)\)\.onPassword=/g;
  const decoders = [...source.matchAll(decoder)], loads = [...source.matchAll(load)];
  if (decoders.length !== 1 || loads.length !== 1) return bytes;
  const [d] = decoders, [l] = loads;
  if (d[1] !== l[5] || l.index <= d.index || l.index - d.index > 1024 ||
      !source.slice(d.index, l.index).includes('new Worker(')) return bytes;
  const hook = `globalThis.__C2W_PDF_SOURCE__?.(${d[3]},${l[3]},${l[1]})??`;
  // Only substitute the input. Keep the native worker and (on newer builds)
  // the WASM decoder URL derived from this same PDF.js instance.
  const opts = l[4].replace('data:' + d[1], () => `...(${d[1]} instanceof Uint8Array?{data:${d[1]}}:${d[1]})`);
  return Buffer.from(source.replace(d[0], () => d[0].replace('=function', () => '=' + hook + 'function'))
    .replace(l[0], () => l[0].replace(l[4], () => opts)));
}
