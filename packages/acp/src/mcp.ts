import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable, type Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import type { McpServerStdio } from '@agentclientprotocol/sdk/unstable';
import type { StdioServerTransport as StdioTransport } from '@modelcontextprotocol/server/stdio';
import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server';

const STDIO_PROTOCOL = 'e2e-mcp-stdio';

const STDIO_RELAY = fileURLToPath(new URL('./mcp-stdio-relay.ts', import.meta.url)).replace(/\.ts$/, import.meta.url.endsWith('.ts') ? '.ts' : '.js');

export interface ToolResult {
  readonly text: string;
  readonly image?: { readonly data: string; readonly mimeType: string };
  readonly isError?: boolean;
}

export interface ServedTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: StandardSchemaWithJSON<Record<string, unknown>>;
  readonly readOnly: boolean;
  readonly openWorld: boolean;
  run(args: Record<string, unknown>): Promise<ToolResult>;
}

export interface ToolServer {
  readonly url: string;
  stdioConfig(): McpServerStdio;
  readonly failed: Promise<never>;
  close(): Promise<void>;
}

export async function serveTools(tools: readonly ServedTool[], name: string): Promise<ToolServer> {
  const [{ createMcpHandler, McpServer }, { serveStdio, StdioServerTransport }] = await Promise.all([
    import('@modelcontextprotocol/server'),
    import('@modelcontextprotocol/server/stdio'),
  ]);
  const route = `/${randomUUID()}/mcp`;
  const factory = () => {
    const server = new McpServer({ name, version: '1' }, { capabilities: { tools: {} } });
    for (const tool of tools) {
      server.registerTool(
        tool.name,
        {
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: { readOnlyHint: tool.readOnly, openWorldHint: tool.openWorld },
        },
        async (args: Record<string, unknown>) => {
          const result = await tool.run(args);
          return {
            content: [
              { type: 'text' as const, text: result.text },
              ...(result.image === undefined ? [] : [{ type: 'image' as const, ...result.image }]),
            ],
            ...(result.isError === true ? { isError: true } : {}),
          };
        },
      );
    }
    return server;
  };
  const handler = createMcpHandler(factory);
  let reportFailure: (error: unknown) => void;
  const failed = new Promise<never>((_, reject) => { reportFailure = reject; });
  failed.catch(() => undefined);
  const http = createServer((request, response) => {
    if (request.url !== route) {
      response.writeHead(404).end();
      return;
    }
    void forward(handler.fetch, request, response, error => reportFailure(error));
  });
  let stdioEnabled = false;
  const relays = new Map<Duplex, StdioTransport>();
  function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const accepted = stdioEnabled && request.url === route && request.headers.upgrade === STDIO_PROTOCOL;
    socket.on('error', (error: Error) => {
      if (accepted && !isDisconnect(error)) reportFailure(new Error(`step-tool stdio forwarding failed: ${error.message}`, { cause: error }));
      socket.destroy();
    });
    if (!accepted) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    socket.once('end', () => socket.end());
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: ${STDIO_PROTOCOL}\r\n\r\n`);
    if (head.length > 0) socket.unshift(head);
    const transport = new StdioServerTransport(socket, socket);
    serveStdio(factory, { transport });
    relays.set(socket, transport);
    socket.once('close', () => { relays.delete(socket); });
  }
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(0, '127.0.0.1', resolve);
  });
  const { port } = http.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}${route}`;
  return {
    url,
    stdioConfig() {
      if (!stdioEnabled) http.on('upgrade', upgrade);
      stdioEnabled = true;
      return { name, command: process.execPath, args: [STDIO_RELAY], env: [{ name: 'E2E_ACP_MCP_URL', value: url }] };
    },
    failed,
    close: async () => {
      stdioEnabled = false;
      const closed = new Promise<void>((resolve) => http.close(() => resolve()));
      const closing = [...relays].map(async ([socket, transport]) => {
        await transport.close();
        socket.destroy();
      });
      await Promise.all([handler.close(), ...closing]);
      http.closeAllConnections();
      await closed;
    },
  };
}

async function forward(
  fetch: (request: Request) => Promise<Response>,
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  reportFailure: (error: unknown) => void,
): Promise<void> {
  let sourceFailed = false;
  try {
    const headers = new Headers();
    for (const [key, value] of Object.entries(incoming.headers)) {
      if (typeof value === 'string') headers.set(key, value);
      else if (Array.isArray(value)) for (const item of value) headers.append(key, item);
    }
    const method = incoming.method ?? 'GET';
    const body = method === 'GET' || method === 'HEAD' ? undefined : await readAll(incoming);
    const response = await fetch(
      new Request(`http://127.0.0.1${incoming.url ?? '/'}`, { method, headers, ...(body === undefined ? {} : { body }) }),
    );
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body === null) {outgoing.end();}
    else {
      const source = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
      source.once('error', () => { sourceFailed = !outgoing.destroyed; });
      await pipeline(source, outgoing);
    }
  } catch (cause) {
    if (!sourceFailed && isDisconnect(cause) && (incoming.aborted || outgoing.destroyed)) return;
    if (!outgoing.headersSent) {
      outgoing.writeHead(500);
      outgoing.end('Internal server error');
    } else {outgoing.destroy();}
    const detail = cause instanceof Error ? cause.message : String(cause);
    reportFailure(new Error(`step-tool request forwarding failed: ${detail}`, { cause }));
  }
}

function isDisconnect(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  return error.code === 'ERR_STREAM_PREMATURE_CLOSE' || error.code === 'ECONNRESET' || error.code === 'EPIPE';
}

async function readAll(stream: IncomingMessage): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return new Uint8Array(Buffer.concat(chunks));
}
