import zlib from 'node:zlib';

/*
 * Minimal zip reader for one job: pulling JSON files out of a ChatGPT data export. Reads the central
 * directory, supports stored and deflated entries, refuses zip64 and encrypted entries with a clear
 * message. Entry sizes are capped so a hostile archive cannot inflate without bound.
 */
const MAX_ENTRY = 1024 * 1024 * 1024; // 1 GB uncompressed per entry

export function isZip(buf) {
  return buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50;
}

/** @returns {{ name: string, size: number, read: () => Buffer }[]} */
export function zipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('This file is not a readable zip archive.');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (off === 0xffffffff || count === 0xffff) throw new Error('This export is too large to read as a zip. Unzip it and choose conversations.json instead.');
  const out = [];
  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new Error('The zip archive is damaged.');
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const usize = buf.readUInt32LE(off + 24);
    const nlen = buf.readUInt16LE(off + 28), xlen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32);
    const local = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nlen).toString('utf8');
    off += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    out.push({
      name, size: usize,
      read() {
        if (flags & 1) throw new Error('The zip archive is encrypted.');
        if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) throw new Error('This export is too large to read as a zip. Unzip it and choose conversations.json instead.');
        if (usize > MAX_ENTRY) throw new Error(`${name} is too large to import.`);
        if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new Error('The zip archive is damaged.');
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const data = buf.subarray(start, start + csize);
        if (method === 0) return Buffer.from(data);
        if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: Math.max(usize, 1) });
        throw new Error(`${name} uses a zip compression Orbit cannot read.`);
      },
    });
  }
  return out;
}
