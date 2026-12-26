import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startStudio } from '../../apps/control-plane/src/studio';
import {
  EchooApplication,
  HumanDecisionApplication,
  type ManagedAssetFilePort,
} from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import {
  startLoopbackServer,
  type RunningLoopbackServer,
} from '../../packages/loopback-transport/src/server/index';
import { rawLoopbackRequest } from '../helpers/studio';

/**
 * M07 2a seekable media delivery through the real loopback server (design §6): GET/HEAD, one byte
 * range, 206/416, strong ETag, If-Range, abort cleanup, id-only reads. Media is synthetic bytes.
 */
type Holder = { server: RunningLoopbackServer; root: string; stateRoot: string };
const holders: Holder[] = [];
afterEach(async () => {
  for (const holder of holders.splice(0)) {
    await holder.server.close();
    rmSync(holder.root, { recursive: true, force: true });
  }
});

async function studio(): Promise<Holder> {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-m07-delivery-'));
  const stateRoot = path.join(root, 'state');
  const webRoot = path.join(root, 'web');
  mkdirSync(webRoot, { recursive: true });
  writeFileSync(path.join(webRoot, 'index.html'), '<!doctype html><title>t</title>', 'utf8');
  const server = await startStudio({
    stateRoot,
    webRoot,
    port: 0,
    worker: { pollMilliseconds: 5, leaseMilliseconds: 1_000 },
    adapter: { stepDelayMilliseconds: 1 },
  });
  const holder = { server, root, stateRoot };
  holders.push(holder);
  return holder;
}

async function session(holder: Holder) {
  const response = await rawLoopbackRequest(holder.server, { path: '/__echoo/ui/session' });
  const cookie = response.headers['set-cookie']?.[0]?.split(';', 1)[0] as string;
  const csrf = (JSON.parse(response.body) as { csrfToken: string }).csrfToken;
  const origin = `http://127.0.0.1:${String(holder.server.port)}`;
  return {
    cookie,
    csrf,
    origin,
    authorized: { Cookie: cookie, Origin: origin, 'X-Echoo-CSRF': csrf },
  };
}

/** A synthetic MP4-signature payload with a position-dependent pattern, so ranges are checkable. */
function syntheticVideo(size: number): Buffer {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) % 251;
  Buffer.from('000000186674797069736f6d', 'hex').copy(bytes, 0);
  return bytes;
}
function syntheticPng(): Buffer {
  const bytes = Buffer.alloc(4096, 3);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes);
  return bytes;
}

async function upload(holder: Holder, bytes: Buffer, contentType: string, kind: string) {
  const { authorized } = await session(holder);
  const call = (operation: string, input: unknown) =>
    rawLoopbackRequest(holder.server, {
      path: `/__echoo/api/v1/${operation}`,
      method: 'POST',
      headers: authorized,
      body: JSON.stringify({ contractVersion: 1, requestId: `corr_${operation}`, input }),
    });
  const workspace = await call('studioWorkspacesCreate', {
    name: 'Delivery workspace',
    description: '',
    providerLink: null,
  });
  const projectId = (JSON.parse(workspace.body) as { data: { projectId: string } }).data.projectId;
  const response = await rawLoopbackRequest(holder.server, {
    path: '/__echoo/api/v1/studioProjectLibraryUploadBinary',
    method: 'POST',
    headers: {
      ...authorized,
      'X-Echoo-Request-Id': 'corr_upload',
      'X-Echoo-Project-Id': encodeURIComponent(projectId),
      'Content-Type': contentType,
      'X-Echoo-Label': encodeURIComponent('Synthetic'),
      'X-Echoo-Kind': encodeURIComponent(kind),
    },
    body: bytes,
  });
  expect(response.status).toBe(200);
  return (JSON.parse(response.body) as { data: { assetId: string; sha256: string } }).data;
}

/** Binary-safe request; the shared helper decodes bodies as UTF-8. */
function get(
  server: RunningLoopbackServer,
  pathname: string,
  headers: Record<string, string> = {},
  method = 'GET',
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: server.bindAddress,
        port: server.port,
        path: pathname,
        method,
        headers: { Host: `${server.bindAddress}:${String(server.port)}`, ...headers },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });
}

describe('M07 2a seekable media delivery', () => {
  it('serves GET/HEAD, a-b, a- and -n with exact bytes, a stable strong ETag and Accept-Ranges', async () => {
    const holder = await studio();
    const bytes = syntheticVideo(300_000);
    const { assetId, sha256 } = await upload(holder, bytes, 'video/mp4', 'sample_video');
    const { cookie } = await session(holder);
    const url = `/__echoo/ui/assets/${assetId}`;
    const etag = `"sha256-${sha256}"`;

    const full = await get(holder.server, url, { Cookie: cookie });
    expect(full.status).toBe(200);
    expect(full.body.equals(bytes)).toBe(true);
    expect(full.headers).toMatchObject({
      'content-type': 'video/mp4',
      'content-length': '300000',
      'accept-ranges': 'bytes',
      etag,
      'x-content-type-options': 'nosniff',
    });
    expect(full.headers['content-range']).toBeUndefined();

    const head = await get(holder.server, url, { Cookie: cookie }, 'HEAD');
    expect(head.status).toBe(200);
    expect(head.body.byteLength).toBe(0);
    expect(head.headers).toMatchObject({
      'content-length': '300000',
      etag,
      'accept-ranges': 'bytes',
    });

    for (const [range, start, end] of [
      ['bytes=0-1023', 0, 1023],
      ['bytes=299990-400000', 299990, 299999],
      ['bytes=150000-', 150000, 299999],
      ['bytes=-1000', 299000, 299999],
    ] as const) {
      const partial = await get(holder.server, url, { Cookie: cookie, Range: range });
      expect(partial.status, range).toBe(206);
      expect(partial.headers['content-range']).toBe(`bytes ${String(start)}-${String(end)}/300000`);
      expect(partial.headers['content-length']).toBe(String(end - start + 1));
      expect(partial.body.equals(bytes.subarray(start, end + 1)), range).toBe(true);
      expect(partial.headers.etag).toBe(etag);
    }
    const headRange = await get(
      holder.server,
      url,
      { Cookie: cookie, Range: 'bytes=10-19' },
      'HEAD',
    );
    expect(headRange.status).toBe(206);
    expect(headRange.headers['content-range']).toBe('bytes 10-19/300000');
    expect(headRange.body.byteLength).toBe(0);

    // ETag stability: the same bytes give the same validator on every request.
    const again = await get(holder.server, url, { Cookie: cookie, Range: 'bytes=0-0' });
    expect(again.headers.etag).toBe(etag);
  });

  it('answers 416 for unsatisfiable, malformed and multiple ranges, and honours If-Range', async () => {
    const holder = await studio();
    const bytes = syntheticVideo(50_000);
    const { assetId, sha256 } = await upload(holder, bytes, 'video/mp4', 'sample_video');
    const { cookie } = await session(holder);
    const url = `/__echoo/ui/assets/${assetId}`;
    for (const [range, code] of [
      ['bytes=50000-', 'MEDIA_RANGE_UNSATISFIABLE'],
      ['bytes=-0', 'MEDIA_RANGE_UNSATISFIABLE'],
      ['bytes=abc', 'MEDIA_RANGE_INVALID'],
      ['bytes=9-2', 'MEDIA_RANGE_INVALID'],
      ['items=0-1', 'MEDIA_RANGE_INVALID'],
      ['bytes=0-1,4-5', 'MEDIA_RANGE_INVALID'],
      ['bytes=0-99, 200-299', 'MEDIA_RANGE_INVALID'],
    ] as const) {
      const refused = await get(holder.server, url, { Cookie: cookie, Range: range });
      expect(refused.status, range).toBe(416);
      expect(refused.headers['content-range']).toBe('bytes */50000');
      expect(
        (JSON.parse(refused.body.toString('utf8')) as { error: { code: string } }).error.code,
      ).toBe(code);
    }
    const matching = await get(holder.server, url, {
      Cookie: cookie,
      Range: 'bytes=0-9',
      'If-Range': `"sha256-${sha256}"`,
    });
    expect(matching.status).toBe(206);
    expect(matching.body.equals(bytes.subarray(0, 10))).toBe(true);
    const stale = await get(holder.server, url, {
      Cookie: cookie,
      Range: 'bytes=0-9',
      'If-Range': `"sha256-${'0'.repeat(64)}"`,
    });
    expect(stale.status).toBe(200);
    expect(stale.body.equals(bytes)).toBe(true);
  });

  it('closes the file handle exactly once when the client aborts mid-body', async () => {
    // The real loopback server and application over an instrumented asset store: every handle the
    // port opens is counted, and so is every close and every stream destroyed by the abort.
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m07-abort-'));
    const store = new SqliteStore(path.join(root, 'echoo.sqlite'));
    const assets = new ManagedAssetStore(path.join(root, 'assets'));
    const counts = { opened: 0, closed: 0, destroyed: 0 };
    const instrumented: ManagedAssetFilePort = {
      managedAssetPath: (p) => assets.managedAssetPath(p),
      openManagedAsset: async (p) => {
        const handle = await assets.openManagedAsset(p);
        counts.opened += 1;
        return {
          ...handle,
          stream: (start, end) => {
            const stream = handle.stream(start, end);
            stream.once('close', () => (counts.destroyed += stream.destroyed ? 1 : 0));
            return stream;
          },
          close: async () => {
            counts.closed += 1;
            await handle.close();
          },
        };
      },
    };
    const app = new EchooApplication(store, assets, undefined, instrumented);
    const server = await startLoopbackServer({
      stateRoot: path.join(root, 'server'),
      webRoot: root,
      port: 0,
      initialize: () => ({
        services: app,
        decisions: new HumanDecisionApplication(store),
        close: async () => {
          store.close();
        },
      }),
    });
    try {
      const workspace = await app.studioWorkspacesCreate({
        name: 'Abort',
        description: '',
        providerLink: null,
      });
      const bytes = syntheticVideo(8 * 1024 * 1024);
      const { assetId } = await app.studioProjectLibraryUpload({
        projectId: workspace.projectId,
        mimeType: 'video/mp4',
        bytesBase64: bytes.toString('base64'),
        label: 'Abort',
        kind: 'sample_video',
      });
      const cookieResponse = await rawLoopbackRequest(server, { path: '/__echoo/ui/session' });
      const cookie = cookieResponse.headers['set-cookie']?.[0]?.split(';', 1)[0] as string;
      await new Promise<void>((resolve, reject) => {
        const request = http.request(
          {
            host: server.bindAddress,
            port: server.port,
            path: `/__echoo/ui/assets/${assetId}`,
            headers: { Host: `127.0.0.1:${String(server.port)}`, Cookie: cookie },
          },
          (response) => {
            response.once('data', () => {
              // Mid-body: the handle is open and not yet closed.
              expect(counts).toMatchObject({ opened: 1, closed: 0 });
              request.destroy();
              resolve();
            });
          },
        );
        request.on('error', (error) => {
          if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error);
        });
        request.end();
      });
      await vi.waitFor(() => expect(counts).toEqual({ opened: 1, closed: 1, destroyed: 1 }));
      // A completed request and a refused range also close exactly what they opened.
      expect(
        (await get(server, `/__echoo/ui/assets/${assetId}`, { Cookie: cookie, Range: 'bytes=0-9' }))
          .status,
      ).toBe(206);
      expect(
        (
          await get(server, `/__echoo/ui/assets/${assetId}`, {
            Cookie: cookie,
            Range: 'bytes=0-1,2-3',
          })
        ).status,
      ).toBe(416);
      expect(
        (await get(server, `/__echoo/ui/assets/${assetId}`, { Cookie: cookie }, 'HEAD')).status,
      ).toBe(200);
      await vi.waitFor(() => expect(counts.closed).toBe(counts.opened));
      expect(counts.opened).toBe(4);
    } finally {
      await server.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses traversal, unknown ids, a missing session and replaced bytes, opening nothing', async () => {
    const holder = await studio();
    const bytes = syntheticVideo(20_000);
    const { assetId } = await upload(holder, bytes, 'video/mp4', 'sample_video');
    const { cookie } = await session(holder);
    for (const attempt of [
      '..%2F..%2Fecho-studio.sqlite',
      '%2e%2e%5c%2e%2e%5cecho-studio.sqlite',
      'a%2Fb',
      '..',
      'C%3A%5CWindows%5Cwin.ini',
      `${assetId}%00`,
      'asset_unknown',
    ]) {
      const refused = await get(holder.server, `/__echoo/ui/assets/${attempt}`, { Cookie: cookie });
      expect(refused.status, attempt).toBe(404);
      expect(JSON.parse(refused.body.toString('utf8'))).toEqual({
        error: { code: 'NOT_FOUND', message: 'Not found' },
      });
    }
    const anonymous = await get(holder.server, `/__echoo/ui/assets/${assetId}`);
    expect(anonymous.status).toBe(401);
    const post = await get(
      holder.server,
      `/__echoo/ui/assets/${assetId}`,
      { Cookie: cookie },
      'POST',
    );
    expect(post.status).toBe(404);

    // Replace the stored bytes behind the row: the digest no longer matches and nothing is served.
    const db = new DatabaseSync(path.join(holder.stateRoot, 'echoo-studio.sqlite'));
    const row = db
      .prepare('SELECT internal_relative_path FROM external_managed_assets WHERE id=?')
      .get(assetId) as { internal_relative_path: string };
    db.close();
    const file = path.join(holder.stateRoot, 'm01-assets', row.internal_relative_path);
    const tampered = Buffer.from(bytes);
    tampered[100] = (tampered[100]! + 1) % 256;
    writeFileSync(file, tampered);
    const replaced = await get(holder.server, `/__echoo/ui/assets/${assetId}`, {
      Cookie: cookie,
      Range: 'bytes=0-9',
    });
    expect(replaced.status).toBe(404);
    expect(JSON.parse(replaced.body.toString('utf8'))).toEqual({
      error: { code: 'MEDIA_ASSET_UNAVAILABLE', message: 'Not found' },
    });
  });

  it('keeps existing image delivery: same URL identity, full body, same type and length', async () => {
    const holder = await studio();
    const png = syntheticPng();
    const { assetId } = await upload(holder, png, 'image/png', 'product');
    const { cookie } = await session(holder);
    const image = await get(holder.server, `/__echoo/ui/assets/${encodeURIComponent(assetId)}`, {
      Cookie: cookie,
    });
    expect(image.status).toBe(200);
    expect(image.body.equals(png)).toBe(true);
    expect(image.headers['content-type']).toBe('image/png');
    expect(image.headers['content-length']).toBe(String(png.byteLength));
    expect(image.headers['cache-control']).toBe('no-store');
  });
});
