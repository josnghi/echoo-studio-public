import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  AI_QC_TIMEOUT_MS,
  aiQcKeySchema,
  aiQcRequestSchema,
  aiQcResultSchema,
} from '../../packages/contracts/src/studio-ai-qc';
import {
  aiQcFrameTimes,
  aiQcRepairDraft,
  aiQcPrompt,
  parseAiQcResult,
} from '../../packages/domain/src/studio-ai-qc';
import { FileAiQcStorage } from '../../packages/adapters/src/studio-ai-qc-storage';
import {
  StudioAiQcService,
  type AiQcRunMetrics,
} from '../../packages/application/src/studio-ai-qc';
import type {
  SupplierCliPort,
  SupplierCliRequest,
} from '../../packages/contracts/src/supplier-cli';
import { qcFacts, qcFrames, qcJob, qcResult } from '../helpers/ai-qc';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function storage() {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-aiqc-'));
  roots.push(root);
  return new FileAiQcStorage(root);
}
const finding = (certainty: 'clear' | 'possible' = 'possible') =>
  ({
    id: 'finding1',
    certainty,
    severity: 'major',
    frameFile: 'f1.png',
    relatedFrames: [],
    timecode: '00:00.000',
    observed: 'Fingers overlap in a soft area',
    whyItMatters: 'Inspect original',
    suggestedFix: 'Keep fingers clearly separated.',
    criterion: 'anatomy_hands',
  }) as const;
it('samples first, last and two even frames by measured default; settings accept 4–10', () => {
  expect(AI_QC_TIMEOUT_MS).toBe(600_000);
  expect(aiQcFrameTimes(6, 24)).toHaveLength(4);
  expect(aiQcFrameTimes(6, 24)[0]).toBe(0);
  expect(aiQcFrameTimes(6, 24).at(-1)).toBeCloseTo(6 - 1 / 24, 5);
  expect(aiQcFrameTimes(6, 24, 10)).toHaveLength(10);
  expect(aiQcRequestSchema.parse({ contentId: 'c', assetId: 'a', preset: 'film' }).frameCount).toBe(
    4,
  );
  expect(() =>
    aiQcRequestSchema.parse({ contentId: 'c', assetId: 'a', preset: 'film', frameCount: 11 }),
  ).toThrow();
});
it('requires exact frame references and accepts insufficient evidence', () => {
  expect(aiQcResultSchema.parse(qcResult()).criteria.identity.status).toBe('insufficient_evidence');
  const value = { ...qcResult(), findings: [finding()] };
  expect(parseAiQcResult(JSON.stringify(value), qcFrames, qcFacts).findings).toHaveLength(1);
  expect(() =>
    parseAiQcResult(
      JSON.stringify({ ...value, findings: [{ ...finding(), frameFile: undefined }] }),
      qcFrames,
      qcFacts,
    ),
  ).toThrow();
  expect(() =>
    parseAiQcResult(
      JSON.stringify({ ...value, findings: [{ ...finding(), frameFile: 'f10.png' }] }),
      qcFrames,
      qcFacts,
    ),
  ).toThrow('FRAME_REFERENCE');
  expect(() =>
    parseAiQcResult(
      JSON.stringify({ ...value, findings: [{ ...finding(), timecode: '00:04.000' }] }),
      qcFrames,
      qcFacts,
    ),
  ).toThrow('FRAME_REFERENCE');
});
it('accepts only one whole surrounding json fence in the QC parser', () => {
  expect(
    parseAiQcResult('```json\n' + JSON.stringify(qcResult()) + '\n```', qcFrames, qcFacts).score,
  ).toBe(10);
  expect(() => parseAiQcResult('explanation\n```json\n{}\n```', qcFrames, qcFacts)).toThrow();
  expect(() => parseAiQcResult('```json\n{}\n```\n```json\n{}\n```', qcFrames, qcFacts)).toThrow();
});
it('possible findings cannot lower verdict/score or silently change prompt; selection is explicit', () => {
  const raw = {
    ...qcResult(),
    verdict: 'Loại',
    score: 0,
    revisedPrompt: 'Invented correction',
    findings: [finding()],
  };
  const parsed = parseAiQcResult(JSON.stringify(raw), qcFrames, qcFacts);
  expect(parsed.verdict).toBe('Đạt');
  expect(parsed.score).toBe(10);
  expect(parsed.revisedPrompt).toBe(qcFacts.savedPrompt);
  expect(aiQcRepairDraft(parsed, [])).toBe(qcFacts.savedPrompt);
  expect(aiQcRepairDraft(parsed, ['finding1'])).toContain('Keep fingers clearly separated.');
  const clear = parseAiQcResult(
    JSON.stringify({ ...raw, findings: [finding('clear')], revisedPrompt: 'Clear correction.' }),
    qcFrames,
    qcFacts,
  );
  expect(clear.verdict).toBe('Cần sửa');
  expect(clear.score).toBe(8);
  expect(aiQcPrompt(qcFrames, qcFacts)).toContain('@context/f6.png');
  const jpegFrames = qcFrames.map((f) => ({ ...f, file: f.file.replace('.png', '.jpg') }));
  const jpeg = { ...raw, findings: [{ ...finding(), frameFile: 'f1.jpg' }] };
  expect(parseAiQcResult(JSON.stringify(jpeg), jpegFrames, qcFacts).findings[0]?.frameFile).toBe(
    'f1.jpg',
  );
  expect(aiQcPrompt(jpegFrames, qcFacts)).toContain('@context/f6.jpg');
  expect(aiQcPrompt(jpegFrames, qcFacts)).toContain('@context/qc-brief.md');
  expect(aiQcPrompt(jpegFrames, qcFacts, true)).not.toContain('@context/qc-brief.md');
});
it('stores immutable history and recovers interrupted admissions without overwrites', () => {
  const store = storage(),
    first = qcJob();
  store.admit(first);
  store.complete(first);
  expect(() => store.complete(first)).toThrow();
  const second = qcJob({
    id: 'aiqc_' + '2'.repeat(32),
    startedAt: '2099-01-01T00:00:00Z',
    state: 'running',
  });
  store.admit(second);
  expect(store.get(second.id)?.state).toBe('failed');
  expect(
    store.history(
      aiQcKeySchema.parse({ contentId: first.input.contentId, assetId: first.input.assetId }),
    ),
  ).toHaveLength(2);
  expect(store.get(first.id)?.frames).toEqual(qcFrames);
});
function fixture(
  options: {
    timeoutMs?: number;
    prepare?: () => Promise<never>;
    portRun?: SupplierCliPort['run'];
    metrics?: Partial<AiQcRunMetrics>;
  } = {},
) {
  const store = storage();
  let request: SupplierCliRequest | undefined;
  const port: SupplierCliPort = {
    supplierId: 'agy',
    check: vi.fn(async () => ({
      state: 'ready' as const,
      identity: null,
      capabilities: null,
      checkedAt: '',
      diagnostics: [],
    })),
    resetAuthState() {
      return undefined;
    },
    run:
      options.portRun ??
      (async (input) => {
        request = input;
        return {
          supplierId: 'agy',
          requestId: input.requestId,
          status: 'completed',
          error: null,
          text: JSON.stringify(qcResult()),
          json: qcResult(),
          contextFiles: [{ file: 'shot.json', bytes: 10, sha256: 'a'.repeat(64) }],
          exitCode: 0,
          startedAt: '',
          durationMs: 1,
          diagnostics: [],
          eventCount: 1,
          droppedEvents: 0,
        };
      }),
  };
  const service = new StudioAiQcService({
    storage: store,
    decisions: { latest: () => null, decide: vi.fn() },
    settings: () => ({ skillsFolder: 'skills', agyPath: 'agy.exe' }),
    source: async () => ({
      digest: 'b'.repeat(64),
      facts: qcFacts,
      absoluteMediaPath: 'clip.mp4',
      release: async () => undefined,
    }),
    prepare:
      options.prepare ??
      (async () => ({ frames: qcFrames, files: qcFrames.map((f) => f.file), missingFiles: [] })),
    port: (_settings, _directory, metrics) => {
      Object.assign(metrics, options.metrics);
      return port;
    },
    redact: (text) => text,
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
  return { service, store, sent: () => request };
}
it('recovers active first then stored results and stages shot facts/hash lineage', async () => {
  const f = fixture({
    metrics: {
      stagingMs: 12,
      startupMs: 3,
      processingMs: 7,
      stagingStartedAt: '2026-11-17T00:00:00.000Z',
      stagingFinishedAt: '2026-11-17T00:00:00.012Z',
      agyStartedAt: '2026-11-17T00:00:00.012Z',
      firstEventAt: '2026-11-17T00:00:00.015Z',
      resultAt: '2026-11-17T00:00:00.022Z',
    },
  });
  const input = qcJob().input;
  const first = f.service.request(input);
  expect(f.service.request(input).job?.id).toBe(first.job?.id);
  expect(f.service.latest({ contentId: input.contentId, assetId: input.assetId }).job?.state).toBe(
    'running',
  );
  await vi.waitFor(() => expect(f.service.get({ id: first.job!.id }).job?.state).toBe('completed'));
  expect(f.sent()?.context.documents?.[0]?.name).toBe('shot.json');
  expect(
    (JSON.parse(f.sent()!.context.documents![0]!.text) as { savedPrompt: string }).savedPrompt,
  ).toBe(qcFacts.savedPrompt);
  expect(
    f.service.latest({ contentId: input.contentId, assetId: input.assetId }).job?.contextFiles[0]
      ?.sha256,
  ).toBe('a'.repeat(64));
  expect(f.store.history(input)).toHaveLength(1);
  expect(f.store.get(first.job!.id)?.timings).toMatchObject({
    contextStagingMs: 12,
    startupMs: 3,
    processingMs: 7,
    stagingStartedAt: '2026-11-17T00:00:00.000Z',
    stagingFinishedAt: '2026-11-17T00:00:00.012Z',
    agyStartedAt: '2026-11-17T00:00:00.012Z',
    firstEventAt: '2026-11-17T00:00:00.015Z',
    resultAt: '2026-11-17T00:00:00.022Z',
  });
  await f.service.close();
});
it('counts evidence staging in the end-to-end timeout', async () => {
  let release!: () => void;
  const f = fixture({
    timeoutMs: 5,
    prepare: async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      throw new Error('late');
    },
  });
  const view = f.service.request(qcJob().input);
  await vi.waitFor(() => expect(f.service.get({ id: view.job!.id }).job?.state).toBe('failed'));
  expect(f.service.get({ id: view.job!.id }).job?.message).toContain('600');
  expect(f.store.get(view.job!.id)?.state).toBe('failed');
  expect(f.sent()).toBeUndefined();
  expect(f.store.get(view.job!.id)?.timings).toMatchObject({
    stagingStartedAt: null,
    stagingFinishedAt: null,
    agyStartedAt: null,
    firstEventAt: null,
    resultAt: null,
  });
  release();
  await f.service.close();
  expect(f.store.get(view.job!.id)?.state).toBe('failed');
});
it('cancels the supervised run and permits an explicit retry', async () => {
  const f = fixture({
    portRun: async (_input, options) =>
      new Promise((resolve) => {
        options?.signal?.addEventListener('abort', () =>
          resolve({
            requestId: '',
            supplierId: 'agy',
            status: 'cancelled',
            error: 'supplier_cancelled',
            exitCode: null,
            startedAt: '',
            durationMs: 1,
            diagnostics: [],
            eventCount: 0,
            droppedEvents: 0,
          }),
        );
      }),
  });
  const view = f.service.request(qcJob().input);
  await new Promise((resolve) => setTimeout(resolve, 10));
  f.service.cancel({ id: view.job!.id });
  await vi.waitFor(() => expect(f.service.get({ id: view.job!.id }).job?.state).toBe('cancelled'));
  expect(f.service.request(qcJob().input).job?.id).not.toBe(view.job?.id);
  await f.service.close();
});

it('keeps evaluation running past 360 s and records the terminal evaluation at the 600 s budget', async () => {
  vi.useFakeTimers();
  let rejectPrepare: ((reason: Error) => void) | undefined;
  const f = fixture({
    prepare: () =>
      new Promise<never>((_resolve, reject) => {
        rejectPrepare = reject;
      }),
  });
  try {
    const view = f.service.request(qcJob().input);
    await vi.advanceTimersByTimeAsync(360_001);
    expect(f.service.get({ id: view.job!.id }).job?.state).toBe('running');
    await vi.advanceTimersByTimeAsync(239_999);
    expect(f.store.get(view.job!.id)).toMatchObject({
      state: 'failed',
      message: 'AI QC quá 600 giây — bấm Đánh giá lại',
      timings: { agyStartedAt: null, firstEventAt: null, resultAt: null },
    });
  } finally {
    rejectPrepare?.(new Error('Evidence interrupted'));
    await f.service.close();
    vi.useRealTimers();
  }
});
