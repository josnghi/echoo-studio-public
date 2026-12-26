import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  DISCOVERY_FILENAME,
  discoverySchema,
} from '../../packages/loopback-transport/src/contracts/index';
import { resolveEchooRoots } from '../../packages/loopback-transport/src/bootstrap/index';
import { kocFixture } from '../../packages/testkit/src/index';

async function waitForDiscovery(file: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('Built control plane exited before discovery');
    if (existsSync(file)) {
      const parsed = discoverySchema.safeParse(JSON.parse(readFileSync(file, 'utf8')) as unknown);
      if (parsed.success) return;
    }
    await delay(25);
  }
  throw new Error('Timed out waiting for valid control-plane discovery');
}

async function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Control plane did not shut down cleanly')),
      5_000,
    );
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function main(): Promise<void> {
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'echoo-mcp-smoke-'));
  const stateRoot = path.join(temporaryRoot, 'state');
  // Keep the synthetic smoke fixture's legacy and private runtime roots away from any real
  // per-user Echoo installation. The production resolver still derives both roots identically.
  const localAppData = path.join(temporaryRoot, 'local-app-data');
  const smokeEnvironment = {
    ...process.env,
    LOCALAPPDATA: localAppData,
    ECHOO_STATE_ROOT: stateRoot,
  };
  const discoveryPath = path.join(
    resolveEchooRoots({
      modulePath: path.resolve('dist/apps/control-plane/src/main.js'),
      environment: smokeEnvironment,
    }).runtimeRoot,
    DISCOVERY_FILENAME,
  );
  const controlPlane = fork(path.resolve('dist/apps/control-plane/src/main.js'), [], {
    cwd: process.cwd(),
    env: {
      ...smokeEnvironment,
      ECHOO_PORT: '0',
      ECHOO_WEB_ROOT: path.resolve('dist-web'),
    },
    silent: true,
  });
  let controlDiagnostics = '';
  controlPlane.stderr?.setEncoding('utf8');
  controlPlane.stderr?.on('data', (chunk: string) => (controlDiagnostics += chunk.slice(0, 2_000)));
  let client: Client | undefined;
  try {
    await waitForDiscovery(discoveryPath, controlPlane);
    const discovery = discoverySchema.parse(
      JSON.parse(readFileSync(discoveryPath, 'utf8')) as unknown,
    );
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve('dist/apps/mcp-server/src/main.js')],
      cwd: process.cwd(),
      env: { ...getDefaultEnvironment(), ...smokeEnvironment },
      stderr: 'pipe',
    });
    client = new Client({ name: 'echoo-m06-smoke', version: '0.6.0' });
    await client.connect(transport);
    const tools = await client.listTools();
    assert.equal(tools.tools.length, 11);
    assert.equal(
      tools.tools.find((tool) => tool.name === 'system_status')?.annotations?.readOnlyHint,
      true,
    );
    assert.equal(
      tools.tools.find((tool) => tool.name === 'projects_create')?.annotations?.readOnlyHint,
      false,
    );

    const status = await client.callTool({ name: 'system_status', arguments: {} });
    assert.equal(status.isError, undefined);
    assert.deepEqual((status.structuredContent as { data: unknown }).data, {
      contractVersion: 1,
      status: 'ready',
      milestone: 'M06',
      executionMode: 'live_provider_capable',
      liveProviderSupported: true,
      billableActionsSupported: true,
      networkProvidersEnabled: false,
      billableActionsEnabled: false,
      providerReadiness: [
        {
          providerId: 'google_flow',
          readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
        },
      ],
      approvalToolsExposed: false,
      databaseMigrations: [
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
        26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39,
      ],
    });
    const projectResult = await client.callTool({
      name: 'projects_create',
      arguments: { name: 'M06 STDIO smoke project' },
    });
    assert.equal(projectResult.isError, undefined);
    const project = (projectResult.structuredContent as { data: { id: string } }).data;
    const enqueueResult = await client.callTool({
      name: 'fake_jobs_enqueue',
      arguments: { workflow: kocFixture(project.id) },
    });
    assert.equal(enqueueResult.isError, undefined);
    const queued = (enqueueResult.structuredContent as { data: { id: string } }).data;
    let completed: { state: string; assetIds: string[] } | undefined;
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const result = await client.callTool({
        name: 'jobs_get_status',
        arguments: { jobId: queued.id },
      });
      completed = (result.structuredContent as { data: typeof completed }).data;
      if (completed?.state === 'succeeded') break;
      await delay(25);
    }
    assert.equal(completed?.state, 'succeeded');
    assert.equal(completed.assetIds.length, 1);
    const assetResult = await client.callTool({
      name: 'assets_get',
      arguments: { assetId: completed.assetIds[0] },
    });
    const asset = (
      assetResult.structuredContent as {
        data: { origin: string; resourceUri: string; mimeType: string };
      }
    ).data;
    assert.equal(asset.origin, 'synthetic_fake');
    assert.equal(asset.mimeType, 'application/json');
    assert.match(asset.resourceUri, /^echoo:\/\/assets\/asset_/u);
    assert.ok(discovery.runtimeInstanceId.startsWith('runtime_'));
    await client.close();
    client = undefined;
    controlPlane.send('echoo-test-shutdown');
    await waitForExit(controlPlane);
    assert.equal(existsSync(discoveryPath), false);
    process.stdout.write(
      'MCP STDIO smoke passed: 11 tools, M06 system truth, durable fake job, synthetic asset, and clean discovery shutdown.\n',
    );
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : 'unknown smoke error'}${controlDiagnostics ? `; control diagnostics: ${controlDiagnostics}` : ''}`,
      { cause: error },
    );
  } finally {
    await client?.close().catch(() => undefined);
    if (controlPlane.exitCode === null) controlPlane.kill();
    // Windows can report the WAL/SHM files busy for a few milliseconds after the owning process
    // exits. Node's bounded native retry keeps cleanup deterministic without masking a persistent
    // lock or leaking the temporary state root.
    rmSync(temporaryRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `MCP STDIO smoke failed: ${error instanceof Error ? error.message : 'unknown error'}\n`,
  );
  process.exitCode = 1;
});
