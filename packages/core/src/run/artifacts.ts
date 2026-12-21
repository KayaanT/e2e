import { createReadStream, mkdirSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buffer } from 'node:stream/consumers';
import { EngineError } from '../engine/contract.ts';
import type { SessionArtifacts } from '../engine/surface.ts';
import { ConfigurationError } from '../internal/errors.ts';
import { writeFileAtomic } from '../internal/atomic-write.ts';
import { joinInside } from '../internal/paths.ts';
import type { SecretLedger } from '../internal/redact.ts';
import type { ArtifactSink } from './client.ts';
import { redactsDownloads } from './secrecy.ts';

export function localArtifacts(dir: string, id: string, ledger: () => SecretLedger | undefined) {
  mkdirSync(dir, { recursive: true });
  const downloads = new AbortController();
  const scans: Promise<unknown>[] = [];
  let next = 0;
  const reference = () => `${id}:artifact:${next++}`;
  const sink: ArtifactSink = {
    dir,
    downloadSignal: downloads.signal,
    register(kind, relative, registration) {
      const file = artifactFile(dir, relative);
      if (kind === 'download' && !registration?.missing && registration?.redaction === undefined) {
        const scan = scanDownload(file, ledger());
        if (scan) scans.push(scan);
      }
      return reference();
    },
    link: reference,
  };
  return {
    sink,
    async settle() {
      downloads.abort();
      while (scans.length > 0) await Promise.all(scans.splice(0));
    },
  };
}

export function requireScreenshot(artifacts: SessionArtifacts, what: string): NonNullable<SessionArtifacts['screenshot']> {
  const { screenshot } = artifacts;
  if (screenshot === undefined) throw new ConfigurationError('UNSUPPORTED_CAPABILITY', `${what} needs screenshots, and the handle the engine opened declares no artifacts`);
  return screenshot;
}

export function artifactFile(dir: string, relativePath: string): string {
  const absolute = joinInside(dir, relativePath);
  if (absolute === undefined) {
    throw new EngineError('ENGINE_FAILURE', `artifact path is outside the attempt's artifact directory: ${JSON.stringify(relativePath)}`, { retryable: false });
  }
  return absolute;
}

function isTextLike(mediaType: string): boolean {
  return mediaType.startsWith('text/') || mediaType === 'application/json';
}

export async function writeNumberedArtifact(dir: string, relative: string, bytes: Uint8Array): Promise<string> {
  await mkdir(path.dirname(path.join(dir, relative)), { recursive: true });
  const extension = path.extname(relative);
  const stem = relative.slice(0, relative.length - extension.length);
  for (let copy = 1; ; copy += 1) {
    const taken = copy === 1 ? relative : `${stem}-${String(copy)}${extension}`;
    try {
      await writeFile(path.join(dir, taken), bytes, { flag: 'wx' });
      return taken;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
    }
  }
}

const MAX_LABEL_CHARS = 100;

export async function writeScreenshot(dir: string, label: string, bytes: Uint8Array): Promise<string> {
  return writeNumberedArtifact(dir, `${label.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, MAX_LABEL_CHARS)}.png`, bytes);
}

export async function redactDownloadBlob(relativePath: string, data: Blob, ledger: SecretLedger | undefined): Promise<{ readonly data: Blob; readonly redaction?: 'complete' | 'incomplete' }> {
  if (ledger === undefined || !isTextLike(mediaTypeFor(relativePath)) || !redactsDownloads(ledger)) return { data };
  if (!ledger.hasAppSecrets && data.size > MAX_PROVIDER_KEY_DOWNLOAD_BYTES) return { data, redaction: 'incomplete' };
  const bytes = await data.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { data, redaction: 'incomplete' };
  }
  const hasAppSecrets = ledger.hasAppSecrets;
  const redacted = ledger.redactFragments(text);
  return { data: redacted === text ? data : new Blob([redacted], { type: data.type }), redaction: hasAppSecrets ? 'complete' : 'incomplete' };
}

const MAX_PROVIDER_KEY_DOWNLOAD_BYTES = 16 * 1024 * 1024;

export function scanDownload(file: string, ledger: SecretLedger | undefined) {
  if (ledger && isTextLike(mediaTypeFor(file)) && redactsDownloads(ledger)) return redactDownload(file, ledger);
}

async function redactDownload(absolute: string, ledger: SecretLedger): Promise<'complete' | 'incomplete'> {
  try {
    let bytes: Buffer;
    if (ledger.hasAppSecrets) {
      bytes = await readFile(absolute);
    } else {
      if ((await stat(absolute)).size > MAX_PROVIDER_KEY_DOWNLOAD_BYTES) return 'incomplete';
      bytes = await buffer(createReadStream(absolute, { end: MAX_PROVIDER_KEY_DOWNLOAD_BYTES }));
      if (bytes.byteLength > MAX_PROVIDER_KEY_DOWNLOAD_BYTES) return 'incomplete';
    }
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const hasAppSecrets = ledger.hasAppSecrets;
    const redacted = ledger.redactFragments(text);
    if (redacted !== text) await writeFileAtomic(absolute, redacted);
    return hasAppSecrets ? 'complete' : 'incomplete';
  } catch {
    return 'incomplete';
  }
}

export function mediaTypeFor(relativePath: string): string {
  const name = relativePath.toLowerCase();
  for (const [extension, mediaType] of Object.entries(MEDIA_TYPES)) {
    if (name.endsWith(extension)) return mediaType;
  }
  return 'application/octet-stream';
}

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.zip': 'application/zip',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson',
  '.html': 'text/html',
  '.htm': 'text/html',
};
