import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Kernel } from '@onkernel/sdk';

/** Kernel's create-browser body, its tags read-only. */
export type KernelBrowserParams = Omit<Kernel.BrowserCreateParams, 'tags'> & {
  readonly tags?: Readonly<Record<string, string>> | undefined;
};

/** Kernel's start-replay body: `framerate`, `max_duration_in_seconds`, `record_audio`. */
export type KernelReplayParams = Kernel.Browsers.ReplayStartParams;

interface KernelBrowser {
  readonly sessionId: string;
  readonly cdpWsUrl: string;
}

export interface KernelBrowsers {
  create(params: KernelBrowserParams, signal: AbortSignal): Promise<KernelBrowser>;
  delete(sessionId: string, signal: AbortSignal): Promise<boolean>;
  listActive(tags: Readonly<Record<string, string>>, signal: AbortSignal): Promise<string[]>;
  startReplay(sessionId: string, params: KernelReplayParams, signal: AbortSignal): Promise<string>;
  stopReplay(sessionId: string, replayId: string, signal: AbortSignal): Promise<void>;
  downloadReplay(sessionId: string, replayId: string, file: string, signal: AbortSignal): Promise<void>;
  readFile(sessionId: string, file: string, signal: AbortSignal): Promise<Uint8Array>;
}

async function request<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (cause) {
    if (cause instanceof Error && cause.message !== cause.message.trim()) cause.message = cause.message.trim();
    throw cause;
  }
}

export function kernelBrowsers(apiKey: string): KernelBrowsers {
  const sdk = import('@onkernel/sdk').then((module) => ({ client: new module.Kernel({ apiKey }), NotFoundError: module.NotFoundError }));
  return {
    create: (params, signal) =>
      request(async () => {
        const { client } = await sdk;
        signal.throwIfAborted();
        const retries = new AbortController();
        const creating = client.withOptions({
          fetch: async (url, init) => {
            try {
              signal.throwIfAborted();
              const response = await fetch(url, init);
              if (response.ok || !signal.aborted) return response;
              void response.body?.cancel().catch(() => undefined);
              throw signal.reason;
            } catch (cause) {
              if (signal.aborted) retries.abort(signal.reason);
              throw cause;
            }
          },
        });
        const created = await creating.browsers.create({ ...params, tags: { ...params.tags } }, { signal: retries.signal });
        return { sessionId: created.session_id, cdpWsUrl: created.cdp_ws_url };
      }),
    delete: (sessionId, signal) =>
      request(async () => {
        const { client, NotFoundError } = await sdk;
        try {
          await client.browsers.deleteByID(sessionId, { signal });
          return true;
        } catch (cause) {
          if (!(cause instanceof NotFoundError)) throw cause;
          return false;
        }
      }),
    listActive: (tags, signal) =>
      request(async () => {
        const { client } = await sdk;
        const ids: string[] = [];
        for await (const browser of client.browsers.list({ status: 'active', tags: { ...tags } }, { signal })) ids.push(browser.session_id);
        return ids;
      }),
    startReplay: (sessionId, params, signal) =>
      request(async () => {
        const { client } = await sdk;
        const replay = await client.browsers.replays.start(sessionId, params, { signal });
        return replay.replay_id;
      }),
    stopReplay: (sessionId, replayId, signal) =>
      request(async () => {
        const { client } = await sdk;
        await client.browsers.replays.stop(replayId, { id_or_name: sessionId }, { signal });
      }),
    downloadReplay: (sessionId, replayId, file, signal) =>
      request(async () => {
        const { client } = await sdk;
        const response = await client.browsers.replays.download(replayId, { id_or_name: sessionId }, { signal });
        if (response.body === null) throw new Error(`replay ${replayId} downloaded empty`);
        await pipeline(Readable.fromWeb(response.body), createWriteStream(file), { signal });
      }),
    readFile: (sessionId, file, signal) =>
      request(async () => {
        const { client } = await sdk;
        const response = await client.browsers.fs.readFile(sessionId, { path: file }, { signal });
        return new Uint8Array(await response.arrayBuffer());
      }),
  };
}
