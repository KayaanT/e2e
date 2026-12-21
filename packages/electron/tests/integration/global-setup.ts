import type { TestProject } from 'vitest/node';
import { ensureFfmpeg } from '../../src/ffmpeg.ts';
import ensureElectron from './electron-binary.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    ffmpeg: string;
  }
}

export default async function setup(project: TestProject): Promise<void> {
  await ensureElectron();

  project.provide('ffmpeg', await ensureFfmpeg(process.env, new AbortController().signal));
}
