import type { Detection, Framework } from '../frameworks.ts';
import { declares, DEV_SCRIPT, fixedPort, launchedCommands } from './scripts.ts';

const NAME = 'Vite';
const DOCS = '/reference/cli#vite-apps';
const DEFAULT_PORT = 5173;
const OTHER_COMMANDS = new Set(['build', 'preview', 'optimize']);
const VALUE_OPTIONS = new Set(['--host', '--port', '--open', '--base', '-l', '--logLevel', '-m', '--mode', '-d', '--debug', '-f', '--filter', '--configLoader', '--profile']);
const BOOLEAN_OPTIONS = new Set(['--clearScreen', '--cors', '--strictPort', '--force', '--experimentalBundle']);
const BACKEND_PLUGINS = ['laravel-vite-plugin', 'vite-plugin-symfony', 'vite-plugin-ruby', 'vite-plugin-rails'];
const BACKEND_FILES = ['artisan', 'manage.py'];
const HTTPS_PLUGINS = ['@vitejs/plugin-basic-ssl', 'vite-plugin-mkcert'];
const CONFIGS = ['vite.config.ts', 'vite.config.mts', 'vite.config.cts', 'vite.config.js', 'vite.config.mjs', 'vite.config.cjs'];
const CONFIG_PORT = /\bport\b(?:\s*:\s*([^,}\n]*))?/gu;
const CONFIG_HTTPS = /\bhttps\s*(?::(?!\/\/|\s*false\b)|[,}])/u;

export const vite: Framework = {
  claims: (manifest) => declares(manifest, 'vite'),

  detect({ manifest, readFile }): Detection {
    const unsupported = (reason: string): Detection => ({ kind: 'unsupported', framework: NAME, docs: DOCS, reason });
    const backend = BACKEND_PLUGINS.find((name) => declares(manifest, name)) ?? BACKEND_FILES.find((name) => readFile(name) !== undefined);
    if (backend !== undefined) return unsupported(`${backend} marks a backend that serves the app, and the Vite dev server serves its assets`);
    const configs = CONFIGS.flatMap((name) => {
      const text = readFile(name);
      return text === undefined ? [] : [{ name, code: withoutComments(text) }];
    });
    const https = HTTPS_PLUGINS.find((name) => declares(manifest, name)) ?? configs.find(({ code }) => CONFIG_HTTPS.test(code))?.name;
    if (https !== undefined) return unsupported(`${https} serves the Vite dev server over HTTPS`);
    const dev = manifest.scripts?.[DEV_SCRIPT];
    if (dev === undefined) return unsupported(`package.json has no ${DEV_SCRIPT} script`);
    const commands = launchedCommands(dev);
    const server = commands.findIndex((command) => command[0] === 'vite' && !OTHER_COMMANDS.has(command[1] ?? ''));
    const command = commands[server];
    if (command === undefined) return unsupported(`the ${DEV_SCRIPT} script does not start the Vite dev server`);
    const options = command[1] === 'dev' || command[1] === 'serve' ? command.slice(2) : command.slice(1);
    const end = options.indexOf('--');
    const args = end === -1 ? options : options.slice(0, end);
    if (args.some((word) => word === '-c' || word === '--config' || word.startsWith('--config='))) {
      return unsupported(`the ${DEV_SCRIPT} script names its own Vite config`);
    }
    const root = args.some((word, index) => !word.startsWith('-') && !isOptionValue(args[index - 1] ?? '', word));
    if (root || commands.slice(0, server).some((earlier) => earlier[0] === 'cd')) {
      return unsupported(`the ${DEV_SCRIPT} script serves another directory`);
    }
    const flag = portFlag(args);
    const port = flag === undefined ? DEFAULT_PORT : fixedPort(flag);
    if (port === undefined) return unsupported(`init cannot read a fixed port from the ${DEV_SCRIPT} script`);
    const config = flag === undefined ? configs.find(({ code }) => namesOtherPort(code, port))?.name : undefined;
    if (config !== undefined) return unsupported(`${config} sets a port other than ${port}`);
    return { kind: 'app', framework: NAME, docs: DOCS, url: `http://localhost:${port}`, dev: DEV_SCRIPT };
  },
};

function isOptionValue(option: string, word: string): boolean {
  return VALUE_OPTIONS.has(option) || (BOOLEAN_OPTIONS.has(option) && (word === 'true' || word === 'false'));
}

function portFlag(args: readonly string[]): string | undefined {
  for (const [index, word] of args.entries()) {
    if (word === '--port') return args[index + 1] ?? '';
    if (word.startsWith('--port=')) return word.slice('--port='.length);
  }
  return undefined;
}

function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//gu, ' ').replace(/(^|\s)\/\/.*$/gmu, '$1');
}

function namesOtherPort(code: string, port: number): boolean {
  return [...code.matchAll(CONFIG_PORT)].some((match) => match[1]?.trim() !== String(port));
}
