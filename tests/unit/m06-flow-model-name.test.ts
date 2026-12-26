import { describe, expect, it } from 'vitest';
import {
  expectedFlowSettingsSignatures,
  modelEvidenceLabel,
} from '../../apps/browser-worker/src/attached-chrome-session';
import {
  flowChipModelName,
  flowControlNameDenotesModel,
  flowModelVisibleNames,
  GOOGLE_FLOW_AUTHORIZED_IMAGE_MODELS,
  GOOGLE_FLOW_AUTHORIZED_VIDEO_MODELS,
  resolveAuthorizedImageModel,
  resolveAuthorizedVideoModel,
} from '../../apps/browser-worker/src/google-flow-zero-cost-smoke';

/**
 * M06-1e §1. One comparison for "does this rendered control name the model we asked for".
 *
 * The defect these guard was not a wrong value. It was two implementations of one idea: the option
 * resolver knew Flow decorates an image model with an emoji, and the trigger readback knew only that
 * it appends `arrow_drop_down`. So the readback stripped the ligature from
 * `🍌 Nano Banana 2arrow_drop_down`, compared `🍌 Nano Banana 2` against `Nano Banana 2`, refused,
 * and ended every image generation the product has ever attempted. M06-1c fixed the chip reader and
 * left this one, which is what two implementations do.
 */
describe('Flow model names, read in one place', () => {
  it('recognizes the retired Omni name but never authorizes it or substitutes its replacement', () => {
    const options = [
      { key: 'new', visibleName: 'volume_up Omni 1.2 Flash' },
      { key: 'old', visibleName: 'volume_up Omni 1.1 Flash Leaving Dec 5' },
    ];
    expect(resolveAuthorizedVideoModel(options, 'Omni 1.1 Flash')).toEqual({
      resolved: false,
      reason: 'option_not_authorized',
    });
    expect(flowControlNameDenotesModel(options[1]!.visibleName, 'Omni 1.1 Flash')).toBe(true);
    expect(GOOGLE_FLOW_AUTHORIZED_VIDEO_MODELS).toEqual(['Omni 1.2 Flash', 'Veo 3.1 - Lite']);
    expect(resolveAuthorizedVideoModel(options.slice(0, 1), 'Omni 1.1 Flash')).toEqual({
      resolved: false,
      reason: 'option_not_authorized',
    });
    expect(resolveAuthorizedVideoModel(options, 'Omni 1.2 Flash')).toMatchObject({
      resolved: true,
      option: { key: 'new' },
    });
    expect(
      resolveAuthorizedVideoModel(
        [{ key: 'bad', visibleName: 'volume_up Veo 3.1 - Fast Leaving Dec 5' }],
        'Veo 3.1 - Fast',
      ),
    ).toEqual({ resolved: false, reason: 'option_not_authorized' });
  });
  it('accepts the image trigger form M04 machine-observed', () => {
    // `M04_FLOW_SURFACE_OBSERVATION.md` records the trigger verbatim as `🍌 Nano Banana
    // 2arrow_drop_down`. That model is gone (FLOW-MODEL-CATALOG-02); the same form for 2.1 is
    // derived by the same rule, not machine-observed.
    expect(
      flowControlNameDenotesModel('🍌 Nano Banana 2.1arrow_drop_down', 'Nano Banana 2.1'),
    ).toBe(true);
    expect(
      flowControlNameDenotesModel('🍌 Nano Banana Proarrow_drop_down', 'Nano Banana Pro'),
    ).toBe(true);
  });

  it('accepts the video trigger form, which carries no icon', () => {
    expect(flowControlNameDenotesModel('Omni 1.1 Flasharrow_drop_down', 'Omni 1.1 Flash')).toBe(
      true,
    );
    // And the menu option form, which does.
    expect(flowControlNameDenotesModel('volume_up Omni 1.1 Flash', 'Omni 1.1 Flash')).toBe(true);
  });

  it('rejects a longer model name that merely starts with the requested one', () => {
    // The negative control that stops the fix becoming a prefix match. `Nano Banana 2 Lite` is a
    // real, unauthorised model that Flow renders in the same menu, and accepting it here would be
    // the misattribution the readback exists to prevent.
    expect(
      flowControlNameDenotesModel('🍌 Nano Banana 2 Litearrow_drop_down', 'Nano Banana 2'),
    ).toBe(false);
    expect(flowControlNameDenotesModel('🍌 Nano Banana 2 Lite', 'Nano Banana 2')).toBe(false);
  });

  it('never lets 2.1, 2 and 2 Lite match one another, in either form', () => {
    // FLOW-MODEL-CATALOG-02 §2.2. Three models whose names share a prefix in both directions:
    // `2.1` and `2 Lite` each start with `2`. Only an exact comparison keeps them apart.
    const models = ['Nano Banana 2.1', 'Nano Banana 2', 'Nano Banana 2 Lite'];
    for (const renderedModel of models) {
      // Bare as well as decorated: the bare name is always an accepted form (a trigger has been
      // observed rendering a model undecorated), so it is where a prefix comparison would leak.
      for (const rendered of [
        renderedModel,
        `${renderedModel}arrow_drop_down`,
        `🍌 ${renderedModel}`,
        `🍌 ${renderedModel}arrow_drop_down`,
      ]) {
        for (const requested of models) {
          if (requested === renderedModel) continue;
          expect(
            flowControlNameDenotesModel(rendered, requested),
            `${rendered} for ${requested}`,
          ).toBe(false);
        }
      }
    }
    // The two that are offered still match themselves, so the refusals above are not vacuous.
    expect(flowControlNameDenotesModel('🍌 Nano Banana 2.1', 'Nano Banana 2.1')).toBe(true);
    expect(flowControlNameDenotesModel('🍌 Nano Banana 2 Lite', 'Nano Banana 2 Lite')).toBe(true);

    // The menu as the Product Owner observed it on 2026-10-14, plus the retired entry: each
    // authorized model resolves to its own option, and the retired one is not authorized at all.
    const menu = [
      { visibleName: '🍌 Nano Banana 2.1', key: 'two_one' },
      { visibleName: '🍌 Nano Banana 2 Lite', key: 'lite' },
      { visibleName: '🍌 Nano Banana Pro', key: 'pro' },
      { visibleName: '🍌 Nano Banana 2', key: 'retired' },
    ];
    const twoOne = resolveAuthorizedImageModel(menu, 'Nano Banana 2.1');
    expect(twoOne.resolved && twoOne.option.key).toBe('two_one');
    const lite = resolveAuthorizedImageModel(menu, 'Nano Banana 2 Lite');
    expect(lite.resolved && lite.option.key).toBe('lite');
    expect(resolveAuthorizedImageModel(menu, 'Nano Banana 2')).toEqual({
      resolved: false,
      reason: 'option_not_authorized',
    });
  });

  it('matches the renamed Lite exactly, and neither its retired name nor Fast or Quality', () => {
    // FLOW-MODEL-CATALOG-01, the menu observed on 2026-09-27.
    expect(flowControlNameDenotesModel('volume_up Veo 3.1 - Lite', 'Veo 3.1 - Lite')).toBe(true);
    expect(
      flowControlNameDenotesModel('volume_up Veo 3.1 - Litearrow_drop_down', 'Veo 3.1 - Lite'),
    ).toBe(true);
    for (const other of [
      'volume_up Veo 3.1 - Lite [Lower Priority]',
      'Veo 3.1 - Lite [Lower Priority]',
      'volume_up Veo 3.1 - Fast',
      'volume_up Veo 3.1 - Quality',
    ]) {
      expect(flowControlNameDenotesModel(other, 'Veo 3.1 - Lite'), other).toBe(false);
    }
  });

  it('rejects a decorated name for a different model entirely', () => {
    expect(
      flowControlNameDenotesModel('🍌 Nano Banana Proarrow_drop_down', 'Nano Banana 2.1'),
    ).toBe(false);
    expect(flowControlNameDenotesModel('Omni 1.1 Flasharrow_drop_down', 'Nano Banana 2.1')).toBe(
      false,
    );
  });

  it('accepts every authorised model in both media types, in both trigger and option form', () => {
    // The control over the whole authorised set, so a model added later without its observed form
    // fails here rather than on a paid run.
    for (const model of [
      ...GOOGLE_FLOW_AUTHORIZED_IMAGE_MODELS,
      ...GOOGLE_FLOW_AUTHORIZED_VIDEO_MODELS,
    ]) {
      for (const rendered of flowModelVisibleNames(model)) {
        expect(flowControlNameDenotesModel(rendered, model), `${rendered} for ${model}`).toBe(true);
        expect(
          flowControlNameDenotesModel(`${rendered}arrow_drop_down`, model),
          `${rendered} with the trigger ligature, for ${model}`,
        ).toBe(true);
      }
    }
  });

  it('is the same definition the option resolvers use', () => {
    const options = [
      { visibleName: '🍌 Nano Banana Pro', key: 'a' },
      { visibleName: '🍌 Nano Banana 2.1', key: 'b' },
      { visibleName: '🍌 Nano Banana 2 Lite', key: 'c' },
    ];
    const resolved = resolveAuthorizedImageModel(options, 'Nano Banana 2.1');
    expect(resolved.resolved).toBe(true);
    expect(resolved.resolved && resolved.option.key).toBe('b');
    // Without its own entry, the Lite model must not be satisfied by the 2.1 option, in the resolver
    // exactly as in the readback.
    expect(
      resolveAuthorizedImageModel(
        options.filter((option) => option.key !== 'c'),
        'Nano Banana 2 Lite',
      ).resolved,
    ).toBe(false);

    const video = resolveAuthorizedVideoModel(
      [{ visibleName: 'volume_up Omni 1.2 Flash', key: 'v' }],
      'Omni 1.2 Flash',
    );
    expect(video.resolved && video.option.key).toBe('v');
  });

  it('builds the settings chip from that same definition', () => {
    // MACHINE-OBSERVED in M04L: `🍌 Nano Banana 2crop_16_9x2`. The chip for 2.1 follows that form.
    expect(flowChipModelName('Nano Banana 2.1')).toBe('🍌 Nano Banana 2.1');
    expect(
      expectedFlowSettingsSignatures({
        mediaType: 'image',
        model: 'Nano Banana 2.1',
        aspectRatio: '16:9',
        batchCount: 2,
      }),
    ).toContain('🍌 Nano Banana 2.1crop_16_9x2');
  });
});

/**
 * M06-1e §2. A capture is filed under what it is about.
 */
describe('settings evidence labels', () => {
  it('names the media type and the model actually requested', () => {
    expect(
      modelEvidenceLabel({
        id: 'm05_91406f49a057',
        mode: 'Image',
        model: 'Nano Banana 2.1',
        aspect: '9:16',
        batch: 'x1',
        prompt: 'p',
      }),
    ).toBe('compose_settings_image_nano_banana_2_1');
    expect(
      modelEvidenceLabel({
        id: 'm05_91406f49a057',
        mode: 'Video',
        model: 'Omni 1.2 Flash',
        aspect: '9:16',
        batch: 'x1',
        resolution: '720p',
        duration: '8s',
        prompt: 'p',
      }),
    ).toBe('compose_settings_video_omni_1_2_flash');
  });

  it('never files a production image run under a video model it did not use', () => {
    // The negative control for the exact defect: a production id falls through no branch, because
    // there are no id branches left. The label the old code produced is named here so a regression
    // that reintroduced it would fail on the string itself.
    const label = modelEvidenceLabel({
      id: 'm05_deadbeefcafe',
      mode: 'Image',
      model: 'Nano Banana Pro',
      aspect: '16:9',
      batch: 'x1',
      prompt: 'p',
    });
    expect(label).not.toBe('compose_settings_video_veo_3_1_lower_priority');
    expect(label).toContain('image');
    expect(label).toContain('nano_banana_pro');
  });

  it('reduces a model name with punctuation to one readable token', () => {
    expect(
      modelEvidenceLabel({
        id: 'm05_x',
        mode: 'Video',
        model: 'Veo 3.1 - Lite',
        aspect: '9:16',
        batch: 'x1',
        resolution: '720p',
        duration: '8s',
        prompt: 'p',
      }),
    ).toBe('compose_settings_video_veo_3_1_lite');
  });
});
