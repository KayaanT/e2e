import type { BuiltinReporter, Reporter } from '../run-types.ts';
import { BUILTIN_REPORTERS } from './builtin-id.ts';
import { ctrf } from './ctrf.ts';
import { dot } from './dot.ts';
import { json } from './json.ts';
import { junit } from './junit.ts';
import { line } from './line.ts';
import { list } from './list.ts';
import { markdown } from './markdown.ts';

export const BUILTIN_REPORTER_LIST = `${BUILTIN_REPORTERS.slice(0, -1).join(', ')}, and ${BUILTIN_REPORTERS.at(-1)}`;

type Stream = 'stdout' | 'stderr';

const FACTORIES: Record<BuiltinReporter, (stream: Stream) => Reporter> = {
  list: (stream) => list({ stream }),
  dot: (stream) => dot({ stream }),
  line: (stream) => line({ stream }),
  json: () => json(),
  junit: () => junit(),
  markdown: () => markdown(),
  ctrf: () => ctrf(),
};

export function builtinReporter(id: BuiltinReporter, stream: Stream = 'stdout'): Reporter {
  return FACTORIES[id](stream);
}
