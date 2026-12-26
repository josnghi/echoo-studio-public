import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import {
  StudioPromptAssistService,
  promptAssistError,
} from '../../packages/application/src/studio-prompt-assist';
import {
  FilePromptAssistStorage,
  promptSkillContext,
  PROMPT_SKILL_FILES,
  replacePromptFile,
} from '../../packages/adapters/src/supplier-cli/prompt-assist-storage';
import { createSupplierCli, agyDialect } from '../../packages/adapters/src/supplier-cli';
import type {
  SupplierCliRequest,
  SupplierCliPort,
} from '../../packages/contracts/src/supplier-cli';
import { compileFixture, promptCatalog, CAST, FLOW } from '../fixtures/m09c/materials';
import {
  compileCurrentShotPrompt,
  prepareCurrentShotPrompt,
} from '../../packages/application/src/current-shot-prompt';
import { replayFixture } from '../fixtures/m09c/replay-port';
import { PROMPT_ASSIST_TIMEOUT_MS } from '../../packages/contracts/src/prompt-package';

const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-prompt-assist-'));
  roots.push(root);
  const storage = new FilePromptAssistStorage(root, () => 'C:\\test\\agy.exe');
  const parent = compileFixture().packages[0]!;
  const request = {
    projectId: 'project_test',
    contentId: 'content_test',
    shotId: 'shot_test',
    preset: 'film' as const,
    note: 'ánh chiều',
    currentPrompt: 'bản cũ',
    attachedReferenceKeys: ['character:test'],
    target: {
      providerId: parent.target.providerId,
      model: parent.target.model,
      targetKind: parent.target.targetKind,
      aspectRatio: parent.target.aspectRatio,
      ...(parent.target.duration ? { generationDuration: parent.target.duration } : {}),
    },
  };
  const sample = replayFixture('valid-agy');
  const port: SupplierCliPort = {
    supplierId: 'agy',
    check: vi.fn(async () => sample.readiness),
    resetAuthState() {
      return undefined;
    },
    run: vi.fn(async (input: SupplierCliRequest) => ({
      ...sample.result,
      requestId: input.requestId,
      text: JSON.stringify(sample.result.json),
    })),
  };
  const service = new StudioPromptAssistService(
    storage,
    async () => parent,
    () => port,
  );
  return { storage, parent, request, port, service };
}
it('stages selected skills at call time and reports missing files without stopping', async () => {
  const { storage } = fixture();
  const settings = storage.settings();
  settings.skillsFolder = path.join(roots.at(-1)!, 'skills');
  const file = PROMPT_SKILL_FILES.film[0];
  mkdirSync(path.dirname(path.join(settings.skillsFolder, file)), { recursive: true });
  writeFileSync(path.join(settings.skillsFolder, file), 'film rules v1');
  const first = await promptSkillContext(settings, 'film', 'Omni 1.2 Flash');
  expect(first.files).toEqual([file]);
  expect(first.missingFiles).toHaveLength(4);
  mkdirSync(path.dirname(path.join(settings.skillsFolder, PROMPT_SKILL_FILES.film[1])), {
    recursive: true,
  });
  writeFileSync(path.join(settings.skillsFolder, PROMPT_SKILL_FILES.film[1]), 'new lesson');
  expect((await promptSkillContext(settings, 'film', 'Omni 1.2 Flash')).files).toHaveLength(2);
  expect((await promptSkillContext(settings, 'product', 'Veo 3.1 - Lite')).missingFiles).toEqual(
    expect.arrayContaining([expect.stringContaining('/references/veo.md')]),
  );
});
it('a production pre-stage refusal writes no job or preset files and never starts staging', async () => {
  const { storage, parent, request, port } = fixture();
  const root = roots.at(-1)!;
  const before = readdirSync(root);
  const saveJob = vi.spyOn(storage, 'saveJob');
  const setPreset = vi.spyOn(storage, 'setPreset');
  const stage = vi.fn();
  const service = new StudioPromptAssistService(
    storage,
    async () => parent,
    () => port,
    stage,
  );
  const beforeStage = vi.fn(() => {
    throw new Error('PRODUCTION_OUTBOUND_POLICY_REFUSED');
  });
  const refused = await service.runBatchForProduction([request], { beforeStage });
  expect(refused).toMatchObject({
    state: 'failed',
    refusal: { detail: 'PRODUCTION_OUTBOUND_POLICY_REFUSED' },
  });
  expect(beforeStage).toHaveBeenCalledOnce();
  expect(stage).not.toHaveBeenCalled();
  expect(saveJob).not.toHaveBeenCalled();
  expect(setPreset).not.toHaveBeenCalled();
  expect(port.run).not.toHaveBeenCalled();
  expect(readdirSync(root)).toEqual(before);
});
it('requests, gets and logs an assisted sibling; settings/preset/result survive a new service', async () => {
  const { storage, parent, request, port, service } = fixture();
  const job = service.request(request);
  expect(job.state).toBe('running');
  expect(service.request(request).id).toBe(job.id);
  await vi.waitFor(() => expect(service.get({ id: job.id }).state).toBe('completed'));
  const result = service.get({ id: job.id });
  expect(result.deterministic).toEqual(parent);
  expect(result.assisted?.origin).toBe('assisted');
  expect(result.assisted?.assist?.mode).toBe('live');
  expect(result.rawSupplierText).toContain('Tiểu Hoa');
  expect(result.assisted?.assist?.rawSupplierText).toBe(result.rawSupplierText);
  const sent = vi.mocked(port.run).mock.calls[0]![0];
  expect(PROMPT_ASSIST_TIMEOUT_MS).toBe(420000);
  expect(sent.timeoutMs).toBe(PROMPT_ASSIST_TIMEOUT_MS);
  expect(sent.prompt).toContain('ánh chiều');
  expect(sent.prompt).toContain('bản hiện tại');
  service.settingsSet({ skillsFolder: 'D:\\Skills', agyPath: 'C:\\test\\agy.exe' });
  storage.setPreset(request.projectId, 'koc');
  const reopened = new FilePromptAssistStorage(roots.at(-1)!, () => {
    throw new Error('should not detect twice');
  });
  expect(reopened.settings().skillsFolder).toBe('D:\\Skills');
  expect(reopened.preset(request.projectId)).toBe('koc');
  expect(reopened.readJob(job.id)?.assisted?.packageDigest).toBe(result.assisted?.packageDigest);
  await service.close();
});

it('uses the 420-second job deadline including context staging and preserves timeout after cleanup', async () => {
  const { service, storage, port, request } = fixture();
  let release!: (value: { files: string[]; missingFiles: string[] }) => void;
  const pending = new Promise<{ files: string[]; missingFiles: string[] }>((resolve) => {
    release = resolve;
  });
  vi.spyOn(storage, 'context').mockReturnValue(pending);
  vi.useFakeTimers();
  try {
    const first = service.request(request);
    await vi.advanceTimersByTimeAsync(PROMPT_ASSIST_TIMEOUT_MS - 1);
    expect(service.get({ id: first.id }).state).toBe('running');
    await vi.advanceTimersByTimeAsync(1);
    expect(service.get({ id: first.id })).toMatchObject({
      state: 'failed',
      refusal: { code: 'ASSIST_TIMEOUT', detail: 'end_to_end_timeout' },
    });
    expect(storage.readJob(first.id)?.state).toBe('failed');
    const retry = service.request(request);
    expect(retry.id).not.toBe(first.id);
    service.cancel({ id: retry.id });
    release({ files: [], missingFiles: [] });
    await service.close();
    expect(service.get({ id: first.id }).state).toBe('failed');
    expect(port.run).not.toHaveBeenCalled();
  } finally {
    release({ files: [], missingFiles: [] });
    await service.close();
  }
});

it('counts supplier readiness within the same deadline and passes 420 seconds to the CLI', async () => {
  const { service, storage, port, request } = fixture();
  vi.spyOn(storage, 'context').mockResolvedValue({ files: [], missingFiles: [] });
  const sample = replayFixture('valid-agy');
  vi.mocked(port.check).mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200000));
    return sample.readiness;
  });
  vi.mocked(port.run).mockImplementation(
    (input, options) =>
      new Promise((resolve) => {
        options!.signal!.addEventListener(
          'abort',
          () =>
            resolve({
              ...sample.result,
              requestId: input.requestId,
              status: 'cancelled',
              error: 'supplier_cancelled',
            }),
          { once: true },
        );
      }),
  );
  vi.useFakeTimers();
  try {
    const job = service.request(request);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(200000);
    expect(vi.mocked(port.run).mock.calls[0]?.[0].timeoutMs).toBe(PROMPT_ASSIST_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(PROMPT_ASSIST_TIMEOUT_MS - 200000 - 1);
    expect(service.get({ id: job.id }).state).toBe('running');
    await vi.advanceTimersByTimeAsync(1);
    await service.close();
    expect(service.get({ id: job.id })).toMatchObject({
      state: 'failed',
      refusal: { code: 'ASSIST_TIMEOUT' },
    });
  } finally {
    await service.close();
  }
});
it('cancels through the runner signal and logs only diagnostics for failed supplier output', async () => {
  const { service, port, request } = fixture();
  vi.mocked(port.run).mockImplementationOnce(
    (input, options) =>
      new Promise((resolve) => {
        options!.signal!.addEventListener(
          'abort',
          () =>
            resolve({
              ...replayFixture('valid-agy').result,
              requestId: input.requestId,
              status: 'cancelled',
              error: 'supplier_cancelled',
            }),
          { once: true },
        );
      }),
  );
  const job = service.request(request);
  await vi.waitFor(() => expect(port.run).toHaveBeenCalled());
  expect(service.cancel({ id: job.id }).state).toBe('cancelled');
  await service.close();
  vi.mocked(port.run).mockImplementationOnce(async (input) => ({
    ...replayFixture('valid-agy').result,
    requestId: input.requestId,
    status: 'failed',
    error: 'supplier_output_invalid',
    text: 'untrusted output',
    diagnostics: ['stream: filtered preview'],
  }));
  const next = service.request(request);
  await vi.waitFor(() => expect(service.get({ id: next.id }).state).toBe('failed'));
  expect(service.get({ id: next.id })).toMatchObject({
    rawSupplierText: '',
    supplier: {
      status: 'failed',
      error: 'supplier_output_invalid',
      diagnostics: ['stream: filtered preview'],
    },
    refusal: { code: 'ASSIST_SUPPLIER_FAILED', detail: 'supplier_output_invalid' },
    message: 'AI trả về không dùng được — thử Viết lại',
  });
  await service.close();
});
it('maps actionable Vietnamese errors', () => {
  expect(promptAssistError('ASSIST_PARENT_INVALID:CAPABILITY_REFUSED')).toContain(
    'kiểm tra mô tả và tư liệu',
  );
  expect(promptAssistError('not_configured')).toContain('đặt đường dẫn');
  expect(promptAssistError('supplier_auth_required')).toContain('chưa đăng nhập');
  expect(promptAssistError('supplier_timeout')).toContain('quá lâu');
});
it('the runner copies the selected skill into context before invoking agy', async () => {
  const { storage } = fixture();
  const sample = replayFixture('valid-agy');
  const copied: string[] = [];
  const runner = createSupplierCli({
    dialect: agyDialect,
    executablePath: 'C:\\test\\agy.exe',
    contextRoot: 'D:\\Skills',
    scratchRoot: roots.at(-1)!,
    files: {
      lstat: async () => ({ isFile: () => true, size: 10 }),
      realpath: async (p) => p,
      sha256: async () => 'a'.repeat(64),
      makeRunDirectory: async () => path.join(roots.at(-1)!, 'run'),
      mkdir: async () => undefined,
      writeFile: async () => undefined,
      copyFile: async (_source, destination) => {
        copied.push(destination);
      },
      remove: async () => undefined,
    },
    processRunner: async (input) => {
      if (input.args.includes('--version')) {
        input.onLine('1.4.11');
        return { kind: 'exited', exitCode: 0, stderr: '', stdoutBytes: 8 };
      }
      expect(input.timeoutMs).toBe(PROMPT_ASSIST_TIMEOUT_MS);
      input.onLine(
        JSON.stringify({
          event: 'result',
          result: { status: 'SUCCESS', response: JSON.stringify(sample.result.json) },
        }),
      );
      return { kind: 'exited', exitCode: 0, stderr: '', stdoutBytes: 200 };
    },
  });
  const result = await runner.run({
    requestId: 'test_stage',
    prompt: 'Read context/',
    context: { files: [PROMPT_SKILL_FILES.film[0]] },
    responseFormat: 'json',
    timeoutMs: PROMPT_ASSIST_TIMEOUT_MS,
  });
  expect(result.status).toBe('completed');
  expect(copied[0]?.replaceAll('\\', '/')).toContain(
    '/context/05_Prompt_Engine_And_12Gate_Visual_QC/prompt-engine-qc/SKILL.md',
  );
  expect(storage.settings().agyPath).toContain('agy.exe');
});

it('compiles a legacy implicit shot through the existing Director/material/prompt engines', () => {
  const { request } = fixture();
  const catalog = promptCatalog(compileFixture().sidecar);
  const pkg = compileCurrentShotPrompt({
    request: { ...request, projectId: catalog.projectId, shotId: 'implicit:2' },
    scene: { order: 2, description: 'Tiểu Hoa đi dạo trên bãi biển', durationSeconds: 8 },
    shot: undefined,
    detail: {
      sceneOrder: 2,
      title: '',
      characterHints: ['Tiểu Hoa'],
      dialogue: '',
      voiceOver: '',
      onScreenText: '',
      camera: '',
      audioNotes: '',
      storyboardPrompt: '',
      generationNotes: '',
      durationCompatibility: 'compatible',
      referenceRequirements: [],
    },
    characters: CAST,
    providers: [FLOW],
    library: [...catalog.library],
    references: [...catalog.references],
    libraryComplete: true,
  });
  expect(pkg.origin).toBe('deterministic');
  expect(pkg.renderedText).toContain('Tiểu Hoa đi dạo');
  expect(pkg.referenceBindings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ subjectLabel: 'Tiểu Hoa', lock: 'identity' }),
    ]),
  );
});

it.each(['scene-association', 'attached-canonical'] as const)(
  'locks the character on a legacy shot from %s even without creative detail',
  (source) => {
    const { request } = fixture();
    const catalog = promptCatalog(compileFixture().sidecar);
    const hoa = CAST[0]!;
    const pkg = compileCurrentShotPrompt({
      request: {
        ...request,
        projectId: catalog.projectId,
        shotId: 'implicit:2',
        attachedReferenceKeys: source === 'attached-canonical' ? [hoa.canonicalReferenceId] : [],
      },
      scene: { order: 2, description: 'Tiểu Hoa đi dạo', durationSeconds: 8 },
      shot: undefined,
      detail: undefined,
      ...(source === 'scene-association' ? { characterIds: [hoa.id] } : {}),
      characters: CAST,
      providers: [FLOW],
      library: [...catalog.library],
      references: [...catalog.references],
      libraryComplete: true,
    });
    expect(pkg.referenceBindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ subjectLabel: 'Tiểu Hoa', lock: 'identity' }),
      ]),
    );
  },
);

it('drafts with current image context while leaving an unknown live input catalog unchanged', () => {
  const { request } = fixture();
  const catalog = promptCatalog(compileFixture().sidecar);
  const hoa = CAST[0]!;
  const providers = [
    {
      ...FLOW,
      capabilities: FLOW.capabilities.map((cap) =>
        cap.mediaType === 'video' ? { ...cap, referenceInputs: [], referenceMediaInputs: [] } : cap,
      ),
    },
  ];
  const before = JSON.stringify(providers);
  const pkg = compileCurrentShotPrompt({
    request: {
      ...request,
      projectId: catalog.projectId,
      shotId: 'implicit:2',
      attachedReferenceKeys: [hoa.canonicalReferenceId],
    },
    scene: { order: 2, description: 'Tiểu Hoa đi dạo', durationSeconds: 8 },
    shot: undefined,
    detail: undefined,
    characterIds: [hoa.id],
    characters: CAST,
    providers,
    library: [...catalog.library],
    references: [...catalog.references],
    libraryComplete: true,
  });
  expect(
    pkg.referenceBindings.some(
      (binding) => binding.subjectLabel === 'Tiểu Hoa' && binding.lock === 'identity',
    ),
  ).toBe(true);
  expect(JSON.stringify(providers)).toBe(before);
  expect(
    providers[0]!.capabilities.find((cap) => cap.mediaType === 'video')!.referenceInputs,
  ).toEqual([]);
});

it('uses the current selected video duration when the script has a longer editorial duration', () => {
  const { request } = fixture();
  const catalog = promptCatalog(compileFixture().sidecar);
  const pkg = compileCurrentShotPrompt({
    request: { ...request, target: { ...request.target, generationDuration: '6s' } },
    scene: { order: 1, description: 'Một tách cà phê bốc khói', durationSeconds: 8 },
    shot: undefined,
    detail: undefined,
    characterIds: [],
    characters: CAST,
    providers: [FLOW],
    library: [...catalog.library],
    references: [...catalog.references],
    libraryComplete: true,
  });
  expect(pkg.target.duration).toBe('6s');
  expect(pkg.target.editorialDurationSeconds).toBe(6);
});

it('recovers the active and latest terminal job from disk without issuing another supplier call', async () => {
  const { storage, service, request, port } = fixture();
  const first = service.request(request);
  expect(
    service.latest({
      projectId: request.projectId,
      contentId: request.contentId,
      shotId: request.shotId,
    })?.id,
  ).toBe(first.id);
  await vi.waitFor(() => expect(service.get({ id: first.id }).state).toBe('completed'));
  await service.close();
  const restarted = new StudioPromptAssistService(
    new FilePromptAssistStorage(roots.at(-1)!),
    async () => {
      throw new Error('recovery must not compile');
    },
    () => {
      throw new Error('recovery must not call agy');
    },
  );
  expect(
    restarted.latest({
      projectId: request.projectId,
      contentId: request.contentId,
      shotId: request.shotId,
    }),
  ).toMatchObject({ id: first.id, state: 'completed', input: request });
  expect(
    restarted.latest({
      projectId: request.projectId,
      contentId: request.contentId,
      shotId: 'another-shot',
    }),
  ).toBeNull();
  expect(port.run).toHaveBeenCalledTimes(1);
  const interrupted = {
    ...first,
    id: 'assist_' + 'b'.repeat(32),
    startedAt: '2099-01-01T00:00:00Z',
  };
  storage.saveJob(interrupted);
  expect(
    restarted.latest({
      projectId: request.projectId,
      contentId: request.contentId,
      shotId: request.shotId,
    }),
  ).toMatchObject({
    id: interrupted.id,
    state: 'failed',
    message: 'Phiên viết đã dừng — thử Viết lại',
  });
  await restarted.close();
});

it('normalizes legacy and explicit current shot facts, exact dialogue, references and continuity identically', () => {
  const { request } = fixture();
  const catalog = promptCatalog(compileFixture().sidecar);
  const common = {
    request: {
      ...request,
      projectId: catalog.projectId,
      attachedReferenceKeys: [CAST[0]!.canonicalReferenceId],
      attachedReferences: [
        { key: CAST[0]!.canonicalReferenceId, role: 'character', note: 'giữ trang phục' },
      ],
    },
    scene: { order: 2, description: 'Tiểu Hoa mở sách', durationSeconds: 8 },
    detail: {
      sceneOrder: 2,
      title: '',
      characterHints: ['Tiểu Hoa'],
      dialogue: 'Đây là trang đầu tiên.',
      voiceOver: '',
      onScreenText: '',
      camera: 'medium shot',
      audioNotes: '',
      storyboardPrompt: '',
      generationNotes: '',
      durationCompatibility: 'compatible' as const,
      referenceRequirements: [],
    },
    scriptRevision: 4,
    continuity: { previous: 'Đặt sách lên bàn', next: 'Khép sách' },
    characters: CAST,
    providers: [FLOW],
    library: [...catalog.library],
    references: [...catalog.references],
    libraryComplete: true,
  };
  const legacy = prepareCurrentShotPrompt({ ...common, shot: undefined });
  const explicit = prepareCurrentShotPrompt({
    ...common,
    shot: {
      shotId: 'shot_explicit',
      contentId: request.contentId,
      shotOrder: 1,
      isPrimary: true,
      archived: false,
      archivedAt: null,
      revision: 3,
      contentRevision: 2,
      createdAt: '',
      updatedAt: '',
      durationSeconds: 8,
      visualDescription: common.scene.description,
      ...common.detail,
    },
  });
  expect(explicit.context.fixed).toEqual(legacy.context.fixed);
  expect(explicit.context.fixed.dialogue).toBe('Đây là trang đầu tiên.');
  expect(explicit.context.fixed.subjects[0]?.traits).toBe(CAST[0]!.invariantTraits);
  expect(explicit.context.fixed.references[0]).toMatchObject({
    role: 'character',
    note: 'giữ trang phục',
  });
  expect(explicit.context.continuity).toEqual(common.continuity);
  expect(explicit.context.creativeFreedom).not.toContain('camera');
  const edited = prepareCurrentShotPrompt({
    ...common,
    scene: { ...common.scene, description: 'Tiểu Hoa đóng sách' },
    shot: undefined,
  });
  expect(edited.context.fixed.action).toBe('Tiểu Hoa đóng sách');
});

it('persists the exact request, normalized context and staged skill versions beside the accepted sibling', async () => {
  const { storage, parent, request, port } = fixture();
  const context = {
    schemaVersion: 1 as const,
    source: { sceneOrder: 1, scriptRevision: 2, shotRevision: null },
    fixed: {
      action: 'Tiểu Hoa đi dạo',
      dialogue: '',
      voiceOver: '',
      onScreenText: '',
      duration: '8s',
      aspectRatio: '9:16',
      subjects: [],
      references: [],
    },
    direction: { camera: '', audioNotes: '', generationNotes: '', director: {} },
    continuity: { previous: 'Ra cửa', next: 'Đến biển' },
    creativeFreedom: ['lighting'],
  };
  const skill = { file: 'rules/SKILL.md', sha256: 'c'.repeat(64), bytes: 42 };
  const original = vi.mocked(port.run).getMockImplementation()!;
  vi.mocked(port.run).mockImplementation(async (input, options) => ({
    ...(await original(input, options)),
    contextFiles: [skill, { file: 'echoo-shot-facts.json', sha256: 'd'.repeat(64), bytes: 500 }],
  }));
  const service = new StudioPromptAssistService(
    storage,
    async () => ({ package: parent, context }),
    () => port,
  );
  const richRequest = { ...request, currentPrompt: 'Nội dung bản nháp chi tiết. '.repeat(250) };
  const job = service.request(richRequest);
  await vi.waitFor(() => expect(service.get({ id: job.id }).state).toBe('completed'));
  expect(storage.readJob(job.id)).toMatchObject({
    input: richRequest,
    context,
    skills: [skill],
    instructionVersion: 'm09c-ai-context-v3',
  });
  const sent = vi.mocked(port.run).mock.calls[0]![0];
  const facts = JSON.parse(sent.context.documents![0]!.text) as {
    shotContext: typeof context;
    note: string;
    'bản hiện tại': string;
  };
  expect(facts.shotContext.fixed.action).toBe(context.fixed.action);
  expect(facts.note).toBe(request.note);
  expect(facts['bản hiện tại']).toBe(richRequest.currentPrompt);
  await service.close();
});

it('keeps actionable readiness diagnostics when the CLI cannot start before a run', async () => {
  const { service, port, request } = fixture();
  vi.mocked(port.check).mockResolvedValue({
    state: 'unavailable',
    identity: null,
    capabilities: null,
    checkedAt: '2026-11-15T00:00:00Z',
    diagnostics: ['version_failed: timeout'],
  });
  const job = service.request(request);
  await vi.waitFor(() => expect(service.get({ id: job.id }).state).toBe('failed'));
  expect(service.get({ id: job.id })).toMatchObject({
    message: 'agy khởi động quá lâu — thử Viết lại',
    supplier: { status: 'unavailable', diagnostics: ['version_failed: timeout'] },
  });
  expect(port.run).not.toHaveBeenCalled();
  await service.close();
});

it('retries the observed transient file lock without deleting the old file or hiding a permission error', () => {
  const wait = vi.fn();
  const rename = vi
    .fn()
    .mockImplementationOnce(() => {
      throw Object.assign(new Error('busy'), { code: 'EPERM' });
    })
    .mockImplementation(() => undefined);
  replacePromptFile('new.tmp', 'old.json', { rename, wait });
  expect(rename).toHaveBeenCalledTimes(2);
  expect(wait).toHaveBeenCalledExactlyOnceWith(50);
  const denied = vi.fn(() => {
    throw Object.assign(new Error('denied'), { code: 'EACCES' });
  });
  expect(() => replacePromptFile('new.tmp', 'old.json', { rename: denied, wait })).toThrow(
    'denied',
  );
  expect(denied).toHaveBeenCalledTimes(1);
});

const linkedShot = {
  schemaVersion: 1 as const,
  source: { sceneOrder: 2, scriptRevision: 5, shotRevision: 7 },
  fixed: {
    action: 'Tiểu Hoa bước qua cửa',
    duration: '8s',
    aspectRatio: '9:16',
    dialogue: '',
    voiceOver: '',
    onScreenText: '',
    subjects: [],
    references: [],
  },
  direction: { camera: '', audioNotes: '', generationNotes: '', director: {} },
  continuity: { previous: null, next: null },
  creativeFreedom: [],
};

it('uses one 900-second supplier call for the whole script and isolates invalid Shot output', async () => {
  const { parent, port, request, storage } = fixture();
  const sample = replayFixture('valid-agy');
  vi.mocked(port.run).mockImplementation(async (input) => ({
    ...sample.result,
    requestId: input.requestId,
    json: {
      continuity: {
        character: 'Tiểu Hoa',
        wardrobe: 'cream cardigan',
        props: 'canvas bag',
        location: 'café',
        light: 'morning',
      },
      prompts: [
        { ...(sample.result.json as object), shot: 'shot-1' },
        {
          ...(sample.result.json as object),
          shot: 'shot-2',
          positiveText: 'Tiểu Hoa ' + 'x'.repeat(3990),
        },
      ],
    },
  }));
  const service = new StudioPromptAssistService(
    storage,
    async () => ({ package: parent, context: linkedShot }),
    () => port,
  );
  const base = { ...request, sourceRevision: { scriptRevision: 5, shotContentRevision: 7 } };
  const job = service.requestBatch([
    base,
    { ...base, shotId: 'other-shot' },
    { ...base, shotId: 'missing-shot' },
  ]);
  await vi.waitFor(() => expect(service.get({ id: job.id }).state).toBe('completed'));
  expect(port.run).toHaveBeenCalledOnce();
  const sent = vi.mocked(port.run).mock.calls[0]![0];
  expect(sent.timeoutMs).toBe(900_000);
  expect(sent.context.documents?.map(({ name }) => name)).toEqual([
    'shot-1.json',
    'shot-2.json',
    'shot-3.json',
  ]);
  expect(service.get({ id: job.id }).batch).toMatchObject({
    continuity: { wardrobe: 'cream cardigan', props: 'canvas bag' },
    shots: [
      { shotId: request.shotId, text: expect.stringContaining('Tiểu Hoa') },
      { shotId: 'other-shot', refusal: 'ASSIST_OUTPUT_BUDGET' },
      { shotId: 'missing-shot', refusal: expect.stringContaining('AI thiếu') },
    ],
  });
  await service.close();
});

it('logs repair parent, finding, proposed lesson and explicit ledger append independently', async () => {
  const { parent, port, request, storage } = fixture();
  const sample = replayFixture('valid-agy');
  const lesson = {
    symptom: 'Cửa mở thêm khi tay rời',
    rootCause: 'Hình học không nhất quán',
    fix: 'Bắt đầu với cửa mở sẵn',
  };
  vi.mocked(port.run).mockImplementation(async (input) => ({
    ...sample.result,
    requestId: input.requestId,
    status: 'completed',
    error: null,
    diagnostics: [],
    json: {
      ...(sample.result.json as object),
      changes: ['Chuyển sang cửa mở sẵn'],
      lesson,
    },
  }));
  const append = vi.fn(() => ({
    id: 'PE-ERR-47',
    file: 'prompt-lessons-ledger.md',
    row: '| PE-ERR-47 | OPEN |',
    beforeSha256: 'a'.repeat(64),
    afterSha256: 'b'.repeat(64),
  }));
  const service = new StudioPromptAssistService(
    storage,
    async () => ({ package: parent, context: linkedShot }),
    () => port,
    undefined,
    { next: () => 'PE-ERR-47', append },
  );
  const repair = {
    qcJobId: 'aiqc_' + '1'.repeat(32),
    takeId: 'take',
    takeDigest: '2'.repeat(64),
    parentJobId: 'generation_job',
    parentPromptSource: null,
    frames: [],
    reason: 'cửa tự mở, mọc thêm cánh cửa',
    findings: [
      {
        id: 'finding1',
        criterion: 'continuity' as const,
        certainty: 'clear' as const,
        severity: 'major' as const,
        frameFile: 'f1.jpg',
        relatedFrames: [],
        timecode: '00:01',
        observed: 'Cửa thứ hai',
        whyItMatters: 'Raccord',
        suggestedFix: 'Cửa mở sẵn',
      },
    ],
  };
  const job = service.request(request, repair);
  await vi.waitFor(() => expect(service.get({ id: job.id }).state).toBe('completed'));
  expect(port.run).toHaveBeenCalledOnce();
  expect(vi.mocked(port.run).mock.calls[0]?.[0].context.documents?.[0]?.text).toContain(
    repair.reason,
  );
  expect(storage.readJob(job.id)).toMatchObject({ repair, lesson: { ...lesson, id: 'PE-ERR-47' } });
  expect(append).not.toHaveBeenCalled();
  service.appendLesson({ jobId: job.id, lesson });
  service.appendLesson({ jobId: job.id, lesson });
  expect(append).toHaveBeenCalledOnce();
  expect(storage.readJob(job.id)?.lessonAppended).toMatchObject({
    id: 'PE-ERR-47',
    beforeSha256: 'a'.repeat(64),
    afterSha256: 'b'.repeat(64),
  });
  await service.close();
});
