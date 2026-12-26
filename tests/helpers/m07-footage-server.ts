import { startStudio } from '../../apps/control-plane/src/studio';
import { SyntheticFootageTooling } from './m07-footage-tooling';
// Test-only child process. State is always the harness's disposable synthetic directory.
async function main() {
  const server = await startStudio({
    stateRoot: process.argv[2]!,
    webRoot: process.argv[3]!,
    port: Number(process.argv[4]),
    mediaToolingForTesting: new SyntheticFootageTooling(),
  });
  process.send?.({ port: server.port, pid: process.pid });
  process.on('message', (message) => {
    if (message === 'close') void server.close().then(() => process.exit(0));
  });
  process.once('disconnect', () => {
    void server.close().then(() => process.exit(0));
  });
}
void main();
