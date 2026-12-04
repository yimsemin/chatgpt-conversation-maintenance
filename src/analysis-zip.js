import { lstatSync, readFileSync } from "node:fs";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

// ZIP32 subset for our own bundles: fixed UTF-8 names, DEFLATE, no extra fields,
// no data descriptors, and no filesystem extraction.
export const MAX_ANALYSIS_BYTES = 128 * 1024 * 1024;
const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const MAX_ZIP_BYTES = MAX_ANALYSIS_BYTES + 1024 * 1024;
export const ANALYSIS_FILES = ["manifest.json", "conversations.jsonl", "activity.jsonl"];

function requireZip(condition) {
  if (!condition) throw Object.assign(new Error("Invalid analysis ZIP"), { code: "ANALYSIS_ZIP" });
}

export function checkAnalysisSize(size, limit = MAX_ANALYSIS_BYTES) {
  if (size > limit) throw Object.assign(new Error("Analysis size limit exceeded"), { code: "ANALYSIS_SIZE" });
}

function entryHeader(entry, central = false) {
  const header = Buffer.alloc(central ? 46 : 30);
  const base = central ? 2 : 0;
  header.writeUInt32LE(central ? CENTRAL : LOCAL, 0);
  if (central) header.writeUInt16LE(20, 4);
  header.writeUInt16LE(20, 4 + base);
  header.writeUInt16LE(0x800, 6 + base);
  header.writeUInt16LE(8, 8 + base);
  header.writeUInt16LE(0x21, 12 + base); // 1980-01-01, the first ZIP date
  header.writeUInt32LE(entry.checksum, 14 + base);
  header.writeUInt32LE(entry.compressedSize, 18 + base);
  header.writeUInt32LE(entry.size, 22 + base);
  header.writeUInt16LE(entry.name.length, 26 + base);
  if (central) header.writeUInt32LE(entry.offset, 42);
  return header;
}

function directory(entries, offset) {
  const parts = entries.flatMap((entry) => [entryHeader(entry, true), entry.name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(parts.reduce((sum, part) => sum + part.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, end]);
}

export function packAnalysisZip(files) {
  checkAnalysisSize(ANALYSIS_FILES.reduce((sum, name) => sum + files[name].length, 0));
  const parts = [];
  let offset = 0;
  const entries = ANALYSIS_FILES.map((filename) => {
    const body = files[filename];
    const compressed = deflateRawSync(body);
    const entry = { name: Buffer.from(filename), offset, size: body.length,
      compressedSize: compressed.length, checksum: crc32(body) };
    const header = entryHeader(entry);
    parts.push(header, entry.name, compressed);
    offset += header.length + entry.name.length + compressed.length;
    return entry;
  });
  return Buffer.concat([...parts, directory(entries, offset)]);
}

export function readAnalysisZip(path) {
  const info = lstatSync(path);
  requireZip(info.isFile());
  checkAnalysisSize(info.size, MAX_ZIP_BYTES);
  const bytes = readFileSync(path);
  checkAnalysisSize(bytes.length, MAX_ZIP_BYTES);
  const files = {};
  let offset = 0;
  let total = 0;
  const entries = ANALYSIS_FILES.map((filename) => {
    const name = Buffer.from(filename);
    const start = offset + 30 + name.length;
    requireZip(start <= bytes.length && bytes.readUInt32LE(offset) === LOCAL);
    const entry = { name, offset, checksum: bytes.readUInt32LE(offset + 14),
      compressedSize: bytes.readUInt32LE(offset + 18), size: bytes.readUInt32LE(offset + 22) };
    offset = start + entry.compressedSize;
    total += entry.size;
    checkAnalysisSize(total);
    requireZip(offset <= bytes.length
      && bytes.subarray(entry.offset, start).equals(Buffer.concat([entryHeader(entry), name])));
    let body;
    try {
      body = inflateRawSync(bytes.subarray(start, offset), { maxOutputLength: Math.max(entry.size, 1) });
    } catch {
      requireZip(false);
    }
    requireZip(body.length === entry.size && crc32(body) === entry.checksum);
    files[filename] = body;
    return entry;
  });
  requireZip(bytes.subarray(offset).equals(directory(entries, offset)));
  return files;
}
