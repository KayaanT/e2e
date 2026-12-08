/** Pipes the agent's MCP stdio to the test worker over its private loopback URL. */

import { request } from 'node:http';

const url = process.env['E2E_ACP_MCP_URL'];
if (url === undefined) throw new Error('The e2e MCP relay needs its worker URL');

/** Ends the relay without printing its private URL. */
function failed(): void {
  process.stderr.write('Could not connect to the e2e tool server\n');
  process.exitCode = 1;
}

request(url, { headers: { connection: 'Upgrade', upgrade: 'e2e-mcp-stdio' } })
  .once('response', (response) => {
    response.resume();
    failed();
  })
  .once('error', failed)
  .once('upgrade', (_response, socket, head) => {
    if (head.length > 0) socket.unshift(head);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => process.stdin.destroy());
    process.stdin.on('error', () => socket.destroy());
    process.stdout.on('error', () => socket.destroy());
    process.stdin.pipe(socket);
    socket.pipe(process.stdout);
  })
  .end();
