import { nextjs } from './frameworks/nextjs.ts';
import { vite } from './frameworks/vite.ts';

export interface FrameworkManifest {
  readonly dependencies?: Readonly<Record<string, string>> | undefined;
  readonly devDependencies?: Readonly<Record<string, string>> | undefined;
  readonly scripts?: Readonly<Record<string, string>> | undefined;
}

export interface Project {
  readonly manifest: FrameworkManifest;
  readonly readFile: (name: string) => string | undefined;
}

export interface FrameworkApp {
  readonly kind: 'app';
  readonly framework: string;
  readonly docs: string;
  readonly url: string;
  readonly dev: string;
  readonly production?: ProductionScripts;
}

interface UnsupportedFramework {
  readonly kind: 'unsupported';
  readonly framework: string;
  readonly docs: string;
  readonly reason: string;
}

export type Detection = FrameworkApp | UnsupportedFramework;

export interface ProductionScripts {
  readonly build: string;
  readonly start: string;
}

export interface Framework {
  claims(manifest: FrameworkManifest): boolean;
  detect(project: Project): Detection;
  productionScripts?(manifest: FrameworkManifest): ProductionScripts | undefined;
}

const FRAMEWORKS: readonly Framework[] = [nextjs, vite];

function owner(manifest: FrameworkManifest): Framework | undefined {
  return FRAMEWORKS.find((framework) => framework.claims(manifest));
}

export function detectFramework(project: Project): Detection | undefined {
  return owner(project.manifest)?.detect(project);
}

export function productionScripts(manifest: FrameworkManifest): ProductionScripts | undefined {
  return owner(manifest)?.productionScripts?.(manifest);
}
