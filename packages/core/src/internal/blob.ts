import { open, rm } from 'node:fs/promises';

export async function writeBlob(file: string, blob: Blob | Iterable<Uint8Array>, options: { readonly exclusive?: boolean; readonly signal?: AbortSignal | undefined } = {}): Promise<void> {
  const { signal } = options;
  signal?.throwIfAborted();
  const handle = await open(file, options.exclusive === true ? 'wx' : 'w');
  try {
    for await (const bytes of blob instanceof Blob ? blob.stream() : blob) {
      for (let offset = 0; offset < bytes.byteLength;) {
        signal?.throwIfAborted();
        const { bytesWritten } = await handle.write(bytes, offset, bytes.byteLength - offset);
        if (bytesWritten <= 0) throw new Error(`writing ${file} stalled: the file took no bytes`);
        offset += bytesWritten;
      }
    }
    signal?.throwIfAborted();
    await handle.close();
  } catch (cause) {
    await handle.close().catch(() => undefined);
    await rm(file, { force: true });
    throw cause;
  }
}

export function baseMediaType(blob: Blob): string {
  return (blob.type.split(';')[0] ?? '').trim().toLowerCase();
}
