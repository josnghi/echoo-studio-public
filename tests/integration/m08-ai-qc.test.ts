import { afterEach, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { StudioAiQcRepository } from '../../packages/persistence/src/studio-ai-qc';
import {
  FfmpegToolchain,
  createSpawnRunner,
  nodeMediaToolingFiles,
} from '../../packages/adapters/src/media-tooling';
import { prepareAiQcEvidence, AI_QC_SKILLS } from '../../packages/adapters/src/studio-ai-qc';
import { qcFacts, qcJob } from '../helpers/ai-qc';
import { commandFixture, seedEditorTake } from '../helpers/editor-commands';
import { EchooApplication } from '../../packages/application/src/index';
import { FLOW } from '../fixtures/m09c/materials';
import { aiQcBrief } from '../../packages/application/src/studio-ai-qc-brief';
import { createRuntime } from '../../apps/control-plane/src/runtime';
import { createStudioAiQc } from '../../apps/control-plane/src/studio-ai-qc';
import { createStudioPromptAssist } from '../../apps/control-plane/src/studio-prompt-assist';
import { FileAiQcStorage } from '../../packages/adapters/src/studio-ai-qc-storage';
import { FilePromptAssistStorage } from '../../packages/adapters/src/supplier-cli/prompt-assist-storage';
import type { StudioPromptAssistRequest } from '../../packages/contracts/src/studio-prompt-assist';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-aiqc-integration-'));
  roots.push(root);
  return root;
};
it('commits the human decision in SQLite and reads it back after reopen', () => {
  const file = path.join(temp(), 'decisions.sqlite');
  let db = new DatabaseSync(file);
  db.exec(readFileSync('packages/persistence/migrations/047_studio_ai_qc_decisions.sql', 'utf8'));
  let repo = new StudioAiQcRepository(db);
  const first = repo.decide({
    takeDigest: 'a'.repeat(64),
    evaluationId: 'aiqc_' + '1'.repeat(32),
    verdict: 'Đạt',
    decidedAt: '2026-11-15T00:00:00Z',
  });
  db.close();
  db = new DatabaseSync(file);
  repo = new StudioAiQcRepository(db);
  expect(repo.latest(first.takeDigest)).toEqual(first);
  const second = repo.decide({
    ...first,
    verdict: 'Loại',
    evaluationId: 'aiqc_' + '2'.repeat(32),
    decidedAt: '2026-11-15T00:01:00Z',
  });
  expect(repo.latest(first.takeDigest)).toEqual(second);
  expect(db.prepare('SELECT count(*) AS n FROM studio_ai_qc_decisions').get()!.n).toBe(2);
  db.close();
});
it('reuses current shot facts and reads the take saved prompt without saving a draft', async () => {
  const h = await commandFixture();
  try {
    seedEditorTake(h, 'aiqc');
    const before = h.snapshot();
    const app = new EchooApplication(h.store, undefined, {
      liveProviderSupported: false,
      billableActionsSupported: false,
      networkProvidersEnabled: false,
      billableActionsEnabled: false,
      providerCapabilities: [FLOW],
    });
    const facts = await app.studioAiQcTakeFacts({ contentId: h.content.id, assetId: 'take_aiqc' });
    expect(facts.contentId).toBe(h.content.id);
    expect(facts.context.fixed.action).toBe('Synthetic');
    expect(facts.jobId).not.toBeNull();
    expect(h.snapshot()).toEqual(before);
    h.run(
      "INSERT INTO generation_intents (job_id,contract_version,intent_digest,prompt,media_type,model,aspect_ratio,resolution,duration,batch_count,references_json,output_delivery,authorized_credit_budget,created_at) VALUES ('job_aiqc',1,?,'Archived prompt','video','Omni 1.1 Flash','9:16','720p','8s',1,'[]','provider_original',0,?)",
      'b'.repeat(64),
      '2026-11-15T00:00:00Z',
    );
    const archived = await app.studioAiQcTakeFacts({
      contentId: h.content.id,
      assetId: 'take_aiqc',
    });
    expect(archived.model).toBe('Omni 1.1 Flash');
    expect(archived.savedPrompt).toBe('Archived prompt');
    expect(archived.context.fixed.action).toBe('Synthetic');
  } finally {
    h.close();
  }
});

it('routes finding repair by the QC preset and rejection repair by the saved Shot prompt', async () => {
  const h = await commandFixture();
  const root = temp();
  const base = createRuntime({ stateRoot: root });
  const application = new EchooApplication(h.store, undefined, {
    liveProviderSupported: false,
    billableActionsSupported: false,
    networkProvidersEnabled: false,
    billableActionsEnabled: false,
    providerCapabilities: [FLOW],
  });
  const runtime = { ...base, application, store: h.store };
  const storage = new FilePromptAssistStorage(path.join(root, 'assist'), () => '');
  storage.setSettings({ skillsFolder: path.join(root, 'fixture-skills'), agyPath: '' });
  const qc = createStudioAiQc(runtime, root, root, () => storage.settings());
  const assist = createStudioPromptAssist(runtime, qc, root, storage);
  try {
    const target = {
      providerId: 'google_flow',
      model: 'Omni 1.2 Flash',
      targetKind: 'shot_video' as const,
      aspectRatio: '9:16',
    };
    const { projectId, id: contentId } = h.content;
    const shotId = 'implicit:1';
    const saveOrigin = (tag: string, preset: StudioPromptAssistRequest['preset']) => {
      const id = 'assist_' + tag.repeat(32);
      const packageDigest = tag.repeat(64);
      storage.saveJob({
        id,
        projectId,
        contentId,
        shotId: 'content:all',
        state: 'completed',
        startedAt: new Date().toISOString(),
        durationMs: 1,
        message: null,
        missingFiles: [],
        rawSupplierText: '',
        assisted: null,
        deterministic: null,
        input: {
          projectId,
          contentId,
          shotId,
          target,
          preset,
          note: '',
          currentPrompt: '',
          attachedReferenceKeys: [],
        },
        batch: { shots: [{ shotId, packageDigest, sourceRevision: undefined }] },
      });
      return {
        kind: 'ai_assist' as const,
        jobId: id,
        packageDigest,
        selectedAt: new Date().toISOString(),
      };
    };
    const takePromptSource = saveOrigin('a', 'product');
    const shotPromptSource = saveOrigin('b', 'film');
    await application.studioGenerationDraftSave({
      contentId,
      sceneOrder: 1,
      targetKind: 'content_result',
      expectedRevision: 0,
      configuration: {
        providerId: target.providerId,
        model: target.model,
        aspect: target.aspectRatio,
        resolution: '720p',
        duration: '8s',
        batchCount: 1,
        budget: 0,
        promptOverride: 'Saved Shot prompt',
        promptSource: shotPromptSource,
        pickedReferenceKeys: [],
        detachedKeys: [],
      },
    });
    const review = qcJob();
    review.input = { ...review.input, contentId, preset: 'koc' };
    review.facts = {
      ...qcFacts,
      projectId,
      contentId,
      shotId,
      jobId: null,
      promptSource: takePromptSource,
    };
    review.result!.findings = [
      {
        id: 'finding1',
        criterion: 'continuity',
        certainty: 'possible',
        severity: 'major',
        frameFile: 'f1.png',
        relatedFrames: [],
        timecode: '00:02.650',
        observed: 'Cửa đổi hình',
        whyItMatters: 'Mất liền mạch',
        suggestedFix: 'Dùng cửa đã mở',
      },
    ];
    const evidence = new FileAiQcStorage(path.join(root, 'ai-qc'));
    evidence.admit(review);
    evidence.complete(review);
    const qcJobId = review.id;

    const finding = assist.repair({ qcJobId, findingIds: ['finding1'], reason: '' });
    expect(finding.input?.preset).toBe('koc');
    assist.service.cancel({ id: finding.id });

    const reject = { qcJobId, findingIds: ['finding1'], reason: 'Cửa tự mở' };
    expect(() => assist.repair(reject)).toThrow('INVALID_INPUT');
    qc.decide({ id: qcJobId, verdict: 'Loại' });
    const fromRejection = assist.repair(reject);
    expect(fromRejection.input?.preset).toBe('film');
    expect(fromRejection.repair?.parentPromptSource).toEqual(takePromptSource);
    assist.service.cancel({ id: fromRejection.id });

    await application.studioGenerationDraftSave({
      contentId,
      sceneOrder: 1,
      targetKind: 'content_result',
      expectedRevision: 1,
      configuration: {
        providerId: target.providerId,
        model: target.model,
        aspect: target.aspectRatio,
        resolution: '720p',
        duration: '8s',
        batchCount: 1,
        budget: 0,
        promptOverride: 'Manual Shot prompt',
        pickedReferenceKeys: [],
        detachedKeys: [],
      },
    });
    const fromManualShot = assist.repair({ ...reject, findingIds: [] });
    expect(fromManualShot.input?.preset).toBe('koc');
    assist.service.cancel({ id: fromManualShot.id });
  } finally {
    await assist.service.close();
    await qc.close();
    await base.close();
    h.close();
  }
});
it.each([
  { source: '320x180', width: 320, height: 180 },
  { source: '720x1280', width: 576, height: 1024 },
  { source: '1920x1080', width: 1024, height: 576 },
  { source: '720x1280', width: 288, height: 512, compact: true },
])(
  'extracts JPEG q85 without upscaling $source to $width × $height',
  async ({ source, width, height, compact }) => {
    const root = temp(),
      ffmpeg = 'D:/Application/ffmpeg/bin',
      clip = path.join(root, 'source.mp4');
    const generated = spawnSync(
      path.join(ffmpeg, 'ffmpeg.exe'),
      [
        '-y',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        `testsrc2=s=${source}:r=24`,
        '-t',
        '1',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        clip,
      ],
      { windowsHide: true },
    );
    expect(generated.status, generated.stderr?.toString()).toBe(0);
    const context = path.join(root, 'context');
    mkdirSync(context);
    const tooling = new FfmpegToolchain({
      runner: createSpawnRunner(),
      files: nodeMediaToolingFiles(path.join(root, 'scratch')),
      now: () => new Date(),
    });
    const prepared = await prepareAiQcEvidence(
      {
        digest: 'a'.repeat(64),
        facts: qcFacts,
        absoluteMediaPath: clip,
        release: async () => undefined,
      },
      root,
      6,
      'film',
      { skillsFolder: path.join(root, 'missing-skills'), agyPath: '' },
      new AbortController().signal,
      tooling,
      ffmpeg,
      false,
      compact ? 512 : undefined,
    );
    expect(prepared.frames).toHaveLength(6);
    expect(prepared.frames[0]?.seconds).toBe(0);
    expect(prepared.frames.at(-1)?.seconds).toBeCloseTo(23 / 24, 5);
    expect(readdirSync(context).filter((f) => f.endsWith('.jpg'))).toHaveLength(6);
    expect(readdirSync(context).some((f) => f.endsWith('.png'))).toBe(false);
    for (const frame of prepared.frames) {
      const bytes = readFileSync(path.join(context, frame.file));
      expect(bytes.subarray(0, 2).toString('hex')).toBe('ffd8');
      const sof = bytes.indexOf(Buffer.from([0xff, 0xc0]));
      expect(bytes.readUInt16BE(sof + 5)).toBe(height);
      expect(bytes.readUInt16BE(sof + 7)).toBe(width);
      const dqt = bytes.indexOf(Buffer.from([0xff, 0xdb]));
      // q85 AC quantizers in JPEG zig-zag order. FFmpeg fixes DC at 8 for all qualities.
      expect([...bytes.subarray(dqt + 6, dqt + 11)]).toEqual([3, 4, 4, 4, 3]);
      expect(frame.sha256).toMatch(/^[a-f0-9]{64}$/u);
    }
    if (compact) {
      await tooling.tileAiQcFrames(ffmpeg, context, new AbortController().signal);
      const grid = readFileSync(path.join(context, 'grid.jpg'));
      const sof = grid.indexOf(Buffer.from([0xff, 0xc0]));
      expect(grid.readUInt16BE(sof + 5)).toBe(height * 3);
      expect(grid.readUInt16BE(sof + 7)).toBe(width * 3);
    }
    expect(prepared.files).toContain('qc-brief.md');
    expect(prepared.missingFiles).toEqual([]);
  },
  30_000,
);

it('stages only the selected compact brief by default and full source skills only on request', async () => {
  const root = temp(),
    skills = path.join(root, 'skills');
  for (const file of AI_QC_SKILLS.product) {
    mkdirSync(path.dirname(path.join(skills, file)), { recursive: true });
    writeFileSync(path.join(skills, file), 'Full source skill');
  }
  for (const fullSkills of [false, true]) {
    const dir = path.join(root, String(fullSkills));
    mkdirSync(path.join(dir, 'context'), { recursive: true });
    const prepared = await prepareAiQcEvidence(
      {
        digest: 'a'.repeat(64),
        facts: qcFacts,
        absoluteMediaPath: '',
        release: async () => undefined,
      },
      dir,
      4,
      'product',
      { skillsFolder: skills, agyPath: '' },
      new AbortController().signal,
      {
        extractAiQcFrames: async () => {
          for (let i = 1; i <= 4; i++)
            writeFileSync(path.join(dir, 'context', `f${i}.jpg`), 'frame');
          return [0, 1, 2, 3];
        },
      },
      '',
      fullSkills,
    );
    if (fullSkills) {
      expect(prepared.files).toContain('skills/' + AI_QC_SKILLS.product[0]);
      expect(prepared.files).not.toContain('qc-brief.md');
    } else {
      expect(prepared.files).toEqual(['f1.jpg', 'f2.jpg', 'f3.jpg', 'f4.jpg', 'qc-brief.md']);
      expect(readFileSync(path.join(dir, 'context/qc-brief.md'), 'utf8')).toBe(
        aiQcBrief('product'),
      );
    }
  }
  for (const preset of ['film', 'product', 'koc'] as const) {
    expect(Buffer.byteLength(aiQcBrief(preset))).toBeLessThanOrEqual(4096);
    expect(aiQcBrief(preset)).toContain('insufficient_evidence');
  }
  expect(aiQcBrief('film')).toContain('Film gates');
  expect(aiQcBrief('product')).toContain('Product gates');
  expect(aiQcBrief('koc')).toContain('KOC gates');
});
