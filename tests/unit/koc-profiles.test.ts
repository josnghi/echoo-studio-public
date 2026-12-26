import { describe, expect, it } from 'vitest';
import {
  createKocProfileSchema,
  kocChannelProfileFieldsSchema,
  kocProfilesListOptionsSchema,
  kocWorkflowSchema,
  updateKocProfileSchema,
  KOC_PROFILE_DEFAULT_ASPECT_RATIO,
  KOC_PROFILE_DEFAULT_LANGUAGE,
  KOC_PROFILE_DEFAULT_PLATFORM,
} from '../../packages/contracts/src/index';
import { kocFixture } from '../../packages/testkit/src/index';

const projectId = 'project_11111111111111111111111111111111';

function minimalInput(overrides: Record<string, unknown> = {}) {
  return { projectId, profileName: 'Beauty channel', ...overrides };
}

describe('KOC channel profile contracts', () => {
  it('applies documented defaults and normalizes every field', () => {
    const parsed = kocChannelProfileFieldsSchema.parse({ profileName: '  Beauty channel  ' });
    expect(parsed).toEqual({
      profileName: 'Beauty channel',
      platform: KOC_PROFILE_DEFAULT_PLATFORM,
      language: KOC_PROFILE_DEFAULT_LANGUAGE,
      aspectRatio: KOC_PROFILE_DEFAULT_ASPECT_RATIO,
      speakingVoice: '',
      targetAudience: '',
      channelTopics: [],
      tone: '',
      callToAction: '',
      brandRules: [],
      prohibitedClaims: [],
    });
  });

  /**
   * Anti-drift control. `kocWorkflowSchema` pins these three values as literals. The profile
   * deliberately uses bounded strings instead of a second closed enum, so this test is the only
   * thing keeping the two contracts from diverging until a capability registry exists.
   */
  it('keeps profile defaults acceptable to the workflow contract', () => {
    const workflow = kocFixture(projectId, 'success');
    const rebound = {
      ...workflow,
      platform: KOC_PROFILE_DEFAULT_PLATFORM,
      language: KOC_PROFILE_DEFAULT_LANGUAGE,
      aspectRatio: KOC_PROFILE_DEFAULT_ASPECT_RATIO,
    };
    expect(kocWorkflowSchema.safeParse(rebound).success).toBe(true);
    expect(KOC_PROFILE_DEFAULT_PLATFORM).toBe('TikTok');
    expect(KOC_PROFILE_DEFAULT_LANGUAGE).toBe('vi');
    expect(KOC_PROFILE_DEFAULT_ASPECT_RATIO).toBe('9:16');
  });

  it('trims list entries, drops nothing valid, and rejects duplicates after trimming', () => {
    const parsed = kocChannelProfileFieldsSchema.parse({
      profileName: 'Topics',
      channelTopics: ['  skincare  ', 'haircare'],
    });
    expect(parsed.channelTopics).toEqual(['skincare', 'haircare']);
    expect(
      kocChannelProfileFieldsSchema.safeParse({
        profileName: 'Topics',
        channelTopics: ['skincare', '  skincare  '],
      }).success,
      'duplicate list entries after trimming must be rejected',
    ).toBe(false);
  });

  describe('negative controls', () => {
    // Each case names the field it must fail on, so a case cannot pass for an unrelated reason —
    // for example 'invalid project id' being rejected only because the value contains a space.
    const rejected: Array<[string, Record<string, unknown>, string, string?]> = [
      ['unknown field', minimalInput({ unexpectedField: 'x' }), '', 'unrecognized_keys'],
      ['missing profile name', { projectId }, 'profileName', 'invalid_type'],
      ['empty profile name', minimalInput({ profileName: '   ' }), 'profileName'],
      ['oversized profile name', minimalInput({ profileName: 'a'.repeat(121) }), 'profileName'],
      [
        'wrong type for profile name',
        minimalInput({ profileName: 42 }),
        'profileName',
        'invalid_type',
      ],
      [
        'wrong type for list',
        minimalInput({ channelTopics: 'skincare' }),
        'channelTopics',
        'invalid_type',
      ],
      ['oversized list entry', minimalInput({ brandRules: ['a'.repeat(201)] }), 'brandRules.0'],
      [
        'too many list entries',
        minimalInput({
          prohibitedClaims: Array.from({ length: 21 }, (_, index) => `claim ${String(index)}`),
        }),
        'prohibitedClaims',
      ],
      ['duplicate list entries', minimalInput({ channelTopics: ['a', 'a'] }), 'channelTopics'],
      ['oversized free text', minimalInput({ tone: 'a'.repeat(301) }), 'tone'],
      [
        'wrong type for free text',
        minimalInput({ speakingVoice: { nested: true } }),
        'speakingVoice',
        'invalid_type',
      ],
      ['platform with punctuation', minimalInput({ platform: 'Tik/Tok' }), 'platform'],
      ['oversized platform', minimalInput({ platform: 'a'.repeat(41) }), 'platform'],
      ['malformed language tag', minimalInput({ language: 'Vietnamese' }), 'language'],
      ['malformed aspect ratio', minimalInput({ aspectRatio: '9x16' }), 'aspectRatio'],
      ['zero aspect ratio', minimalInput({ aspectRatio: '0:16' }), 'aspectRatio'],
      ['invalid project id', minimalInput({ projectId: 'Project With Caps' }), 'projectId'],
      ['missing project id', { profileName: 'No project' }, 'projectId', 'invalid_type'],
    ];

    for (const [label, input, expectedPath, expectedCode] of rejected) {
      it(`rejects ${label} on the expected field`, () => {
        const result = createKocProfileSchema.safeParse(input);
        expect(result.success, `${label} should not have been accepted`).toBe(false);
        if (result.success) throw new Error('unreachable');
        const paths = result.error.issues.map((issue) => issue.path.join('.'));
        expect(paths, `${label} must fail on ${expectedPath || '<root>'}`).toContain(expectedPath);
        if (expectedCode) {
          expect(result.error.issues.map((issue) => issue.code)).toContain(expectedCode);
        }
      });
    }

    /**
     * CR-M02B01-001. Update is a full replacement. Reusing the create shape here would have let
     * `{ profileId, profileName }` succeed, bump `revision`, and blank the other ten fields.
     */
    it('rejects a partial update payload and names every missing field', () => {
      const result = updateKocProfileSchema.safeParse({
        profileId: 'koc_profile_11111111111111111111111111111111',
        profileName: 'Only the name',
      });
      expect(result.success, 'a partial update must not be accepted').toBe(false);
      if (result.success) throw new Error('unreachable');

      const missing = result.error.issues
        .filter((issue) => issue.code === 'invalid_type')
        .map((issue) => issue.path.join('.'))
        .sort();
      expect(missing).toEqual([
        'aspectRatio',
        'brandRules',
        'callToAction',
        'channelTopics',
        'expectedRevision',
        'language',
        'platform',
        'prohibitedClaims',
        'speakingVoice',
        'targetAudience',
        'tone',
      ]);
    });

    /**
     * M03A. The precondition is mandatory. An update carrying all eleven content fields but no
     * `expectedRevision` is exactly the request that used to overwrite another tab's edit, so it
     * must fail on that path and no other.
     */
    it('rejects an otherwise complete update that omits expectedRevision, naming that path', () => {
      const result = updateKocProfileSchema.safeParse({
        profileId: 'koc_profile_11111111111111111111111111111111',
        profileName: 'Complete',
        platform: 'TikTok',
        language: 'vi',
        aspectRatio: '9:16',
        speakingVoice: 'Warm',
        targetAudience: 'Women 20-30',
        channelTopics: ['skincare'],
        tone: 'Friendly',
        callToAction: 'Follow',
        brandRules: ['No medical claims'],
        prohibitedClaims: ['Cures acne'],
      });
      expect(result.success, 'an update without expectedRevision must not be accepted').toBe(false);
      if (result.success) throw new Error('unreachable');
      expect(result.error.issues.map((issue) => issue.path.join('.'))).toEqual([
        'expectedRevision',
      ]);
    });

    it('accepts a complete update payload, so the rejection above proves the rule not a broken schema', () => {
      const complete = {
        profileId: 'koc_profile_11111111111111111111111111111111',
        expectedRevision: 1,
        profileName: 'Complete',
        platform: 'TikTok',
        language: 'vi',
        aspectRatio: '9:16',
        speakingVoice: 'Warm',
        targetAudience: 'Women 20-30',
        channelTopics: ['skincare'],
        tone: 'Friendly',
        callToAction: 'Follow',
        brandRules: ['No medical claims'],
        prohibitedClaims: ['Cures acne'],
      };
      expect(updateKocProfileSchema.safeParse(complete).success).toBe(true);
    });

    it('applies no defaults on the update path', () => {
      for (const omitted of [
        'platform',
        'language',
        'aspectRatio',
        'speakingVoice',
        'channelTopics',
      ]) {
        const payload: Record<string, unknown> = {
          profileId: 'koc_profile_11111111111111111111111111111111',
          expectedRevision: 1,
          profileName: 'Complete',
          platform: 'TikTok',
          language: 'vi',
          aspectRatio: '9:16',
          speakingVoice: 'Warm',
          targetAudience: 'Women 20-30',
          channelTopics: ['skincare'],
          tone: 'Friendly',
          callToAction: 'Follow',
          brandRules: [],
          prohibitedClaims: [],
        };
        const withoutField = Object.fromEntries(
          Object.entries(payload).filter(([key]) => key !== omitted),
        );
        expect(
          updateKocProfileSchema.safeParse(payload).success,
          'the complete payload must be accepted, or the omission case proves nothing',
        ).toBe(true);
        expect(
          updateKocProfileSchema.safeParse(withoutField).success,
          `omitting ${omitted} must be rejected rather than defaulted`,
        ).toBe(false);
      }
    });

    /**
     * Structural guard: create and update are built from one raw shape, but the create side lists
     * its keys explicitly to attach defaults. This keeps the two key sets from drifting apart.
     */
    it('covers exactly the same eleven content fields on both create and update', () => {
      const createFields = Object.keys(createKocProfileSchema.shape)
        .filter((key) => key !== 'projectId')
        .sort();
      // `expectedRevision` is a precondition rather than profile content, so it is excluded here
      // for the same reason `profileId` is. The two assertions below pin that it exists on the
      // update side only, so excluding it cannot hide its removal.
      const updateFields = Object.keys(updateKocProfileSchema.shape)
        .filter((key) => key !== 'profileId' && key !== 'expectedRevision')
        .sort();
      expect(createFields).toEqual(updateFields);
      expect(createFields).toHaveLength(11);
      expect(Object.keys(updateKocProfileSchema.shape)).toContain('expectedRevision');
      expect(Object.keys(createKocProfileSchema.shape)).not.toContain('expectedRevision');
    });

    it('rejects an update without a profile id and an update with an unknown field', () => {
      expect(updateKocProfileSchema.safeParse({ profileName: 'x' }).success).toBe(false);
      expect(
        updateKocProfileSchema.safeParse({
          profileId: 'koc_profile_11111111111111111111111111111111',
          expectedRevision: 1,
          profileName: 'x',
          unexpectedField: 1,
        }).success,
      ).toBe(false);
    });

    it('bounds list limits exactly as jobsList does', () => {
      expect(kocProfilesListOptionsSchema.parse({}).limit).toBe(50);
      expect(kocProfilesListOptionsSchema.parse({ limit: 100 }).limit).toBe(100);
      for (const limit of [0, -1, 101, 1.5]) {
        expect(
          kocProfilesListOptionsSchema.safeParse({ limit }).success,
          `limit ${String(limit)} must be rejected`,
        ).toBe(false);
      }
      expect(kocProfilesListOptionsSchema.safeParse({ unexpectedField: 1 }).success).toBe(false);
    });
  });
});
