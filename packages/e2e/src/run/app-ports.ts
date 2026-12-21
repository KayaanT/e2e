import net from 'node:net';
import { assignPorts, type ResolvedConfig, type ResolvedTarget } from '../config/project.ts';
import { ConfigurationError, errorMessage } from '@e2e-dev/core/lib/internal/errors';

export async function allocateAppPorts<Config extends ResolvedConfig>(config: Config): Promise<Config> {
  return allocatePorts(config, config.targets);
}

export async function allocateTargetPorts<Config extends ResolvedConfig>(config: Config, target: ResolvedTarget): Promise<{ config: Config; target: ResolvedTarget }> {
  const allocated = await allocatePorts(config, [target]);
  return { config: allocated, target: allocated.targets.find((candidate) => candidate.name === target.name)! };
}

async function allocatePorts<Config extends ResolvedConfig>(config: Config, among: readonly ResolvedTarget[]): Promise<Config> {
  const pending = among.filter((target) => target.app.portRequest !== undefined && !Object.hasOwn(config.ports, target.name));
  if (pending.length === 0) return config;

  const reserved: net.Server[] = [];
  const ports: Record<string, number> = { ...config.ports };
  try {
    for (const { name, app } of pending) {
      const host = app.portRequest!.host;
      let server: net.Server;
      try {
        server = await reserve(host);
      } catch (cause) {
        throw new ConfigurationError(
          'INVALID_APP_URL',
          `target "${name}" asks for a free port on ${host}, which this machine cannot bind: ${errorMessage(cause)}`,
          { cause },
        );
      }
      reserved.push(server);
      ports[name] = portOf(server);
    }
  } finally {
    await Promise.all(reserved.map(release));
  }
  return assignPorts(config, ports);
}

function reserve(host: string): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host, () => resolve(server));
  });
}

function portOf(server: net.Server): number {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('a listening TCP server has an address with a port');
  }
  return address.port;
}

function release(server: net.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}
