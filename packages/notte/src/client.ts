import type { ApiSessionStartRequest } from 'notte-sdk';

/**
 * Notte's start-session body, less the fields a browser provider cannot
 * serve: `cdp_url` (a browser from another provider) and managed
 * authentication (`auth_ids`, `auth_retry`, `wait_for_authentication`),
 * which returns the session before it can be attached to.
 */
export type NotteSessionParams = Omit<ApiSessionStartRequest, 'cdp_url' | 'auth_ids' | 'auth_retry' | 'wait_for_authentication'>;

interface NotteSession {
  readonly sessionId: string;
  readonly cdpUrl: string | undefined;
}

export interface NotteDownload {
  readonly id: string;
  readonly filename: string;
  readonly createdAt: string;
}

export interface NotteSessions {
  start(params: NotteSessionParams): Promise<NotteSession>;
  stop(sessionId: string, signal: AbortSignal): Promise<boolean>;
  downloads(sessionId: string, signal: AbortSignal): Promise<NotteDownload[]>;
  readFile(sessionId: string, fileId: string, signal: AbortSignal): Promise<Uint8Array>;
}

function alreadyClosed(cause: unknown, statusCode: number | undefined): boolean {
  if (statusCode === 404) return true;
  const text = (cause instanceof Error ? cause.message : String(cause)).toLowerCase();
  return text.includes('already stopped') || text.includes('already closed');
}

const FILES_PAGE = 100;

export function notteSessions(apiKey: string, baseUrl: string | undefined): NotteSessions {
  const sdk = import('notte-sdk').then((module) => ({
    client: new module.NotteClient({ apiKey, ...(baseUrl === undefined ? {} : { baseUrl }) }),
    NotteAPIError: module.NotteAPIError,
  }));
  return {
    async start(params) {
      const { client } = await sdk;
      const session = await client.sessions.start(params);
      if (typeof session.cdp_url === 'string' && session.cdp_url !== '') return { sessionId: session.session_id, cdpUrl: session.cdp_url };
      const debug = await client.sessions.debugInfo(session.session_id, { signal: AbortSignal.timeout(30_000) }).catch(() => undefined);
      const cdpUrl = debug?.ws.cdp;
      return { sessionId: session.session_id, cdpUrl: typeof cdpUrl === 'string' && cdpUrl !== '' ? cdpUrl : undefined };
    },
    async stop(sessionId, signal) {
      const { client, NotteAPIError } = await sdk;
      try {
        const session = await client.sessions.stop(sessionId, undefined, { signal });
        if (session.status !== 'closed') throw new Error(`session ${sessionId} is still ${session.status} after stop`);
        return true;
      } catch (cause) {
        if (alreadyClosed(cause, cause instanceof NotteAPIError ? cause.statusCode : undefined)) return false;
        throw cause;
      }
    },
    async downloads(sessionId, signal) {
      const { client } = await sdk;
      const listed = new Map<string, NotteDownload>();
      for (let offset = 0; ; ) {
        const page = await client.files.list(sessionId, { source: 'session_download', limit: FILES_PAGE, offset }, { signal });
        for (const file of page.files) if (!listed.has(file.id)) listed.set(file.id, { id: file.id, filename: file.filename, createdAt: file.created_at });
        offset += page.files.length;
        if (page.files.length === 0 || offset >= page.total) break;
      }
      return [...listed.values()].toReversed().toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    },
    async readFile(sessionId, fileId, signal) {
      const { client } = await sdk;
      const body = await client.files.download(sessionId, fileId, { signal });
      if (!(body instanceof Blob)) throw new Error(`Notte answered file ${fileId} of session ${sessionId} with no file body`);
      return new Uint8Array(await body.arrayBuffer());
    },
  };
}
