import {
  readdirSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ControlPlaneTransportError,
  type RuntimeDiscovery,
} from '../../packages/loopback-transport/src/contracts/index';
import {
  LoopbackServiceClient,
  serviceDiscoveryPath,
} from '../../packages/loopback-transport/src/service-client/index';
import { temporaryStudio } from '../helpers/studio';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

describe('loopback service client discovery, identity, and deadlines', () => {
  const cleanups: Array<() => void | Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  function temporaryRoot(): string {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-service-client-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
  }

  async function localServer(
    handler: http.RequestListener,
  ): Promise<{ server: http.Server; port: number }> {
    const server = http.createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.unshift(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Server address unavailable');
    return { server, port: address.port };
  }

  function writeDiscovery(
    stateRoot: string,
    port: number,
    overrides: Partial<RuntimeDiscovery> = {},
  ): RuntimeDiscovery {
    const runtimeDirectory = path.dirname(serviceDiscoveryPath(stateRoot));
    mkdirSync(runtimeDirectory, { recursive: true });
    const discovery: RuntimeDiscovery = {
      schemaVersion: 1,
      protocolVersion: 1,
      bindAddress: '127.0.0.1',
      port,
      runtimeInstanceId: 'runtime_11111111111111111111111111111111',
      processId: process.pid,
      startedAt: '2026-08-22T00:00:00.000Z',
      serviceToken: 'x'.repeat(43),
      ...overrides,
    };
    writeFileSync(serviceDiscoveryPath(stateRoot), JSON.stringify(discovery), 'utf8');
    return discovery;
  }

  it('implements the same services remotely and discovers only in the private runtime root', async () => {
    const holder = await temporaryStudio();
    cleanups.push(async () => {
      if (existsSync(holder.root)) await holder.cleanup();
    });
    expect(path.dirname(serviceDiscoveryPath(holder.stateRoot))).toBe(
      `${holder.stateRoot}.runtime`,
    );
    expect(
      serviceDiscoveryPath(holder.stateRoot).startsWith(`${holder.stateRoot}${path.sep}`),
    ).toBe(false);
    const client = new LoopbackServiceClient({ stateRoot: holder.stateRoot });
    expect(await client.systemStatus()).toMatchObject({
      milestone: 'M06',
      databaseMigrations: currentMigrationVersions,
    });
    const project = await client.projectsCreate('Remote service contract');
    expect(await client.projectsGet(project.id)).toEqual(project);
    expect(await client.projectsList()).toContainEqual(project);
    expect(existsSync(holder.server.discoveryPath)).toBe(true);
    await holder.server.close();
    expect(existsSync(holder.server.discoveryPath)).toBe(false);
    rmSync(holder.root, { recursive: true, force: true });
  });

  it('fails unavailable discovery within the local connect budget without leaking a path', async () => {
    const root = temporaryRoot();
    const started = Date.now();
    const client = new LoopbackServiceClient({ stateRoot: root, connectTimeoutMilliseconds: 50 });
    await expect(client.systemStatus()).rejects.toMatchObject({
      code: 'CONTROL_PLANE_UNAVAILABLE',
    });
    expect(Date.now() - started).toBeLessThan(750);
    try {
      await client.systemStatus();
    } catch (error) {
      expect((error as Error).message).not.toContain(root);
    }
  });

  it('distinguishes identity mismatch, malformed discovery, and protocol mismatch', async () => {
    const holder = await temporaryStudio();
    cleanups.push(holder.cleanup);
    const discovery = JSON.parse(
      readFileSync(holder.server.discoveryPath, 'utf8'),
    ) as RuntimeDiscovery;
    writeFileSync(
      holder.server.discoveryPath,
      JSON.stringify({
        ...discovery,
        runtimeInstanceId: 'runtime_22222222222222222222222222222222',
      }),
      'utf8',
    );
    await expect(
      new LoopbackServiceClient({ stateRoot: holder.stateRoot }).systemStatus(),
    ).rejects.toMatchObject({ code: 'CONTROL_PLANE_IDENTITY_MISMATCH' });
    writeFileSync(holder.server.discoveryPath, '{malformed', 'utf8');
    await expect(
      new LoopbackServiceClient({ stateRoot: holder.stateRoot }).systemStatus(),
    ).rejects.toMatchObject({ code: 'CONTROL_PLANE_UNAVAILABLE' });
    writeFileSync(
      holder.server.discoveryPath,
      JSON.stringify({ ...discovery, protocolVersion: 99 }),
      'utf8',
    );
    await expect(
      new LoopbackServiceClient({ stateRoot: holder.stateRoot }).systemStatus(),
    ).rejects.toMatchObject({ code: 'CONTROL_PLANE_PROTOCOL_MISMATCH' });
  });

  it('times out a hanging handshake and a hanging application request', async () => {
    const handshakeRoot = temporaryRoot();
    const hangingHandshake = await localServer(() => undefined);
    writeDiscovery(handshakeRoot, hangingHandshake.port);
    await expect(
      new LoopbackServiceClient({
        stateRoot: handshakeRoot,
        connectTimeoutMilliseconds: 50,
      }).systemStatus(),
    ).rejects.toMatchObject({ code: 'CONTROL_PLANE_TIMEOUT' });

    const requestRoot = temporaryRoot();
    const hangingRequest = await localServer((request, response) => {
      if (request.url === '/__echoo/handshake') {
        response.setHeader('Content-Type', 'application/json');
        response.end(
          JSON.stringify({
            protocolVersion: 1,
            runtimeInstanceId: 'runtime_11111111111111111111111111111111',
            readiness: 'ready',
          }),
        );
      }
    });
    writeDiscovery(requestRoot, hangingRequest.port);
    await expect(
      new LoopbackServiceClient({
        stateRoot: requestRoot,
        connectTimeoutMilliseconds: 100,
        requestTimeoutMilliseconds: 50,
      }).systemStatus(),
    ).rejects.toMatchObject({ code: 'CONTROL_PLANE_TIMEOUT' });
  });

  it('maps invalid responses and authorization failures safely', async () => {
    const root = temporaryRoot();
    const invalid = await localServer((request, response) => {
      if (request.url === '/__echoo/handshake') {
        response.end(
          JSON.stringify({
            protocolVersion: 1,
            runtimeInstanceId: 'runtime_11111111111111111111111111111111',
            readiness: 'ready',
          }),
        );
      } else response.end('C:\\private\\raw-response secret-token');
    });
    writeDiscovery(root, invalid.port);
    const client = new LoopbackServiceClient({ stateRoot: root });
    try {
      await client.systemStatus();
      throw new Error('Expected invalid response');
    } catch (error) {
      expect(error).toBeInstanceOf(ControlPlaneTransportError);
      expect(error).toMatchObject({ code: 'CONTROL_PLANE_RESPONSE_INVALID' });
      expect(JSON.stringify(error)).not.toMatch(/private|raw-response|secret-token/iu);
    }

    const holder = await temporaryStudio();
    cleanups.push(holder.cleanup);
    const discovery = JSON.parse(
      readFileSync(holder.server.discoveryPath, 'utf8'),
    ) as RuntimeDiscovery;
    writeFileSync(
      holder.server.discoveryPath,
      JSON.stringify({ ...discovery, serviceToken: 'z'.repeat(43) }),
      'utf8',
    );
    await expect(
      new LoopbackServiceClient({ stateRoot: holder.stateRoot }).systemStatus(),
    ).rejects.toMatchObject({ code: 'CONTROL_PLANE_UNAUTHORIZED' });
  });

  it('verifies identity once per process, and never replays a mutation after an ambiguous failure', async () => {
    const root = temporaryRoot();
    let handshakes = 0;
    let projectsCreateReceived = 0;
    let dropNextMutation = false;

    const stub = await localServer((request, response) => {
      if (request.url === '/__echoo/handshake') {
        handshakes += 1;
        response.setHeader('Content-Type', 'application/json');
        response.end(
          JSON.stringify({
            protocolVersion: 1,
            runtimeInstanceId: 'runtime_11111111111111111111111111111111',
            readiness: 'ready',
          }),
        );
        return;
      }
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => (raw += chunk));
      request.on('end', () => {
        const requestId = (JSON.parse(raw) as { requestId: string }).requestId;
        if (request.url === '/__echoo/api/v1/projectsCreate') {
          projectsCreateReceived += 1;
          if (dropNextMutation) {
            // The control plane received the mutation, then the connection died before any
            // response. From the client's side the outcome is genuinely unknown.
            response.destroy();
            return;
          }
        }
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ contractVersion: 1, requestId, ok: true, data: [] }));
      });
    });
    writeDiscovery(root, stub.port);

    const client = new LoopbackServiceClient({
      stateRoot: root,
      connectTimeoutMilliseconds: 500,
      requestTimeoutMilliseconds: 500,
    });
    await client.projectsList();
    await client.projectsList();
    await client.projectsList();
    expect(handshakes, 'identity should be verified once, not once per call').toBe(1);

    dropNextMutation = true;
    await expect(client.projectsCreate('Ambiguous mutation')).rejects.toMatchObject({
      code: 'CONTROL_PLANE_UNAVAILABLE',
    });
    expect(projectsCreateReceived, 'an ambiguous mutation must never be automatically resent').toBe(
      1,
    );

    // The ambiguous failure drops the cached identity, so the next call re-verifies.
    dropNextMutation = false;
    await client.projectsList();
    expect(handshakes, 'a failed call must invalidate the cached identity').toBe(2);
    expect(projectsCreateReceived, 'no retry may be issued later either').toBe(1);
  });

  it('re-verifies identity for a fresh client so a replaced runtime is still detected', async () => {
    const holder = await temporaryStudio();
    cleanups.push(holder.cleanup);
    const client = new LoopbackServiceClient({ stateRoot: holder.stateRoot });
    expect(await client.systemStatus()).toMatchObject({ milestone: 'M06' });

    const discovery = JSON.parse(
      readFileSync(holder.server.discoveryPath, 'utf8'),
    ) as RuntimeDiscovery;
    writeFileSync(
      holder.server.discoveryPath,
      JSON.stringify({
        ...discovery,
        runtimeInstanceId: 'runtime_33333333333333333333333333333333',
      }),
      'utf8',
    );
    await expect(
      new LoopbackServiceClient({ stateRoot: holder.stateRoot }).systemStatus(),
    ).rejects.toMatchObject({ code: 'CONTROL_PLANE_IDENTITY_MISMATCH' });
  });
});
