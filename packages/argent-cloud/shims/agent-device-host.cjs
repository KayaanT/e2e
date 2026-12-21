'use strict';

const main = process.argv[1] || '';
const agentDevice = /[\\/]agent-device[\\/](?:dist|bin)[\\/]/.test(main);
const driver = /[\\/]argent-cloud[\\/](?:dist|src)[\\/]driver\.[jt]s$/.test(main);
if (process.platform !== 'darwin' && (agentDevice || driver)) {
  Object.defineProperty(process, 'platform', { value: 'darwin', writable: false, enumerable: true, configurable: true });
}
