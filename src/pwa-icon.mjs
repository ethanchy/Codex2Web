import { crc32, inflateSync, deflateSync } from 'node:zlib';

// Read only the installed Codex artwork. Never include an official icon
// binary in the repository or expose arbitrary archive files before login.
const sources = [
  /^webview\/assets\/codex-home-hero-light-still\.[a-f0-9]+\.png$/i,
  /^webview\/assets\/codex-app-ga-logo\.[a-f0-9]+\.png$/i,
];
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paeth(a, b, c) {
  const p = a + b - c, x = Math.abs(p - a), y = Math.abs(p - b), z = Math.abs(p - c);
  return x <= y && x <= z ? a : y <= z ? b : c;
}

// Restricted to square, non-interlaced 8-bit RGB/RGBA icons. Malformed or
// unsupported artwork falls back without blocking the rest of the gateway.
function decodeIcon(png) {
  if (!png.subarray(0, 8).equals(signature) || png.readUInt32BE(8) !== 13 ||
      png.toString('ascii', 12, 16) !== 'IHDR') return null;
  const side = png.readUInt32BE(16), channels = png[25] === 6 ? 4 : 3;
  if (side < 32 || side > 1024 || side !== png.readUInt32BE(20) || png[24] !== 8 ||
      ![2, 6].includes(png[25]) || png[26] || png[27] || png[28]) return null;
  const parts = [];
  for (let i = 8; i + 12 <= png.length;) {
    const length = png.readUInt32BE(i), end = i + length + 8;
    if (end + 4 > png.length || crc32(png.subarray(i + 4, end)) !== png.readUInt32BE(end)) return null;
    const name = png.toString('ascii', i + 4, i + 8);
    if (name === 'IDAT') parts.push(png.subarray(i + 8, end));
    if (name === 'IEND') break;
    i = end + 4;
  }
  const stride = side * channels + 1, length = side * stride;
  const pixels = inflateSync(Buffer.concat(parts), { maxOutputLength: length });
  if (pixels.length !== length) return null;
  for (let row = 0; row < length; row += stride) {
    const filter = pixels[row];
    if (filter > 4) return null;
    for (let i = row + 1; filter && i < row + stride; i++) {
      const left = i > row + channels ? pixels[i - channels] : 0;
      const up = row ? pixels[i - stride] : 0;
      const corner = row && i > row + channels ? pixels[i - stride - channels] : 0;
      pixels[i] += filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : paeth(left, up, corner);
    }
  }
  return { side, color(x, y, channel) {
    const i = y * stride + 1 + x * channels;
    const alpha = channels === 4 ? pixels[i + 3] / 255 : 1;
    return pixels[i + channel] * alpha + 255 * (1 - alpha);
  } };
}

function chunk(name, data) {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(name, 4, 'ascii');
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

function render(icon, size) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size); header.writeUInt32BE(size, 4);
  header[8] = 8; header[9] = 2;
  const pixels = Buffer.alloc(size * (1 + 3 * size));
  const scale = icon ? (icon.side - 1) / (size - 1) : 1;
  let index = 0;
  for (let y = 0; y < size; y++) {
    index++; // PNG filter 0
    for (let x = 0; x < size; x++) {
      if (!icon) {
        // Generic terminal glyph if an older App does not ship Codex art.
        const u = x / size, v = y / size;
        const glyph = (Math.abs(v - .5) < .165 && Math.abs(.49 - Math.abs(v - .5) - u) < .035) ||
          (u > .51 && u < .72 && v > .59 && v < .64);
        pixels[index++] = glyph ? 255 : 52; pixels[index++] = glyph ? 255 : 77; pixels[index++] = glyph ? 255 : 177;
        continue;
      }
      const a = Math.min(icon.side - 2, Math.floor(x * scale)), b = Math.min(icon.side - 2, Math.floor(y * scale));
      const dx = x * scale - a, dy = y * scale - b;
      for (let c = 0; c < 3; c++) {
        const top = icon.color(a, b, c) * (1 - dx) + icon.color(a + 1, b, c) * dx;
        const bottom = icon.color(a, b + 1, c) * (1 - dx) + icon.color(a + 1, b + 1, c) * dx;
        pixels[index++] = Math.round(top * (1 - dy) + bottom * dy);
      }
    }
  }
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

export async function pwaIcon(archive, size) {
  if (size !== 192 && size !== 512) throw new RangeError('Unsupported app icon size');
  const names = archive.list('webview/assets/');
  for (const pattern of sources) {
    const file = names.find(name => pattern.test(name));
    if (!file) continue;
    const entry = archive.entry(file);
    if (!entry || entry.link || entry.unpacked || !(entry.size > 0 && entry.size <= 1024 * 1024)) continue;
    try {
      const icon = decodeIcon(await archive.readAsync(file));
      if (icon) return render(icon, size);
    } catch { /* Try the next local source. */ }
  }
  return render(null, size);
}
