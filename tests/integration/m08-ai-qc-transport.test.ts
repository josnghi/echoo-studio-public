import { expect, it } from 'vitest';
import { rawLoopbackRequest } from '../helpers/studio';
import { startStudio } from '../../apps/control-plane/src/studio';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { FileAiQcStorage } from '../../packages/adapters/src/studio-ai-qc-storage';
import {
  FilePromptAssistStorage,
  PROMPT_SKILL_FILES,
} from '../../packages/adapters/src/supplier-cli/prompt-assist-storage';
import type { StudioPromptAssistJob } from '../../packages/contracts/src/studio-prompt-assist';
import { qcJob } from '../helpers/ai-qc';
it('keeps QC jobs and frame delivery on the existing authenticated browser boundary', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-aiqc-http-'));
  const webRoot = path.join(root, 'web');
  mkdirSync(webRoot);
  // This test exercises HTTP principal/CSRF behavior; Windows ACLs have their own tests.
  const server = await startStudio({
    stateRoot: path.join(root, 'state'),
    webRoot,
    port: 0,
    runtimeAcl: {
      establishAndVerify() {
        return undefined;
      },
    },
  });
  const h = {
    server,
    cleanup: async () => {
      await server.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
  try {
    const session = await rawLoopbackRequest(h.server, { path: '/__echoo/ui/session' });
    const headers = {
      Cookie: session.headers['set-cookie']![0]!.split(';', 1)[0]!,
      Origin: `http://127.0.0.1:${h.server.port}`,
      'X-Echoo-CSRF': (JSON.parse(session.body) as { csrfToken: string }).csrfToken,
    };
    const call = (operation: string, input: unknown, supplied = headers) =>
      rawLoopbackRequest(h.server, {
        path: '/__echoo/local/v1/ai-qc/' + operation,
        method: 'POST',
        headers: supplied,
        body: JSON.stringify(input),
      });
    const request = { contentId: 'missing', assetId: 'missing', preset: 'film', frameCount: 6 };
    expect(
      (await call('request', request, { ...headers, ...{ Authorization: 'Bearer test-service' } }))
        .status,
    ).toBe(403);
    expect((await call('request', request, { ...headers, 'X-Echoo-CSRF': 'wrong' })).status).toBe(
      403,
    );
    const started = await call('request', request);
    expect(started.status).toBe(200);
    const id = (JSON.parse(started.body) as { data: { job: { id: string } } }).data.job.id;
    expect(id).toMatch(/^aiqc_/u);
    expect((await call('get', { id })).status).toBe(200);
    expect((await call('latest', { contentId: 'missing', assetId: 'missing' })).status).toBe(200);
    expect((await call('cancel', { id })).status).toBe(200);
    expect((await call('decide', { id, verdict: 'Đạt' })).status).toBe(400);
    expect(
      (await rawLoopbackRequest(h.server, { path: `/__echoo/ui/ai-qc/${id}/f1.png` })).status,
    ).toBe(401);
    expect(
      (
        await rawLoopbackRequest(h.server, {
          path: `/__echoo/ui/ai-qc/${id}/f1.png`,
          headers: { Cookie: headers.Cookie },
        })
      ).status,
    ).toBe(404);
    const stored = qcJob();
    stored.frames = stored.frames.map((frame) => ({
      ...frame,
      file: frame.file.replace('.png', '.jpg'),
    }));
    const artifacts = new FileAiQcStorage(path.join(root, 'state', 'ai-qc'));
    const directory = artifacts.admit(stored);
    writeFileSync(path.join(directory, 'context', 'f1.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    artifacts.complete(stored);
    const frame = await rawLoopbackRequest(h.server, {
      path: `/__echoo/ui/ai-qc/${stored.id}/f1.jpg`,
      headers: { Cookie: headers.Cookie },
    });
    expect(frame.status).toBe(200);
    expect(frame.headers['content-type']).toBe('image/jpeg');

    const skillsFolder = path.join(root, 'skills');
    const ledger = path.join(skillsFolder, PROMPT_SKILL_FILES.koc[1]);
    const before =
      '| ID | Hiện tượng | Nguyên nhân | Cách sửa | Trạng thái |\n| --- | --- | --- | --- | --- |\n';
    mkdirSync(path.dirname(ledger), { recursive: true });
    writeFileSync(ledger, before);
    const assist = (operation: string, input: unknown, supplied = headers) =>
      rawLoopbackRequest(h.server, {
        path: '/__echoo/local/v1/prompt-assist/' + operation,
        method: 'POST',
        headers: supplied,
        body: JSON.stringify(input),
      });
    expect(
      (await assist('settings-set', { skillsFolder, agyPath: 'C:\\nonexistent\\agy.exe' })).status,
    ).toBe(200);
    const lesson = {
      symptom: 'Cửa nhân bản',
      rootCause: 'Hình học thay đổi',
      fix: 'Một cửa mở sẵn',
    };
    const completed: StudioPromptAssistJob = {
      id: 'assist_' + 'c'.repeat(32),
      projectId: 'project',
      contentId: 'content',
      shotId: 'shot',
      state: 'completed',
      startedAt: new Date().toISOString(),
      durationMs: 100,
      message: null,
      missingFiles: [],
      rawSupplierText: '',
      deterministic: null,
      assisted: null,
      input: {
        projectId: 'project',
        contentId: 'content',
        shotId: 'shot',
        preset: 'koc',
        note: '',
        currentPrompt: 'Take source',
        attachedReferenceKeys: [],
        target: {
          providerId: 'google_flow',
          model: 'Omni 1.2 Flash',
          targetKind: 'shot_video',
          aspectRatio: '9:16',
        },
      },
      repair: {
        qcJobId: stored.id,
        takeId: 'take',
        takeDigest: '1'.repeat(64),
        parentJobId: null,
        parentPromptSource: null,
        findings: [],
        frames: [],
        reason: 'cửa tự mở',
      },
      lesson: { ...lesson, id: 'KOC-ERR-01' },
    };
    const promptStorage = new FilePromptAssistStorage(path.join(root, 'state', 'prompt-assist'));
    promptStorage.saveJob(completed);
    const append = { jobId: completed.id, lesson };
    expect(
      (await assist('append-lesson', append, { ...headers, 'X-Echoo-CSRF': 'wrong' })).status,
    ).toBe(403);
    expect(readFileSync(ledger, 'utf8')).toBe(before);
    expect((await assist('append-lesson', append)).status).toBe(200);
    const audit = promptStorage.readJob(completed.id)?.lessonAppended;
    expect(audit?.id).toBe('KOC-ERR-01');
    expect(readFileSync(ledger, 'utf8')).toBe(before + audit?.row + '\n');
  } finally {
    await h.cleanup();
  }
}, 30_000);
