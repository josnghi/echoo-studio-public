import { describe, expect, it } from 'vitest';
import {
  GOOGLE_FLOW_EXPECTED_ICON_SUBMIT,
  GOOGLE_FLOW_EXPECTED_START_SUBMIT,
  GOOGLE_FLOW_EXPECTED_SUBMIT,
  GOOGLE_FLOW_PROMPT_CONTROL,
  GOOGLE_FLOW_SETTINGS_ACCESSIBLE_NAME_PATTERN,
  GOOGLE_FLOW_SETTINGS_CONTROL,
  googleFlowExpectedSubmitForVersion,
  googleFlowIconSubmitCandidate,
  googleFlowStartSubmitCandidate,
  googleFlowSubmitCandidate,
} from '../../apps/browser-worker/src/google-flow-surface';
import {
  isAllowedSettingsControl,
  matchesSettingsControlDescriptor,
  selectUniqueExactSurfaceControl,
} from '../../apps/browser-worker/src/surface-evidence';
import { resolveTarget, type DomProbe } from '../../apps/browser-worker/src/resolution';
import type { CandidateObservation } from '../../packages/contracts/src/index';

describe('observed Google Flow composer bindings', () => {
  const exactPrompt = {
    role: 'textbox',
    accessibleName: '',
    placeholder: '',
    stableAttributes: { class: 'prosemirror', contenteditable: 'true' },
  };

  it('resolves the exact observed structural prompt and no fallback candidate', () => {
    expect(selectUniqueExactSurfaceControl([exactPrompt], GOOGLE_FLOW_PROMPT_CONTROL)).toEqual(
      exactPrompt,
    );
    expect(selectUniqueExactSurfaceControl([], GOOGLE_FLOW_PROMPT_CONTROL)).toBeUndefined();
    expect(
      selectUniqueExactSurfaceControl(
        [
          {
            ...exactPrompt,
            stableAttributes: { class: 'prosemirror', contenteditable: 'false' },
          },
        ],
        GOOGLE_FLOW_PROMPT_CONTROL,
      ),
    ).toBeUndefined();
    expect(GOOGLE_FLOW_PROMPT_CONTROL).not.toHaveProperty('accessibleName');
    expect(GOOGLE_FLOW_PROMPT_CONTROL).not.toHaveProperty('placeholder');
  });

  it('fails closed when two exact prompt candidates are present', () => {
    expect(
      selectUniqueExactSurfaceControl(
        [exactPrompt, { ...exactPrompt }],
        GOOGLE_FLOW_PROMPT_CONTROL,
      ),
    ).toBeUndefined();
  });

  it("rejects a bare contenteditable that lacks Flow's observed editor marker", () => {
    expect(
      selectUniqueExactSurfaceControl(
        [
          {
            ...exactPrompt,
            stableAttributes: { contenteditable: 'true' },
          },
        ],
        GOOGLE_FLOW_PROMPT_CONTROL,
      ),
    ).toBeUndefined();
  });

  it('binds the machine-observed invariant settings trigger name', () => {
    const observed = {
      role: 'button',
      accessibleName: 'Settings trigger',
      stableAttributes: {},
    };
    expect(matchesSettingsControlDescriptor(observed, GOOGLE_FLOW_SETTINGS_CONTROL)).toBe(true);
    expect(
      matchesSettingsControlDescriptor(
        {
          ...observed,
          accessibleName: 'Video · 720p · 8scrop_16_9x2',
        },
        GOOGLE_FLOW_SETTINGS_CONTROL,
      ),
    ).toBe(false);
  });

  it.each(['Generatecrop_16_9x2', 'Createcrop_16_9x2', 'Submitcrop_16_9x2', 'Sendcrop_16_9x2'])(
    'refuses a structurally matching consequential settings name: %s',
    (accessibleName) => {
      expect(
        isAllowedSettingsControl(
          {
            role: 'button',
            accessibleName,
            stableAttributes: {},
          },
          GOOGLE_FLOW_SETTINGS_CONTROL,
        ),
      ).toBe(false);
    },
  );

  it.each([
    'more_vertMore options',
    'filter_listSort & Filter',
    'addAdd Media',
    'settings_2View Settings',
    'more_vertMore',
  ])('rejects the machine-observed header near-miss: %s', (accessibleName) => {
    expect(
      matchesSettingsControlDescriptor(
        {
          role: 'button',
          accessibleName,
          stableAttributes: {},
        },
        GOOGLE_FLOW_SETTINGS_CONTROL,
      ),
    ).toBe(false);
  });

  it('does not encode any mode or provider setting value in the invariant trigger identity', () => {
    expect(GOOGLE_FLOW_SETTINGS_CONTROL).toEqual({
      role: 'button',
      accessibleName: 'Settings trigger',
    });
  });

  it('keeps variable provider values out of the fixed settings pattern', () => {
    expect(GOOGLE_FLOW_SETTINGS_ACCESSIBLE_NAME_PATTERN.test('Video · 1080p · 4scrop_9_16x4')).toBe(
      true,
    );
    expect(GOOGLE_FLOW_SETTINGS_ACCESSIBLE_NAME_PATTERN.test('🍌 Nano Banana 2crop_squarex1')).toBe(
      true,
    );
    expect(
      GOOGLE_FLOW_SETTINGS_ACCESSIBLE_NAME_PATTERN.test(
        `Video · 720p · 8scrop_${'a'.repeat(33)}x1`,
      ),
    ).toBe(false);
    expect(
      matchesSettingsControlDescriptor(
        {
          role: 'button',
          accessibleName: 'Video · 720p\nInjected · 4scrop_9_16x1',
          stableAttributes: {},
        },
        GOOGLE_FLOW_SETTINGS_CONTROL,
      ),
    ).toBe(false);
    const source = GOOGLE_FLOW_SETTINGS_ACCESSIBLE_NAME_PATTERN.source;
    for (const forbiddenValue of ['720p', '8s', '16_9', '9_16', '16:9', '9:16', 'x2']) {
      expect(source).not.toContain(forbiddenValue);
    }
  });

  function submitObservation(
    elementKey: string,
    options: { accessibleName?: string; state?: string; omitState?: boolean } = {},
  ): CandidateObservation {
    const state = options.state ?? 'true';
    return {
      elementKey,
      role: 'button',
      accessibleName: options.accessibleName ?? 'arrow_forwardCreate',
      stableAttributes: options.omitState === true ? {} : { 'aria-disabled': state },
      nearbyLabels: [],
      ancestorSignature: [],
      interactionType: 'click',
    };
  }

  async function resolveSubmit(candidates: CandidateObservation[]) {
    const probe: DomProbe = {
      probeExact: async () => candidates,
      probeDescriptor: async () => candidates,
    };
    return resolveTarget(
      {
        provider: 'google.flow',
        surface: 'compose',
        targetKey: 'flow.compose.submit',
        version: 1,
        rungs: googleFlowSubmitCandidate(1),
        expected: GOOGLE_FLOW_EXPECTED_SUBMIT,
      },
      probe,
      8,
    );
  }

  it.each(['true', 'false'])('resolves the observed submit identity in state %s', async (state) => {
    await expect(resolveSubmit([submitObservation('submit', { state })])).resolves.toMatchObject({
      resolved: true,
      elementKey: 'submit',
    });
  });

  it('permits the fingerprint rung to survive an accessible-name-only redesign', async () => {
    await expect(
      resolveSubmit([submitObservation('renamed', { accessibleName: 'Create' })]),
    ).resolves.toMatchObject({
      resolved: true,
      rung: 'fingerprint',
      elementKey: 'renamed',
    });
  });

  it.each([
    [
      'composer asset picker add_2Create',
      {
        ...submitObservation('asset', { accessibleName: 'add_2Create', omitState: true }),
        stableAttributes: { 'aria-haspopup': 'dialog' },
      },
    ],
    ['missing aria-disabled', submitObservation('missing', { omitState: true })],
  ])('rejects the submit near-miss: %s', async (_label, candidate) => {
    await expect(resolveSubmit([candidate])).resolves.toMatchObject({
      resolved: false,
    });
  });

  it('refuses two complete submit candidates instead of choosing the first', async () => {
    await expect(
      resolveSubmit([submitObservation('first'), submitObservation('second')]),
    ).resolves.toMatchObject({ resolved: false });
  });

  it('keeps each observed submit redesign in a separate locator version', () => {
    expect(googleFlowExpectedSubmitForVersion(19)).toBe(GOOGLE_FLOW_EXPECTED_SUBMIT);
    expect(googleFlowExpectedSubmitForVersion(20)).toBe(GOOGLE_FLOW_EXPECTED_ICON_SUBMIT);
    expect(googleFlowExpectedSubmitForVersion(21)).toBe(GOOGLE_FLOW_EXPECTED_START_SUBMIT);
    expect(googleFlowIconSubmitCandidate(20)[0]?.value).toContain('arrow_forward');
    expect(googleFlowIconSubmitCandidate(20)[0]?.value).not.toContain('Create');
    expect(googleFlowStartSubmitCandidate(21)[0]?.value).toBe('button[type="submit"]');
  });
});
