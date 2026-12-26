import path from 'node:path';

import { createRuntime } from '../../control-plane/src/runtime';

const testStateRoot = process.env.ECHOO_TEST_STATE_ROOT;
if (!testStateRoot) {
  throw new Error(
    'The standalone worker is test-only. Start Echoo Studio through the control-plane host instead.',
  );
}

const runtime = createRuntime({ stateRoot: path.resolve(testStateRoot) });
runtime.supervisor.start();

const stop = async (): Promise<void> => {
  await runtime.close();
  process.exitCode = 0;
};
const requestStop = (): void => {
  void stop().catch(() => {
    process.stderr.write('Echoo Studio worker shutdown failed safely.\n');
    process.exitCode = 1;
  });
};
process.once('SIGINT', requestStop);
process.once('SIGTERM', requestStop);
