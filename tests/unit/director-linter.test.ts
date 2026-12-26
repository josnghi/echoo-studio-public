import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { directorIntake } from '../../packages/application/src/director-intake-service';
import {
  DIRECTOR_INTENT_FLAGS,
  DIRECTOR_LINT_CODES,
  DIRECTOR_LINT_SEVERITIES,
  directorLintFindingV1Schema,
  type DirectorBlueprintSidecarV1,
  type DirectorLintCode,
  type DirectorLintFindingV1,
} from '../../packages/contracts/src/director-blueprint';
import type {
  ProviderCapabilityView,
  StudioCharacterView,
} from '../../packages/contracts/src/index';
import {
  DIRECTOR_LINT_RULES,
  dialogueSpeakers,
  isShotSpecUsable,
  lintDirectorBlueprint,
  readCameraText,
} from '../../packages/domain/src/director-linter';

const character: StudioCharacterView = {
  contractVersion: 1,
  id: 'studio_character_11111111111111111111111111111111',
  projectId: 'project_11111111111111111111111111111111',
  name: 'Tiểu Hoa',
  invariantTraits: 'Tóc đen',
  canonicalReferenceId: 'koc_reference_11111111111111111111111111111111',
  lookReferenceIds: [],
  projectCount: 1,
  revision: 1,
  createdAt: '2026-09-09T00:00:00.000Z',
  updatedAt: '2026-09-09T00:00:00.000Z',
};
const provider: ProviderCapabilityView = {
  contractVersion: 1,
  id: 'google_flow',
  displayName: 'Google Flow',
  kind: 'browser_rpa',
  supported: true,
  capabilities: [
    {
      mediaType: 'video',
      aspectRatios: ['9:16'],
      durations: ['8s', '10s'],
      resolutions: ['720p'],
      models: ['Omni 1.2 Flash'],
      batchCounts: [1],
      spendsMoney: true,
    },
  ],
  costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
  readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
};

const shot = (order: number, extra: Record<string, unknown> = {}) => ({
  order,
  duration_sec: 8,
  visual_description: `Shot ${String(order)}`,
  ...extra,
});
const scene = (order: number, shots: unknown[], extra: Record<string, unknown> = {}) => ({
  order,
  character_hints: ['Tiểu Hoa'],
  shots,
  ...extra,
});
function v2(scenes: unknown[], content: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schema_version: 'echoo-script-v2',
    content: { title: 'Lint', ...content },
    scenes,
  });
}
function intake(text: string, providers: ProviderCapabilityView[] = [provider]) {
  return directorIntake(text, { characters: [character], providers, existingSceneCount: 0 })
    .sidecar;
}
const findings = (text: string, providers?: ProviderCapabilityView[]) =>
  intake(text, providers).findings;
const only = (list: DirectorLintFindingV1[], code: DirectorLintCode) =>
  list.filter((finding) => finding.code === code);
const director = (extra: Record<string, unknown>) => ({ director: extra });
const template = (name: string) => readFileSync(path.join(process.cwd(), 'docs', name), 'utf8');

describe('WS-M09A director linter — rule table', () => {
  it('has exactly one rule per code, closed severities, and closed downgrade flags', () => {
    expect(Object.keys(DIRECTOR_LINT_RULES).sort()).toEqual([...DIRECTOR_LINT_CODES].sort());
    for (const rule of Object.values(DIRECTOR_LINT_RULES)) {
      expect(DIRECTOR_LINT_SEVERITIES).toContain(rule.severity);
      if (rule.downgradeFlag) expect(DIRECTOR_INTENT_FLAGS).toContain(rule.downgradeFlag);
    }
    // A flag never makes a provider-unsupported duration usable.
    expect(DIRECTOR_LINT_RULES.DURATION_PROVIDER_UNSUPPORTED).toEqual({
      severity: 'ERROR',
      downgradeFlag: null,
    });
  });

  it('keeps intent flags in the ShotIntentSnapshotRefV1.intentFlags shape', () => {
    expect(DIRECTOR_INTENT_FLAGS.length).toBeLessThanOrEqual(32);
    for (const flag of DIRECTOR_INTENT_FLAGS) expect(flag).toMatch(/^[a-z0-9_]{2,64}$/u);
    expect(new Set(DIRECTOR_INTENT_FLAGS).size).toBe(DIRECTOR_INTENT_FLAGS.length);
  });

  it('finds nothing in the shipped v1 and v2 templates', () => {
    expect(findings(template('ECHOO_SCRIPT_V1.template.json'))).toEqual([]);
    expect(findings(template('ECHOO_SCRIPT_V2.template.json'))).toEqual([]);
  });
});

describe('WS-M09A director linter — rules (positive, negative, flag)', () => {
  it('DURATION_SUM_MISMATCH compares the shot sum with target_duration_sec', () => {
    const positive = only(
      findings(v2([scene(1, [shot(1)])], { target_duration_sec: 30 })),
      'DURATION_SUM_MISMATCH',
    );
    expect(positive).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        sceneOrder: null,
        shotOrder: null,
        facts: { targetSeconds: 30, totalSeconds: 8, toleranceSeconds: 3 },
      }),
    ]);
    // Within max(2 s, ceil(target / 10)); and no target at all.
    expect(
      only(
        findings(v2([scene(1, [shot(1)])], { target_duration_sec: 10 })),
        'DURATION_SUM_MISMATCH',
      ),
    ).toEqual([]);
    expect(only(findings(v2([scene(1, [shot(1)])])), 'DURATION_SUM_MISMATCH')).toEqual([]);
    const flagged = only(
      findings(
        v2([scene(1, [shot(1)], director({ intent_flags: ['intentional_duration_mismatch'] }))], {
          target_duration_sec: 30,
        }),
      ),
      'DURATION_SUM_MISMATCH',
    );
    expect(flagged).toEqual([
      expect.objectContaining({
        severity: 'ADVISORY',
        originalSeverity: 'WARNING',
        downgradedByFlag: 'intentional_duration_mismatch',
      }),
    ]);
  });

  it('DURATION_PROVIDER_UNSUPPORTED is an ERROR no flag lowers, and marks the spec unusable', () => {
    const text = v2([scene(1, [shot(1, { duration_sec: 12 }), shot(2)])]);
    const sidecar = intake(text);
    const positive = only(sidecar.findings, 'DURATION_PROVIDER_UNSUPPORTED');
    expect(positive).toEqual([
      expect.objectContaining({
        severity: 'ERROR',
        shotOrder: 1,
        facts: { durationSeconds: 12 },
      }),
    ]);
    const [first, second] = sidecar.scenes[0]?.shots ?? [];
    expect(isShotSpecUsable(sidecar.findings, first?.shotSpecId ?? '')).toBe(false);
    expect(isShotSpecUsable(sidecar.findings, second?.shotSpecId ?? '')).toBe(true);
    // No configured provider: compatibility is unknown, not unsupported.
    expect(only(findings(text, []), 'DURATION_PROVIDER_UNSUPPORTED')).toEqual([]);
    const flagged = only(
      findings(
        v2([
          scene(1, [
            shot(1, {
              duration_sec: 12,
              ...director({ intent_flags: [...DIRECTOR_INTENT_FLAGS] }),
            }),
          ]),
        ]),
      ),
      'DURATION_PROVIDER_UNSUPPORTED',
    );
    expect(flagged).toEqual([
      expect.objectContaining({ severity: 'ERROR', downgradedByFlag: null }),
    ]);
  });

  it('SPEECH_DENSITY_HIGH counts spoken tokens per second of shot', () => {
    const nine = 'một hai ba bốn năm sáu bảy tám chín';
    const eight = 'một hai ba bốn năm sáu bảy tám';
    expect(
      only(
        findings(v2([scene(1, [shot(1, { duration_sec: 2, dialogue: nine })])])),
        'SPEECH_DENSITY_HIGH',
      ),
    ).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        facts: { spokenTokens: 9, durationSeconds: 2 },
      }),
    ]);
    // Dialogue and voice-over are both spoken.
    expect(
      only(
        findings(
          v2([scene(1, [shot(1, { duration_sec: 2, dialogue: 'một', voice_over: eight })])]),
        ),
        'SPEECH_DENSITY_HIGH',
      ),
    ).toHaveLength(1);
    expect(
      only(
        findings(v2([scene(1, [shot(1, { duration_sec: 2, dialogue: eight })])])),
        'SPEECH_DENSITY_HIGH',
      ),
    ).toEqual([]);
    expect(
      only(
        findings(
          v2([
            scene(1, [
              shot(1, {
                duration_sec: 2,
                dialogue: nine,
                ...director({ intent_flags: ['intentional_dense_speech'] }),
              }),
            ]),
          ]),
        ),
        'SPEECH_DENSITY_HIGH',
      ),
    ).toEqual([
      expect.objectContaining({
        severity: 'ADVISORY',
        downgradedByFlag: 'intentional_dense_speech',
      }),
    ]);
  });

  it('SPEAKER_NOT_IN_HINTS names a speaker the scene does not list', () => {
    expect(dialogueSpeakers('Minh: Chào em!\nTiểu Hoa: Chào anh.\nminh: lại nữa')).toEqual([
      'Minh',
      'Tiểu Hoa',
    ]);
    expect(dialogueSpeakers('Hẹn gặp lại nha!')).toEqual([]);
    expect(
      only(
        findings(v2([scene(1, [shot(1, { dialogue: 'Minh: Chào em!' })])])),
        'SPEAKER_NOT_IN_HINTS',
      ),
    ).toEqual([
      expect.objectContaining({ severity: 'WARNING', shotOrder: 1, facts: { speaker: 'Minh' } }),
    ]);
    // Case-insensitive match against hints, and a shot's own director characters count.
    expect(
      only(
        findings(v2([scene(1, [shot(1, { dialogue: 'tiểu hoa: Chào!' })])])),
        'SPEAKER_NOT_IN_HINTS',
      ),
    ).toEqual([]);
    expect(
      only(
        findings(
          v2([
            scene(1, [shot(1, { dialogue: 'Minh: Chào!', ...director({ characters: ['Minh'] }) })]),
          ]),
        ),
        'SPEAKER_NOT_IN_HINTS',
      ),
    ).toEqual([]);
    expect(
      only(
        findings(
          v2([
            scene(1, [
              shot(1, {
                dialogue: 'Minh: Chào!',
                ...director({ intent_flags: ['offscreen_speaker'] }),
              }),
            ]),
          ]),
        ),
        'SPEAKER_NOT_IN_HINTS',
      ),
    ).toEqual([
      expect.objectContaining({ severity: 'ADVISORY', downgradedByFlag: 'offscreen_speaker' }),
    ]);
  });

  it('CONSECUTIVE_IDENTICAL_FRAMING flags a jump cut inside one scene only', () => {
    const positive = only(
      findings(v2([scene(1, [shot(1, { camera: 'Close-up' }), shot(2, { camera: 'Cận cảnh' })])])),
      'CONSECUTIVE_IDENTICAL_FRAMING',
    );
    expect(positive).toEqual([
      expect.objectContaining({
        severity: 'ADVISORY',
        shotOrder: 2,
        downgradedByFlag: null,
        facts: { previousShotOrder: 1, shotSize: 'close_up' },
      }),
    ]);
    expect(
      only(
        findings(
          v2([scene(1, [shot(1, { camera: 'Close-up' }), shot(2, { camera: 'Wide shot' })])]),
        ),
        'CONSECUTIVE_IDENTICAL_FRAMING',
      ),
    ).toEqual([]);
    // A scene boundary is an expected cut.
    expect(
      only(
        findings(
          v2([
            scene(1, [shot(1, { camera: 'Close-up' })]),
            scene(2, [shot(1, { camera: 'Close-up' })]),
          ]),
        ),
        'CONSECUTIVE_IDENTICAL_FRAMING',
      ),
    ).toEqual([]);
    expect(
      only(
        findings(
          v2([
            scene(1, [
              shot(1, { camera: 'Close-up' }),
              shot(2, {
                camera: 'Close-up',
                ...director({ intent_flags: ['intentional_jump_cut'] }),
              }),
            ]),
          ]),
        ),
        'CONSECUTIVE_IDENTICAL_FRAMING',
      ),
    ).toEqual([
      expect.objectContaining({
        severity: 'ADVISORY',
        originalSeverity: 'ADVISORY',
        downgradedByFlag: 'intentional_jump_cut',
      }),
    ]);
  });

  it('CAMERA_UNPARSEABLE is UNCERTAIN, and the spec reads every axis as unknown', () => {
    const sidecar = intake(v2([scene(1, [shot(1, { camera: 'Quay thật đẹp nhé' })])]));
    expect(only(sidecar.findings, 'CAMERA_UNPARSEABLE')).toEqual([
      expect.objectContaining({ severity: 'UNCERTAIN', shotOrder: 1 }),
    ]);
    expect(sidecar.scenes[0]?.shots[0]?.camera).toEqual({
      text: 'Quay thật đẹp nhé',
      shotSize: 'unknown',
      movement: 'unknown',
      angle: 'unknown',
    });
    for (const camera of ['', 'Wide shot, máy đứng yên.'])
      expect(only(findings(v2([scene(1, [shot(1, { camera })])])), 'CAMERA_UNPARSEABLE')).toEqual(
        [],
      );
    // A director object that states an axis answers the question the text could not.
    expect(
      only(
        findings(
          v2([
            scene(1, [
              shot(1, { camera: 'Quay thật đẹp nhé', ...director({ shot_size: 'wide' }) }),
            ]),
          ]),
        ),
        'CAMERA_UNPARSEABLE',
      ),
    ).toEqual([]);
    expect(
      only(
        findings(
          v2([
            scene(1, [
              shot(1, {
                camera: 'Quay thật đẹp nhé',
                ...director({ intent_flags: ['freeform_camera'] }),
              }),
            ]),
          ]),
        ),
        'CAMERA_UNPARSEABLE',
      ),
    ).toEqual([expect.objectContaining({ severity: 'ADVISORY', originalSeverity: 'UNCERTAIN' })]);
  });

  it('CAMERA_AMBIGUOUS is UNCERTAIN when the text names two values on one axis', () => {
    const sidecar = intake(v2([scene(1, [shot(1, { camera: 'Wide shot rồi close-up' })])]));
    expect(only(sidecar.findings, 'CAMERA_AMBIGUOUS')).toEqual([
      expect.objectContaining({ severity: 'UNCERTAIN', facts: { axes: 'shotSize' } }),
    ]);
    expect(sidecar.scenes[0]?.shots[0]?.camera.shotSize).toBe('unknown');
    // `medium close-up` is one value, not medium + close-up.
    expect(
      only(findings(v2([scene(1, [shot(1, { camera: 'Medium close-up' })])])), 'CAMERA_AMBIGUOUS'),
    ).toEqual([]);
    expect(
      only(
        findings(
          v2([
            scene(1, [
              shot(1, {
                camera: 'Wide shot rồi close-up',
                ...director({ intent_flags: ['freeform_camera'] }),
              }),
            ]),
          ]),
        ),
        'CAMERA_AMBIGUOUS',
      ),
    ).toEqual([
      expect.objectContaining({ severity: 'ADVISORY', downgradedByFlag: 'freeform_camera' }),
    ]);
  });

  it('ONSCREEN_TEXT_SHORT_SHOT flags text in a shot of 2 s or less', () => {
    expect(
      only(
        findings(v2([scene(1, [shot(1, { duration_sec: 2, on_screen_text: 'Sale' })])])),
        'ONSCREEN_TEXT_SHORT_SHOT',
      ),
    ).toEqual([expect.objectContaining({ severity: 'ADVISORY', facts: { durationSeconds: 2 } })]);
    expect(
      only(
        findings(v2([scene(1, [shot(1, { duration_sec: 3, on_screen_text: 'Sale' })])])),
        'ONSCREEN_TEXT_SHORT_SHOT',
      ),
    ).toEqual([]);
    expect(
      only(
        findings(
          v2([
            scene(1, [
              shot(1, {
                duration_sec: 2,
                on_screen_text: 'Sale',
                ...director({ intent_flags: ['intentional_text_flash'] }),
              }),
            ]),
          ]),
        ),
        'ONSCREEN_TEXT_SHORT_SHOT',
      ),
    ).toEqual([expect.objectContaining({ downgradedByFlag: 'intentional_text_flash' })]);
  });

  it('LOCATION_REQUIREMENT_MISSING flags a named location with no location requirement', () => {
    expect(
      only(
        findings(v2([scene(1, [shot(1)], director({ location: 'Bãi biển' }))])),
        'LOCATION_REQUIREMENT_MISSING',
      ),
    ).toEqual([expect.objectContaining({ severity: 'ADVISORY', sceneOrder: 1, shotOrder: null })]);
    // A shot naming one counts for its scene.
    expect(
      only(
        findings(v2([scene(1, [shot(1, director({ location: 'Bãi biển' }))])])),
        'LOCATION_REQUIREMENT_MISSING',
      ),
    ).toHaveLength(1);
    expect(
      only(
        findings(
          v2([
            scene(1, [shot(1)], {
              ...director({ location: 'Bãi biển' }),
              reference_requirements: [{ type: 'location', label: 'Bãi biển' }],
            }),
          ]),
        ),
        'LOCATION_REQUIREMENT_MISSING',
      ),
    ).toEqual([]);
    expect(
      only(
        findings(
          v2([
            scene(
              1,
              [shot(1)],
              director({ location: 'Bãi biển', intent_flags: ['location_flexible'] }),
            ),
          ]),
        ),
        'LOCATION_REQUIREMENT_MISSING',
      ),
    ).toEqual([expect.objectContaining({ downgradedByFlag: 'location_flexible' })]);
  });

  it('MANY_CHARACTERS flags more than three characters in one shot', () => {
    const four = { character_hints: ['A', 'B', 'C', 'D'] };
    expect(only(findings(v2([scene(1, [shot(1), shot(2)], four)])), 'MANY_CHARACTERS')).toEqual([
      expect.objectContaining({ severity: 'WARNING', shotOrder: 1, facts: { characters: 4 } }),
      expect.objectContaining({ severity: 'WARNING', shotOrder: 2, facts: { characters: 4 } }),
    ]);
    // A shot's own director characters narrow who is in frame.
    expect(
      only(
        findings(v2([scene(1, [shot(1, director({ characters: ['A'] }))], four)])),
        'MANY_CHARACTERS',
      ),
    ).toEqual([]);
    expect(
      only(
        findings(v2([scene(1, [shot(1)], { character_hints: ['A', 'B', 'C'] })])),
        'MANY_CHARACTERS',
      ),
    ).toEqual([]);
    expect(
      only(
        findings(
          v2([
            scene(1, [shot(1)], { ...four, ...director({ intent_flags: ['intentional_crowd'] }) }),
          ]),
        ),
        'MANY_CHARACTERS',
      ),
    ).toEqual([expect.objectContaining({ downgradedByFlag: 'intentional_crowd' })]);
  });

  it('DIRECTOR_NOTES_INVALID reports a wrong shape, and no flag lowers it', () => {
    const invalid = findings(
      v2([
        scene(1, [shot(1, { director: 'quay đẹp' })], {
          director: { props: 'ghế', intent_flags: [...DIRECTOR_INTENT_FLAGS] },
        }),
      ]),
    );
    expect(only(invalid, 'DIRECTOR_NOTES_INVALID')).toEqual([
      expect.objectContaining({
        severity: 'WARNING',
        shotOrder: null,
        downgradedByFlag: null,
        facts: { key: 'director.props', issue: 'invalid_value' },
      }),
      expect.objectContaining({
        severity: 'WARNING',
        shotOrder: 1,
        facts: { key: 'director', issue: 'not_an_object' },
      }),
    ]);
    expect(
      only(
        findings(v2([scene(1, [shot(1, director({ props: ['ghế'] }))])])),
        'DIRECTOR_NOTES_INVALID',
      ),
    ).toEqual([]);
  });

  it('DIRECTOR_NOTE_UNRECOGNIZED is UNCERTAIN for unknown keys, values and flags', () => {
    const sidecar = intake(
      v2([
        scene(1, [
          shot(
            1,
            director({
              mood: 'vui',
              shot_size: 'giant',
              intent_flags: ['nope', 'freeform_camera'],
            }),
          ),
        ]),
      ]),
    );
    // Sorted by canonical facts: `issue` first, then `key`.
    expect(only(sidecar.findings, 'DIRECTOR_NOTE_UNRECOGNIZED').map((f) => f.facts)).toEqual([
      { key: 'director.mood', issue: 'unknown_key' },
      { key: 'director.intent_flags', issue: 'unrecognized_value' },
      { key: 'director.shot_size', issue: 'unrecognized_value' },
    ]);
    expect(
      only(sidecar.findings, 'DIRECTOR_NOTE_UNRECOGNIZED').every((f) => f.severity === 'UNCERTAIN'),
    ).toBe(true);
    const spec = sidecar.scenes[0]?.shots[0];
    expect(spec?.camera.shotSize).toBe('unknown');
    expect(spec?.directorIntentFlags).toEqual(['freeform_camera']);
    // Accepted spellings normalize; nothing to report.
    expect(
      only(
        findings(
          v2([
            scene(1, [shot(1, director({ shot_size: 'Medium Close-Up', camera_angle: 'low' }))]),
          ]),
        ),
        'DIRECTOR_NOTE_UNRECOGNIZED',
      ),
    ).toEqual([]);
  });
});

describe('WS-M09A director linter — behaviour', () => {
  it('reads camera text into closed vocabularies without guessing', () => {
    expect(readCameraText('Wide shot, máy đứng yên.')).toMatchObject({
      shotSize: 'wide',
      movement: 'static',
      angle: null,
      unparseable: false,
    });
    expect(readCameraText('Medium close-up, tracking nhẹ từ phía trước.')).toMatchObject({
      shotSize: 'medium_close_up',
      movement: 'tracking',
    });
    expect(readCameraText('Close-up, máy hơi hạ thấp.')).toMatchObject({
      shotSize: 'close_up',
      angle: 'low',
    });
    expect(readCameraText('')).toMatchObject({ shotSize: null, unparseable: false });
    // `track` inside `soundtrack` is not a camera move.
    expect(readCameraText('soundtrack nhẹ').unparseable).toBe(true);
  });

  it('applies a v1 scene director object to its implicit shot', () => {
    const sidecar = intake(
      JSON.stringify({
        schema_version: 'echoo-script-v1',
        content: { title: 'v1' },
        scenes: [
          {
            order: 1,
            duration_sec: 8,
            visual_description: 'Cảnh',
            camera: 'Quay thật đẹp nhé',
            director: { intent_flags: ['freeform_camera'], shot_size: 'close_up' },
          },
        ],
      }),
    );
    const spec = sidecar.scenes[0]?.shots[0];
    expect(spec?.implicit).toBe(true);
    expect(spec?.directorIntentFlags).toEqual(['freeform_camera']);
    expect(spec?.camera.shotSize).toBe('close_up');
    expect(sidecar.findings).toEqual([]);
  });

  it('is deterministic, sorted, schema-valid, and independent of scene input order', () => {
    const text = v2(
      [
        scene(2, [shot(1, { dialogue: 'Minh: a', camera: 'xyz' }), shot(2, { duration_sec: 12 })]),
        scene(
          1,
          [
            shot(1, { camera: 'Close-up' }),
            shot(2, { camera: 'Close-up', duration_sec: 1, on_screen_text: 'x' }),
          ],
          {
            ...director({ location: 'Phố', mood: 1 }),
          },
        ),
      ],
      { target_duration_sec: 90 },
    );
    const sidecar: DirectorBlueprintSidecarV1 = intake(text);
    expect(sidecar.findings.length).toBeGreaterThan(5);
    for (const finding of sidecar.findings)
      expect(directorLintFindingV1Schema.parse(finding)).toEqual(finding);
    expect(intake(text).findings).toEqual(sidecar.findings);
    const reversed = lintDirectorBlueprint({
      targetDurationSeconds: 90,
      scenes: [...sidecar.scenes].reverse().map((s) => ({ ...s, shots: [...s.shots].reverse() })),
    });
    expect(reversed).toEqual(sidecar.findings);
    const keys = sidecar.findings.map(
      (f) => [f.sceneOrder ?? 0, f.shotOrder ?? 0, f.code] as const,
    );
    const sorted = [...keys].sort(
      (a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0),
    );
    expect(keys).toEqual(sorted);
  });

  it('never throws on an accepted preview, whatever the director objects hold', () => {
    const odd: unknown[] = [
      null,
      1,
      [],
      'x',
      { shot_size: 5 },
      { intent_flags: 'x' },
      { characters: [1] },
    ];
    for (const value of odd)
      expect(() =>
        intake(v2([scene(1, [shot(1, { director: value })], { director: value })])),
      ).not.toThrow();
  });
});
