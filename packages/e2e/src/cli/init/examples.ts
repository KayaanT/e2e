import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { USER_AGENT } from '@e2e-dev/core/lib/internal/client-identity';
import { packageVersion } from '@e2e-dev/core/lib/internal/package-version';
import { dependencyRange, recordedSiblingRange } from './versions.ts';

export interface ExamplePreset {
  readonly id: string;
  readonly label: string;
  readonly runsOn: string;
  readonly project: '.' | 'e2e';
  readonly script: string;
  readonly build: boolean;
}

export const EXAMPLES: readonly ExamplePreset[] = [
  { id: 'with-vite', label: 'Vite + React', runsOn: 'Chromium', project: '.', script: 'test:e2e', build: false },
  { id: 'with-next', label: 'Next.js', runsOn: 'Chromium', project: '.', script: 'test:e2e', build: false },
  { id: 'with-astro', label: 'Astro', runsOn: 'Chromium', project: '.', script: 'test:e2e', build: false },
  { id: 'with-angular', label: 'Angular', runsOn: 'Chromium', project: '.', script: 'test:e2e', build: false },
  { id: 'with-expo', label: 'Expo + React Native', runsOn: 'Chromium, iOS simulator, Android emulator', project: '.', script: 'test:e2e:web', build: false },
  { id: 'with-swiftui', label: 'SwiftUI', runsOn: 'iOS simulator, macOS', project: 'e2e', script: 'test:e2e:ios', build: true },
  { id: 'with-compose', label: 'Jetpack Compose', runsOn: 'Android emulator', project: 'e2e', script: 'test:e2e', build: true },
  { id: 'with-kotlin-multiplatform', label: 'Kotlin Multiplatform', runsOn: 'Android emulator, iOS simulator', project: 'e2e', script: 'test:e2e:android', build: true },
  { id: 'with-flutter', label: 'Flutter', runsOn: 'Android emulator, iOS simulator', project: 'e2e', script: 'test:e2e:android', build: true },
  { id: 'with-maui', label: '.NET MAUI', runsOn: 'Android emulator, iOS simulator', project: 'e2e', script: 'test:e2e:android', build: true },
  { id: 'with-electron', label: 'Electron', runsOn: 'macOS, Windows, Linux', project: '.', script: 'test:e2e', build: false },
];

export function findExample(name: string): ExamplePreset | undefined {
  const id = name.startsWith('with-') ? name : `with-${name}`;
  return EXAMPLES.find((example) => example.id === id);
}

const REPOSITORY = 'e2e-inc/e2e';
const IGNORED_ENTRIES = new Set(['.git', '.DS_Store', 'Thumbs.db']);
const IDLE_TIMEOUT_MS = 30_000;

export function isEmptyDirectory(dir: string): boolean {
  return !existsSync(dir) || readdirSync(dir).every((entry) => IGNORED_ENTRIES.has(entry));
}

export class ExampleDownloadError extends Error {}

export class ExampleCopyCancelled extends Error {}

interface CopyOptions {
  readonly onFallback: (tag: string) => void;
  readonly signal?: AbortSignal;
}

export interface ExampleCopy {
  readonly ref: string;
  readonly remove: () => void;
}

export async function copyExample(example: ExamplePreset, destination: string, { onFallback, signal }: CopyOptions): Promise<ExampleCopy> {
  const created = !existsSync(destination);
  const written = new Set<string>();
  const remove = (): void => {
    if (created) {
      rmSync(destination, { recursive: true, force: true });
      return;
    }
    for (const entry of written) rmSync(path.join(destination, entry), { recursive: true, force: true });
  };

  const tag = `e2e@${packageVersion(import.meta.url, '../../../package.json', '0.0.0')}`;
  const controller = new AbortController();
  const cancelled = new ExampleCopyCancelled('the example download was cancelled');
  const onAbort = (): void => controller.abort(cancelled);
  if (signal?.aborted === true) onAbort();
  signal?.addEventListener('abort', onAbort, { once: true });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const stillMoving = (): void => {
    clearTimeout(timeout);
    timeout = setTimeout(
      () => controller.abort(new ExampleDownloadError(`GitHub sent nothing for ${IDLE_TIMEOUT_MS / 1000} s`)),
      IDLE_TIMEOUT_MS,
    );
  };
  async function* watched(source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
    for await (const chunk of source) {
      stillMoving();
      yield chunk;
    }
  }
  stillMoving();
  try {
    let ref = tag;
    let response = await download(`refs/tags/${tag}`, controller.signal);
    if (response.status === 404) {
      onFallback(tag);
      ref = 'main';
      response = await download('refs/heads/main', controller.signal);
    }
    if (!response.ok || response.body === null) {
      throw new ExampleDownloadError(`GitHub answered ${response.status} for ${REPOSITORY}@${ref}`);
    }
    mkdirSync(destination, { recursive: true });
    const body = Readable.from(response.body);
    const gunzip = createGunzip();
    body.on('error', (cause) => gunzip.destroy(cause));
    let files: number;
    try {
      files = await extractFolder(watched(body.pipe(gunzip)), `examples/${example.id}/`, destination, (top) => written.add(top));
    } finally {
      gunzip.destroy();
      body.destroy();
    }
    if (files === 0) throw new ExampleDownloadError(`${REPOSITORY}@${ref} has no examples/${example.id}`);
    await adaptManifest(path.join(destination, example.project), packageName(destination, example));
    return { ref, remove };
  } catch (cause) {
    remove();
    if (cause instanceof ExampleDownloadError) throw cause;
    const reason: unknown = controller.signal.aborted ? controller.signal.reason : cause;
    if (reason instanceof ExampleDownloadError || reason instanceof ExampleCopyCancelled) throw reason;
    throw new ExampleDownloadError(reason instanceof Error ? reason.message : String(reason), { cause });
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
    controller.abort();
  }
}

function download(ref: string, signal: AbortSignal): Promise<Response> {
  const encoded = ref.split('/').map(encodeURIComponent).join('/');
  return fetch(`https://codeload.github.com/${REPOSITORY}/tar.gz/${encoded}`, { headers: { 'user-agent': USER_AGENT }, signal });
}

function packageName(destination: string, example: ExamplePreset): string | undefined {
  const base = path.basename(path.resolve(destination)).toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').replace(/^[._-]+/u, '');
  if (base === '') return undefined;
  return example.project === '.' ? base : `${base}-e2e`;
}

async function adaptManifest(projectDir: string, name: string | undefined): Promise<void> {
  if (!existsSync(path.join(projectDir, 'package.json'))) return;
  const { readPackage, serializePackage } = await import('./package.ts');
  const { manifest, original } = readPackage(projectDir);
  const runner = packageVersion(import.meta.url, '../../../package.json', '0.0.0');
  const runnerRange = runner === '0.0.0' ? undefined : dependencyRange(runner);
  const pin = (section: Readonly<Record<string, string>> | undefined) => section === undefined ? undefined : Object.fromEntries(
    Object.entries(section).map(([dependency, range]) => [
      dependency,
      (dependency === 'e2e' ? runnerRange : recordedSiblingRange(dependency)) ?? range,
    ]),
  );
  const dependencies = pin(manifest.dependencies);
  const devDependencies = pin(manifest.devDependencies);
  const adapted = {
    ...manifest,
    ...(name === undefined ? {} : { name }),
    ...(dependencies === undefined ? {} : { dependencies }),
    ...(devDependencies === undefined ? {} : { devDependencies }),
  };
  writeFileSync(path.join(projectDir, 'package.json'), serializePackage(adapted, original), 'utf8');
}

export async function extractFolder(
  source: AsyncIterable<Buffer>,
  folder: string,
  destination: string,
  onTopLevel: (entry: string) => void,
): Promise<number> {
  let files = 0;
  let inside = false;
  for await (const entry of readTar(source)) {
    const relative = entry.path.slice(entry.path.indexOf('/') + 1);
    if (!relative.startsWith(folder)) {
      if (inside) break;
      continue;
    }
    inside = true;
    const inner = relative.slice(folder.length).replace(/\/+$/u, '');
    if (inner === '') continue;
    const segments = inner.split('/');
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..') || path.isAbsolute(inner)) {
      throw new ExampleDownloadError(`the archive holds an unsafe path: ${entry.path}`);
    }
    onTopLevel(segments[0]!);
    const absolute = path.join(destination, ...segments);
    if (entry.type === 'directory') {
      mkdirSync(absolute, { recursive: true });
    } else if (entry.type === 'file') {
      mkdirSync(path.dirname(absolute), { recursive: true });
      writeFileSync(absolute, entry.data, { mode: (entry.mode & 0o111) === 0 ? 0o644 : 0o755 });
      files += 1;
    }
  }
  return files;
}

interface TarEntry {
  readonly path: string;
  readonly type: 'file' | 'directory' | 'other';
  readonly mode: number;
  readonly data: Buffer;
}

function tarEntryType(flag: string): TarEntry['type'] {
  if (flag === '0' || flag === '\0' || flag === '7') return 'file';
  return flag === '5' ? 'directory' : 'other';
}

const BLOCK = 512;

async function* readTar(source: AsyncIterable<Buffer>): AsyncGenerator<TarEntry> {
  const reader = new ByteReader(source[Symbol.asyncIterator]());
  let longName: string | undefined;
  while (true) {
    const header = await reader.read(BLOCK);
    if (header === undefined || header.every((byte) => byte === 0)) return;
    const size = octal(header.subarray(124, 136));
    const flag = String.fromCharCode(header[156] ?? 0);
    const padded = Math.ceil(size / BLOCK) * BLOCK;
    if (flag === 'x' || flag === 'L' || flag === 'g') {
      const body = await reader.read(padded);
      if (body === undefined) throw new ExampleDownloadError('the archive ended early');
      const content = body.subarray(0, size);
      if (flag === 'x') longName = paxPath(content) ?? longName;
      if (flag === 'L') longName = text(content);
      continue;
    }
    const name = longName ?? joinUstarName(text(header.subarray(345, 500)), text(header.subarray(0, 100)));
    longName = undefined;
    const type = tarEntryType(flag);
    let data = Buffer.alloc(0);
    if (type === 'file') {
      const body = await reader.read(padded);
      if (body === undefined) throw new ExampleDownloadError('the archive ended early');
      data = Buffer.from(body.subarray(0, size));
    } else if (!(await reader.skip(padded))) {
      throw new ExampleDownloadError('the archive ended early');
    }
    yield { path: name, type, mode: octal(header.subarray(100, 108)), data };
  }
}

function joinUstarName(prefix: string, name: string): string {
  return prefix === '' ? name : `${prefix}/${name}`;
}

function paxPath(content: Buffer): string | undefined {
  let offset = 0;
  while (offset < content.length) {
    const space = content.indexOf(0x20, offset);
    if (space === -1) return undefined;
    const length = Number.parseInt(content.subarray(offset, space).toString('utf8'), 10);
    if (!Number.isFinite(length) || length <= 0) return undefined;
    const record = content.subarray(space + 1, offset + length - 1).toString('utf8');
    if (record.startsWith('path=')) return record.slice('path='.length);
    offset += length;
  }
  return undefined;
}

function text(field: Buffer): string {
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? field.length : end).toString('utf8');
}

function octal(field: Buffer): number {
  const value = Number.parseInt(text(field).trim() || '0', 8);
  return Number.isFinite(value) ? value : 0;
}

class ByteReader {
  private chunks: Buffer[] = [];
  private length = 0;

  constructor(private readonly source: AsyncIterator<Buffer>) {}

  async read(size: number): Promise<Buffer | undefined> {
    if (!(await this.fill(size))) return undefined;
    const all = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks);
    const rest = all.subarray(size);
    this.chunks = rest.length > 0 ? [rest] : [];
    this.length = rest.length;
    return all.subarray(0, size);
  }

  async skip(size: number): Promise<boolean> {
    let remaining = size;
    while (remaining > 0) {
      if (this.length === 0 && !(await this.fill(1))) return false;
      const head = this.chunks[0]!;
      if (head.length <= remaining) {
        remaining -= head.length;
        this.length -= head.length;
        this.chunks.shift();
      } else {
        this.chunks[0] = head.subarray(remaining);
        this.length -= remaining;
        remaining = 0;
      }
    }
    return true;
  }

  private async fill(size: number): Promise<boolean> {
    while (this.length < size) {
      const next = await this.source.next();
      if (next.done === true) return false;
      this.chunks.push(next.value);
      this.length += next.value.length;
    }
    return true;
  }
}
