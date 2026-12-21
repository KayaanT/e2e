import { statSync } from 'node:fs';
import path from 'node:path';
import { createFilesMatcher, createPathsMatcher, findTsconfig, parseTsconfig, type FileMatcher, type PathsMatcher, type TsConfigJson } from 'get-tsconfig';

export type CompilerOptions = TsConfigJson.CompilerOptions;

export interface ProjectTsconfig {
  readonly compilerOptions: CompilerOptions;
  readonly paths: PathsMatcher | null;
}

interface ReadTsconfig {
  readonly tsconfig: ProjectTsconfig;
  readonly includes: FileMatcher;
  readonly references: readonly string[];
}

export const WARNED_TSCONFIGS_ENV = 'E2E_WARNED_TSCONFIGS';

const warned = new Set((process.env[WARNED_TSCONFIGS_ENV] ?? '').split(path.delimiter).filter((file) => file !== ''));

export function warnedTsconfigs(): string {
  return [...warned].join(path.delimiter);
}

function referencedTsconfig(owner: string, reference: string): string {
  const target = path.resolve(path.dirname(owner), reference);
  return target.endsWith('.json') ? target : path.join(target, 'tsconfig.json');
}

export class ProjectView {
  private readonly nearest = new Map<string, string | undefined>();
  private readonly read = new Map<string, ReadTsconfig | undefined>();
  private readonly reads = new Map<string, string>();
  private readonly files: Map<string, boolean> | undefined;

  constructor(memoizeFiles: boolean) {
    this.files = memoizeFiles ? new Map() : undefined;
  }

  tsconfigFor(file: string): ProjectTsconfig | undefined {
    const directory = path.dirname(file);
    if (!this.nearest.has(directory)) this.nearest.set(directory, findTsconfig(directory, 'tsconfig.json', this.reads));
    const nearest = this.nearest.get(directory);
    const root = nearest === undefined ? undefined : this.readTsconfig(nearest);
    if (root === undefined || root.references.length === 0 || root.includes(file) !== undefined) return root?.tsconfig;
    const visited = new Set([nearest]);
    const find = (references: readonly string[]): ProjectTsconfig | undefined => {
      for (const reference of references) {
        if (visited.has(reference)) continue;
        visited.add(reference);
        const referenced = this.readTsconfig(reference);
        if (referenced === undefined) continue;
        if (referenced.includes(file) !== undefined) return referenced.tsconfig;
        const nested = find(referenced.references);
        if (nested !== undefined) return nested;
      }
      return undefined;
    };
    return find(root.references) ?? root.tsconfig;
  }

  private readTsconfig(tsconfigPath: string): ReadTsconfig | undefined {
    if (this.read.has(tsconfigPath)) return this.read.get(tsconfigPath);
    let read: ReadTsconfig | undefined;
    try {
      const result = { path: tsconfigPath, config: parseTsconfig(tsconfigPath, this.reads) };
      read = {
        tsconfig: { compilerOptions: result.config.compilerOptions ?? {}, paths: createPathsMatcher(result) },
        includes: createFilesMatcher(result),
        references: (result.config.references ?? []).map((reference) => referencedTsconfig(tsconfigPath, reference.path)),
      };
    } catch (cause) {
      if (!warned.has(tsconfigPath)) {
        warned.add(tsconfigPath);
        const reason = cause instanceof Error ? cause.message : String(cause);
        process.emitWarning(`e2e ignores ${tsconfigPath}, which it cannot read (${reason}): TypeScript compiles with default settings and no paths`);
      }
    }
    this.read.set(tsconfigPath, read);
    return read;
  }

  isFile(file: string): boolean {
    let known = this.files?.get(file);
    if (known === undefined) {
      known = statSync(file, { throwIfNoEntry: false })?.isFile() === true;
      this.files?.set(file, known);
    }
    return known;
  }
}

const views = new Map<string, ProjectView>();

export function projectView(graph: string | null): ProjectView {
  const key = graph ?? '';
  let view = views.get(key);
  if (view === undefined) {
    view = new ProjectView(graph !== null);
    views.set(key, view);
  }
  return view;
}
