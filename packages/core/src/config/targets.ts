import type { Engine } from '../engine/index.ts';
import type { ResolvedApp } from './app.ts';

export interface ResolvedTarget {
  readonly name: string;
  readonly platform: string;
  /** The engine that drives the target, as the config declared it. */
  readonly engine: Engine;
  readonly app: ResolvedApp;
}

export const TARGET_NAME_PATTERN = /^(?!\.+$)[A-Za-z0-9_.-]+$/;

export function targetName(target: { readonly name?: unknown }, platform: string): unknown {
  return target.name === undefined ? platform : target.name;
}
