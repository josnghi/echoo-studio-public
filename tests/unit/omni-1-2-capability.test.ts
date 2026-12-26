import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRuntime } from '../../apps/control-plane/src/runtime';
import { generationSettingsSchema } from '../../packages/contracts/src';
import {
  providerCapabilityMatch,
  providerDurationValues,
  OMNI_1_2_DURATION_RANGE,
} from '../../packages/contracts/src/studio';
import { mapGenerationDuration } from '../../packages/domain/src/director-decision';
import { resolvePromptTarget } from '../../packages/domain/src/prompt-compiler';
import { intake } from '../fixtures/m09c/materials';
import { RecordingPresenceChannel } from '../helpers/runtime';

const settings = {
  mediaType: 'video' as const,
  model: 'Omni 1.2 Flash',
  aspectRatio: '9:16' as const,
  resolution: '360p' as const,
  duration: '8s',
  batchCount: 1,
};

describe('Omni 1.2 model and mode capabilities', () => {
  it('composes the current-model decision guard for a historical pending approval and still permits rejection', async () => {
    const stateRoot = mkdtempSync(path.join(tmpdir(), 'echoo-retired-decision-'));
    const presence = new RecordingPresenceChannel();
    const runtime = createRuntime({ stateRoot, presenceChannel: presence });
    try {
      const workspace = await runtime.application.studioWorkspacesCreate({
        name: 'Retired decision',
        description: '',
        providerLink: null,
      });
      const content = await runtime.application.studioWorkspaceContentsCreate({
        projectId: workspace.projectId,
        contentDate: '2026-11-08',
        title: 'History',
        format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
      });
      const script = (await runtime.application.kocScriptsGet(content.scriptId))!;
      // A historical persisted pending row, not a newly prepared unsupported request.
      const pending = runtime.store.createApprovalRequest(
        {
          jobId: null,
          scriptId: script.id,
          kind: 'live_google_flow',
          summary: {
            scriptRevision: script.revision,
            profileRevision: 1,
            sceneCount: 0,
            referenceCount: 0,
            capabilityCount: 1,
            estimatedCredits: 8,
            preflightVerdict: 'ready',
            preflightReportId: 'historical_report',
            requestedModel: 'Omni 1.1 Flash',
            requestedDuration: '8s',
            requestedResolution: '720p',
            requestedAspectRatio: '9:16',
            requestedBatchCount: 1,
          },
        },
        60_000,
        'test_retired_pending',
      );
      const before = runtime.store.getApprovalRequest(pending.id);
      const issued = await runtime.decisions.presenceChallengeCreate({
        purpose: 'approval_decision',
        subjectId: pending.id,
        subjectRevision: pending.revision,
        decision: 'approve',
      });
      await expect(
        runtime.decisions.approvalsDecide({
          requestId: pending.id,
          expectedRevision: pending.revision,
          decision: 'approve',
          note: '',
          presence: { proofId: issued.proofId, code: presence.codeFor(issued.proofId) },
        }),
      ).rejects.toMatchObject({
        code: 'LIVE_PROVIDER_CAPABILITY_UNAVAILABLE',
        message: 'model:Omni 1.1 Flash',
      });
      expect(runtime.store.getApprovalRequest(pending.id)).toEqual(before);
      expect(runtime.store.listApprovalDecisions(pending.id)).toEqual([]);
      expect(runtime.store.listJobs({ limit: 100 })).toEqual([]);
      const reject = await runtime.decisions.presenceChallengeCreate({
        purpose: 'approval_decision',
        subjectId: pending.id,
        subjectRevision: pending.revision,
        decision: 'reject',
      });
      expect(
        await runtime.decisions.approvalsDecide({
          requestId: pending.id,
          expectedRevision: pending.revision,
          decision: 'reject',
          note: '',
          presence: { proofId: reject.proofId, code: presence.codeFor(reject.proofId) },
        }),
      ).toMatchObject({ state: 'rejected', summary: { requestedModel: 'Omni 1.1 Flash' } });
    } finally {
      await runtime.close();
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
  it('refuses an unsupported saved draft by name and persists the same request after duration correction', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-omni12-draft-'));
    const runtime = createRuntime({ stateRoot: root });
    try {
      const app = runtime.application;
      const project = await app.studioWorkspacesCreate({
        name: 'Omni draft',
        description: '',
        providerLink: null,
      });
      const content = await app.studioWorkspaceContentsCreate({
        projectId: project.projectId,
        contentDate: '2026-11-07',
        title: 'Draft',
        format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
      });
      const script = (await app.kocScriptsGet(content.scriptId))!;
      await app.kocScriptsUpdate({
        scriptId: script.id,
        expectedRevision: script.revision,
        profileId: script.profileId,
        title: script.title,
        brief: script.brief,
        burnSubtitles: false,
        scenes: [{ order: 1, description: 'Scene', durationSeconds: 5 }],
        referenceIds: [],
      });
      const request = {
        contentId: content.id,
        sceneOrder: 1,
        targetKind: 'content_result',
        expectedRevision: 0,
        configuration: {
          providerId: 'google_flow',
          model: 'Omni 1.2 Flash',
          aspect: '9:16',
          resolution: '720p',
          duration: '11s',
          videoMode: 'Frames',
          batchCount: 1,
          budget: 30,
          promptOverride: null,
          pickedReferenceKeys: [],
          detachedKeys: [],
        },
      };
      await expect(app.studioGenerationDraftSave(request)).rejects.toMatchObject({
        code: 'GENERATION_DURATION_UNSUPPORTED',
      });
      const saved = await app.studioGenerationDraftSave({
        ...request,
        configuration: { ...request.configuration, duration: '10s' },
      });
      expect(saved.configuration).toMatchObject({
        model: 'Omni 1.2 Flash',
        videoMode: 'Frames',
        duration: '10s',
      });
      expect(saved.revision).toBe(1);
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
  it('recommends the smallest selected-mode value at or above editorial, keeps the separate SI margin default', () => {
    const capability = { durations: [], durationRange: OMNI_1_2_DURATION_RANGE };
    expect(
      mapGenerationDuration(6_000_000n, providerDurationValues(capability, 'Frames'), 0n),
    ).toBe('6s');
    expect(
      mapGenerationDuration(6_100_000n, providerDurationValues(capability, 'Ingredients'), 0n),
    ).toBe('7s');
    expect(mapGenerationDuration(6_000_000n, providerDurationValues(capability, 'Frames'))).toBe(
      '7s',
    );
    expect(() =>
      mapGenerationDuration(11_000_000n, providerDurationValues(capability, 'Frames'), 0n),
    ).toThrowError(expect.objectContaining({ code: 'GENERATION_DURATION_UNAVAILABLE' }));
  });
  it('accepts every additive second, preserves old settings without adding a mode', () => {
    for (let n = 3; n <= 15; n++)
      expect(generationSettingsSchema.parse({ ...settings, duration: `${n}s` })).toMatchObject({
        duration: `${n}s`,
      });
    expect(generationSettingsSchema.parse(settings)).toEqual(settings);
    for (const duration of ['2s', '16s']) {
      const parsed = generationSettingsSchema.safeParse({ ...settings, duration });
      expect(parsed.success).toBe(false);
      if (!parsed.success) expect(parsed.error.issues[0]?.path).toEqual(['duration']);
    }
  });

  it('uses the selected model and mode, keeps named models and refuses unsupported seconds', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-omni12-'));
    const runtime = createRuntime({ stateRoot: root });
    try {
      const flow = (await runtime.application.providerCapabilitiesList()).find(
        (p) => p.id === 'google_flow',
      )!;
      expect(
        flow.capabilities.filter((c) => c.mediaType === 'video').flatMap((c) => c.models),
      ).toEqual(['Omni 1.2 Flash', 'Veo 3.1 - Lite']);
      for (const duration of ['3s', '8s', '10s'])
        expect(
          providerCapabilityMatch(flow, { ...settings, duration, videoMode: 'Frames' }),
        ).toEqual({ available: true, reason: null });
      for (const duration of ['2s', '11s', '15s', '16s'])
        expect(
          providerCapabilityMatch(flow, { ...settings, duration, videoMode: 'Frames' }),
        ).toEqual({ available: false, reason: `duration:${duration}` });
      expect(
        providerCapabilityMatch(flow, { ...settings, duration: '15s', videoMode: 'Ingredients' }),
      ).toEqual({ available: true, reason: null });
      expect(
        providerCapabilityMatch(flow, { ...settings, model: 'Omni 1.1 Flash', duration: '11s' }),
      ).toEqual({ available: false, reason: 'model:Omni 1.1 Flash' });
      expect(
        providerCapabilityMatch(flow, {
          ...settings,
          model: 'Veo 3.1 - Lite',
          resolution: '720p',
          duration: '10s',
        }),
      ).toEqual({ available: false, reason: 'duration:10s' });
      expect(providerCapabilityMatch(flow, { ...settings, model: 'Veo 3.1 - Fast' })).toEqual({
        available: false,
        reason: 'model:Veo 3.1 - Fast',
      });
      const shot = intake().scenes[0]!.shots[0]!;
      const target = {
        providerId: 'google_flow',
        model: 'Omni 1.2 Flash',
        targetKind: 'shot_video' as const,
        aspectRatio: '9:16',
        generationDuration: '10s',
        videoMode: 'Frames' as const,
      };
      expect(resolvePromptTarget([flow], target, shot)).toMatchObject({
        model: 'Omni 1.2 Flash',
        videoMode: 'Frames',
        duration: '10s',
      });
      expect(
        resolvePromptTarget(
          [flow],
          { ...target, videoMode: 'Ingredients', generationDuration: '15s' },
          shot,
        ),
      ).toMatchObject({ model: 'Omni 1.2 Flash', videoMode: 'Ingredients', duration: '15s' });
      expect(() =>
        resolvePromptTarget([flow], { ...target, generationDuration: '11s' }, shot),
      ).toThrowError(
        expect.objectContaining({
          reasons: expect.arrayContaining([
            expect.objectContaining({ reason: 'DURATION_UNSUPPORTED' }),
          ]),
        }),
      );
    } finally {
      await runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
