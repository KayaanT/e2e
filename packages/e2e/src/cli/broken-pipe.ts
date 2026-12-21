import type { Writable } from 'node:stream';

export function ignoreBrokenPipes(streams: readonly Writable[]): void {
  for (const stream of streams) {
    stream.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EPIPE' || stream.listenerCount('error') > 1) return;
      throw error;
    });
  }
}
