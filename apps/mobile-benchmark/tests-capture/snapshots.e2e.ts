import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { MobileContext } from '@e2e-dev/mobile';
import { openScenario, test } from '../tests/fixtures.ts';

type Platform = 'ios' | 'android';

const HERE = import.meta.dirname;
const OUT = path.join(HERE, '../../../packages/mobile/tests/fixtures/snapshots');

function scenarios(): { name: string; platform?: Platform }[] {
  const source = readFileSync(path.join(HERE, '../src/examples.ts'), 'utf8');
  return [...source.matchAll(/\{\s*component: \w+,\s*name: "([^"]+)",[\s\S]*?\n {2}\}/g)].map((match) => {
    const platform = /platform: "(ios|android)"/.exec(match[0])?.[1] as Platform | undefined;
    return { name: match[1]!, ...(platform === undefined ? {} : { platform }) };
  });
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

interface Snapshot {
  readonly nodes: readonly { readonly type?: string; readonly label?: string; readonly value?: string }[];
  readonly viewport?: { readonly width: number; readonly height: number };
  readonly coordinates?: { readonly unit: string; readonly pixelDensity?: number };
  readonly truncated?: boolean;
  readonly appName?: string;
  readonly appBundleId?: string;
}

async function snapshot(context: MobileContext): Promise<Snapshot> {
  return context.unstable_raw.client.capture.snapshot({ interactiveOnly: false, forceFull: true });
}

async function settledSnapshot(context: MobileContext): Promise<Snapshot> {
  const shape = (snap: Snapshot) => JSON.stringify(snap.nodes.map((node) => [node.type, node.label, node.value]));
  let last = await snapshot(context);
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const next = await snapshot(context);
    if (shape(next) === shape(last)) return next;
    last = next;
  }
  return last;
}

function write(platform: Platform, name: string, snap: Snapshot): void {
  mkdirSync(path.join(OUT, platform), { recursive: true });
  const kept = {
    nodes: snap.nodes,
    ...(snap.viewport === undefined ? {} : { viewport: snap.viewport }),
    ...(snap.coordinates === undefined ? {} : { coordinates: snap.coordinates }),
    ...(snap.truncated === undefined ? {} : { truncated: snap.truncated }),
    ...(snap.appName === undefined ? {} : { appName: snap.appName }),
    ...(snap.appBundleId === undefined ? {} : { appBundleId: snap.appBundleId }),
  };
  writeFileSync(path.join(OUT, platform, `${name}.json`), `${JSON.stringify(kept, null, 2)}\n`);
}

for (const platform of ['ios', 'android'] as const) {
  test.describe(platform, () => {
    test('home list', { platforms: [platform] }, async ({ app, context }) => {
      await app.open();
      write(platform, 'home', await settledSnapshot(context));
    });
    for (const scenario of scenarios()) {
      if (scenario.platform !== undefined && scenario.platform !== platform) continue;
      test(scenario.name, { platforms: [platform] }, async ({ context }) => {
        await openScenario(context, scenario.name);
        write(platform, slug(scenario.name), await settledSnapshot(context));
      });
    }
  });
}
