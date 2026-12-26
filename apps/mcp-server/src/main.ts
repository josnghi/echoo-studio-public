import { LoopbackServiceClient } from '../../../packages/loopback-transport/src/service-client/index';
import {
  resolveEchooRoots,
  validateEchooDataRootForMcp,
} from '../../../packages/loopback-transport/src/bootstrap/index';
import { DISCOVERY_FILENAME } from '../../../packages/loopback-transport/src/contracts/index';
import { connectStdio, createMcpServer } from './server';

const roots = resolveEchooRoots({ modulePath: __dirname });
validateEchooDataRootForMcp(roots, DISCOVERY_FILENAME);
const server = createMcpServer(new LoopbackServiceClient({ runtimeRoot: roots.runtimeRoot }));

const shutdown = async (): Promise<void> => {
  process.exitCode = 0;
};
const requestShutdown = (): void => {
  void shutdown().catch(() => {
    process.stderr.write('Echoo Studio MCP shutdown failed safely.\n');
    process.exitCode = 1;
  });
};
process.once('SIGINT', requestShutdown);
process.once('SIGTERM', requestShutdown);

void connectStdio(server).catch(() => {
  process.stderr.write('Echoo Studio MCP failed to start.\n');
  process.exitCode = 1;
});
