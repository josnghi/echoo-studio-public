import { CURRENT_MILESTONE } from '../../../packages/application/src/index';
import { resolveEchooRoots } from '../../../packages/loopback-transport/src/bootstrap/index';
import { liveExecutionFromEnvironment } from './live-config';
import { startStudio } from './studio';
import { startupFailureReport } from './startup-report';

/**
 * The live provider slice, read from the environment, off unless explicitly turned on (D-087,
 * D-093).
 *
 * Returning `undefined` rather than a disabled configuration is the point: a runtime started
 * without these variables has no live application service, no live worker, and no live supervisor —
 * absent rather than idle.
 *
 * `ECHOO_CHROME_DEBUG_PORT` may override the conventional port used by the operator's Chrome. Since M04B Echoo
 * does not open a browser and does not sign in: the person runs their own Chrome with remote
 * debugging, signs in to Google there through the ordinary flow, and Echoo works in one tab it opens
 * for itself. `ECHOO_LIVE_ENABLED=1` is the one switch; it derives port 9222 and the Flow compose
 * URL unless explicitly overridden. Echoo still never probes for or opens a browser.
 */
async function main(): Promise<void> {
  const roots = resolveEchooRoots({ modulePath: __dirname });
  const configuredPort = process.env.ECHOO_PORT;
  const port = configuredPort === undefined ? undefined : Number(configuredPort);
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65_535)) {
    throw new Error('ECHOO_PORT is invalid');
  }
  const liveExecution = liveExecutionFromEnvironment(process.env);
  const studio = await startStudio({
    stateRoot: roots.stateRoot,
    stateRootSource: roots.stateRootSource,
    runtimeRoot: roots.runtimeRoot,
    legacyRoot: roots.legacyRoot,
    ...(port === undefined ? {} : { port }),
    ...(process.env.ECHOO_WEB_ROOT ? { webRoot: process.env.ECHOO_WEB_ROOT } : {}),
    ...(liveExecution ? { liveExecution } : {}),
  });
  process.stdout.write(
    `Echoo Studio ${CURRENT_MILESTONE} ready at http://${studio.bindAddress}:${String(studio.port)} (${studio.runtimeInstanceId}).\n`,
  );
  if (liveExecution) {
    // Said out loud on the operator console, beside where presence codes appear. A process that can
    // spend the user's money should say so on the line it starts on.
    process.stdout.write(
      `Live provider slice ENABLED, attached to your Chrome on port ${String(liveExecution.chromeDebugPort)}. Real generations cost real credit.\n`,
    );
  }
  const shutdown = async (): Promise<void> => {
    await studio.close();
    if (process.connected) process.disconnect();
    process.exitCode = 0;
  };
  const requestShutdown = (): void => {
    void shutdown().catch(() => {
      process.stderr.write('Echoo Studio shutdown failed safely.\n');
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', requestShutdown);
  process.once('SIGTERM', requestShutdown);
  process.on('message', (message: unknown) => {
    if (message === 'echoo-test-shutdown') requestShutdown();
  });
}

void main().catch((error: unknown) => {
  process.stderr.write(startupFailureReport(error));
  process.exitCode = 1;
});
