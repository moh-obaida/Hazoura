/** Just enough ZIP to export the questions folder, read it back and open .xlsx. */

const MAX_UNPACKED = 100 * 1024 * 1024;

const TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function header(size, fields) {
  const view = new DataView(new ArrayBuffer(size));
  for (const [offset, bytes, value] of fields) {
    if (bytes === 4) view.setUint32(offset, value, true);
    else view.setUint16(offset, value, true);
  }
  return new Uint8Array(view.buffer);
}

/** `files` is `{ path: text }`. Entries are stored uncompressed. */
export function zip(files, date = new Date()) {
  const encoder = new TextEncoder();
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const parts = [];
  const directory = [];
  let offset = 0;

  for (const [path, content] of Object.entries(files)) {
    const name = encoder.encode(path);
    const data = encoder.encode(content);
    const crc = crc32(data);
    const common = (at) => [
      [at, 2, 20], [at + 2, 2, 0x0800], [at + 4, 2, 0], [at + 6, 2, time], [at + 8, 2, day],
      [at + 10, 4, crc], [at + 14, 4, data.length], [at + 18, 4, data.length], [at + 22, 2, name.length],
    ];
    const local = header(30, [[0, 4, 0x04034b50], ...common(4)]);
    directory.push(header(46, [[0, 4, 0x02014b50], [4, 2, 20], ...common(6), [42, 4, offset]]), name);
    parts.push(local, name, data);
    offset += local.length + name.length + data.length;
  }

  const size = directory.reduce((n, part) => n + part.length, 0);
  const count = Object.keys(files).length;
  const end = header(22, [[0, 4, 0x06054b50], [8, 2, count], [10, 2, count], [12, 4, size], [16, 4, offset]]);
  return new Blob([...parts, ...directory, end], { type: 'application/zip' });
}

const jsonEntry = (path) => path.endsWith('.json') && !path.startsWith('__MACOSX');

/** Returns `{ path: text }` for the entries of a ZIP that `wanted` accepts. */
export async function unzip(buffer, wanted = jsonEntry) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('not a zip file');

  const files = {};
  const decoder = new TextDecoder();
  let at = view.getUint32(end + 16, true);
  let total = 0;
  for (let i = view.getUint16(end + 10, true); i > 0; i -= 1) {
    const method = view.getUint16(at + 10, true);
    const packed = view.getUint32(at + 20, true);
    const unpacked = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const path = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (!wanted(path)) continue;

    total += unpacked;
    if (total > MAX_UNPACKED) throw new Error('zip is too large');
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + packed);
    if (method === 0) files[path] = decoder.decode(data);
    else if (method === 8) {
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      files[path] = await new Response(stream).text();
    } else throw new Error('unsupported zip compression');
  }
  return files;
}
