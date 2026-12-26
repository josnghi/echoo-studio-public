import { afterEach, describe, expect, it } from 'vitest';
import { StudioMediaService } from '../../packages/application/src/media-tooling';
import type { ManagedAssetFilePort } from '../../packages/application/src/media-delivery';
import { MEDIA_PROBE_PROFILE_DIGEST } from '../../packages/domain/src/media-probe';
import { editorCanonical } from '../../packages/persistence/src/studio-editor';
import { commandFixture, seedEditorTake, type CommandFixture } from '../helpers/editor-commands';
import { editorFixtureDigest as digest, editorFixtureProbe } from '../helpers/editor';
import { FakeMediaTooling } from '../helpers/media-tooling';

/**
 * M07 2a production `generatedSource` registration: no caller probe, digest or path. The store is
 * reopened without `editorFixturesForTesting`, exactly as production composes it.
 */
const directory = 'D:\\Tools\\ffmpeg\\bin';
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

async function fixture() {
  const h = await commandFixture();
  cleanup.push(() => h.close());
  h.reopen({ editorFixturesForTesting: false });
  const tooling = new FakeMediaTooling();
  await tooling.check(directory);
  let configured: string | null = directory;
  let bytesDigest = digest;
  const opened: string[] = [];
  const files: ManagedAssetFilePort = {
    managedAssetPath: async (internal) => `D:\\EchooData\\m01-assets\\${internal}`,
    openManagedAsset: async (internal) => {
      opened.push(internal);
      return {
        size: 100,
        modifiedMs: 0,
        stream: () => {
          throw new Error('not streamed');
        },
        sha256: async () => bytesDigest,
        close: async () => undefined,
      };
    },
  };
  const service = () =>
    new StudioMediaService(
      { ffmpegBinDirectory: () => configured },
      tooling,
      { getAssetStorage: (id) => h.store.getAssetStorage(id) },
      files,
      h.store,
    );
  return {
    h,
    tooling,
    opened,
    service,
    unconfigure: () => (configured = null),
    replaceBytes: () => (bytesDigest = 'e'.repeat(64)),
  };
}
const request = (key: string, commandId = `register_${key}`) => ({
  schemaVersion: 1,
  commandId,
  id: `source_${key}`,
  expectedRevision: 0,
  actorKind: 'person',
  workspaceId: 'workspace',
  ownerId: 'owner',
  assetId: `take_${key}`,
});
async function refusedWithoutWrites(h: CommandFixture, call: () => Promise<unknown>, code: string) {
  const before = h.snapshot();
  await expect(call()).rejects.toMatchObject({ code });
  expect(h.snapshot()).toEqual(before);
}
function segment(h: CommandFixture, key: string, outPTS = '15360') {
  return h.store.editorCreate(
    {
      ...h.base,
      actorKind: 'person',
      kind: 'segment',
      commandId: `segment_${key}`,
      id: `segment_${key}`,
      ownerId: 'owner',
      sourceId: `source_${key}`,
      probeProfileDigest: MEDIA_PROBE_PROFILE_DIGEST,
      sha256: digest,
      inPTS: '0',
      outPTS,
      timebase: { num: 1, den: 15360 },
      streams: [0],
    },
    'corr',
  );
}

describe('M07 2a production generated-source registration', () => {
  it('registers from the ready adapter, persists the ffprobe document and is idempotent per asset and profile', async () => {
    const f = await fixture();
    seedEditorTake(f.h, 'one');
    const expected = f.tooling.recorded('cfr').probe!;
    const result = await f.service().registerGeneratedSource(request('one'), 'corr');
    expect(result).toEqual({
      schemaVersion: 1,
      sourceId: 'source_one',
      probeProfileDigest: MEDIA_PROBE_PROFILE_DIGEST,
      status: 'supported',
      created: 'source',
    });
    expect(
      f.h.db
        .prepare(
          'SELECT probe_profile_digest, source_digest, result_digest, tool_digest, status, evidence_kind, document_json FROM studio_media_probes WHERE source_id=?',
        )
        .all('source_one'),
    ).toEqual([
      {
        probe_profile_digest: MEDIA_PROBE_PROFILE_DIGEST,
        source_digest: digest,
        result_digest: expected.resultDigest,
        tool_digest: 'd'.repeat(64),
        status: 'supported',
        evidence_kind: 'ffprobe',
        document_json: editorCanonical(expected),
      },
    ]);
    expect(f.opened).toEqual(['fixture.mp4']);
    expect(f.tooling.calls.filter((c) => c.startsWith('probe:'))).toEqual([
      'probe:D:\\EchooData\\m01-assets\\fixture.mp4',
    ]);
    // Same asset, new command id: nothing is re-probed and nothing is written.
    const before = f.h.snapshot();
    expect(
      await f.service().registerGeneratedSource(request('one', 'register_again'), 'corr'),
    ).toMatchObject({ sourceId: 'source_one', created: 'none', status: 'supported' });
    expect(f.h.snapshot()).toEqual(before);
    expect(f.tooling.calls.filter((c) => c.startsWith('probe:'))).toHaveLength(1);
    // Positive control: exact range authoring on verified bounds commits.
    expect(segment(f.h, 'one')).toMatchObject({ kind: 'segment', id: 'segment_one' });
  });

  it('keeps the caller-supplied probe path test-only and fixture-only', async () => {
    const f = await fixture();
    seedEditorTake(f.h, 'two');
    const fixtureInput = {
      ...f.h.base,
      kind: 'generatedSource' as const,
      commandId: 'fixture_in_production',
      id: 'source_two',
      workspaceId: 'workspace',
      ownerId: 'owner',
      assetId: 'take_two',
      sha256: digest,
      probe: editorFixtureProbe(),
    };
    const before = f.h.snapshot();
    expect(() => f.h.store.editorCreate(fixtureInput, 'corr')).toThrowError(
      'EDITOR_FEATURE_UNSUPPORTED',
    );
    // Not even an ffprobe-shaped document is accepted from a caller.
    expect(() =>
      f.h.store.editorCreate({ ...fixtureInput, probe: f.tooling.recorded('cfr').probe! }, 'corr'),
    ).toThrowError('EDITOR_FEATURE_UNSUPPORTED');
    await expect(
      f.h.app.studioEditorCreate({ ...fixtureInput, actorKind: 'person' }),
    ).rejects.toMatchObject({ code: 'EDITOR_FEATURE_UNSUPPORTED' });
    expect(f.h.snapshot()).toEqual(before);
    // And the production entry refuses a fixture document.
    expect(() => f.h.store.editorRegisterProbedSource(fixtureInput, 'corr')).toThrowError(
      'EDITOR_FEATURE_UNSUPPORTED',
    );
    expect(f.h.snapshot()).toEqual(before);
  });

  it('persists an unsupported probe honestly and refuses range authoring with EDITOR_PROBE_UNSUPPORTED_TIMING', async () => {
    const f = await fixture();
    seedEditorTake(f.h, 'vfr');
    f.tooling.next = () => f.tooling.recorded('vfr');
    expect(await f.service().registerGeneratedSource(request('vfr'), 'corr')).toMatchObject({
      status: 'unsupported',
      created: 'source',
    });
    const stored = JSON.parse(
      String(
        f.h.db
          .prepare('SELECT document_json FROM studio_media_probes WHERE source_id=?')
          .get('source_vfr')!.document_json,
      ),
    ) as { unsupportedReason: string; streams: Array<{ endPTS: string | null }> };
    expect(stored.unsupportedReason).toBe('vfr');
    expect(stored.streams.every((s) => s.endPTS === null)).toBe(true);
    const before = f.h.snapshot();
    expect(() => segment(f.h, 'vfr')).toThrowError('EDITOR_PROBE_UNSUPPORTED_TIMING');
    expect(f.h.snapshot()).toEqual(before);
  });

  it('writes nothing for a tool failure, a changed binary, replaced bytes or missing tooling', async () => {
    const f = await fixture();
    seedEditorTake(f.h, 'three');
    f.tooling.next = () => ({ status: 'unsupported', reason: 'probe_timeout', probe: null });
    await refusedWithoutWrites(
      f.h,
      () => f.service().registerGeneratedSource(request('three'), 'corr'),
      'MEDIA_PROBE_FAILED',
    );
    f.tooling.next = () => f.tooling.recorded('cfr');
    f.tooling.changed = true;
    await refusedWithoutWrites(
      f.h,
      () => f.service().registerGeneratedSource(request('three'), 'corr'),
      'MEDIA_TOOLING_CHANGED',
    );
    // Stale until checked again: refused before any probe, still nothing written.
    f.tooling.changed = false;
    await refusedWithoutWrites(
      f.h,
      () => f.service().registerGeneratedSource(request('three'), 'corr'),
      'MEDIA_TOOLING_UNSUPPORTED',
    );
    await f.tooling.check(directory);
    const probes = f.tooling.calls.filter((c) => c.startsWith('probe:')).length;
    f.replaceBytes();
    await refusedWithoutWrites(
      f.h,
      () => f.service().registerGeneratedSource(request('three'), 'corr'),
      'MEDIA_ASSET_UNAVAILABLE',
    );
    expect(f.tooling.calls.filter((c) => c.startsWith('probe:'))).toHaveLength(probes);
    f.unconfigure();
    await refusedWithoutWrites(
      f.h,
      () => f.service().registerGeneratedSource(request('three'), 'corr'),
      'MEDIA_TOOLING_NOT_CONFIGURED',
    );
    await refusedWithoutWrites(
      f.h,
      () => f.service().registerGeneratedSource({ ...request('three'), sha256: digest }, 'corr'),
      'EDITOR_DOCUMENT_INVALID',
    );
  });
});
