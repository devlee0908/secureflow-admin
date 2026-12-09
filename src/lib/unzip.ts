/**
 * Minimal ZIP reader for the browser: central directory + stored/deflate entries,
 * inflated with the native DecompressionStream (no dependency).
 * ponytail: no ZIP64, no encryption, no other compression methods; such entries are reported as skipped.
 */

export interface ZipEntry {
  path: string;
  size: number; // uncompressed size declared in the central directory
  read: () => Promise<Uint8Array>;
}

export interface ZipListing {
  entries: ZipEntry[];
  skipped: { path: string; reason: string }[];
}

const decodeName = (bytes: Uint8Array, utf8Flag: boolean) => {
  if (utf8Flag) return new TextDecoder('utf-8').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('euc-kr').decode(bytes); // Windows "압축 폴더" on Korean locale writes CP949 names
  }
};

/** Inflate raw-deflate data, aborting if output exceeds the size the archive declared (zip-bomb guard). */
async function inflateRaw(data: Uint8Array, expected: number): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const out = new Uint8Array(expected);
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length > expected) {
      await reader.cancel();
      throw new Error('선언된 크기보다 큰 압축 해제 데이터');
    }
    out.set(value, n);
    n += value.length;
  }
  if (n !== expected) throw new Error('압축 해제 크기 불일치');
  return out;
}

export function readZip(buf: ArrayBuffer): ZipListing {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  // End of central directory: last 22 bytes + up to 64KB comment
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('올바른 ZIP 파일이 아닙니다.');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || p === 0xffffffff) throw new Error('ZIP64 형식은 지원하지 않습니다.');

  const entries: ZipEntry[] = [];
  const skipped: { path: string; reason: string }[] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error('손상된 ZIP 파일입니다.');
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const path = decodeName(u8.subarray(p + 46, p + 46 + nameLen), (flags & 0x800) !== 0).replace(/\\/g, '/');
    p += 46 + nameLen + extraLen + commentLen;

    if (path.endsWith('/')) continue; // directory
    if (flags & 0x1) { skipped.push({ path, reason: '암호화된 항목' }); continue; }
    if (method !== 0 && method !== 8) { skipped.push({ path, reason: `지원하지 않는 압축 방식(${method})` }); continue; }
    if (csize === 0xffffffff || usize === 0xffffffff) { skipped.push({ path, reason: 'ZIP64 항목' }); continue; }

    entries.push({
      path,
      size: usize,
      read: async () => {
        if (dv.getUint32(local, true) !== 0x04034b50) throw new Error('손상된 ZIP 항목');
        const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
        const data = u8.subarray(start, start + csize);
        if (method === 0) {
          if (csize !== usize) throw new Error('손상된 ZIP 항목');
          return data.slice();
        }
        return inflateRaw(data, usize);
      },
    });
  }
  return { entries, skipped };
}
