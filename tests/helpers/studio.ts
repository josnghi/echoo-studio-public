import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startStudio, type StudioStartOptions } from '../../apps/control-plane/src/studio';
import type { HumanPresenceChannel } from '../../packages/contracts/src/index';
import type { RunningLoopbackServer } from '../../packages/loopback-transport/src/server/index';
import type { ProjectFolderPickerLauncher } from '../../apps/control-plane/src/project-folder-picker';

export type TestStudio = {
  root: string;
  stateRoot: string;
  webRoot: string;
  server: RunningLoopbackServer;
  cleanup(): Promise<void>;
};

export async function temporaryStudio(
  port = 0,
  options: {
    presenceChannel?: HumanPresenceChannel;
    folderPickerLauncher?: ProjectFolderPickerLauncher;
    runtimeAcl?: NonNullable<StudioStartOptions['runtimeAcl']>;
    systemSettingsAccessForTesting?: (operation: 'get' | 'set' | 'pick-folder') => void;
  } = {},
): Promise<TestStudio> {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-m02a-studio-'));
  const stateRoot = path.join(root, 'state');
  const webRoot = path.join(root, 'web');
  mkdirSync(webRoot, { recursive: true });
  writeFileSync(
    path.join(webRoot, 'index.html'),
    '<!doctype html><title>Echoo test UI</title>',
    'utf8',
  );
  writeFileSync(path.join(webRoot, 'app.js'), 'globalThis.__echooTest = true;', 'utf8');
  mkdirSync(path.join(webRoot, 'folder'));
  const server = await startStudio({
    stateRoot,
    webRoot,
    port,
    worker: { pollMilliseconds: 5, leaseMilliseconds: 1_000 },
    adapter: { stepDelayMilliseconds: 1 },
    ...(options.runtimeAcl ? { runtimeAcl: options.runtimeAcl } : {}),
    ...(options.presenceChannel ? { presenceChannel: options.presenceChannel } : {}),
    ...(options.folderPickerLauncher ? { folderPickerLauncher: options.folderPickerLauncher } : {}),
    ...(options.systemSettingsAccessForTesting
      ? { systemSettingsAccessForTesting: options.systemSettingsAccessForTesting }
      : {}),
  });
  return {
    root,
    stateRoot,
    webRoot,
    server,
    cleanup: async () => {
      await server.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/**
 * Uploads a deliberately oversized body. Unlike {@link rawLoopbackRequest} this tolerates the
 * server refusing and closing the connection mid-upload, which is the behavior under test: the
 * rejection response must still arrive even though the write side is torn down.
 *
 * With `declareLength` the full size is advertised in `Content-Length`; without it the body is sent
 * chunked so the cap has to be enforced while streaming.
 */
export function rawOversizedLoopbackRequest(
  server: Pick<RunningLoopbackServer, 'bindAddress' | 'port'>,
  options: {
    path: string;
    headers?: Record<string, string>;
    chunk: string;
    repeat: number;
    declareLength: boolean;
  },
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let sawResponse = false;
    const totalBytes = Buffer.byteLength(options.chunk) * options.repeat;
    const request = http.request(
      {
        host: server.bindAddress,
        port: server.port,
        path: options.path,
        method: 'POST',
        headers: {
          Host: `${server.bindAddress}:${server.port}`,
          'Content-Type': 'application/json',
          ...(options.declareLength
            ? { 'Content-Length': totalBytes.toString() }
            : { 'Transfer-Encoding': 'chunked' }),
          ...(options.headers ?? {}),
        },
      },
      (response) => {
        sawResponse = true;
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (body += chunk));
        const finish = (): void => {
          if (settled) return;
          settled = true;
          resolve({ status: response.statusCode ?? 0, body });
        };
        response.once('end', finish);
        response.once('close', finish);
      },
    );
    request.on('error', (error) => {
      // A refused upload legitimately produces EPIPE/ECONNRESET on the write side, and that error
      // can arrive just before the rejection response is delivered. Give the response a moment to
      // land before treating the write failure as the outcome.
      if (settled || sawResponse) return;
      setTimeout(() => {
        if (settled || sawResponse) return;
        settled = true;
        reject(error);
      }, 1_000).unref();
    });
    let written = 0;
    const pump = (): void => {
      while (written < options.repeat) {
        if (settled || request.destroyed) return;
        written += 1;
        if (!request.write(options.chunk)) {
          request.once('drain', pump);
          return;
        }
      }
      request.end();
    };
    pump();
  });
}

export function rawLoopbackRequest(
  server: Pick<RunningLoopbackServer, 'bindAddress' | 'port'>,
  options: {
    path: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
  },
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: server.bindAddress,
        port: server.port,
        path: options.path,
        method: options.method ?? 'GET',
        headers: {
          Host: `${server.bindAddress}:${server.port}`,
          ...(options.body
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(options.body).toString(),
              }
            : {}),
          ...(options.headers ?? {}),
        },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (body += chunk));
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, body, headers: response.headers }),
        );
      },
    );
    request.on('error', reject);
    if (options.body) request.write(options.body);
    request.end();
  });
}
