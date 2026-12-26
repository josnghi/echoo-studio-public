import { ownedChromeOptions } from '../helpers/chrome-broker';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { AttachedChromeSession } from '../../apps/browser-worker/src/attached-chrome-session';
import { SurfaceEvidenceStore } from '../../apps/browser-worker/src/surface-evidence';
import { defaultStateRoot } from '../../apps/control-plane/src/runtime';
import { isUsableDebugPort, type GenerationSettings } from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';

const enabled = process.env.ECHOO_LIVE_VIDEO_REFERENCE_OBSERVATION === '1';

function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required for the authorized video observation`);
  return value;
}

function debugPort(): number {
  const configured = Number(process.env.ECHOO_CHROME_DEBUG_PORT);
  if (!isUsableDebugPort(configured)) {
    throw new Error('ECHOO_CHROME_DEBUG_PORT must name the Product Owner-supplied Chrome port');
  }
  return configured;
}

function linkedProject(): {
  stateRoot: string;
  providerProjectId: string;
  providerProjectUrl: string;
} {
  const stateRoot = defaultStateRoot();
  const store = new SqliteStore(path.join(stateRoot, 'echoo-studio.sqlite'));
  try {
    const linked = store.listStudioProjects().flatMap((project) =>
      project.providerLink
        ? [
            {
              stateRoot,
              providerProjectId: project.providerLink.providerProjectId,
              providerProjectUrl: project.providerLink.providerProjectUrl,
            },
          ]
        : [],
    );
    expect(
      linked,
      'VIDEO-REF-01 requires exactly one already-linked observation project',
    ).toHaveLength(1);
    return linked[0]!;
  } finally {
    store.close();
  }
}

const settings: GenerationSettings = {
  mediaType: 'video',
  model: 'Omni 1.2 Flash',
  aspectRatio: '9:16',
  duration: '8s',
  resolution: '720p',
  batchCount: 1,
};

test.describe('VIDEO-REF-01 live provider observation', () => {
  test.skip(
    !enabled,
    'set ECHOO_LIVE_VIDEO_REFERENCE_OBSERVATION=1 for the authorized zero-submit pass',
  );
  test.setTimeout(10 * 60 * 1000);

  test('observes one synthetic video from picker through composer and grid without Create', async () => {
    const project = linkedProject();
    const fixturePath = requiredEnvironment('ECHOO_VIDEO_REFERENCE_FIXTURE');
    const bytes = readFileSync(fixturePath);
    // This gated live observation may be re-run after a provider-side consent dialog. A unique
    // provider-visible name lets the safety check attribute exactly this upload by the provider's
    // before/after identity delta; it never relies on the filename in production.
    const uploadName = `video_ref_01_observation_${Date.now().toString(36)}.mp4`;
    const session = new AttachedChromeSession(
      project.providerProjectUrl,
      debugPort(),
      new SurfaceEvidenceStore(project.stateRoot),
      ownedChromeOptions(project.stateRoot, debugPort()),
    );
    const observation = await session.observeReferenceSettlementReadOnly({
      files: [{ name: uploadName, mimeType: 'video/mp4', buffer: bytes }],
      settings,
      observationWindowMilliseconds: 120_000,
      sampleMilliseconds: 500,
    });

    const serialized = JSON.stringify(observation);
    process.stdout.write(
      `\n[echoo] VIDEO-REF-01 ${JSON.stringify({
        observationDate: new Date().toISOString(),
        providerProjectId: project.providerProjectId,
        fixture: { mimeType: 'video/mp4', sizeBytes: bytes.byteLength },
        observation,
      })}\n`,
    );
    expect(observation.settingsApplied).toBe(true);
    expect(observation.referenceAttachStage).toBeNull();
    expect(observation.referenceAttachCount).toBe(1);
    const reference = observation.references[0];
    expect(reference?.pickerIdentityResolvedMilliseconds).not.toBeNull();
    expect(reference?.chipConfirmedMilliseconds).not.toBeNull();
    expect(reference?.gridIdentityAppearedMilliseconds).not.toBeNull();
    expect(reference?.gridIdentitySettledMilliseconds).not.toBeNull();
    expect(reference?.gridProviderIdentity).toBe(reference?.picker?.canonicalProviderIdentity);
    expect(reference?.gridIdentityAppearedMilliseconds).toBeLessThan(
      reference?.chipConfirmedMilliseconds ?? Number.POSITIVE_INFINITY,
    );
    expect(reference?.gridIdentitySettledMilliseconds).toBeLessThan(
      reference?.chipConfirmedMilliseconds ?? Number.POSITIVE_INFINITY,
    );
    expect(serialized).not.toMatch(/KeyName|[?&](?:sig|signature|token)=|https?:\/\//iu);
  });
});
