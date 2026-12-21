import { ensureElectronBinary } from '../../../src/executable.ts';

const [project] = process.argv.slice(2) as [string];
await ensureElectronBinary(project, undefined, process.env, (line) => console.log(line), new AbortController().signal);
