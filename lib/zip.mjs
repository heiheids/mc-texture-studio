// Minimal read-only ZIP reader (no dependencies).
// Supports stored (0) and deflate (8) entries, which is all Minecraft jars use.

import { inflateRawSync } from 'node:zlib';
import { readFileSync } from 'node:fs';

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

function findEOCD(buf) {
  // The EOCD is at the very end, possibly followed by a comment of up to 65535 bytes.
  const min = Math.max(0, buf.length - 65535 - 22);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  throw new Error('not a zip file (no end-of-central-directory record)');
}

export class ZipFile {
  constructor(path) {
    this.path = path;
    this.buf = readFileSync(path);
    const eocd = findEOCD(this.buf);
    const count = this.buf.readUInt16LE(eocd + 10);
    const cenOffset = this.buf.readUInt32LE(eocd + 16);
    this.entries = new Map();

    let p = cenOffset;
    for (let i = 0; i < count; i++) {
      if (this.buf.readUInt32LE(p) !== CEN_SIG) throw new Error(`bad central directory at ${p}`);
      const method = this.buf.readUInt16LE(p + 10);
      const crc = this.buf.readUInt32LE(p + 16);
      const compSize = this.buf.readUInt32LE(p + 20);
      const size = this.buf.readUInt32LE(p + 24);
      const nameLen = this.buf.readUInt16LE(p + 28);
      const extraLen = this.buf.readUInt16LE(p + 30);
      const commentLen = this.buf.readUInt16LE(p + 32);
      const localOffset = this.buf.readUInt32LE(p + 42);
      const name = this.buf.toString('utf8', p + 46, p + 46 + nameLen);
      p += 46 + nameLen + extraLen + commentLen;
      if (name.endsWith('/')) continue; // directory
      this.entries.set(name, { method, crc, compSize, size, localOffset });
    }
  }

  has(name) {
    return this.entries.has(name);
  }

  /** All file paths, optionally filtered by a prefix. */
  list(prefix = '') {
    const out = [];
    for (const name of this.entries.keys()) if (name.startsWith(prefix)) out.push(name);
    return out;
  }

  read(name) {
    const e = this.entries.get(name);
    if (!e) throw new Error(`missing entry: ${name}`);
    const p = e.localOffset;
    if (this.buf.readUInt32LE(p) !== LOC_SIG) throw new Error(`bad local header for ${name}`);
    const nameLen = this.buf.readUInt16LE(p + 26);
    const extraLen = this.buf.readUInt16LE(p + 28);
    const start = p + 30 + nameLen + extraLen;
    const raw = this.buf.subarray(start, start + e.compSize);
    if (e.method === 0) return Buffer.from(raw);
    if (e.method === 8) return inflateRawSync(raw);
    throw new Error(`unsupported compression method ${e.method} for ${name}`);
  }
}
