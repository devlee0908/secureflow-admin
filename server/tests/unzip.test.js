import { it } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { readZip } from '../../src/lib/unzip.ts';

// Tiny ZIP writer for fixtures. entry: { name, data, method?, flags?, declaredSize? }
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const raw = Buffer.from(e.data);
    const method = e.method ?? 8;
    const body = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const usize = e.declaredSize ?? raw.length;
    const flags = (e.flags ?? 0) | 0x800;
    const crc = zlib.crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(usize, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(usize, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, name, body);
    centrals.push(ch, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  const buf = Buffer.concat([...locals, cd, eocd]);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
}

const text = (u8) => new TextDecoder().decode(u8);

it('readZip lists entries and inflates stored and deflated files', async () => {
  const src = 'const q = `SELECT * FROM t WHERE id=${id}`;\n'.repeat(50);
  const { entries, skipped } = readZip(makeZip([
    { name: 'proj/', data: '', method: 0 },
    { name: 'proj/src/db.js', data: src },
    { name: 'proj/한글.txt', data: '안녕', method: 0 },
  ]));
  assert.deepEqual(entries.map((e) => [e.path, e.size]), [['proj/src/db.js', Buffer.byteLength(src)], ['proj/한글.txt', 6]]);
  assert.equal(skipped.length, 0);
  assert.equal(text(await entries[0].read()), src);
  assert.equal(text(await entries[1].read()), '안녕');
});

it('readZip skips encrypted/unsupported entries and rejects output larger than declared', async () => {
  const { entries, skipped } = readZip(makeZip([
    { name: 'secret.js', data: 'x', flags: 0x1 },
    { name: 'bzip.js', data: 'x', method: 12 },
    { name: 'bomb.js', data: 'A'.repeat(100000), declaredSize: 10 },
  ]));
  assert.deepEqual(skipped.map((s) => s.reason), ['암호화된 항목', '지원하지 않는 압축 방식(12)']);
  assert.equal(entries[0].size, 10);
  await assert.rejects(entries[0].read(), /선언된 크기/);
  assert.throws(() => readZip(new ArrayBuffer(100)), /올바른 ZIP/);
});
