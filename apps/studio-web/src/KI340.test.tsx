import { describe, expect, it } from 'vitest';
import { sceneGenerationRefusalCopy } from './M06Studio';
import { studioMessages, type Translate } from './i18n';

describe('KI-340 actionable reference refusal', () => {
  const plan = {
    settings: {
      mediaType: 'video' as const,
      model: 'Omni 1.2 Flash',
      videoMode: 'Ingredients' as const,
      aspectRatio: '9:16' as const,
      resolution: '720p' as const,
      duration: '8s' as const,
      batchCount: 1 as const,
    },
    intentReferences: [
      {
        kind: 'provider_asset' as const,
        providerAssetId: 'synthetic',
        mediaType: 'image' as const,
        role: 'reference' as const,
      },
    ],
  };
  it('names the blocked model and both temporary choices, without changing the plan', () => {
    const before = structuredClone(plan);
    const t: Translate = (key) => studioMessages.vi[key];
    const copy = sceneGenerationRefusalCopy('references', plan, t);
    expect(copy).toContain('Omni 1.2 hiện chưa được phép dùng tư liệu');
    expect(copy).toContain('chọn Veo 3.1 - Lite');
    expect(copy).toContain('bỏ tư liệu đính kèm');
    expect(plan).toEqual(before);
  });
  it('keeps ordinary reference and other prerequisite refusals distinct', () => {
    const t: Translate = (key) => studioMessages.vi[key];
    expect(
      sceneGenerationRefusalCopy(
        'references',
        { ...plan, settings: { ...plan.settings, model: 'Veo 3.1 - Lite' } },
        t,
      ),
    ).toBe(studioMessages.vi['create.launch.refusal.references']);
    expect(sceneGenerationRefusalCopy('references', { ...plan, intentReferences: [] }, t)).toBe(
      studioMessages.vi['create.launch.refusal.references'],
    );
    expect(sceneGenerationRefusalCopy('duration', plan, t)).toBe(
      studioMessages.vi['create.launch.refusal.duration'],
    );
  });
});
