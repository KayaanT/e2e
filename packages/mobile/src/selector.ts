import type { SnapshotNode } from 'agent-device';
import { listSelectorChainMatches, parseSelectorChain } from 'agent-device/selectors';
import { EngineError } from '@e2e-dev/core/engine';
import type { ProjectedNode } from './nodes.ts';
import type { MobilePlatform } from './options.ts';
import { message } from './errors.ts';

export type CompiledSelector = (entries: readonly ProjectedNode[]) => ProjectedNode[];

export function compileSelector(raw: string, platform: MobilePlatform): CompiledSelector {
  let chain: ReturnType<typeof parseSelectorChain>;
  try {
    chain = parseSelectorChain(raw);
  } catch (cause) {
    throw new EngineError('ENGINE_FAILURE', `invalid agent-device selector ${JSON.stringify(raw)}: ${message(cause)}`, {
      retryable: false,
      cause,
    });
  }
  return (entries) => {
    const byNode = new Map<object, ProjectedNode>(entries.map((entry) => [entry.raw, entry]));
    const nodes = entries.map((entry) => entry.raw as SnapshotNode);
    const matched = listSelectorChainMatches(nodes, chain, { platform })?.matchedNodes ?? [];
    return matched.flatMap((node) => byNode.get(node) ?? []);
  };
}
