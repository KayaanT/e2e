import type { ConnectOptions, Machine } from 'smolmachines';

const LOCAL: ConnectOptions = { target: 'local', handleSignals: false };
const LOCAL_CONNECT: ConnectOptions = { ...LOCAL, waitForPorts: false };

export interface Port {
  readonly host: number;
  readonly guest: number;
}

export interface SmolMachineParams {
  readonly name: string;
  readonly image: string;
  readonly cpus: number;
  readonly memoryMb: number;
  readonly port: Port;
  readonly labels: Readonly<Record<string, string>>;
  readonly persistent: boolean;
  readonly mount?: { readonly source: string; readonly target: string } | undefined;
}

export interface SmolMachine {
  readonly name: string;
  shell(script: string, signal?: AbortSignal): Promise<void>;
  branch(name: string, port: Port): Promise<SmolMachine>;
}

export interface SmolMachines {
  create(params: SmolMachineParams): Promise<SmolMachine>;
  delete(name: string): Promise<boolean>;
  list(): Promise<string[]>;
  readFile(name: string, file: string): Promise<Uint8Array>;
}

function wrap(machine: Machine, handles: Map<string, Machine>): SmolMachine {
  handles.set(machine.name, machine);
  return {
    name: machine.name,
    async shell(script, signal) {
      const result = await machine.exec(['sh', '-c', script], signal === undefined ? undefined : { signal });
      if (result.exitCode !== 0) {
        const detail = (result.stderr.trim() || result.stdout.trim()).split('\n').slice(-5).join('; ');
        throw new Error(`machine ${machine.name}: command exited ${result.exitCode}${detail === '' ? '' : `: ${detail}`}`);
      }
    },
    branch: async (name, port) => wrap(await machine.branch(name, { ports: [{ ...port }] }), handles),
  };
}

function isNotFound(cause: unknown): boolean {
  return cause instanceof Error && /not found|no such machine|does not exist/i.test(cause.message);
}

async function createWithDatabaseRetry(create: () => Promise<Machine>): Promise<Machine> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await create();
    } catch (cause) {
      if (attempt >= 3 || !(cause instanceof Error && /configure pragmas: database is locked/i.test(cause.message))) throw cause;
      await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** attempt));
    }
  }
}

export function smolMachines(): SmolMachines {
  const loadSdk = () => import('smolmachines');
  const handles = new Map<string, Machine>();
  const attach = async (name: string): Promise<Machine> => handles.get(name) ?? (await loadSdk()).Machine.connect(name, LOCAL_CONNECT);
  return {
    async create(params) {
      const { Machine } = await loadSdk();
      return wrap(
        await createWithDatabaseRetry(() => Machine.create(
          {
            name: params.name,
            image: params.image,
            network: true,
            branchable: true,
            waitForPorts: false,
            ports: [{ ...params.port }],
            resources: { cpus: params.cpus, memoryMb: params.memoryMb },
            labels: { ...params.labels },
            persistent: params.persistent,
            ...(params.mount === undefined ? {} : { mounts: [{ ...params.mount, readOnly: true }] }),
          },
          LOCAL,
        )),
        handles,
      );
    },
    async delete(name) {
      try {
        await (await attach(name)).delete();
        return true;
      } catch (cause) {
        if (isNotFound(cause)) return false;
        throw cause;
      } finally {
        handles.delete(name);
      }
    },
    list: async () => (await (await loadSdk()).Machine.list(LOCAL)).map((machine) => machine.name),
    readFile: async (name, file) => new Uint8Array(await (await attach(name)).readFile(file)),
  };
}
