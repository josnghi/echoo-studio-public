import { ownedChromeOptions } from '../helpers/chrome-broker';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { AttachedChromeSession } from '../../apps/browser-worker/src/attached-chrome-session';
import { defaultStateRoot } from '../../apps/control-plane/src/runtime';
import { SurfaceEvidenceStore } from '../../apps/browser-worker/src/surface-evidence';
import { isUsableDebugPort, type GenerationSettings } from '../../packages/contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';

const enabled = process.env.ECHOO_LIVE_KI194_OBSERVATION === '1';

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
    expect(linked, 'KI-194 requires exactly one already-linked observation project').toHaveLength(
      1,
    );
    return linked[0]!;
  } finally {
    store.close();
  }
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])));
  return Buffer.concat([length, typeBytes, data, checksum]);
}

/** Deterministic, synthetic RGB pixels: no local or user-authored media leaves the machine. */
function syntheticPng(width: number, height: number, seed: number): Buffer {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    rows[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const pixel = row + 1 + x * 3;
      rows[pixel] = (x * 17 + y * 3 + seed * 29) % 256;
      rows[pixel + 1] = (x * 5 + y * 19 + seed * 47) % 256;
      rows[pixel + 2] = (x * 11 + y * 7 + seed * 61) % 256;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const variants = [
  { id: 'synthetic_64x64', width: 64, height: 64 },
  { id: 'synthetic_128x96', width: 128, height: 96 },
  { id: 'synthetic_256x144', width: 256, height: 144 },
  { id: 'synthetic_512x320', width: 512, height: 320 },
] as const;

const settings: GenerationSettings = {
  mediaType: 'image',
  model: 'Nano Banana 2',
  aspectRatio: '9:16',
  batchCount: 1,
};

test.describe('KI-194 live provider observation', () => {
  test.skip(!enabled, 'set ECHOO_LIVE_KI194_OBSERVATION=1 for the authorized zero-submit pass');
  test.setTimeout(60 * 60 * 1000);

  test('measures the identity bridge, arrival distribution, cap direction, and idle grid', async () => {
    const project = linkedProject();
    const session = new AttachedChromeSession(
      project.providerProjectUrl,
      debugPort(),
      new SurfaceEvidenceStore(project.stateRoot),
      ownedChromeOptions(project.stateRoot, debugPort()),
    );
    let uploadOrdinal = 0;
    const files = (count: number) =>
      Array.from({ length: count }, () => {
        const variant = variants[uploadOrdinal % variants.length]!;
        uploadOrdinal += 1;
        return {
          variant: variant.id,
          width: variant.width,
          height: variant.height,
          name: `ki194_synthetic_${String(uploadOrdinal)}.png`,
          mimeType: 'image/png',
          buffer: syntheticPng(variant.width, variant.height, uploadOrdinal),
        };
      });
    const runBatch = async (count: number) => {
      const selected = files(count);
      const observation = await session.observeReferenceSettlementReadOnly({
        files: selected.map(({ name, mimeType, buffer }) => ({ name, mimeType, buffer })),
        settings,
        observationWindowMilliseconds: 120_000,
        sampleMilliseconds: 500,
      });
      expect(observation.settingsApplied).toBe(true);
      expect(observation.referenceAttachStage).toBeNull();
      expect(
        observation.references.every((reference) => reference.chipConfirmedMilliseconds !== null),
      ).toBe(true);
      const serialized = JSON.stringify(observation);
      expect(serialized).not.toMatch(/KeyName|[?&](?:sig|signature|token)=|https?:\/\//iu);
      return {
        variants: selected.map((file) => ({
          id: file.variant,
          width: file.width,
          height: file.height,
          sizeBytes: file.buffer.length,
        })),
        observation,
      };
    };

    const gate = await runBatch(1);
    const gateReference = gate.observation.references[0]!;
    const bridgeExists =
      gateReference.picker?.pathMediaId !== null &&
      gateReference.picker?.pathMediaId === gateReference.gridDataMediaId;
    const distribution = [gate];
    if (bridgeExists) {
      for (const count of [1, 2, 3, 1, 2, 3, 1, 2, 3, 2]) {
        distribution.push(await runBatch(count));
      }
    } else {
      for (let index = 1; index < 20; index += 1) distribution.push(await runBatch(1));
    }

    const idle = [];
    for (let index = 0; index < 5; index += 1) {
      idle.push(
        await session.observeIdleGridReadOnly({
          observationWindowMilliseconds: 20_000,
          sampleMilliseconds: 500,
        }),
      );
    }

    const result = {
      observationDate: new Date().toISOString(),
      providerProjectId: project.providerProjectId,
      bridgeExists,
      uploads: uploadOrdinal,
      distribution,
      idle,
    };
    process.stdout.write(`\n[echoo] KI-194 ${JSON.stringify(result)}\n`);
    expect(uploadOrdinal).toBeGreaterThanOrEqual(20);
    expect(idle).toHaveLength(5);
  });
});
