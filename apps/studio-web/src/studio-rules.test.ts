import { describe, expect, it } from 'vitest';
import type {
  ProviderCapabilityView,
  StudioCandidateView,
  StudioCharacterView,
  StudioGenerationResultView,
  StudioSceneResultView,
} from '../../../packages/loopback-transport/src/contracts/studio';
import type {
  JobEventView,
  KocReferenceView,
} from '../../../packages/loopback-transport/src/contracts/index';
import {
  automaticReferenceOrigins,
  composeGenerationPrompt,
  directorPromptOverride,
  effectiveProviderInputPlan,
  generationOutcome,
  generationSuperseded,
  referenceAttachWait,
  sceneHasUnreviewedResults,
  sceneCharacterAttachments,
  sceneFrameChoiceOwed,
  sceneLatestRunOutcome,
  sceneUsability,
  supportedAspectRatios,
} from './studio-rules';

describe('VIDEO-REF-01A effective provider input planning', () => {
  type Input = { key: string; mediaType: 'image' | 'video' };
  const frame: Input = { key: 'scene-frame', mediaType: 'image' };
  const character: Input = { key: 'tieu-hoa-canonical', mediaType: 'image' };
  const video: Input = { key: 'video-source', mediaType: 'video' };
  const image: Input = { key: 'manual-image', mediaType: 'image' };

  it('keeps the stored scene keyframe alongside an explicit video source for Omni', () => {
    const inputs = [
      { sourceRole: 'scene_keyframe' as const, value: frame },
      { sourceRole: 'reference' as const, value: video },
    ];
    expect(effectiveProviderInputPlan('video', inputs)).toEqual([
      { sourceRole: 'scene_keyframe', value: frame },
      { sourceRole: 'reference', value: video },
    ]);
    // Planning is a projection only: the chosen scene frame remains the same durable value.
    expect(frame).toEqual({ key: 'scene-frame', mediaType: 'image' });
  });

  it('keeps character images, the scene keyframe and the explicit video', () => {
    expect(
      effectiveProviderInputPlan('video', [
        { sourceRole: 'reference' as const, value: character },
        { sourceRole: 'scene_keyframe' as const, value: frame },
        { sourceRole: 'reference' as const, value: video },
      ]),
    ).toEqual([
      { sourceRole: 'reference', value: character },
      { sourceRole: 'scene_keyframe', value: frame },
      { sourceRole: 'reference', value: video },
    ]);
    expect(frame).toEqual({ key: 'scene-frame', mediaType: 'image' });
  });

  it('keeps image keyframes where V2V has no explicit video source and never hides explicit inputs', () => {
    expect(
      effectiveProviderInputPlan('video', [
        { sourceRole: 'scene_keyframe' as const, value: frame },
      ]),
    ).toEqual([{ sourceRole: 'scene_keyframe', value: frame }]);
    expect(
      effectiveProviderInputPlan('video', [
        { sourceRole: 'reference' as const, value: image },
        { sourceRole: 'reference' as const, value: video },
      ]),
    ).toEqual([
      { sourceRole: 'reference', value: image },
      { sourceRole: 'reference', value: video },
    ]);
  });
});

const provider: ProviderCapabilityView = {
  contractVersion: 1,
  id: 'google_flow',
  displayName: 'Google Flow',
  kind: 'browser_rpa',
  supported: true,
  capabilities: [
    {
      mediaType: 'image',
      aspectRatios: ['16:9', '1:1'],
      durations: [],
      resolutions: [],
      models: ['Nano Banana 2'],
      batchCounts: [1],
      spendsMoney: false,
      referenceInputs: ['local_managed_asset'],
    },
  ],
  costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
  readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
};

function reference(id: string, label: string, notes: string): KocReferenceView {
  return {
    id,
    contractVersion: 1,
    projectId: 'project',
    profileId: 'profile',
    label,
    kind: 'character',
    assetSha256: 'a'.repeat(64),
    mimeType: 'image/png',
    sizeBytes: 1,
    orchestratorVisibility: 'metadata_only',
    notes,
    revision: 1,
    createdAt: '2026-09-09T00:00:00.000Z',
    updatedAt: '2026-09-09T00:00:00.000Z',
  };
}

function character(id: string, name: string, canonicalReferenceId: string): StudioCharacterView {
  return {
    contractVersion: 1,
    id,
    projectId: 'project',
    name,
    invariantTraits: `${name} tóc đen`,
    canonicalReferenceId,
    lookReferenceIds: [],
    projectCount: 1,
    revision: 1,
    createdAt: '2026-09-09T00:00:00.000Z',
    updatedAt: '2026-09-09T00:00:00.000Z',
  };
}

/**
 * M06-1f §7. The frame shape is a property of the provider and the media type, not a constant.
 *
 * The Studio offered `9:16`, `16:9` and `1:1` from a literal list while the contract accepted only
 * the first two, so one of the three options a person could see could not be sent at all — and
 * meanwhile Flow's image composer was offering five and its video composer two.
 */
describe('M06-1f §7 frame shapes come from the capability', () => {
  it('offers what the capability declares, in the order it declares it', () => {
    expect(supportedAspectRatios([provider], 'image')).toEqual(['16:9', '1:1']);
  });

  it('offers nothing where no capability declares one, rather than a default', () => {
    // Spec §9.1: unknown is not supported. There is no video capability here, so there is no answer,
    // and the surface says so instead of falling back to the ratio that used to be hardcoded.
    expect(supportedAspectRatios([provider], 'video')).toEqual([]);
    // The type says `supported` is always `true`; the guard is for a value that arrived over the
    // wire and was never type-checked, so the test builds one the type would not allow.
    const unsupported = { ...provider, supported: false } as unknown as ProviderCapabilityView;
    expect(supportedAspectRatios([unsupported], 'image')).toEqual([]);
  });
});

/**
 * M06-1f §4. A scene's characters are attached, and the one that cannot be is named.
 *
 * The storyboard surface showed *Đang đính kèm 0/4* for a scene whose script had a character
 * attached, and Flow duly produced a stranger.
 */
describe('M06-1f §4 scene character attachments', () => {
  const hoa = character('studio_character_hoa', 'Tiểu Hoa', 'koc_reference_hoa');
  const bo = character('studio_character_bo', 'Bé Bơ', '');
  const references = [reference('koc_reference_hoa', 'Ảnh chuẩn Tiểu Hoa', 'Tóc đen dài')];

  it('makes the first resolvable character the anchor and attaches the rest in order', () => {
    const second = character('studio_character_two', 'Chị Hai', 'koc_reference_two');
    const attachments = sceneCharacterAttachments(
      [hoa.id, second.id],
      [hoa, second],
      [...references, reference('koc_reference_two', 'Ảnh chuẩn Chị Hai', '')],
    );
    expect(attachments.anchorReferenceId).toBe('koc_reference_hoa');
    expect(attachments.referenceIds).toEqual(['koc_reference_hoa', 'koc_reference_two']);
    expect(attachments.withoutCanonicalImage).toEqual([]);
  });

  it('names a character whose canonical image cannot be resolved instead of dropping it', () => {
    const attachments = sceneCharacterAttachments([bo.id, hoa.id], [hoa, bo], references);
    expect(attachments.withoutCanonicalImage).toEqual(['Bé Bơ']);
    // The anchor is the first character that actually has an image, not the first in the scene.
    expect(attachments.anchorReferenceId).toBe('koc_reference_hoa');
    // And a character with no image still contributes what it invariably looks like (§8).
    expect(attachments.traits.map((item) => item.name)).toEqual(['Bé Bơ', 'Tiểu Hoa']);
  });

  it('refuses to resolve a reference the project no longer holds', () => {
    expect(sceneCharacterAttachments([hoa.id], [hoa], [])).toMatchObject({
      referenceIds: [],
      withoutCanonicalImage: ['Tiểu Hoa'],
    });
  });
});

/**
 * M06-1f §3. A batch of four contains a decision, and the next step refuses without it.
 */
describe('M06-1f §3 whether a scene owes a choice of image', () => {
  const result = (mimeTypes: string[]): StudioSceneResultView => ({
    sceneOrder: 1,
    sceneLabel: 'Cảnh một',
    requestedOutputCount: mimeTypes.length,
    usableOutputCount: mimeTypes.length,
    generations: [
      {
        contractVersion: 1,
        projectId: 'project',
        jobId: 'job',
        providerId: 'google_flow',
        providerDisplayName: 'Google Flow',
        createdAt: '2026-09-07T00:00:00.000Z',
        targetKind: null,
        state: 'succeeded',
        terminal: true,
        failure: null,
        requestedOutputCount: mimeTypes.length,
        usableOutputCount: mimeTypes.length,
        candidates: mimeTypes.map((mimeType, index) => ({
          ordinal: index + 1,
          disposition: 'completed' as const,
          progress: null,
          providerMessage: null,
          providerMessageSource: null,
          assetId: `asset_${String(index)}`,
          mimeType,
          usable: true,
        })),
        updatedAt: '2026-09-09T00:00:00.000Z',
      },
    ],
  });

  it('owes a choice when several usable images exist and none was chosen', () => {
    expect(sceneFrameChoiceOwed(result(['image/jpeg', 'image/jpeg']), null)).toBe(true);
  });

  it('owes nothing once one is chosen, and nothing when there was never a choice', () => {
    expect(sceneFrameChoiceOwed(result(['image/jpeg', 'image/jpeg']), { assetId: 'asset_0' })).toBe(
      false,
    );
    expect(sceneFrameChoiceOwed(result(['image/jpeg']), null)).toBe(false);
    expect(sceneFrameChoiceOwed(undefined, null)).toBe(false);
  });

  it('ignores video candidates, because a scene frame is what the next step attaches', () => {
    expect(sceneFrameChoiceOwed(result(['video/mp4', 'video/mp4']), null)).toBe(false);
  });
});

/**
 * M06-1f §8. Echoo may compose a prompt; Echoo may never silently send something else.
 *
 * The Product Owner's complaint was that the prompt engine forwarded the scene description verbatim
 * — *"chỉ lấy y chang nội dung nhập thôi"*. The danger in the fix is a hidden rewrite, which is
 * worse than a plain prompt, so what is pinned here is that composition is deterministic, uses only
 * data this build already holds, and leaves the scene's own words first and intact.
 */
describe('M06-1f §8 prompt composition', () => {
  const scene = 'Tiểu Hoa bước tới trước camera.';

  it('keeps the scene text first and adds only what Echoo already knows', () => {
    expect(
      composeGenerationPrompt({
        scene,
        characterTraits: [{ name: 'Tiểu Hoa', traits: 'Tóc đen dài, gương mặt trái xoan' }],
        references: [
          {
            label: 'Trang phục đi biển',
            notes: 'Váy xanh, dép cói',
            orchestratorVisibility: 'metadata_only',
          },
        ],
      }),
    ).toBe(
      [
        scene,
        'Nhân vật Tiểu Hoa: Tóc đen dài, gương mặt trái xoan',
        'Tư liệu Trang phục đi biển: Váy xanh, dép cói',
      ].join('\n'),
    );
  });

  it.each(['private', undefined, '', 'unknown'])(
    'excludes reference notes for visibility %s',
    (orchestratorVisibility) => {
      expect(
        composeGenerationPrompt({
          scene,
          characterTraits: [],
          references: [{ label: 'Secret', notes: 'PRIVATE_MARKER', orchestratorVisibility }],
        }),
      ).toBe(scene);
      expect(
        composeGenerationPrompt({
          scene,
          characterTraits: [],
          references: [
            { label: 'Shared', notes: 'SHARED_MARKER', orchestratorVisibility: 'metadata_only' },
          ],
        }),
      ).toContain('SHARED_MARKER');
    },
  );

  it('is deterministic: the same inputs compose the same text every time', () => {
    const input = {
      scene,
      characterTraits: [{ name: 'Tiểu Hoa', traits: 'Tóc đen' }],
      references: [{ label: 'Túi cói', notes: 'Màu sáng' }],
    };
    expect(composeGenerationPrompt(input)).toBe(composeGenerationPrompt(input));
  });

  it('invents nothing for a reference nobody described', () => {
    expect(
      composeGenerationPrompt({
        scene,
        characterTraits: [],
        references: [{ label: 'Ảnh gốc', notes: '   ' }],
      }),
    ).toBe(scene);
  });

  it('invalidates filled Director text on metadata, reorder or removal, using context rather than note text', () => {
    const filled = JSON.stringify([
      ['ref', 1, 'metadata_only'],
      ['ref2', 1, 'metadata_only'],
    ]);
    const text = 'Scene with SHARED_NOTE';
    expect(directorPromptOverride(text, filled, filled)).toBe(text);
    for (const current of [
      JSON.stringify([
        ['ref', 2, 'private'],
        ['ref2', 1, 'metadata_only'],
      ]),
      JSON.stringify([
        ['ref2', 1, 'metadata_only'],
        ['ref', 1, 'metadata_only'],
      ]),
      JSON.stringify([['ref2', 1, 'metadata_only']]),
    ])
      expect(directorPromptOverride(text, filled, current)).toBeUndefined();
    expect(directorPromptOverride('Person text', undefined, 'changed')).toBe('Person text');
  });

  it('composes to nothing when there is nothing to compose from', () => {
    // An empty result is what the surface refuses on, rather than sending a prompt made of labels.
    expect(composeGenerationPrompt({ scene: '  ', characterTraits: [], references: [] })).toBe('');
  });
});

/**
 * M06-1g §1. A decision is not a cache.
 */
describe('M06-1g §1 whether a scene has results nobody has acted on', () => {
  const generation = (jobId: string, updatedAt: string, mimeType = 'image/jpeg') => ({
    contractVersion: 1 as const,
    projectId: 'project',
    jobId,
    providerId: 'google_flow',
    providerDisplayName: 'Google Flow',
    createdAt: '2026-09-07T00:00:00.000Z',
    targetKind: null,
    state: 'succeeded',
    terminal: true,
    failure: null,
    requestedOutputCount: 1,
    usableOutputCount: 1,
    candidates: [
      {
        ordinal: 1,
        disposition: 'completed' as const,
        progress: null,
        providerMessage: null,
        providerMessageSource: null,
        assetId: `asset_${jobId}`,
        mimeType,
        usable: true,
      },
    ],
    updatedAt,
  });
  const scene = (generations: ReturnType<typeof generation>[]): StudioSceneResultView => ({
    sceneOrder: 1,
    sceneLabel: 'Cảnh một',
    requestedOutputCount: generations.length,
    usableOutputCount: generations.length,
    generations,
  });

  it('says so when a later generation produced an image the current frame is not', () => {
    expect(
      sceneHasUnreviewedResults(
        scene([
          generation('job_a', '2026-09-12T00:00:00.000Z'),
          generation('job_b', '2026-09-12T02:00:00.000Z'),
        ]),
        { createdAt: '2026-09-12T01:00:00.000Z', jobId: 'job_a' },
      ),
    ).toBe(true);
  });

  it('says nothing about the generation the frame itself came from', () => {
    // The negative control that matters: the machine declining to overwrite must not turn the
    // frame's own generation into a notice telling a person to look at what they already chose.
    expect(
      sceneHasUnreviewedResults(scene([generation('job_a', '2026-09-12T02:00:00.000Z')]), {
        createdAt: '2026-09-12T01:00:00.000Z',
        jobId: 'job_a',
      }),
    ).toBe(false);
  });

  it('says nothing for an older generation, a video-only one, or no frame at all', () => {
    expect(
      sceneHasUnreviewedResults(scene([generation('job_b', '2026-09-11T00:00:00.000Z')]), {
        createdAt: '2026-09-12T01:00:00.000Z',
        jobId: 'job_a',
      }),
    ).toBe(false);
    expect(
      sceneHasUnreviewedResults(
        scene([generation('job_b', '2026-09-12T02:00:00.000Z', 'video/mp4')]),
        { createdAt: '2026-09-12T01:00:00.000Z', jobId: 'job_a' },
      ),
    ).toBe(false);
    expect(
      sceneHasUnreviewedResults(scene([generation('job_b', '2026-09-12T02:00:00.000Z')]), null),
    ).toBe(false);
  });
});

/**
 * M06-1g §2. Five automatic attachments against a limit of four was a dead end.
 */
describe('M06-1g §2 where each automatic reference came from', () => {
  it('keeps the attachment order and names each source', () => {
    expect(
      automaticReferenceOrigins({
        scriptReferenceIds: ['ref_script'],
        characterReferenceIds: ['ref_anchor', 'ref_second_character'],
        requirementReferenceIds: ['ref_outfit'],
        anchorReferenceId: 'ref_anchor',
      }),
    ).toEqual([
      // The order the provider will receive them, unchanged (M06-1e §3), and the anchor is not in
      // this list because it is carried separately and is not detachable.
      { referenceId: 'ref_script', origin: 'script' },
      { referenceId: 'ref_second_character', origin: 'character' },
      { referenceId: 'ref_outfit', origin: 'requirement' },
    ]);
  });

  it('names a reference two sources both carry by the first that named it, once', () => {
    expect(
      automaticReferenceOrigins({
        scriptReferenceIds: ['ref_shared'],
        characterReferenceIds: ['ref_shared'],
        requirementReferenceIds: [],
      }),
    ).toEqual([{ referenceId: 'ref_shared', origin: 'script' }]);
  });
});

/**
 * M06-1g §3. The half a person experiences.
 */
describe('M06-1g §3 what the attachment step is waiting for', () => {
  const event = (
    sequence: number,
    payload: Record<string, unknown>,
    createdAt = '2026-09-12T00:00:00.000Z',
    jobId = 'job_a',
  ): JobEventView => ({
    contractVersion: 1,
    jobId,
    sequence,
    eventType: 'reference_attach_progress',
    state: 'running',
    progress: 45,
    correlationId: 'correlation',
    payload,
    createdAt,
  });

  it('reads the latest event for that job, by sequence rather than by position', () => {
    const wait = referenceAttachWait(
      [
        event(9, {
          referenceOrdinal: 2,
          referenceCount: 4,
          step: 'confirming_chip',
          stepDeadlineMilliseconds: 30_000,
        }),
        event(3, {
          referenceOrdinal: 1,
          referenceCount: 4,
          step: 'opening_picker',
          stepDeadlineMilliseconds: 2_000,
        }),
      ],
      'job_a',
      Date.parse('2026-09-12T00:00:47.000Z'),
    );
    expect(wait).toEqual({
      ordinal: 2,
      of: 4,
      step: 'confirming_chip',
      elapsedMilliseconds: 47_000,
      deadlineMilliseconds: 30_000,
    });
  });

  it('ignores the events of another job, and any event type that is not attachment progress', () => {
    expect(
      referenceAttachWait(
        [
          event(
            1,
            { referenceOrdinal: 1, referenceCount: 1, step: 'opening_picker' },
            undefined,
            'job_b',
          ),
        ],
        'job_a',
        Date.now(),
      ),
    ).toBeNull();
    expect(
      referenceAttachWait(
        [{ ...event(1, {}), eventType: 'browser_operation_failed' }],
        'job_a',
        Date.now(),
      ),
    ).toBeNull();
  });

  it('reports no bound rather than a made-up one when the worker predates the field', () => {
    expect(
      referenceAttachWait(
        [event(1, { referenceOrdinal: 1, referenceCount: 2, step: 'uploading_bytes' })],
        'job_a',
        Date.parse('2026-09-12T00:00:05.000Z'),
      ),
    ).toMatchObject({ deadlineMilliseconds: 0, elapsedMilliseconds: 5_000 });
  });

  it('never reports a wait that runs backwards', () => {
    // A browser clock a second behind the core's is ordinary; a progress bar going backwards is not.
    expect(
      referenceAttachWait(
        [event(1, { referenceOrdinal: 1, referenceCount: 1, step: 'opening_picker' })],
        'job_a',
        Date.parse('2026-09-11T23:59:00.000Z'),
      ),
    ).toMatchObject({ elapsedMilliseconds: 0 });
  });
});

/**
 * M06-1i §3. Two states, derived separately, and neither rewritten by the other.
 */
describe('M06-1i §3 scene usability and latest run outcome', () => {
  type Disposition = StudioCandidateView['disposition'];
  const run = (
    jobId: string,
    dispositions: Disposition[],
    options: { terminal?: boolean; state?: string } = {},
  ): StudioGenerationResultView => ({
    contractVersion: 1,
    projectId: 'project',
    jobId,
    providerId: 'google_flow',
    providerDisplayName: 'Google Flow',
    createdAt: '2026-09-07T00:00:00.000Z',
    targetKind: 'content_result',
    state: options.state ?? 'succeeded',
    terminal: options.terminal ?? true,
    failure: null,
    requestedOutputCount: dispositions.length,
    usableOutputCount: dispositions.filter((item) => item === 'completed').length,
    candidates: dispositions.map((disposition, index) => ({
      ordinal: index + 1,
      disposition,
      progress: null,
      providerMessage: null,
      providerMessageSource: null,
      assetId: disposition === 'completed' ? `asset_${jobId}_${String(index)}` : null,
      mimeType: disposition === 'completed' ? 'image/jpeg' : null,
      usable: disposition === 'completed',
    })),
    updatedAt: '2026-09-16T00:00:00.000Z',
  });
  const scene = (generations: StudioGenerationResultView[]): StudioSceneResultView => ({
    sceneOrder: 1,
    sceneLabel: 'Cảnh một',
    requestedOutputCount: 0,
    usableOutputCount: 0,
    generations,
  });

  it('keeps a scene usable when its newest run was refused', () => {
    const result = scene([
      run('job_refused_old', ['rejected_provider']),
      run('job_success', ['completed']),
      run('job_refused_new', ['rejected_provider', 'rejected_provider']),
    ]);
    expect(sceneUsability(result, null)).toBe('usable');
    expect(sceneUsability(result, { assetId: 'asset_job_success_0' })).toBe('frame_chosen');
    expect(sceneLatestRunOutcome(result)).toBe('refused');
    // Negative control: the same refusal with nothing usable anywhere is not usable.
    expect(sceneUsability(scene([run('job_refused_only', ['rejected_provider'])]), null)).toBe(
      'none',
    );
  });

  it('lets a later success supersede an earlier failure as the latest outcome only', () => {
    const failed = run('job_failed', ['provider_failed']);
    const result = scene([failed, run('job_success', ['completed'])]);
    expect(sceneLatestRunOutcome(result)).toBe('success');
    expect(generationSuperseded(result, failed)).toBe(true);
    // The success itself is never superseded, and a failure with no later success is not either.
    expect(generationSuperseded(result, result.generations[1]!)).toBe(false);
    const unanswered = scene([failed]);
    expect(generationSuperseded(unanswered, failed)).toBe(false);
    expect(sceneLatestRunOutcome(unanswered)).toBe('failed');
  });

  it('names every outcome from the run itself', () => {
    expect(generationOutcome(run('a', ['completed'], { terminal: false }))).toBe('running');
    expect(generationOutcome(run('b', ['completed', 'uncertain']))).toBe('uncertain');
    expect(generationOutcome(run('c', [], { state: 'uncertain' }))).toBe('uncertain');
    expect(generationOutcome(run('d', ['completed', 'completed']))).toBe('success');
    expect(generationOutcome(run('e', ['completed', 'rejected_provider']))).toBe('partial');
    expect(generationOutcome(run('f', ['rejected_provider']))).toBe('refused');
    expect(generationOutcome(run('g', ['rejected_provider', 'provider_failed']))).toBe('failed');
    expect(generationOutcome(run('h', []))).toBe('failed');
    expect(generationOutcome(run('i', [], { terminal: false, state: 'waiting_for_user' }))).toBe(
      'attention',
    );
    expect(sceneLatestRunOutcome(scene([]))).toBeNull();
    expect(sceneLatestRunOutcome(undefined)).toBeNull();
  });
});
