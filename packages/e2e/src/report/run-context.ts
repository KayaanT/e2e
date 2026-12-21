import os from 'node:os';
import { packageVersion } from '@e2e-dev/core/lib/internal/package-version';
import { onBun } from '../internal/runtime.ts';

export interface RunnerInfo {
  readonly name: 'e2e';
  readonly version: string;
}

export interface MachineInfo {
  /** Platform and kernel release, such as `darwin 25.0.0`. */
  readonly os: string;
  readonly arch: string;
  /** `node v24.1.0` or `bun v1.3.0`. */
  readonly runtime: string;
}

export function runnerInfo(): RunnerInfo {
  return { name: 'e2e', version: packageVersion(import.meta.url, '../../package.json', '0.0.0') };
}

export function machineInfo(): MachineInfo {
  return {
    os: `${os.platform()} ${os.release()}`,
    arch: os.arch(),
    runtime: onBun ? `bun v${process.versions['bun']}` : `node ${process.version}`,
  };
}
