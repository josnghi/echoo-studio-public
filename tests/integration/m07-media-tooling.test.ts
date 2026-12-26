import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { startStudio } from '../../apps/control-plane/src/studio';
import {
  SystemSettingsError,
  SystemSettingsService,
  validateFfmpegDirectory,
} from '../../apps/control-plane/src/system-settings';
import { SqliteStore } from '../../packages/persistence/src/index';
import { loopbackOperations } from '../../packages/loopback-transport/src/contracts/index';
import type { RunningLoopbackServer } from '../../packages/loopback-transport/src/server/index';
import { FakeClock } from '../helpers/runtime';
import { FakeMediaTooling } from '../helpers/media-tooling';
import { PreviewStripCache } from '../../packages/adapters/src/preview-strip-cache';
import { rawLoopbackRequest } from '../helpers/studio';

// Current-head checks follow the shipped SQL files; historical prefix checks stay fixed.
const currentMigrationVersions = readdirSync(
  path.resolve(__dirname, '../../packages/persistence/migrations'),
)
  .filter((name) => /^\d{3}_.+\.sql$/u.test(name))
  .map((name) => Number(name.slice(0, 3)))
  .sort((a, b) => a - b);

const migrations = path.resolve(__dirname, '..', '..', 'packages', 'persistence', 'migrations');
const dirs: string[] = [];
const servers: RunningLoopbackServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temporary(prefix: string) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
/** The local routes' envelope, typed only as far as these assertions read it. */
type LocalBody = {
  error: { code: string };
  data: {
    state: string;
    ffmpegBinDirectory: string | null;
    revision: number;
    probe: { status: string } | null;
  } & Record<string, unknown>;
};
const clock = () => new FakeClock(new Date('2026-10-17T00:00:00.000Z'));
function settingsRows(file: string) {
  const db = new DatabaseSync(file);
  try {
    return {
      settings: db.prepare('SELECT * FROM system_settings').all(),
      audits: db.prepare('SELECT count(*) n FROM audit_events').get(),
    };
  } finally {
    db.close();
  }
}

describe('M07 2a migration 037 and the FFmpeg setting', () => {
  it('upgrades once from 036, leaves existing settings rows unchanged and reopens', () => {
    const root = temporary('echoo-037-');
    const before036 = path.join(root, 'migrations-036');
    mkdirSync(before036);
    for (const file of readdirSync(migrations).filter((f) => Number(f.slice(0, 3)) <= 36))
      copyFileSync(path.join(migrations, file), path.join(before036, file));
    const file = path.join(root, 'echoo.sqlite');
    const old = new SqliteStore(file, clock(), { migrationsDirectory: before036 });
    expect(old.migrationVersions().at(-1)).toBe(36);
    old.setSystemSettings(
      {
        providerLibraryReconEnabled: true,
        maxConcurrentJobs: 2,
        maxInFlightCredits: 1234,
        liveLaunchStaggerMs: 700,
        defaultMediaOutputParent: 'D:\\Media',
        expectedRevision: 1,
      },
      'corr_before_037',
    );
    old.close();
    const db = new DatabaseSync(file);
    const before = db.prepare('SELECT * FROM system_settings').get() as Record<string, unknown>;
    db.close();

    const upgraded = new SqliteStore(file, clock());
    expect(upgraded.migrationVersions()).toEqual(currentMigrationVersions);
    expect(upgraded.getSystemSettings()).toMatchObject({
      providerLibraryReconEnabled: true,
      maxConcurrentJobs: 2,
      maxInFlightCredits: 1234,
      liveLaunchStaggerMs: 700,
      defaultMediaOutputParent: 'D:\\Media',
      ffmpegBinDirectory: null,
      revision: 2,
    });
    upgraded.close();
    const reopened = new SqliteStore(file, clock());
    expect(reopened.migrationVersions()).toEqual(currentMigrationVersions);
    reopened.close();
    const check = new DatabaseSync(file);
    const after = check.prepare('SELECT * FROM system_settings').get() as Record<string, unknown>;
    // 046 adds only the headless switch, off for every existing settings row.
    expect({ ...after, ffmpeg_bin_directory: undefined, allow_headless_chrome: undefined }).toEqual(
      {
        ...before,
        ffmpeg_bin_directory: undefined,
        allow_headless_chrome: undefined,
      },
    );
    expect(after.allow_headless_chrome).toBe(0);
    expect(after.ffmpeg_bin_directory).toBeNull();
    expect(
      check.prepare('SELECT count(*) n FROM schema_migrations WHERE version = 37').get(),
    ).toEqual({ n: 1 });
    expect(() =>
      check.exec("UPDATE system_settings SET ffmpeg_bin_directory = 'ab' WHERE id = 1"),
    ).toThrow(/CHECK/u);
    check.close();
  });

  it('shares the settings revision with the complete write and never touches the other columns', () => {
    const root = temporary('echoo-037-cas-');
    const file = path.join(root, 'echoo.sqlite');
    const store = new SqliteStore(file, clock());
    const first = store.setMediaToolingDirectory(
      { ffmpegBinDirectory: 'D:\\Tools\\ffmpeg\\bin', expectedRevision: 1 },
      'corr_media',
    );
    expect(first).toMatchObject({
      ffmpegBinDirectory: 'D:\\Tools\\ffmpeg\\bin',
      revision: 2,
      maxConcurrentJobs: 1,
      liveLaunchStaggerMs: 500,
    });
    // The other section's complete write keeps the directory.
    const limits = store.setSystemSettings(
      {
        providerLibraryReconEnabled: false,
        maxConcurrentJobs: 3,
        maxInFlightCredits: 100000,
        liveLaunchStaggerMs: 500,
        defaultMediaOutputParent: null,
        expectedRevision: 2,
      },
      'corr_limits',
    );
    expect(limits).toMatchObject({ ffmpegBinDirectory: 'D:\\Tools\\ffmpeg\\bin', revision: 3 });
    const before = settingsRows(file);
    expect(() =>
      store.setMediaToolingDirectory(
        { ffmpegBinDirectory: null, expectedRevision: 2 },
        'corr_stale',
      ),
    ).toThrow(expect.objectContaining({ code: 'SYSTEM_SETTINGS_REVISION_CONFLICT' }));
    expect(() =>
      store.setMediaToolingDirectory(
        { ffmpegBinDirectory: 'D:\\x', expectedRevision: 3, extra: true } as never,
        'corr_shape',
      ),
    ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(settingsRows(file)).toEqual(before);
    // Unconfiguring is deliberate and returns to NULL.
    expect(
      store.setMediaToolingDirectory(
        { ffmpegBinDirectory: null, expectedRevision: 3 },
        'corr_clear',
      ),
    ).toMatchObject({ ffmpegBinDirectory: null, revision: 4 });
    store.close();
    // The audit names the change, never the path.
    const db = new DatabaseSync(file);
    const audits = db
      .prepare("SELECT * FROM audit_events WHERE operation = 'system_settings_media_tooling_set'")
      .all();
    db.close();
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits)).not.toContain('ffmpeg\\\\bin');
    expect(JSON.stringify(audits)).not.toContain('Tools');
  });

  it('accepts only a local absolute Windows directory and writes nothing for anything else', () => {
    const root = temporary('echoo-037-path-');
    const file = path.join(root, 'echoo.sqlite');
    const store = new SqliteStore(file, clock());
    const service = new SystemSettingsService(
      store,
      { stateRoot: root } as never,
      { pick: async () => ({ status: 'cancelled' }) } as never,
    );
    const before = settingsRows(file);
    for (const [value, code] of [
      ['\\\\server\\share\\ffmpeg', 'path_unc_refused'],
      ['//server/share/ffmpeg', 'path_unc_refused'],
      ['\\\\?\\D:\\ffmpeg', 'path_namespace_refused'],
      ['ffmpeg\\bin', 'path_not_absolute'],
      ['https://example.com/ffmpeg', 'path_not_absolute'],
      ['file:///D:/ffmpeg', 'path_not_absolute'],
      ['D:\\Tools\\..\\Windows', 'path_traversal'],
      ['D:\\Tools\\bin\u0007', 'path_control_character'],
      ['D:\\Tools\\CON', 'path_reserved_name'],
      ['D:\\Tools\\bin.', 'path_trailing_dot_or_space'],
      [`D:\\${'a'.repeat(240)}`, 'path_too_long'],
    ] as const) {
      expect(
        () => service.setMediaTooling({ ffmpegBinDirectory: value, expectedRevision: 1 }),
        value,
      ).toThrow(expect.objectContaining({ code }));
      expect(settingsRows(file), value).toEqual(before);
    }
    expect(() => service.setMediaTooling({ ffmpegBinDirectory: 'D:\\x' })).toThrow(
      SystemSettingsError,
    );
    expect(settingsRows(file)).toEqual(before);
    // Stored as typed, after normalization; an empty field is "not configured".
    expect(validateFfmpegDirectory('D:/Tools/ffmpeg/bin/')).toBe('D:\\Tools\\ffmpeg\\bin');
    expect(
      service.setMediaTooling({ ffmpegBinDirectory: 'D:/Tools/ffmpeg/bin/', expectedRevision: 1 })
        .ffmpegBinDirectory,
    ).toBe('D:\\Tools\\ffmpeg\\bin');
    expect(
      service.setMediaTooling({ ffmpegBinDirectory: '   ', expectedRevision: 2 })
        .ffmpegBinDirectory,
    ).toBeNull();
    store.close();
  });
});

describe('M07 2a browser-principal media routes', () => {
  async function studio() {
    const root = temporary('echoo-m07-media-');
    const webRoot = path.join(root, 'web');
    mkdirSync(webRoot);
    writeFileSync(path.join(webRoot, 'index.html'), '<!doctype html><title>t</title>');
    const tooling = new FakeMediaTooling();
    const access: string[] = [];
    const server = await startStudio({
      stateRoot: path.join(root, 'state'),
      webRoot,
      port: 0,
      worker: { pollMilliseconds: 5, leaseMilliseconds: 1_000 },
      adapter: { stepDelayMilliseconds: 1 },
      mediaToolingForTesting: tooling,
      mediaAccessForTesting: (operation) => access.push(operation),
    });
    servers.push(server);
    const session = await rawLoopbackRequest(server, { path: '/__echoo/ui/session' });
    const cookie = session.headers['set-cookie']?.[0]?.split(';', 1)[0] as string;
    const csrf = (JSON.parse(session.body) as { csrfToken: string }).csrfToken;
    const origin = `http://127.0.0.1:${String(server.port)}`;
    const authorized = { Cookie: cookie, Origin: origin, 'X-Echoo-CSRF': csrf };
    const local = (route: string, headers: Record<string, string>, input: unknown = {}) =>
      rawLoopbackRequest(server, {
        path: `/__echoo/local/v1/${route}`,
        method: 'POST',
        headers,
        body: JSON.stringify(input),
      }).then((r) => ({ status: r.status, body: JSON.parse(r.body) as LocalBody }));
    return {
      server,
      tooling,
      access,
      authorized,
      cookie,
      origin,
      local,
      stateRoot: path.join(root, 'state'),
    };
  }

  it('refuses the service principal and unauthenticated callers before any dispatch or write', async () => {
    const s = await studio();
    const file = path.join(s.stateRoot, 'echoo-studio.sqlite');
    const before = settingsRows(file);
    for (const route of [
      'media/status',
      'media/check',
      'media/source-info',
      'media/preview-strip',
      'system-settings/media-tooling-set',
    ]) {
      const bearer = await s.local(
        route,
        { ...s.authorized, Authorization: 'Bearer service-token' },
        { ffmpegBinDirectory: 'D:\\x', expectedRevision: 1 },
      );
      expect(bearer.status, route).toBe(403);
      expect(bearer.body.error.code).toBe('LOCAL_ACTION_PRINCIPAL_REJECTED');
      const noCsrf = await s.local(route, { Cookie: s.cookie, Origin: s.origin });
      expect(noCsrf.status, route).toBe(403);
      expect(noCsrf.body.error.code).toBe('LOCAL_ACTION_UNAUTHORIZED');
      const foreign = await s.local(route, { ...s.authorized, Origin: 'http://evil.example' });
      expect(foreign.status, route).toBe(403);
    }
    expect(s.access).toEqual([]);
    expect(s.tooling.calls).toEqual([]);
    expect(settingsRows(file)).toEqual(before);
    // None of it is on the operation surface the MCP service client can name.
    for (const name of loopbackOperations) expect(name).not.toMatch(/media|ffmpeg|probe|tooling/iu);
  });

  it('saves, checks and unconfigures the pair; not configured is honest and runs nothing', async () => {
    const s = await studio();
    const unconfigured = await s.local('media/status', s.authorized);
    expect(unconfigured.body.data).toMatchObject({
      state: 'not_configured',
      reason: 'not_configured',
      ffprobeVersion: null,
    });
    expect(s.tooling.calls).toEqual([]);
    const refused = await s.local('system-settings/media-tooling-set', s.authorized, {
      ffmpegBinDirectory: '\\\\nas\\ffmpeg',
      expectedRevision: 1,
    });
    expect(refused).toMatchObject({ status: 400, body: { error: { code: 'path_unc_refused' } } });
    const saved = await s.local('system-settings/media-tooling-set', s.authorized, {
      ffmpegBinDirectory: 'D:\\Tools\\ffmpeg\\bin',
      expectedRevision: 1,
    });
    expect(saved.body.data).toMatchObject({
      ffmpegBinDirectory: 'D:\\Tools\\ffmpeg\\bin',
      revision: 2,
    });
    const checked = await s.local('media/check', s.authorized);
    expect(checked.body.data).toEqual({
      contractVersion: 1,
      state: 'ready',
      reason: null,
      checkedAt: '2026-10-17T00:00:00.000Z',
      ffmpegVersion: '2026-10-15-git-fake',
      ffprobeVersion: '2026-10-15-git-fake',
      ffmpegShortHash: '111111111111',
      ffprobeShortHash: '222222222222',
      architecture: 'x64',
      licence: 'gpl_v3',
      encoderCount: 2,
      filterCount: 1,
      diagnostic: null,
    });
    expect(s.tooling.calls).toEqual(['check:D:\\Tools\\ffmpeg\\bin']);
    // The get view carries the directory; the media views never do.
    expect(JSON.stringify(checked.body)).not.toContain('Tools');
    const cleared = await s.local('system-settings/media-tooling-set', s.authorized, {
      ffmpegBinDirectory: null,
      expectedRevision: 2,
    });
    expect(cleared.body.data.ffmpegBinDirectory).toBeNull();
    expect((await s.local('media/check', s.authorized)).body.data.state).toBe('not_configured');
    // Every authorized call reached its handler exactly once, in order (the refused path included).
    expect(s.access).toEqual([
      'status',
      'media-tooling-set',
      'media-tooling-set',
      'check',
      'media-tooling-set',
      'check',
    ]);
  });

  it('serves preview-strip operations only to the browser and rejects traversal before file access', async () => {
    const s = await studio();
    const readyCaller = await s.local('media/preview-strip', s.authorized, {
      assetId: 'unknown_asset',
    });
    expect(readyCaller).toMatchObject({
      status: 200,
      body: { data: { status: 'unavailable', reason: 'unsupported_source' } },
    });
    const valid = `${'a'.repeat(64)}-${'b'.repeat(64)}-20.jpg`;
    const get = (name: string, headers: Record<string, string>) =>
      rawLoopbackRequest(s.server, { path: '/__echoo/ui/preview-strips/' + name, headers });
    expect((await get(valid, {})).status).toBe(401);
    expect(
      (await get(valid, { Cookie: s.cookie, Authorization: 'Bearer service-token' })).status,
    ).toBe(401);
    for (const name of [
      valid,
      '../other.jpg',
      '%2e%2e%2fother.jpg',
      'x.jpg',
      valid + '/x',
      valid.toUpperCase(),
    ]) {
      const result = await get(name, { Cookie: s.cookie });
      expect(result.status, name).toBe(404);
      expect(JSON.parse(result.body)).toMatchObject({ error: { code: 'NOT_FOUND' } });
    }
    const cache = new PreviewStripCache(s.stateRoot + '.runtime');
    await cache.write(
      valid.slice(0, -4),
      { tileWidth: 68, tileHeight: 120, tiles: [{ frameIndex: 0, pts: '0' }] },
      new Uint8Array([255, 216, 255, 217]),
    );
    const image = await get(valid, { Cookie: s.cookie });
    expect(image.status).toBe(200);
    expect(image.headers['content-type']).toBe('image/jpeg');
    expect(image.headers['cache-control']).toBe('private, max-age=31536000, immutable');
  });

  it('shows verified source details for a library video, and no bounds when unsupported or unconfigured', async () => {
    const s = await studio();
    const call = (operation: string, input: unknown) =>
      rawLoopbackRequest(s.server, {
        path: `/__echoo/api/v1/${operation}`,
        method: 'POST',
        headers: s.authorized,
        body: JSON.stringify({ contractVersion: 1, requestId: `corr_${operation}`, input }),
      });
    const workspace = await call('studioWorkspacesCreate', {
      name: 'Media',
      description: '',
      providerLink: null,
    });
    const projectId = (JSON.parse(workspace.body) as { data: { projectId: string } }).data
      .projectId;
    const video = Buffer.alloc(4096, 1);
    Buffer.from('000000186674797069736f6d', 'hex').copy(video);
    const upload = await rawLoopbackRequest(s.server, {
      path: '/__echoo/api/v1/studioProjectLibraryUploadBinary',
      method: 'POST',
      headers: {
        ...s.authorized,
        'X-Echoo-Request-Id': 'corr_upload',
        'X-Echoo-Project-Id': encodeURIComponent(projectId),
        'Content-Type': 'video/mp4',
        'X-Echoo-Label': 'clip',
        'X-Echoo-Kind': 'sample_video',
      },
      body: video,
    });
    const assetId = (JSON.parse(upload.body) as { data: { assetId: string } }).data.assetId;

    const unconfigured = await s.local('media/source-info', s.authorized, { assetId });
    expect(unconfigured.body.data).toMatchObject({
      assetId,
      mimeType: 'video/mp4',
      tooling: { state: 'not_configured' },
      probe: null,
    });
    await s.local('system-settings/media-tooling-set', s.authorized, {
      ffmpegBinDirectory: 'D:\\Tools\\ffmpeg\\bin',
      expectedRevision: 1,
    });
    const supported = await s.local('media/source-info', s.authorized, { assetId });
    expect(supported.body.data.probe).toMatchObject({
      status: 'supported',
      reason: null,
      containerDurationMicroseconds: '2000000',
      streams: [
        {
          index: 0,
          kind: 'video',
          codec: 'h264',
          fps: { num: 30, den: 1 },
          timebase: { num: 1, den: 15360 },
          originPTS: '0',
          endPTS: '30720',
          frameCount: 60,
          keyframeCount: 4,
          durationMicroseconds: '2000000',
        },
        {
          index: 1,
          kind: 'audio',
          originPTS: '0',
          endPTS: '96000',
          frameCount: null,
          durationMicroseconds: '2000000',
        },
      ],
    });
    // The probe ran on the contained asset file: one identity recheck, one probe, no caller path.
    expect(s.tooling.calls.filter((c) => c.startsWith('probe:'))).toHaveLength(1);
    expect(s.tooling.calls.find((c) => c.startsWith('probe:'))).toMatch(/m01-assets\\external\\/u);
    expect(JSON.stringify(supported.body)).not.toMatch(/m01-assets|[A-Za-z]:\\\\/u);

    // Same bytes and same verified pair: the cached result is reused, but identity is still rechecked.
    s.tooling.next = () => s.tooling.recorded('vfr');
    const cached = await s.local('media/source-info', s.authorized, { assetId });
    expect(cached.body.data.probe?.status).toBe('supported');
    expect(s.tooling.calls.filter((c) => c.startsWith('probe:'))).toHaveLength(1);
    expect(s.tooling.calls.at(-1)).toBe('verify:D:\\Tools\\ffmpeg\\bin');

    s.tooling.changed = true;
    const changed = await s.local('media/source-info', s.authorized, { assetId });
    expect(changed).toMatchObject({
      status: 400,
      body: { error: { code: 'MEDIA_TOOLING_CHANGED' } },
    });
    const stale = await s.local('media/source-info', s.authorized, { assetId });
    expect(stale.body.data).toMatchObject({
      tooling: { state: 'unsupported_build', reason: 'identity_changed' },
      probe: null,
    });

    for (const input of [
      { assetId: 'asset_unknown' },
      { assetId: '../x' },
      { path: 'D:\\x.mp4' },
    ]) {
      const refused = await s.local('media/source-info', s.authorized, input);
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(['NOT_FOUND', 'INVALID_INPUT']).toContain(refused.body.error.code);
    }
  });
});
