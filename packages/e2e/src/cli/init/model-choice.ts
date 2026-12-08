/** The `e2e init` questions about who runs the agent steps: the provider, its endpoint, and its model. */

import * as clack from '@clack/prompts';
import { listModels, loadGateways } from './catalog.ts';
import { DEFAULT_ENDPOINT, GATEWAYS, takesEndpoint, takesModel, validateEndpoint, type GatewayPreset } from './gateways.ts';
import { isCancelled } from './prompts.ts';
import type { ScaffoldModel } from './scaffold.ts';

/** The gateway `--yes` picks; the choice is written into the config either way. */
export const DEFAULT_GATEWAY = 'vercel';

/** How many models the picker shows at once; typing narrows the rest. */
const VISIBLE_MODELS = 10;

interface ModelAnswers {
  /** A provider id, or `none`. */
  readonly gateway?: string | undefined;
  readonly endpoint?: string | undefined;
  readonly model?: string | undefined;
  /** Whether `--yes` answers what no flag did, with each provider's defaults. */
  readonly yes: boolean;
}

/**
 * Asks whatever `given` leaves open and returns the model to scaffold,
 * `undefined` for deterministic tests only, or the cancel symbol. The
 * provider is a visible choice, not a runner default: the config imports its
 * package and constructs the model.
 */
export async function chooseModel(given: ModelAnswers): Promise<ScaffoldModel | undefined | symbol> {
  // A flag names a provider this release ships; only the question offers the ones added since.
  const gateways = given.gateway === undefined ? await offeredGateways() : GATEWAYS;
  if (isCancelled(gateways)) return gateways;
  const id = given.gateway ?? await clack.select<string>({
    message: 'Which model for agent steps? No API key needed during setup.',
    initialValue: DEFAULT_GATEWAY,
    options: [
      ...gateways.map((gateway) => ({ value: gateway.id, label: gateway.label, hint: gateway.hint })),
      { value: 'none', label: 'Skip for now', hint: 'deterministic tests only; add a model later' },
    ],
  });
  if (isCancelled(id)) return id;
  const gateway = gateways.find((preset) => preset.id === id);
  if (gateway === undefined) {
    if (id !== 'none') throw new Error(`Unknown gateway ${id}; one of ${[...gateways.map((preset) => preset.id), 'none'].join(', ')}`);
    if (given.model !== undefined) clack.log.warn('Ignoring --model: no provider was chosen');
    return undefined;
  }

  let endpoint: string | undefined;
  if (takesEndpoint(gateway)) {
    const answer = given.endpoint ?? (given.yes ? DEFAULT_ENDPOINT : await clack.text({
      message: 'Base URL of the OpenAI-compatible API',
      placeholder: DEFAULT_ENDPOINT,
      validate: validateEndpoint,
    }));
    if (isCancelled(answer)) return answer;
    endpoint = answer.trim();
  }

  if (!takesModel(gateway)) {
    if (given.model !== undefined) clack.log.warn(`Ignoring --model: ${gateway.label} picks its own model; set it in e2e.config.ts`);
    return { gateway, ...(endpoint === undefined ? {} : { endpoint }) };
  }
  const model = given.model ?? (given.yes ? undefined : await pickModel(gateway));
  if (isCancelled(model)) return model;
  return { gateway, ...(endpoint === undefined ? {} : { endpoint }), ...(model === undefined ? {} : { model }) };
}

/** The providers to ask about, or the cancel symbol for a Ctrl-C while the list on `main` loads. */
async function offeredGateways(): Promise<readonly GatewayPreset[] | symbol> {
  // The spinner takes over SIGINT and SIGTERM while it spins; its cancel stops the download.
  const interrupt = new AbortController();
  const spinner = clack.spinner({ onCancel: () => interrupt.abort() });
  spinner.start('Loading providers');
  const gateways = await loadGateways(interrupt.signal);
  if (interrupt.signal.aborted) return clack.CANCEL_SYMBOL;
  spinner.clear();
  return gateways;
}

/**
 * The model picked from the provider's public listing, searchable by id or
 * name. Undefined, for the provider's default, when it publishes no listing
 * or the listing cannot be read.
 */
async function pickModel(gateway: GatewayPreset): Promise<string | undefined | symbol> {
  if (gateway.models === undefined) return undefined;
  // The spinner takes over SIGINT and SIGTERM while it spins; its cancel stops the download.
  const interrupt = new AbortController();
  const spinner = clack.spinner({ onCancel: () => interrupt.abort() });
  spinner.start(`Loading ${gateway.label} models`);
  let models: Awaited<ReturnType<typeof listModels>>;
  try {
    models = await listModels(gateway.models, interrupt.signal);
  } catch (cause) {
    if (interrupt.signal.aborted) return clack.CANCEL_SYMBOL;
    spinner.error(`Could not load the ${gateway.label} models (${cause instanceof Error ? cause.message : String(cause)}); using ${gateway.defaultModel}, change it in e2e.config.ts`);
    return undefined;
  }
  spinner.stop(`${gateway.label} serves ${models.length} models for agent steps`);
  if (models.length === 0) return undefined;
  // The default leads, so the list opens at its top with the newest models under it.
  const ordered = [...models.filter(({ id }) => id === gateway.defaultModel), ...models.filter(({ id }) => id !== gateway.defaultModel)];
  return clack.autocomplete<string>({
    message: 'Which model? Type to search, such as "claude sonnet".',
    options: ordered.map(({ id, name }) => ({ value: id, label: id, ...(name === undefined ? {} : { hint: name }) })),
    ...(ordered[0]?.id === gateway.defaultModel ? { initialValue: gateway.defaultModel } : {}),
    maxItems: VISIBLE_MODELS,
    filter: (search, option) => matchesEveryWord(search, `${option.value} ${option.hint ?? ''}`),
  });
}

/** Whether `text` holds every word of `search`, in any order and letter case, so `sonnet claude` finds `anthropic/claude-sonnet-5`. */
function matchesEveryWord(search: string, text: string): boolean {
  const haystack = text.toLowerCase();
  return search.toLowerCase().split(/\s+/u).every((word) => haystack.includes(word));
}
