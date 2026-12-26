import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS,
  googleFlowSettingsSignatureHasFixedSetting,
  parseGoogleFlowCreditQuote,
  parseCurrentGoogleFlowCreditQuote,
  resolveAuthorizedImageModel,
  resolveAuthorizedVideoModel,
  resolveExactAllowedSetting,
  runGoogleFlowZeroCostSmoke,
  type GoogleFlowConfiguredSurface,
  type GoogleFlowSmokeAcceptance,
  type GoogleFlowPromptVerificationEvidence,
  type GoogleFlowReferenceAttachEvidence,
  type GoogleFlowSmokeResult,
  type GoogleFlowSubmitReadiness,
  type GoogleFlowZeroCostSmokePort,
} from '../../apps/browser-worker/src/google-flow-zero-cost-smoke';
import {
  ZERO_COST_SMOKE_JOURNAL_DIRECTORY,
  ZeroCostSmokeJournal,
} from '../../apps/browser-worker/src/zero-cost-smoke-journal';
import { emptyPostCreateNetworkEvidence } from '../../apps/browser-worker/src/post-create-network-evidence';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('M04L exact settings and model authorization', () => {
  it('recognizes only an exact fixed 720p settings segment', () => {
    expect(
      googleFlowSettingsSignatureHasFixedSetting('Video · 720p · 8s crop_9_16 x1', '720p'),
    ).toBe(true);
    expect(
      googleFlowSettingsSignatureHasFixedSetting('Video · 1720p · 8s crop_9_16 x1', '720p'),
    ).toBe(false);
    expect(googleFlowSettingsSignatureHasFixedSetting('Video · 8s crop_9_16 x1', '720p')).toBe(
      false,
    );
    expect(googleFlowSettingsSignatureHasFixedSetting('Image · 720p · crop_9_16 x1', '720p')).toBe(
      false,
    );
  });

  it('resolves one exact allowed setting and refuses unknown, ambiguity, and consequential names', () => {
    expect(
      resolveExactAllowedSetting([{ key: 'vertical', visibleName: ' 9:16 ' }], '9:16'),
    ).toEqual({
      resolved: true,
      option: { key: 'vertical', visibleName: ' 9:16 ' },
    });
    expect(
      resolveExactAllowedSetting([{ key: 'mode', visibleName: 'image Image' }], 'Image'),
    ).toMatchObject({ resolved: true, option: { key: 'mode' } });
    expect(
      resolveExactAllowedSetting(
        [{ key: 'ingredients', visibleName: 'chrome_extension Ingredients' }],
        'Ingredients',
      ),
    ).toMatchObject({ resolved: true, option: { key: 'ingredients' } });
    expect(
      resolveExactAllowedSetting(
        [{ key: 'near', visibleName: 'chrome_extension Ingredients extra' }],
        'Ingredients',
      ),
    ).toEqual({ resolved: false, reason: 'option_not_found' });
    expect(
      resolveExactAllowedSetting([{ key: 'vertical', visibleName: 'crop_9_16 9:16' }], '9:16'),
    ).toMatchObject({ resolved: true, option: { key: 'vertical' } });
    expect(
      resolveExactAllowedSetting(
        [{ key: 'near', visibleName: 'crop_9_16 9:16 recommended' }],
        '9:16',
      ),
    ).toEqual({ resolved: false, reason: 'option_not_found' });
    expect(resolveExactAllowedSetting([{ key: 'wide', visibleName: '16:9' }], '2:1')).toEqual({
      resolved: false,
      reason: 'option_not_authorized',
    });
    expect(resolveExactAllowedSetting([], '9:16')).toEqual({
      resolved: false,
      reason: 'option_not_found',
    });
    expect(
      resolveExactAllowedSetting(
        [
          { key: 'one', visibleName: '9:16' },
          { key: 'two', visibleName: '9:16' },
        ],
        '9:16',
      ),
    ).toEqual({ resolved: false, reason: 'option_ambiguous' });
    expect(
      resolveExactAllowedSetting([{ key: 'create', visibleName: 'Create' }], 'Create'),
    ).toEqual({
      resolved: false,
      reason: 'option_not_authorized',
    });
  });

  it('matches only the exact Image model names', () => {
    const options = [
      { key: 'two_one', visibleName: 'Nano Banana 2.1' },
      { key: 'pro', visibleName: 'Nano Banana Pro' },
      { key: 'lite', visibleName: 'Nano Banana 2 Lite' },
      { key: 'other', visibleName: 'Nano Banana' },
    ];
    expect(resolveAuthorizedImageModel(options, 'Nano Banana 2.1')).toMatchObject({
      resolved: true,
      option: { key: 'two_one' },
    });
    expect(resolveAuthorizedImageModel(options, 'Nano Banana Pro')).toMatchObject({
      resolved: true,
      option: { key: 'pro' },
    });
    expect(resolveAuthorizedImageModel(options, 'Nano Banana 2 Lite')).toMatchObject({
      resolved: true,
      option: { key: 'lite' },
    });
    expect(
      resolveAuthorizedImageModel(
        [{ key: 'observed', visibleName: '🍌 Nano Banana 2.1' }],
        'Nano Banana 2.1',
      ),
    ).toMatchObject({ resolved: true, option: { key: 'observed' } });
    // FLOW-MODEL-CATALOG-02: neither 2 Lite nor the retired 2 is 2.1, and 2 is not authorized.
    for (const visibleName of ['🍌 Nano Banana 2 Lite', '🍌 Nano Banana 2']) {
      expect(
        resolveAuthorizedImageModel([{ key: 'other', visibleName }], 'Nano Banana 2.1'),
        visibleName,
      ).toEqual({ resolved: false, reason: 'option_not_found' });
    }
    expect(
      resolveAuthorizedImageModel(
        [{ key: 'retired', visibleName: '🍌 Nano Banana 2' }],
        'Nano Banana 2',
      ),
    ).toEqual({ resolved: false, reason: 'option_not_authorized' });
    expect(resolveAuthorizedImageModel(options, 'Nano Banana')).toEqual({
      resolved: false,
      reason: 'option_not_authorized',
    });
    expect(
      resolveAuthorizedImageModel(
        [
          { key: 'one', visibleName: 'Nano Banana 2.1' },
          { key: 'two', visibleName: ' Nano   Banana 2.1 ' },
        ],
        'Nano Banana 2.1',
      ),
    ).toEqual({ resolved: false, reason: 'option_ambiguous' });
  });

  it('selects only the exact machine-observed Lite Video model from the current menu', () => {
    // Current authorized Omni route with Lite and the never-authorized alternatives.
    const menu = [
      { key: 'omni', visibleName: 'volume_up Omni 1.2 Flash' },
      { key: 'lite', visibleName: 'volume_up Veo 3.1 - Lite' },
      { key: 'fast', visibleName: 'volume_up Veo 3.1 - Fast' },
      { key: 'quality', visibleName: 'volume_up Veo 3.1 - Quality' },
    ];
    expect(resolveAuthorizedVideoModel(menu)).toMatchObject({
      resolved: true,
      option: { key: 'lite' },
    });
    // The retired name is not Lite, and neither is Fast or Quality.
    expect(
      resolveAuthorizedVideoModel([
        { key: 'retired', visibleName: 'volume_up Veo 3.1 - Lite [Lower Priority]' },
        { key: 'fast', visibleName: 'volume_up Veo 3.1 - Fast' },
        { key: 'quality', visibleName: 'volume_up Veo 3.1 - Quality' },
      ]),
    ).toEqual({ resolved: false, reason: 'option_not_found' });
    expect(
      resolveAuthorizedVideoModel([
        { key: 'one', visibleName: 'Veo 3.1 - Lite' },
        { key: 'two', visibleName: 'volume_up Veo 3.1 - Lite' },
      ]),
    ).toEqual({ resolved: false, reason: 'option_ambiguous' });
  });
});

describe('M04L current credit quote', () => {
  it('parses an exact non-negative provider quote for the M05 budget gate', () => {
    expect(parseGoogleFlowCreditQuote(['Generating will use 24 credits'])).toEqual({
      accepted: true,
      credits: 24,
      normalizedLine: 'Generating will use 24 credits',
    });
    expect(parseGoogleFlowCreditQuote(['Generating will use 1.5 credits'])).toEqual({
      accepted: false,
      reason: 'credit_quote_malformed',
    });
    expect(parseGoogleFlowCreditQuote(['No quote here'])).toEqual({
      accepted: false,
      reason: 'credit_quote_missing',
    });
  });

  it('accepts only the exact zero-credit statement', () => {
    expect(parseCurrentGoogleFlowCreditQuote([' Generating   will use 0 credits '])).toEqual({
      accepted: true,
      credits: 0,
      normalizedLine: 'Generating will use 0 credits',
    });
    expect(parseCurrentGoogleFlowCreditQuote(['Generating will use 24 credits'])).toEqual({
      accepted: false,
      reason: 'credit_quote_nonzero',
      credits: 24,
    });
  });

  it('refuses missing, malformed, negative, decimal, duplicate, and conflicting quotes', () => {
    expect(parseCurrentGoogleFlowCreditQuote(['No quote here'])).toEqual({
      accepted: false,
      reason: 'credit_quote_missing',
    });
    for (const line of [
      'Generating will use credits',
      'Generating will use -1 credits',
      'Generating will use 0.0 credits',
      'Generating will use 0 credit',
    ]) {
      expect(parseCurrentGoogleFlowCreditQuote([line]), line).toEqual({
        accepted: false,
        reason: 'credit_quote_malformed',
      });
    }
    expect(
      parseCurrentGoogleFlowCreditQuote([
        'Generating will use 0 credits',
        'Generating will use 0 credits',
      ]),
    ).toEqual({ accepted: false, reason: 'credit_quote_ambiguous' });
    expect(
      parseCurrentGoogleFlowCreditQuote([
        'Generating will use 0 credits',
        'Generating will use 24 credits',
      ]),
    ).toEqual({ accepted: false, reason: 'credit_quote_conflicting' });
  });
});

type Scenario = {
  initialQuote?: string[];
  quotes?: string[][];
  acceptance?: GoogleFlowSmokeAcceptance[];
  clearVerified?: boolean;
  typedVerified?: boolean;
  preSubmitVerified?: boolean;
  typedEvidence?: Partial<GoogleFlowPromptVerificationEvidence>;
  preSubmitEvidence?: Partial<GoogleFlowPromptVerificationEvidence>;
  promptBehavior?: 'clear' | 'retain';
  readiness?: GoogleFlowSubmitReadiness[];
  reference?: GoogleFlowReferenceAttachEvidence;
};

function verifiedPrompt(prompt: string, verified = true) {
  return {
    slateEditor: true,
    placeholderSupported: true,
    placeholderPresent: false,
    expectedCharacterCount: prompt.length,
    observedCharacterCount: verified ? prompt.length : Math.max(0, prompt.length - 1),
    exactVisibleTextMatch: verified,
    nonEmpty: verified,
    verified,
  };
}

function completedAcceptance(): GoogleFlowSmokeAcceptance {
  const providerResultId = 'fe_id_12345678-1234-4234-8234-123456789abc';
  return {
    outcome: 'provider_output_observed',
    providerLifecycle: 'completed',
    providerResultId,
    immediateAcknowledgement: true,
    generationIdAppeared: true,
    mediaIdAppeared: true,
    mediaTileAppeared: true,
    elapsedMilliseconds: 25,
    acknowledgementMilliseconds: 5,
    processingMilliseconds: 5,
    reloadCount: 0,
    inventoryBeforeCount: 4,
    inventoryAfterCount: 5,
    newResultCount: 1,
    attributionAmbiguous: false,
    lifecycleTransitions: [
      { state: 'submitted', elapsedMilliseconds: 0 },
      { state: 'processing', elapsedMilliseconds: 5 },
      { state: 'completed', elapsedMilliseconds: 25, providerResultId },
    ],
    network: emptyPostCreateNetworkEvidence(),
  };
}

function smokePort(scenario: Scenario = {}): GoogleFlowZeroCostSmokePort & {
  calls: string[];
  prompts: string[];
  outcomes: GoogleFlowSmokeResult[];
} {
  const calls: string[] = [];
  const prompts: string[] = [];
  const outcomes: GoogleFlowSmokeResult[] = [];
  let quoteIndex = 0;
  let acceptanceIndex = 0;
  let readinessIndex = 0;
  let composer = '';
  const configured: GoogleFlowConfiguredSurface = {
    configured: true,
    observedSettingControls: ['Image', 'Video', '9:16', '16:9', '720p', '8s', 'x1'],
    observedModelOptions: [
      'Nano Banana 2.1',
      'Nano Banana Pro',
      'Nano Banana 2 Lite',
      'Veo 3.1 - Lite',
    ],
  };
  return {
    calls,
    prompts,
    outcomes,
    prepareRequest: async (configuration) => {
      calls.push(`prepare:${configuration.id}`);
    },
    attachExistingReference: async () => {
      calls.push('attach_reference');
      return scenario.reference ?? { attached: true, stage: null, chipCount: 1 };
    },
    resetProviderState: async (configuration) => {
      calls.push(`reset:${configuration.id}`);
    },
    clearPrompt: async () => {
      calls.push('clear');
      const verified = scenario.clearVerified ?? true;
      if (verified) composer = '';
      return {
        slateEditor: true,
        placeholderSupported: true,
        placeholderPresentBefore: composer === '',
        placeholderPresentAfter: verified,
        observedCharacterCount: verified ? 0 : 1,
        nativeClearControlObserved: true,
        nativeClearClicks: verified ? 1 : 0,
        verified,
      };
    },
    configure: async (configuration) => {
      calls.push(`configure:${configuration.id}`);
      return {
        ...configured,
        initialCreditLines: scenario.initialQuote ?? ['Generating will use 0 credits'],
      };
    },
    typePrompt: async (configuration) => {
      calls.push('type');
      prompts.push(configuration.prompt);
      const verified = scenario.typedVerified ?? true;
      if (verified) composer = configuration.prompt;
      return { ...verifiedPrompt(configuration.prompt, verified), ...scenario.typedEvidence };
    },
    verifyPrompt: async (configuration) => {
      calls.push('verify_prompt');
      return {
        ...verifiedPrompt(configuration.prompt, scenario.preSubmitVerified ?? true),
        ...scenario.preSubmitEvidence,
      };
    },
    readSubmitReadiness: async () => {
      calls.push('readiness');
      return (
        scenario.readiness?.[readinessIndex++] ?? {
          resolved: true,
          ready: true,
          ariaDisabled: 'false',
          descendantArrowForwardIconCount: 1,
        }
      );
    },
    openCurrentSettings: async () => {
      calls.push('open_settings');
    },
    readCurrentCreditLines: async () => {
      calls.push('read_quote');
      return scenario.quotes?.[quoteIndex++] ?? ['Generating will use 0 credits'];
    },
    closeCurrentSettings: async () => {
      calls.push('close_settings');
    },
    beforeConsequentialAction: async () => {
      calls.push('before_consequential');
    },
    onConsequentialActionStarting: async () => {
      calls.push('external_side_effect_started');
    },
    clickCreate: async () => {
      calls.push('click');
      if (scenario.promptBehavior === 'clear') composer = '';
    },
    onCreateClicked: async () => {
      calls.push('click_recorded');
    },
    observeAcceptance: async () => {
      calls.push('observe');
      return scenario.acceptance?.[acceptanceIndex++] ?? completedAcceptance();
    },
    observePromptDisposition: async (configuration) => {
      calls.push('prompt_disposition');
      return composer === ''
        ? 'cleared'
        : composer === configuration.prompt
          ? 'retained'
          : 'changed';
    },
    recordOutcome: async (_configuration, result) => {
      calls.push('record_outcome');
      outcomes.push(result);
    },
  };
}

describe('M04M Slate-safe prompt and one-click sequence', () => {
  it('clears, types once, verifies again after the quote, and clicks once', async () => {
    const port = smokePort();
    const [configuration] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    const [result] = await runGoogleFlowZeroCostSmoke(port, [configuration!]);
    expect(result).toMatchObject({
      providerCredits: 0,
      promptClearVerified: true,
      promptTypingVerified: true,
      preSubmitPromptVerified: true,
      clicked: true,
      submitArrowForwardIconObserved: true,
      acceptanceOutcome: 'provider_output_observed',
    });
    expect(port.calls.filter((call) => call === 'type')).toHaveLength(1);
    expect(port.calls.filter((call) => call === 'click')).toHaveLength(1);
    expect(port.calls).toEqual([
      `prepare:${configuration!.id}`,
      `reset:${configuration!.id}`,
      'clear',
      `configure:${configuration!.id}`,
      'type',
      'readiness',
      'open_settings',
      'read_quote',
      'close_settings',
      'verify_prompt',
      'readiness',
      'before_consequential',
      'external_side_effect_started',
      'click',
      'click_recorded',
      'observe',
      'prompt_disposition',
      'record_outcome',
    ]);
  });

  it('refuses partial clear before configuration and sends zero typing input', async () => {
    const port = smokePort({ clearVerified: false });
    const [configuration] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    const [result] = await runGoogleFlowZeroCostSmoke(port, [configuration!]);
    expect(result).toMatchObject({ clicked: false, refusalReason: 'prompt_clear_unverified' });
    expect(port.calls.filter((call) => call === 'clear')).toHaveLength(1);
    expect(port.calls).not.toContain('type');
    expect(port.calls).not.toContain('click');
  });

  it('refuses ignored or partial typing without a second type attempt', async () => {
    const port = smokePort({ typedVerified: false });
    const [configuration] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    const [result] = await runGoogleFlowZeroCostSmoke(port, [configuration!]);
    expect(result).toMatchObject({ clicked: false, refusalReason: 'prompt_type_unverified' });
    expect(port.calls.filter((call) => call === 'type')).toHaveLength(1);
    expect(port.calls).not.toContain('click');
  });

  it.each([
    ['ignored', { observedCharacterCount: 0, exactVisibleTextMatch: false, nonEmpty: false }],
    ['partial', { observedCharacterCount: 8, exactVisibleTextMatch: false, nonEmpty: true }],
    [
      'extra or duplicated',
      { observedCharacterCount: 999, exactVisibleTextMatch: false, nonEmpty: true },
    ],
  ] as const)('refuses %s browser input and never retries it', async (_label, typedEvidence) => {
    const port = smokePort({ typedEvidence: { ...typedEvidence, verified: false } });
    const [configuration] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    const [result] = await runGoogleFlowZeroCostSmoke(port, [configuration!]);
    expect(result).toMatchObject({ clicked: false, refusalReason: 'prompt_type_unverified' });
    expect(port.calls.filter((call) => call === 'type')).toHaveLength(1);
    expect(port.calls).not.toContain('click');
  });

  it('refuses a pre-submit mismatch after the quote without typing again', async () => {
    const port = smokePort({ preSubmitVerified: false });
    const [configuration] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    const [result] = await runGoogleFlowZeroCostSmoke(port, [configuration!]);
    expect(result).toMatchObject({
      clicked: false,
      refusalReason: 'prompt_pre_submit_unverified',
    });
    expect(port.calls.filter((call) => call === 'type')).toHaveLength(1);
    expect(port.calls).not.toContain('click');
  });

  it.each([
    [
      'empty',
      {
        placeholderPresent: false,
        observedCharacterCount: 0,
        exactVisibleTextMatch: false,
        nonEmpty: false,
      },
    ],
    [
      'placeholder present',
      {
        placeholderPresent: true,
        observedCharacterCount: 0,
        exactVisibleTextMatch: false,
        nonEmpty: false,
      },
    ],
    [
      'visible mismatch',
      {
        placeholderPresent: false,
        observedCharacterCount: 7,
        exactVisibleTextMatch: false,
        nonEmpty: true,
      },
    ],
  ] as const)('refuses a %s editor at the final prompt gate', async (_label, evidence) => {
    const port = smokePort({ preSubmitEvidence: { ...evidence, verified: false } });
    const [configuration] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    const [result] = await runGoogleFlowZeroCostSmoke(port, [configuration!]);
    expect(result).toMatchObject({
      clicked: false,
      refusalReason: 'prompt_pre_submit_unverified',
    });
    expect(port.calls).not.toContain('click');
  });

  it('refuses @ before reset, focus, clear, or typing', async () => {
    const port = smokePort();
    const configuration = {
      ...GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS[0]!,
      prompt: 'do not open @ assets',
    };
    const [result] = await runGoogleFlowZeroCostSmoke(port, [configuration]);
    expect(result).toMatchObject({ clicked: false, refusalReason: 'prompt_at_character_refused' });
    expect(port.calls).toEqual([`prepare:${configuration.id}`, 'record_outcome']);
  });

  it('refuses the Lite video row at its nonzero quote: no free video model is left', async () => {
    // FLOW-MODEL-CATALOG-01. The renamed Lite quotes 5 credits per x1, so the zero-cost harness
    // reaches the quote honestly and its zero-credit guard refuses before anything is typed.
    const lite = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS.find(
      (configuration) => configuration.model === 'Veo 3.1 - Lite',
    );
    expect(lite).toBeDefined();
    const port = smokePort({ initialQuote: ['Generating will use 5 credits'] });
    const [result] = await runGoogleFlowZeroCostSmoke(port, [lite!]);
    expect(result).toMatchObject({
      clicked: false,
      refusalReason: 'credit_quote_nonzero',
      providerCredits: 5,
    });
    expect(port.calls).not.toContain('type');
    expect(port.calls).not.toContain('before_consequential');
    expect(port.calls).not.toContain('click');
  });

  it('rehearses Nano Banana 2.1 in the image row, and still refuses it at a paid quote', async () => {
    // FLOW-MODEL-CATALOG-02. The first image row follows Flow's menu to 2.1. It costs 0 credits on
    // the Product Owner's plan today; that is a fact about the plan, so the zero-credit guard stays
    // the authority and a plan that quotes credits is refused before anything is typed.
    const [image] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    expect(image).toMatchObject({ mode: 'Image', model: 'Nano Banana 2.1' });
    expect(GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS.map((c) => c.model)).not.toContain(
      'Nano Banana 2',
    );
    const port = smokePort({ initialQuote: ['Generating will use 2 credits'] });
    const [result] = await runGoogleFlowZeroCostSmoke(port, [image!]);
    expect(result).toMatchObject({
      model: 'Nano Banana 2.1',
      clicked: false,
      refusalReason: 'credit_quote_nonzero',
      providerCredits: 2,
    });
    expect(port.calls).not.toContain('type');
    expect(port.calls).not.toContain('before_consequential');
    expect(port.calls).not.toContain('click');
  });

  it('refuses when the final current quote changed from zero to 24', async () => {
    const port = smokePort({ quotes: [['Generating will use 24 credits']] });
    const [configuration] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    const [result] = await runGoogleFlowZeroCostSmoke(port, [configuration!]);
    expect(result).toMatchObject({ providerCredits: 24, clicked: false });
    expect(port.calls).not.toContain('before_consequential');
    expect(port.calls).not.toContain('click');
  });

  it('refuses before the quote when the provider says the submit control will not act', async () => {
    const port = smokePort({ readiness: [{ resolved: true, ready: false }] });
    const [configuration] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    const [result] = await runGoogleFlowZeroCostSmoke(port, [configuration!]);
    expect(result).toMatchObject({
      refusalReason: 'submit_not_ready_before_quote',
      clicked: false,
    });
    expect(port.calls).not.toContain('read_quote');
    expect(port.calls).not.toContain('before_consequential');
    expect(port.calls).not.toContain('click');
  });

  it('refuses after the quote when the control stops being ready', async () => {
    const port = smokePort({
      readiness: [
        { resolved: true, ready: true },
        { resolved: true, ready: false },
      ],
    });
    const [configuration] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    const [result] = await runGoogleFlowZeroCostSmoke(port, [configuration!]);
    expect(result).toMatchObject({
      refusalReason: 'submit_not_ready_after_quote',
      clicked: false,
    });
    expect(port.calls).toContain('read_quote');
    expect(port.calls).not.toContain('before_consequential');
    expect(port.calls).not.toContain('click');
  });

  /**
   * The positive control for the pair above, and the regression that matters: MACHINE-OBSERVED on
   * 2026-09-05 the live control carries no `aria-disabled` at all. A gate that compared that
   * attribute to `'false'` refused a ready surface — so a ready control with the attribute absent
   * must submit.
   */
  it('submits when the control is ready and emits no aria-disabled attribute at all', async () => {
    const port = smokePort({
      readiness: [
        { resolved: true, ready: true, descendantArrowForwardIconCount: 1 },
        { resolved: true, ready: true, descendantArrowForwardIconCount: 1 },
      ],
    });
    const [configuration] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    const [result] = await runGoogleFlowZeroCostSmoke(port, [configuration!]);
    expect(result).toMatchObject({ clicked: true, submitAriaDisabledBeforeClick: null });
    expect(port.calls).toContain('before_consequential');
    expect(port.calls.filter((call) => call === 'click')).toHaveLength(1);
  });

  it('does not retry an uncertain row and continues the other independently authorized rows', async () => {
    const port = smokePort({
      acceptance: [
        {
          outcome: 'uncertain',
          providerLifecycle: 'uncertain',
          immediateAcknowledgement: false,
          generationIdAppeared: false,
          mediaIdAppeared: false,
          mediaTileAppeared: false,
          elapsedMilliseconds: 180_000,
          acknowledgementMilliseconds: null,
          processingMilliseconds: null,
          reloadCount: 10,
          inventoryBeforeCount: 4,
          inventoryAfterCount: 4,
          newResultCount: 0,
          attributionAmbiguous: false,
          lifecycleTransitions: [
            { state: 'submitted', elapsedMilliseconds: 0 },
            { state: 'uncertain', elapsedMilliseconds: 180_000 },
          ],
          network: emptyPostCreateNetworkEvidence(),
        },
      ],
    });
    const results = await runGoogleFlowZeroCostSmoke(port);
    expect(results).toHaveLength(3);
    expect(results[0]).toMatchObject({ clicked: true, acceptanceOutcome: 'uncertain' });
    expect(port.calls.filter((call) => call === 'click')).toHaveLength(3);
    for (const configuration of GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS) {
      expect(port.calls.filter((call) => call === `prepare:${configuration.id}`)).toHaveLength(1);
    }
  });

  it('resets and explicitly configures every row even when the provider retains prompts', async () => {
    const port = smokePort({ promptBehavior: 'retain' });
    const results = await runGoogleFlowZeroCostSmoke(port);
    expect(results).toHaveLength(3);
    expect(results.map((result) => result.promptDisposition)).toEqual([
      'retained',
      'retained',
      'retained',
    ]);
    expect(port.prompts).toEqual(GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS.map((c) => c.prompt));
    for (const configuration of GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS) {
      const reset = port.calls.indexOf(`reset:${configuration.id}`);
      const clear = port.calls.indexOf('clear', reset);
      const configure = port.calls.indexOf(`configure:${configuration.id}`);
      const type = port.calls.indexOf('type', configure);
      expect(reset).toBeGreaterThanOrEqual(0);
      expect(clear).toBeGreaterThan(reset);
      expect(configure).toBeGreaterThan(clear);
      expect(type).toBeGreaterThan(configure);
    }
  });
});

describe('M04M durable smoke journal', () => {
  it('serializes the complete diagnostic record without prompt or output-label content', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m04m-journal-'));
    roots.push(root);
    const journal = new ZeroCostSmokeJournal(root, {
      clock: { now: () => new Date('2026-09-01T12:00:00.000Z') },
    });
    const [configuration] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    const [result] = await runGoogleFlowZeroCostSmoke(smokePort(), [configuration!]);
    expect(result).toBeDefined();
    journal.prepare(configuration!);
    journal.markExternalSideEffectStarted(configuration!);
    journal.recordClick(configuration!);
    for (const transition of result!.lifecycleTransitions) {
      journal.recordLifecycle(configuration!, transition);
    }
    journal.recordOutcome(configuration!, result!);
    expect(() => journal.prepare(configuration!)).toThrow('ZERO_COST_SMOKE_REQUEST_NOT_REPLAYABLE');

    const directory = path.join(root, ZERO_COST_SMOKE_JOURNAL_DIRECTORY, configuration!.id);
    expect(existsSync(path.join(directory, 'external_side_effect_started.json'))).toBe(true);
    const serialized = readdirSync(directory)
      .sort()
      .map((name) => readFileSync(path.join(directory, name), 'utf8'))
      .join('\n');
    expect(serialized).toContain(`m04_finalization_zero_cost:${configuration!.id}`);
    const providerOutputLabel = 'Provider derived title that must remain private';
    for (const privateContent of [configuration!.prompt, providerOutputLabel]) {
      expect(serialized).not.toContain(privateContent);
      expect(`${serialized}\n${privateContent}`).toContain(privateContent);
    }
    expect(serialized).not.toMatch(/"(?:prompt|outputLabel|tileLabel)"\s*:/u);
  });

  /**
   * The reference path mirrors the paid sequence, and its refusals are counts and a closed-vocabulary
   * stage — never a label, a prompt, or a provider identity.
   */
  it('attaches a reused reference before the prompt and refuses any chip count but the exact one', async () => {
    const [base] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    const configuration = {
      ...base!,
      id: 'reference_row',
      referenceMode: 'reuse_existing_library_asset' as const,
    };

    const good = smokePort();
    const [attached] = await runGoogleFlowZeroCostSmoke(good, [configuration]);
    expect(attached).toMatchObject({
      clicked: true,
      reference: { attached: true, stage: null, chipCount: 1 },
    });
    // The paid path applies settings, then attaches, then types. The rehearsal must do the same.
    expect(good.calls.indexOf('attach_reference')).toBeGreaterThan(good.calls.indexOf('configure'));
    expect(good.calls.indexOf('attach_reference')).toBeLessThan(good.calls.indexOf('type'));

    for (const evidence of [
      { attached: true, stage: null, chipCount: 2 },
      { attached: true, stage: null, chipCount: 0 },
      { attached: false, stage: 'picker_unstable', chipCount: 0 },
    ]) {
      const port = smokePort({ reference: evidence });
      const [refused] = await runGoogleFlowZeroCostSmoke(port, [configuration]);
      expect(refused?.clicked).toBe(false);
      expect(refused?.refusalReason).toMatch(/^reference_not_attached:/u);
      expect(port.calls).not.toContain('click');
      expect(port.calls).not.toContain('before_consequential');
    }
  });

  it('keeps prompt and label content out of a journal that also records a reference and two results', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m05-journal-'));
    roots.push(root);
    const journal = new ZeroCostSmokeJournal(root, {
      clock: { now: () => new Date('2026-09-05T12:00:00.000Z') },
    });
    const [base] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    const configuration = {
      ...base!,
      id: 'reference_journal_row',
      referenceMode: 'reuse_existing_library_asset' as const,
    };
    const [result] = await runGoogleFlowZeroCostSmoke(smokePort(), [configuration]);
    journal.prepare(configuration);
    journal.markExternalSideEffectStarted(configuration);
    journal.recordClick(configuration);
    journal.recordOutcome(configuration, result!);

    const directory = path.join(root, ZERO_COST_SMOKE_JOURNAL_DIRECTORY, configuration.id);
    const serialized = readdirSync(directory)
      .sort()
      .map((name) => readFileSync(path.join(directory, name), 'utf8'))
      .join('\n');
    for (const privateContent of [
      configuration.prompt,
      'Provider derived title that must remain private',
      'Woman holding reusable bottle',
    ]) {
      expect(serialized).not.toContain(privateContent);
      expect(`${serialized}\n${privateContent}`).toContain(privateContent);
    }
    expect(serialized).not.toMatch(/"(?:prompt|outputLabel|tileLabel|referenceLabel)"\s*:/u);
  });

  it('appends repeated definite pre-side-effect refusals without weakening replay protection', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-m04m-refusal-journal-'));
    roots.push(root);
    const journal = new ZeroCostSmokeJournal(root, {
      clock: { now: () => new Date('2026-09-02T02:00:00.000Z') },
    });
    const [configuration] = GOOGLE_FLOW_ZERO_COST_SMOKE_CONFIGURATIONS;
    const result: GoogleFlowSmokeResult = {
      configurationId: configuration!.id,
      mode: configuration!.mode,
      model: configuration!.model,
      settings: ['Image', 'Nano Banana 2.1', '9:16', 'x1'],
      providerCredits: null,
      reference: null,
      attributedResultIds: [],
      promptSlateEditor: false,
      promptClearVerified: false,
      nativeClearControlObserved: false,
      nativeClearClicks: 0,
      promptTypingVerified: false,
      preSubmitPromptVerified: false,
      placeholderSupported: false,
      placeholderPresentBefore: false,
      placeholderPresentAfterClear: false,
      placeholderPresentAfterType: false,
      expectedCharacterCount: configuration!.prompt.length,
      observedCharacterCount: 0,
      exactVisibleTextMatch: false,
      clicked: false,
      submitArrowForwardIconObserved: false,
      submitAriaDisabledBeforeClick: null,
      immediateAcknowledgement: false,
      generationIdAppeared: false,
      mediaIdAppeared: false,
      mediaTileAppeared: false,
      acceptanceOutcome: 'refused',
      providerLifecycle: 'refused',
      providerResultId: null,
      refusalReason: 'option_not_found',
      elapsedMilliseconds: 0,
      acknowledgementMilliseconds: null,
      processingMilliseconds: null,
      reloadCount: 0,
      inventoryBeforeCount: 0,
      inventoryAfterCount: 0,
      newResultCount: 0,
      attributionAmbiguous: false,
      lifecycleTransitions: [],
      promptDisposition: 'not_applicable',
      observedSettingControls: [],
      observedModelOptions: [],
      network: emptyPostCreateNetworkEvidence(),
    };
    journal.prepare(configuration!);
    journal.recordOutcome(configuration!, result);
    journal.recordOutcome(configuration!, result);

    const directory = path.join(root, ZERO_COST_SMOKE_JOURNAL_DIRECTORY, configuration!.id);
    const refusals = readdirSync(directory).filter((name) =>
      name.startsWith('pre_side_effect_refusal'),
    );
    expect(refusals).toHaveLength(2);
    expect(
      refusals.map((name) => readFileSync(path.join(directory, name), 'utf8')).join('\n'),
    ).not.toContain(configuration!.prompt);
  });
});
