import { isUsableDebugPort } from '../../../packages/contracts/src/index';
import type { LiveExecutionRuntimeOptions } from './runtime';

/** One operator switch enables the complete live slice; safe resource bindings derive defaults. */
export function liveExecutionFromEnvironment(
  environment: NodeJS.ProcessEnv,
): LiveExecutionRuntimeOptions | undefined {
  if (environment.ECHOO_LIVE_ENABLED !== '1') return undefined;
  const port = Number(environment.ECHOO_CHROME_DEBUG_PORT ?? '9222');
  if (!isUsableDebugPort(port)) {
    throw new Error(
      'ECHOO_CHROME_DEBUG_PORT must name a valid port when ECHOO_LIVE_ENABLED=1. Start your own ' +
        'Chrome with --remote-debugging-port=<port>, sign in to Google there, and start Echoo ' +
        'Studio again. Echoo never opens a browser and never signs in for you.',
    );
  }
  return {
    enabled: true,
    chromeDebugPort: port,
    captureSettingsEvidence: environment.ECHOO_LIVE_CAPTURE_SETTINGS === '1',
    armComposerEvidence: environment.ECHOO_LIVE_ARM_COMPOSER === '1',
    composeUrl: environment.ECHOO_LIVE_COMPOSE_URL ?? 'https://labs.google/fx/tools/flow',
  };
}
