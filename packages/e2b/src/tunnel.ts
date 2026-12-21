import { createServer, request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect as netConnect, type Socket } from 'node:net';
import { pipeline, type Duplex } from 'node:stream';
import { connect as tlsConnect } from 'node:tls';

const TRAFFIC_TOKEN_HEADER = 'e2b-traffic-access-token';

export interface TunnelTarget {
  readonly host: string;
  readonly trafficToken: string;
  readonly port?: number | undefined;
  readonly tls?: boolean | undefined;
}

export interface Tunnel {
  readonly url: string;
  close(): Promise<void>;
}

function forwardedHeaders(req: IncomingMessage, target: TunnelTarget): OutgoingHttpHeaders {
  const headers: OutgoingHttpHeaders = { ...req.headers, host: target.host, [TRAFFIC_TOKEN_HEADER]: target.trafficToken };
  delete headers['proxy-connection'];
  return headers;
}

function requestHead(req: IncomingMessage, target: TunnelTarget): string {
  const lines = [`${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/1.1`];
  for (const [name, value] of Object.entries(forwardedHeaders(req, target))) {
    for (const one of [value].flat()) {
      if (one !== undefined) lines.push(`${name}: ${one}`);
    }
  }
  return `${lines.join('\r\n')}\r\n\r\n`;
}

function addressedHere(req: IncomingMessage, port: number): boolean {
  return req.headers.host === `127.0.0.1:${port}` || req.headers.host === `localhost:${port}`;
}

function rewritable(answer: IncomingMessage): boolean {
  return answer.headers['content-encoding'] === undefined && /^application\/json\s*(;|$)/i.test(answer.headers['content-type'] ?? '');
}

function sendRewritten(answer: IncomingMessage, res: ServerResponse, publicOrigin: RegExp, url: string): void {
  const chunks: Buffer[] = [];
  answer.on('data', (chunk: Buffer) => chunks.push(chunk));
  answer.on('error', () => res.destroy());
  answer.on('end', () => {
    const body = Buffer.from(Buffer.concat(chunks).toString('utf8').replace(publicOrigin, url));
    const headers = { ...answer.headers, 'content-length': String(body.length) };
    delete headers['transfer-encoding'];
    res.writeHead(answer.statusCode ?? 502, headers);
    res.end(body);
  });
}

function relay(client: Duplex, upstream: Socket): void {
  client.pipe(upstream).pipe(client);
  upstream.on('error', () => client.destroy());
  client.on('error', () => upstream.destroy());
  upstream.on('close', () => client.destroy());
  client.on('close', () => upstream.destroy());
  client.on('end', () => upstream.destroy());
}

export async function openTunnel(target: TunnelTarget): Promise<Tunnel> {
  const secure = target.tls ?? true;
  const port = target.port ?? (secure ? 443 : 80);
  const publicOrigin = new RegExp(`https?://${target.host.replaceAll('.', '\\.')}(?::\\d+)?(?![\\w.:-])`, 'g');
  const sockets = new Set<Duplex>();
  const track = (socket: Duplex) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  };
  let local = 0;
  let url = '';

  const server = createServer((req, res) => {
    if (!addressedHere(req, local)) {
      res.writeHead(403).end();
      return;
    }
    const send = secure ? httpsRequest : httpRequest;
    const upstream = send({ host: target.host, port, servername: target.host, path: req.url ?? '/', method: req.method, headers: forwardedHeaders(req, target) }, (answer) => {
      if (rewritable(answer)) {
        sendRewritten(answer, res, publicOrigin, url);
        return;
      }
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      pipeline(answer, res, () => {});
    });
    res.once('close', () => {
      if (!res.writableFinished) upstream.destroy();
    });
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });

  server.on('upgrade', (req, client: Duplex, head: Buffer) => {
    track(client);
    client.on('error', () => client.destroy());
    if (!addressedHere(req, local)) {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const upstream: Socket = secure ? tlsConnect({ host: target.host, port, servername: target.host }) : netConnect(port, target.host);
    track(upstream);
    upstream.write(requestHead(req, target));
    if (head.length > 0) upstream.write(head);
    relay(client, upstream);
  });
  server.on('connection', track);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  server.unref();
  local = (server.address() as { port: number }).port;
  url = `http://127.0.0.1:${local}`;
  return {
    url,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
