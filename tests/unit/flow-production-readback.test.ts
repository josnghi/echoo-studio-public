import { describe, expect, it, vi } from 'vitest';
import type { GenerationSettings, GenerationDuration } from '../../packages/contracts/src/index';
import {
  AttachedChromeSession,
  productionSmokeConfiguration,
} from '../../apps/browser-worker/src/attached-chrome-session';
import type {
  FlowSettingsReadback,
  GoogleFlowSettingsRefusal,
} from '../../apps/browser-worker/src/google-flow-settings-refusal';
import type { LiveProviderSession } from '../../apps/browser-worker/src/live-session';
import type { GoogleFlowSmokeConfiguration } from '../../apps/browser-worker/src/google-flow-zero-cost-smoke';

const approved = (
  model = 'Veo 3.1 - Lite',
  duration: GenerationDuration = '8s',
): Extract<GenerationSettings, { mediaType: 'video' }> => ({
  mediaType: 'video',
  model,
  videoMode: 'Ingredients',
  aspectRatio: '9:16',
  resolution: '720p',
  duration,
  batchCount: 1,
});

function fakeComposer(model = 'Veo 3.1 - Lite') {
  const state = {
    model,
    mode: 'Ingredients',
    derived: '8s',
    refs: 1,
    native: false,
    index: 5,
    frames: 0,
    resolution: '720p',
    chipDuration: '8s',
    bothModes: false,
    options: false,
    selectedDuration: '8s',
    identities: ['chip-1'],
    pickerIdentityWrong: false,
    onModelRead: (): void => undefined,
  };
  const modelReads: string[] = [];
  const slider = {
    count: async () => (state.native ? 1 : 0),
    isVisible: async () => true,
    inputValue: async () => String(state.index),
    getAttribute: async (name: string) =>
      ({ type: 'range', min: '0', max: '12', step: '1', 'aria-valuetext': String(state.index) })[
        name as 'type'
      ] ?? null,
  };
  const panel = {
    getByRole: (_role: string, options: { name: RegExp }) => ({
      count: async () => 1,
      isVisible: async () => true,
      isDisabled: async () => false,
      click: async () => {
        state.mode = options.name.test('Frames') ? 'Frames' : 'Ingredients';
      },
      getAttribute: async () =>
        state.bothModes || options.name.test(state.mode) ? 'true' : 'false',
    }),
    locator: (selector: string) => {
      return selector === 'input[type=range]'
        ? slider
        : {
            count: async () => (state.options ? 4 : 0),
            nth: (index: number) => ({
              isVisible: async () => true,
              innerText: async () => ['4s', '6s', '8s', '10s'][index],
              getAttribute: async (name: string) =>
                name === 'aria-checked'
                  ? String(['4s', '6s', '8s', '10s'][index] === state.selectedDuration)
                  : null,
            }),
          };
    },
    innerText: async () =>
      state.native
        ? `Length\n${state.index + 3} Sec`
        : state.options
          ? 'Length\n4s\n6s\n8s\n10s'
          : `Length based on ingredient · ${state.derived}`,
  };
  const session = new AttachedChromeSession(
    'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
    9222,
  );
  const diagnostic = session as unknown as {
    settingsPanel(): Promise<typeof panel>;
    modelTrigger(): Promise<{ innerText(): Promise<string> }>;
    smokeSettingsSignature(): Promise<string>;
    openSmokeSettings(): Promise<void>;
    closeSmokeSettings(): Promise<void>;
    exactPrompt(): Promise<object>;
    composerAttachmentSnapshot(): Promise<{
      ingredientCount: number;
      mediaCount: number;
      providerIds: string[];
    }>;
    verifyProductionSettings(
      page: object,
      settings: GenerationSettings,
      referenceCount?: number,
      referenceIdentities?: readonly string[],
    ): Promise<FlowSettingsReadback & { refusal?: GoogleFlowSettingsRefusal }>;
  };
  diagnostic.settingsPanel = async () => panel;
  diagnostic.modelTrigger = async () => ({
    innerText: async () => {
      state.onModelRead();
      modelReads.push(state.model);
      return `${state.model.includes('Leaving') ? 'volume_up ' : ''}${state.model} arrow_drop_down`;
    },
  });
  diagnostic.smokeSettingsSignature = async () =>
    `Video · ${state.resolution} · ${state.chipDuration} crop_9_16 x1`;
  diagnostic.openSmokeSettings = async () => undefined;
  diagnostic.closeSmokeSettings = async () => undefined;
  diagnostic.exactPrompt = async () => ({
    locator: () => ({
      count: async () => 1,
      getByRole: () => ({ count: async () => state.frames }),
    }),
  });
  diagnostic.composerAttachmentSnapshot = async () => ({
    ingredientCount: state.refs,
    mediaCount: state.refs,
    providerIds: [],
  });
  Object.assign(session, { readProductionReferenceIdentities: async () => [...state.identities] });
  return { state, modelReads, diagnostic, page: {}, session };
}

function fakeConfiguration() {
  const fake = fakeComposer();
  const selectModel = vi.fn(async () => undefined);
  const selectSetting = vi.fn(async () => true);
  const selectSlider = vi.fn(async () => true);
  Object.assign(fake.session, {
    modelTrigger: async () => ({
      click: async () => undefined,
      innerText: async () => `${fake.state.model} arrow_drop_down`,
    }),
    visibleSmokeModelOptions: async () => [
      { key: 'one', visibleName: 'volume_up Veo 3.1 - Lite', locator: { click: selectModel } },
    ],
    selectExactSmokeSetting: selectSetting,
    selectSliderLength: selectSlider,
    ingredientPickerTrigger: () => ({ count: async () => 1 }),
    currentCreditLines: async () => ['Generating will use 8 credits'],
  });
  const diagnostic = fake.session as unknown as {
    configureSmokeSurface(
      page: object,
      configuration: GoogleFlowSmokeConfiguration,
    ): Promise<{ configured: boolean; refusalReason?: string }>;
  };
  const run = () =>
    diagnostic.configureSmokeSurface(
      fake.page,
      productionSmokeConfiguration('fake_configuration', '', approved()),
    );
  return { ...fake, selectModel, selectSetting, selectSlider, run };
}

function fakeRun(model = 'Veo 3.1 - Lite') {
  const fake = fakeComposer(model);
  fake.state.refs = 0;
  fake.state.identities = [];
  const events: string[] = [];
  const captures: string[] = [];
  const create = vi.fn();
  // The final-readback fake has an already hydrated, non-consequential settings control.
  // Missing/late controls and owned-tab recovery are exercised by b1-cold-start.e2e.
  const page = {
    getByRole: () => ({
      count: async () => 1,
      nth: () => ({
        evaluate: async () => ({
          role: 'button',
          accessibleName: 'Settings trigger',
          stableAttributes: {},
        }),
      }),
    }),
    close: vi.fn(async () => undefined),
    waitForTimeout: vi.fn(async () => undefined),
  };
  const release = vi.fn(async () => undefined);
  let afterConfiguration = (): void => undefined;
  const configure = vi.fn(async (_page: object, configuration: GoogleFlowSmokeConfiguration) => {
    events.push('configure');
    fake.state.model = configuration.model;
    fake.state.mode = configuration.videoMode ?? 'Ingredients';
    fake.state.derived = configuration.duration ?? '8s';
    afterConfiguration();
    return { configured: true };
  });
  const stop = new Error('FAKE_STOP_BEFORE_CREATE');
  let onAttach: (ordinal: number) => void = () => undefined;
  let beforeGate = (): void => undefined;
  let quote = 8;
  fake.state.onModelRead = () => {
    events.push('model_read');
  };
  Object.assign(fake.session, {
    acquireConnection: async () => ({
      browser: { contexts: () => [{ newPage: async () => page }] },
      release,
    }),
    navigateOwnedTab: async () => undefined,
    settleProjectContext: async () => ({ ok: true }),
    confirmHydratedProjectContext: async () => ({ ok: true }),
    firstPresent: async () => undefined,
    waitForSmokePrompt: async () => ({}),
    clearSmokePrompt: async () => ({ verified: true }),
    configureSmokeSurface: configure,
    prepareReferenceComposer: async () => true,
    captureLabeledSmokeEvidence: async (_page: object, label: string) => {
      captures.push(label);
    },
    readResultInventory: async () => ({
      pageSessionOrdinal: 0,
      items: [],
      rejectedCount: 0,
      generatingCount: 0,
      readComplete: true,
      inventoryCoverage: 'full',
    }),
    attachGenerationReferences: async (
      _page: object,
      references: { intent: object }[],
      _progress: unknown,
      observation?: {
        onChipConfirmed?(ordinal: number): Promise<void>;
        onPickerIdentityResolved?(
          ordinal: number,
          identity: { canonicalProviderIdentity: string },
        ): Promise<void>;
      },
    ) => {
      const applied = [];
      for (const [index, reference] of references.entries()) {
        events.push(`attach_${index + 1}`);
        await observation?.onPickerIdentityResolved?.(index + 1, {
          canonicalProviderIdentity: fake.state.pickerIdentityWrong
            ? 'wrong-picker'
            : (reference.intent as { providerAssetId: string }).providerAssetId,
        });
        fake.state.refs++;
        fake.state.identities.push(`chip-${index + 1}`);
        onAttach(index + 1);
        await observation?.onChipConfirmed?.(index + 1);
        applied.push(reference.intent);
      }
      return { applied, accountedReferenceItems: [] };
    },
    typeSmokePrompt: async () => ({ verified: true }),
    verifySmokePrompt: async () => ({ verified: true }),
    currentCreditLines: async () => {
      events.push('quote');
      return [`Generating will use ${quote} credits`];
    },
    probeFor: () => ({
      dom: {},
      locatorFor: () => ({ click: create, isEnabled: async () => true }),
    }),
    captureCohortBaseline: async () => new Set(),
  });
  const starting = vi.fn(async () => {
    events.push('starting');
    throw stop;
  });
  const budget = vi.fn(async () => {
    events.push('budget');
    beforeGate();
  });
  const input: Parameters<LiveProviderSession['runGeneration']>[0] = {
    prompt: 'Synthetic fake-page prompt',
    settings: approved(model),
    references: [],
    onSurfaceReady: async () => undefined,
    resolveSubmit: async () => ({
      resolved: true,
      rung: 'exact',
      elementKey: 'fake-submit',
      confidence: 1,
      usedFallback: false,
      version: 21,
    }),
    beforeConsequentialAction: budget,
    onConsequentialActionStarting: starting,
    onProviderLifecycle: async () => undefined,
    onReconciliationObservation: async () => undefined,
  };
  const reference = {
    intent: {
      kind: 'provider_asset' as const,
      providerAssetId: 'fake-existing-image',
      mediaType: 'image' as const,
      role: 'reference' as const,
    },
  };
  return {
    ...fake,
    input,
    reference,
    configure,
    create,
    starting,
    budget,
    events,
    captures,
    stop,
    release,
    page,
    setAttach: (fn: typeof onAttach) => {
      onAttach = fn;
    },
    setGate: (fn: typeof beforeGate) => {
      beforeGate = fn;
    },
    setQuote: (value: number) => {
      quote = value;
    },
    setAfterConfiguration: (fn: typeof afterConfiguration) => {
      afterConfiguration = fn;
    },
  };
}

describe('production final settings read-back (readiness R1/R2)', () => {
  it('refuses the exact R1: matching chip/mode/derived Length but wrong Omni model', async () => {
    const fake = fakeComposer('Omni 1.1 Flash Leaving Dec 5');
    const read = await fake.diagnostic.verifyProductionSettings(fake.page, approved(), 1);
    expect(read.matched).toBe(false);
    expect(read.refusal?.reason).toBe('model_changed_by_provider');
    expect(read.refusal?.observed).toContain('Omni 1.1 Flash Leaving Dec 5');
  });
  it('accepts derived 8s only when the approved duration is 8s', async () => {
    const fake = fakeComposer();
    expect((await fake.diagnostic.verifyProductionSettings(fake.page, approved(), 1)).matched).toBe(
      true,
    );
    expect(fake.modelReads).toHaveLength(2);
    fake.state.derived = '10s';
    const mismatch = await fake.diagnostic.verifyProductionSettings(fake.page, approved(), 1);
    expect(mismatch.matched).toBe(false);
    expect(mismatch.refusal?.reason).toBe('duration_derived_mismatch');
  });
  it('retains the text-only A native slider path', async () => {
    const fake = fakeComposer('Omni 1.2 Flash');
    fake.state.native = true;
    fake.state.mode = 'Frames';
    fake.state.refs = 0;
    const settings = { ...approved('Omni 1.2 Flash'), videoMode: 'Frames' as const };
    expect((await fake.diagnostic.verifyProductionSettings(fake.page, settings, 0)).matched).toBe(
      true,
    );
  });
  it.each(['Omni 1.2 Flash', 'Veo 3.1 - Lite'])(
    'checks exact model for %s in both modes',
    async (model) => {
      for (const mode of ['Frames', 'Ingredients'] as const) {
        const fake = fakeComposer(model);
        fake.state.mode = mode;
        if (model === 'Veo 3.1 - Lite') fake.state.resolution = '720p';
        const settings = {
          ...approved(model),
          videoMode: mode,
          resolution: fake.state.resolution as '720p',
        };
        expect(
          (await fake.diagnostic.verifyProductionSettings(fake.page, settings, 1)).matched,
        ).toBe(true);
        fake.state.model = 'Omni 1.1 Flash Leaving Dec 5';
        const bad = await fake.diagnostic.verifyProductionSettings(fake.page, settings, 1);
        expect(bad.refusal?.reason).toBe('model_changed_by_provider');
      }
    },
  );
  it('does not accept a model change between the two samples', async () => {
    const fake = fakeComposer();
    fake.state.onModelRead = () => {
      if (fake.modelReads.length === 1) fake.state.model = 'Omni 1.1 Flash Leaving Dec 5';
    };
    expect(
      (await fake.diagnostic.verifyProductionSettings(fake.page, approved(), 1)).refusal?.reason,
    ).toBe('model_changed_by_provider');
    expect(fake.modelReads).toEqual(['Veo 3.1 - Lite', 'Omni 1.1 Flash Leaving Dec 5']);
  });
  it('refuses missing, extra or filled frame references, even with matching settings', async () => {
    const fake = fakeComposer();
    for (const refs of [0, 2]) {
      fake.state.refs = refs;
      expect(
        (await fake.diagnostic.verifyProductionSettings(fake.page, approved(), 1)).refusal?.reason,
      ).toBe('reference_count_mismatch');
    }
    fake.state.refs = 1;
    fake.state.frames = 1;
    expect(
      (await fake.diagnostic.verifyProductionSettings(fake.page, approved(), 1)).refusal?.reason,
    ).toBe('reference_count_mismatch');
  });
  it('requires exclusive mode and refuses unreadable derived Length', async () => {
    const fake = fakeComposer();
    fake.state.bothModes = true;
    expect(
      (await fake.diagnostic.verifyProductionSettings(fake.page, approved(), 1)).refusal?.reason,
    ).toBe('reference_mode_not_verified');
    fake.state.bothModes = false;
    fake.state.derived = 'unknown';
    expect(
      (await fake.diagnostic.verifyProductionSettings(fake.page, approved(), 1)).refusal?.reason,
    ).toBe('duration_derived_mismatch');
  });
  it('verifies the selected legacy duration option rather than relying on the chip', async () => {
    const fake = fakeComposer();
    fake.state.options = true;
    expect((await fake.diagnostic.verifyProductionSettings(fake.page, approved(), 1)).matched).toBe(
      true,
    );
    fake.state.selectedDuration = '10s';
    expect(
      (await fake.diagnostic.verifyProductionSettings(fake.page, approved(), 1)).refusal?.reason,
    ).toBe('duration_not_verified');
    fake.state.selectedDuration = 'missing';
    expect(
      (await fake.diagnostic.verifyProductionSettings(fake.page, approved(), 1)).refusal?.reason,
    ).toBe('duration_not_verified');
  });
});

describe('production paid-run orchestration with a fake owned page', () => {
  it.each([
    { approvedModel: 'Veo 3.1 - Lite', switchedModel: 'Omni 1.1 Flash', ordinal: 1 },
    { approvedModel: 'Omni 1.2 Flash', switchedModel: 'Omni 1.1 Flash Leaving Dec 5', ordinal: 2 },
  ])(
    'retains old-order B: configured $approvedModel -> $switchedModel on attachment $ordinal refuses without reselection',
    async ({ approvedModel, switchedModel, ordinal }) => {
      const fake = fakeRun(approvedModel);
      fake.input.references = Array.from({ length: ordinal }, (_, index) => ({
        intent: { ...fake.reference.intent, providerAssetId: `fake-image-${index}` },
      }));
      fake.setAttach((n) => {
        if (n === ordinal) fake.state.model = switchedModel;
      });
      await fake.configure(
        fake.page,
        productionSmokeConfiguration('old_order', '', approved(approvedModel)),
      );
      const legacy = fake.session as unknown as {
        attachProductionReferences(
          page: object,
          settings: GenerationSettings,
          references: NonNullable<typeof fake.input.references>,
          progress: undefined,
          configured: boolean,
        ): Promise<object>;
      };
      const outcome = await legacy.attachProductionReferences(
        fake.page,
        approved(approvedModel),
        fake.input.references,
        undefined,
        true,
      );
      expect(outcome).toMatchObject({
        refused: {
          kind: 'surface_changed',
          accepted: false,
          settingsRefusal: { reason: 'model_changed_by_provider' },
        },
      });
      expect(fake.create).not.toHaveBeenCalled();
      expect(fake.starting).not.toHaveBeenCalled();
      expect(fake.configure).toHaveBeenCalledOnce();
      expect(fake.budget).not.toHaveBeenCalled();
    },
  );
  it('allows and records automatic pre-configuration model/mode/Length changes, then configures once', async () => {
    const fake = fakeRun();
    fake.input.references = [fake.reference];
    fake.setAttach(() => {
      fake.state.model = 'Omni 1.1 Flash Leaving Dec 5';
      fake.state.mode = 'Frames';
      fake.state.derived = '10s';
    });
    await expect(fake.session.runGeneration(fake.input)).rejects.toBe(fake.stop);
    expect(fake.configure).toHaveBeenCalledOnce();
    expect(fake.events.indexOf('configure')).toBeGreaterThan(fake.events.indexOf('attach_1'));
    const preparation = fake.captures.filter((label) => label.startsWith('compose_ref_'));
    expect(preparation).toHaveLength(2);
    expect(
      preparation.every((label) =>
        label.includes('model_Omni_1_1_Flash_mode_Frames_length_derived_10s'),
      ),
    ).toBe(true);
    expect(fake.state.model).toBe('Veo 3.1 - Lite');
    expect(fake.state.derived).toBe('8s');
    expect(fake.starting).toHaveBeenCalledOnce();
    expect(fake.create).not.toHaveBeenCalled();
  });
  it('refuses provider model changes after the single approved configuration', async () => {
    const fake = fakeRun();
    fake.input.references = [fake.reference];
    fake.setAfterConfiguration(() => {
      fake.state.model = 'Omni 1.1 Flash Leaving Dec 5';
    });
    expect(await fake.session.runGeneration(fake.input)).toMatchObject({
      kind: 'surface_changed',
      settingsRefusal: { reason: 'model_changed_by_provider' },
    });
    expect(fake.configure).toHaveBeenCalledOnce();
    expect(fake.create).not.toHaveBeenCalled();
    expect(fake.budget).not.toHaveBeenCalled();
  });
  it('refuses wrong reference count before configuration', async () => {
    const fake = fakeRun();
    fake.input.references = [fake.reference];
    fake.setAttach(() => {
      fake.state.refs = 0;
    });
    expect(await fake.session.runGeneration(fake.input)).toMatchObject({
      kind: 'surface_changed',
      settingsRefusal: { reason: 'reference_count_mismatch' },
    });
    expect(fake.configure).not.toHaveBeenCalled();
    expect(fake.create).not.toHaveBeenCalled();
  });
  it('refuses a wrong picker identity before adding it to the composer', async () => {
    const fake = fakeRun();
    fake.input.references = [fake.reference];
    fake.state.pickerIdentityWrong = true;
    expect(await fake.session.runGeneration(fake.input)).toMatchObject({
      kind: 'surface_changed',
      settingsRefusal: { reason: 'reference_identity_changed' },
    });
    expect(fake.state.refs).toBe(0);
    expect(fake.configure).not.toHaveBeenCalled();
  });
  it('refuses replacement of an earlier reference while attaching the next one', async () => {
    const fake = fakeRun();
    fake.input.references = [
      fake.reference,
      { intent: { ...fake.reference.intent, providerAssetId: 'second-image' } },
    ];
    fake.setAttach((n) => {
      if (n === 2) fake.state.identities[0] = 'substituted';
    });
    expect(await fake.session.runGeneration(fake.input)).toMatchObject({
      kind: 'surface_changed',
      settingsRefusal: { reason: 'reference_identity_changed' },
    });
    expect(fake.configure).not.toHaveBeenCalled();
    expect(fake.create).not.toHaveBeenCalled();
  });
  it('refuses an identity change after configuration even when count is unchanged', async () => {
    const fake = fakeRun();
    fake.input.references = [fake.reference];
    fake.setGate(() => {
      fake.state.identities[0] = 'substituted';
    });
    expect(await fake.session.runGeneration(fake.input)).toMatchObject({
      kind: 'surface_changed',
      settingsRefusal: { reason: 'reference_identity_changed' },
    });
    expect(fake.budget).toHaveBeenCalledOnce();
    expect(fake.configure).toHaveBeenCalledOnce();
    expect(fake.create).not.toHaveBeenCalled();
  });
  it('rechecks after durable gates and refuses a late model change with no correction', async () => {
    const fake = fakeRun();
    fake.setGate(() => {
      fake.state.model = 'Omni 1.1 Flash Leaving Dec 5';
    });
    const outcome = await fake.session.runGeneration(fake.input);
    expect(outcome).toMatchObject({
      kind: 'surface_changed',
      settingsRefusal: { reason: 'model_changed_by_provider' },
    });
    expect(fake.budget).toHaveBeenCalledOnce();
    expect(fake.configure).toHaveBeenCalledOnce();
    expect(fake.create).not.toHaveBeenCalled();
    expect(fake.starting).not.toHaveBeenCalled();
  });
  it('passes unchanged A to the last durable boundary with read-back before quote and budget', async () => {
    const fake = fakeRun('Omni 1.2 Flash');
    fake.state.native = true;
    fake.state.mode = 'Frames';
    fake.input.settings = { ...approved('Omni 1.2 Flash'), videoMode: 'Frames' };
    await expect(fake.session.runGeneration(fake.input)).rejects.toBe(fake.stop);
    expect(fake.starting).toHaveBeenCalledOnce();
    expect(fake.budget).toHaveBeenCalledOnce();
    expect(fake.create).not.toHaveBeenCalled();
    const budgetIndex = fake.events.indexOf('budget');
    expect(
      fake.events.slice(budgetIndex + 1).filter((event) => event === 'model_read').length,
    ).toBeGreaterThanOrEqual(2);
    expect(fake.events.slice(budgetIndex + 1).indexOf('quote')).toBeGreaterThan(
      fake.events.slice(budgetIndex + 1).indexOf('model_read'),
    );
    expect(fake.events.at(-1)).toBe('starting');
    expect(fake.release).toHaveBeenCalledOnce();
  });
  it('refuses a changed quote after the budget gate rather than using stale budget evidence', async () => {
    const fake = fakeRun();
    fake.setGate(() => fake.setQuote(9));
    const outcome = await fake.session.runGeneration(fake.input);
    expect(outcome).toMatchObject({
      kind: 'surface_changed',
      settingsRefusal: { reason: 'readback_quote_changed' },
    });
    expect(fake.create).not.toHaveBeenCalled();
    expect(fake.starting).not.toHaveBeenCalled();
  });
});

describe('configuration of an already attached derived Length', () => {
  it('reads derived8s without trying to set duration or driving a slider', async () => {
    const fake = fakeConfiguration();
    expect((await fake.run()).configured).toBe(true);
    expect(fake.selectModel).toHaveBeenCalledOnce();
    expect(fake.selectSlider).not.toHaveBeenCalled();
    expect(fake.selectSetting).not.toHaveBeenCalledWith(fake.page, '8s');
  });
  it('refuses derived10s rather than setting or clamping it to approved8s', async () => {
    const fake = fakeConfiguration();
    fake.state.derived = '10s';
    expect(await fake.run()).toMatchObject({
      configured: false,
      refusalReason: 'duration_derived_mismatch',
    });
    expect(fake.selectModel).toHaveBeenCalledOnce();
    expect(fake.selectSlider).not.toHaveBeenCalled();
    expect(fake.selectSetting).not.toHaveBeenCalledWith(fake.page, '8s');
  });
  it('does not reselect if Flow changes the model while mode is applied', async () => {
    const fake = fakeConfiguration();
    fake.selectSetting.mockImplementation(async () => {
      fake.state.model = 'Omni 1.1 Flash Leaving Dec 5';
      return true;
    });
    expect((await fake.run()).configured).toBe(false);
    expect(fake.selectModel).toHaveBeenCalledOnce();
    expect(fake.selectSlider).not.toHaveBeenCalled();
  });
});

describe('ordered composer reference fingerprints', () => {
  it('binds canonical chip media without labels and detects replacement or an unreadable identity', async () => {
    const media = [
      ['https://flow.google.com/asb/reference-one=s512-rw'],
      ['https://flow.google.com/asb/reference-two'],
    ];
    const chips = {
      count: async () => media.length,
      nth: (index: number) => ({
        evaluate: async (
          callback: (element: {
            querySelectorAll(): Array<{ getAttribute(name: string): string | null }>;
          }) => string[],
        ) =>
          callback({
            querySelectorAll: () =>
              media[index]!.map((url) => ({
                getAttribute: (name: string) => (name === 'src' ? url : null),
              })),
          }),
      }),
    };
    const session = new AttachedChromeSession(
      'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
      9222,
    );
    Object.assign(session, {
      exactPrompt: async () => ({ locator: () => ({ locator: () => chips }) }),
    });
    const diagnostic = session as unknown as {
      readProductionReferenceIdentities(page: object): Promise<string[] | null>;
    };
    const first = await diagnostic.readProductionReferenceIdentities({});
    expect(first).toHaveLength(2);
    expect(first?.every((identity) => /^[a-f0-9]{64}$/u.test(identity))).toBe(true);
    media[0] = ['https://flow.google.com/asb/reference-one=mm,22,15'];
    expect(await diagnostic.readProductionReferenceIdentities({})).toEqual(first);
    media[1] = ['https://flow.google.com/asb/replacement'];
    expect((await diagnostic.readProductionReferenceIdentities({}))?.[1]).not.toBe(first?.[1]);
    media[1] = [];
    expect(await diagnostic.readProductionReferenceIdentities({})).toBeNull();
  });
});
