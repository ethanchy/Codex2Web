
export function encode(value) {
  if (value === undefined) return { __c2w: 'undefined' };
  if (value instanceof Error) return { __c2w: 'error', name: value.name, message: value.message, code: value.code };
  if (ArrayBuffer.isView(value)) return { __c2w: 'bytes', type: value.constructor.name, data: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') };
  if (value instanceof ArrayBuffer) return { __c2w: 'bytes', type: 'ArrayBuffer', data: Buffer.from(value).toString('base64') };
  if (typeof value === 'bigint') return { __c2w: 'bigint', data: value.toString() };
  if (Array.isArray(value)) return value.map(encode);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)]));
  return value;
}

export function decode(value) {
  if (value?.__c2w === 'undefined') return undefined;
  if (value?.__c2w === 'bytes') {
    const bytes = Uint8Array.from(Buffer.from(value.data, 'base64'));
    if (value.type === 'ArrayBuffer') return bytes.buffer;
    const ctor = globalThis[value.type];
    return typeof ctor === 'function' && /Array$/.test(value.type) ? new ctor(bytes.buffer) : bytes;
  }
  if (value?.__c2w === 'bigint') return BigInt(value.data);
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decode(item)]));
  return value;
}
