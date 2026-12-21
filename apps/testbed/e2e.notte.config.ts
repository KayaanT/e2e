import type { E2EConfig } from 'e2e';
import { web } from '@e2e-dev/web';
import { notte } from '@e2e-dev/notte';
import base from './e2e.config.ts';

const url = process.env['E2E_NOTTE_APP_URL'];
if (url === undefined || url === '') throw new Error('Set E2E_NOTTE_APP_URL to a public URL that serves the playground (a tunnel to `pnpm app`)');

export default {
  ...base,
  filters: [],
  targets: base.targets.map((target) => ({ ...target, name: 'notte', engine: web({ browser: notte() }), app: { url } })),
} satisfies E2EConfig;
