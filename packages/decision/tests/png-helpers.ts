import { crc32, deflateSync } from 'node:zlib';
import { decodeSync, encodeSync } from '@swc/anyfiles-image';
export function pngOf(width: number, height: number, rgba: Uint8Array): Uint8Array {
  return new Uint8Array(encodeSync({ width, height, data: rgba }, { format: 'png' }));
}
export function whitePng(width: number, height: number): Uint8Array {
  return pngOf(width, height, new Uint8Array(width * height * 4).fill(255));
}
export function rgbaOf(bytes: Uint8Array): { width: number; height: number; data: Uint8Array } {
  const { width, height, data, info } = decodeSync(bytes, { formats: ['png'] });
  if (info.format !== 'png' || info.colorType !== 'rgba' || info.bitDepth !== 8) throw new Error('expected an 8-bit RGBA PNG');
  return { width, height, data };
}
function chunk(type: string, data: Uint8Array = new Uint8Array()): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}
export function rawPng(width: number, height: number, depth: number, colorType: number, rows: readonly (readonly number[])[], palette?: readonly (readonly number[])[]): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = depth;
  header[9] = colorType;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    ...(palette === undefined ? [] : [chunk('PLTE', Buffer.from(palette.flat()))]),
    chunk('IDAT', deflateSync(Buffer.concat(rows.map((row) => Buffer.from([0, ...row]))))),
    chunk('IEND'),
  ]);
}
