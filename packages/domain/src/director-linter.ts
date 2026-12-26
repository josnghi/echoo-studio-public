import type {
  DIRECTOR_CAMERA_ANGLES,
  DIRECTOR_CAMERA_MOVEMENTS,
  DIRECTOR_SHOT_SIZES,
  DirectorIntentFlag,
  DirectorLintCode,
  DirectorLintFindingV1,
  DirectorLintSeverity,
  DirectorNotesV1,
  SceneSpecV1,
  ShotSpecV1,
} from '../../contracts/src/director-blueprint';
import { canonicalEditorJson } from './editor-canonical';

/*
 * WS-M09A contextual director linter. Pure and deterministic: no model, no I/O. It never blocks the
 * M06 import; an ERROR only marks a ShotSpec unusable for the later Material/Prompt engines.
 */

/** Each rule's own severity and the one intent flag that acknowledges it, if any. */
export const DIRECTOR_LINT_RULES: Record<
  DirectorLintCode,
  { severity: DirectorLintSeverity; downgradeFlag: DirectorIntentFlag | null }
> = {
  DURATION_SUM_MISMATCH: { severity: 'WARNING', downgradeFlag: 'intentional_duration_mismatch' },
  // A flag cannot make a duration no provider produces usable.
  DURATION_PROVIDER_UNSUPPORTED: { severity: 'ERROR', downgradeFlag: null },
  SPEECH_DENSITY_HIGH: { severity: 'WARNING', downgradeFlag: 'intentional_dense_speech' },
  SPEAKER_NOT_IN_HINTS: { severity: 'WARNING', downgradeFlag: 'offscreen_speaker' },
  CONSECUTIVE_IDENTICAL_FRAMING: { severity: 'ADVISORY', downgradeFlag: 'intentional_jump_cut' },
  CAMERA_UNPARSEABLE: { severity: 'UNCERTAIN', downgradeFlag: 'freeform_camera' },
  CAMERA_AMBIGUOUS: { severity: 'UNCERTAIN', downgradeFlag: 'freeform_camera' },
  ONSCREEN_TEXT_SHORT_SHOT: { severity: 'ADVISORY', downgradeFlag: 'intentional_text_flash' },
  LOCATION_REQUIREMENT_MISSING: { severity: 'ADVISORY', downgradeFlag: 'location_flexible' },
  MANY_CHARACTERS: { severity: 'WARNING', downgradeFlag: 'intentional_crowd' },
  DIRECTOR_NOTES_INVALID: { severity: 'WARNING', downgradeFlag: null },
  DIRECTOR_NOTE_UNRECOGNIZED: { severity: 'UNCERTAIN', downgradeFlag: null },
};

/** The sum is flagged beyond max(2 s, ceil(target / 10)) from `target_duration_sec`. */
export const DIRECTOR_DURATION_TOLERANCE = { minimumSeconds: 2, divisor: 10 } as const;
/** Spoken tokens (space-separated words or Vietnamese syllables) per second of shot. */
export const DIRECTOR_SPEECH_TOKENS_PER_SECOND = 4;
/** On-screen text in a shot this short or shorter cannot be read comfortably. */
export const DIRECTOR_SHORT_TEXT_SHOT_SECONDS = 2;
/** More characters than this in one shot is a consistency risk for generation. */
export const DIRECTOR_MAX_SHOT_CHARACTERS = 3;

type Axis = 'shotSize' | 'movement' | 'angle';
const cameraVocabulary: Record<Axis, ReadonlyArray<readonly [string, readonly string[]]>> = {
  // Most specific phrases first: a match is blanked out so `close up` cannot re-match inside
  // `medium close up`.
  shotSize: [
    ['extreme_close_up', ['extreme close up', 'extreme closeup', 'ecu', 'đặc tả']],
    ['medium_close_up', ['medium close up', 'medium closeup', 'mcu', 'trung cận', 'cận trung']],
    ['extreme_wide', ['extreme wide', 'extreme long shot', 'đại cảnh']],
    ['medium_wide', ['medium wide', 'medium long shot', 'cowboy shot']],
    ['full', ['full shot', 'full body', 'toàn thân']],
    ['insert', ['insert shot', 'insert']],
    ['close_up', ['close up', 'closeup', 'cận cảnh', 'cận mặt']],
    ['medium', ['medium shot', 'mid shot', 'medium', 'trung cảnh']],
    ['wide', ['wide shot', 'wide', 'long shot', 'establishing shot', 'toàn cảnh', 'viễn cảnh']],
  ],
  movement: [
    ['static', ['static', 'locked off', 'locked', 'tripod', 'đứng yên', 'cố định', 'máy tĩnh']],
    ['handheld', ['handheld', 'hand held', 'cầm tay']],
    ['tracking', ['tracking', 'track', 'follow', 'following', 'theo sau', 'bám theo']],
    ['dolly', ['dolly', 'push in', 'pull out', 'pull back']],
    ['crane', ['crane', 'jib', 'boom']],
    ['zoom', ['zoom in', 'zoom out', 'zoom']],
    ['orbit', ['orbit', 'arc shot', 'xoay quanh']],
    ['pan', ['pan', 'panning', 'lia ngang', 'lia máy']],
    ['tilt', ['tilt', 'tilting', 'lia dọc']],
    ['aerial', ['aerial', 'drone', 'flycam']],
  ],
  angle: [
    ['overhead', ['overhead', 'top down', "bird's eye", 'birds eye', 'flat lay']],
    ['over_shoulder', ['over the shoulder', 'over shoulder', 'ots', 'qua vai']],
    ['pov', ['pov', 'point of view', 'góc nhìn thứ nhất']],
    ['dutch', ['dutch angle', 'dutch', 'canted']],
    ['low', ['low angle', "worm's eye", 'góc thấp', 'hạ thấp', 'từ dưới lên']],
    ['high', ['high angle', 'góc cao', 'từ trên xuống']],
    ['eye_level', ['eye level', 'ngang tầm mắt']],
  ],
};
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const phrasePattern = (phrases: readonly string[]) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${phrases.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}])`,
    'gu',
  );
const axisPatterns = (axis: Axis) =>
  cameraVocabulary[axis].map(([value, phrases]) => [value, phrasePattern(phrases)] as const);
const cameraPatterns = {
  shotSize: axisPatterns('shotSize'),
  movement: axisPatterns('movement'),
  angle: axisPatterns('angle'),
};

export type DirectorCameraReading = {
  shotSize: (typeof DIRECTOR_SHOT_SIZES)[number] | 'unknown' | null;
  movement: (typeof DIRECTOR_CAMERA_MOVEMENTS)[number] | 'unknown' | null;
  angle: (typeof DIRECTOR_CAMERA_ANGLES)[number] | 'unknown' | null;
  /** Axes the text names more than one value for; each such axis reads `unknown`. */
  ambiguousAxes: Axis[];
  /** True when the text is non-empty and no axis could be read from it. */
  unparseable: boolean;
};

/** Reads the free-text `camera` field into the closed v1 vocabularies. Never guesses. */
export function readCameraText(cameraText: string): DirectorCameraReading {
  const normalized = cameraText
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’`]/gu, "'")
    .replace(/[-_]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  const reading: DirectorCameraReading = {
    shotSize: null,
    movement: null,
    angle: null,
    ambiguousAxes: [],
    unparseable: false,
  };
  for (const axis of ['shotSize', 'movement', 'angle'] as const) {
    let remaining = normalized;
    const found = new Set<string>();
    for (const [value, pattern] of cameraPatterns[axis]) {
      if (pattern.test(remaining)) found.add(value);
      pattern.lastIndex = 0;
      remaining = remaining.replace(pattern, (match) => ' '.repeat(match.length));
    }
    if (found.size > 1) reading.ambiguousAxes.push(axis);
    const value = found.size === 1 ? [...found][0] : found.size > 1 ? 'unknown' : null;
    (reading as Record<Axis, string | null>)[axis] = value ?? null;
  }
  reading.unparseable =
    normalized !== '' &&
    reading.shotSize === null &&
    reading.movement === null &&
    reading.angle === null;
  return reading;
}

const spokenTokens = (value: string) =>
  value.split(/\s+/u).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;

/** `Tên: lời thoại` lines. A speaker starts with a letter and is at most 40 characters. */
export function dialogueSpeakers(dialogue: string): string[] {
  const speakers: string[] = [];
  const seen = new Set<string>();
  for (const line of dialogue.split(/\r?\n/u)) {
    const match = /^\s*(\p{L}[^:：\n]{0,39}?)\s*[:：]\s*\S/u.exec(line);
    const speaker = match?.[1]?.trim();
    if (!speaker || seen.has(speaker.toLocaleLowerCase())) continue;
    seen.add(speaker.toLocaleLowerCase());
    speakers.push(speaker);
  }
  return speakers;
}

const fact = (value: string) => value.slice(0, 200);
const notesAxis = (
  shot: DirectorNotesV1 | null,
  scene: DirectorNotesV1 | null,
  axis: 'shotSize' | 'cameraMovement' | 'cameraAngle',
) => shot?.[axis] ?? scene?.[axis] ?? null;

type FindingPlace = {
  sceneOrder: number | null;
  shotOrder: number | null;
  shotSpecId: string | null;
};

function finding(
  code: DirectorLintCode,
  place: FindingPlace,
  flags: readonly string[],
  facts: Record<string, string | number>,
): DirectorLintFindingV1 {
  const rule = DIRECTOR_LINT_RULES[code];
  const flag = rule.downgradeFlag && flags.includes(rule.downgradeFlag) ? rule.downgradeFlag : null;
  return {
    code,
    severity: flag ? 'ADVISORY' : rule.severity,
    originalSeverity: rule.severity,
    downgradedByFlag: flag,
    ...place,
    facts,
  };
}

function compareFindings(left: DirectorLintFindingV1, right: DirectorLintFindingV1): number {
  const keys = (f: DirectorLintFindingV1) =>
    [f.sceneOrder ?? 0, f.shotOrder ?? 0, f.code, canonicalEditorJson(f.facts)] as const;
  const [a, b] = [keys(left), keys(right)];
  for (let index = 0; index < a.length; index += 1) {
    const [x, y] = [a[index] as string | number, b[index] as string | number];
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

export type DirectorLintInput = {
  targetDurationSeconds: number | null;
  scenes: ReadonlyArray<
    Pick<
      SceneSpecV1,
      | 'sceneOrder'
      | 'characterHints'
      | 'referenceRequirements'
      | 'directorNotes'
      | 'directorNoteIssues'
    > & {
      shots: ReadonlyArray<
        Pick<
          ShotSpecV1,
          | 'shotSpecId'
          | 'sceneOrder'
          | 'shotOrder'
          | 'durationSeconds'
          | 'durationCompatibility'
          | 'dialogue'
          | 'voiceOver'
          | 'onScreenText'
          | 'camera'
          | 'needs'
          | 'directorIntentFlags'
          | 'directorNotes'
          | 'directorNoteIssues'
        >
      >;
    }
  >;
};

/** All findings for one blueprint, sorted by scene, shot, code, then facts. */
export function lintDirectorBlueprint(input: DirectorLintInput): DirectorLintFindingV1[] {
  const findings: DirectorLintFindingV1[] = [];
  const scenes = [...input.scenes].sort((a, b) => a.sceneOrder - b.sceneOrder);
  const allFlags = [
    ...new Set(scenes.flatMap((s) => s.shots.flatMap((t) => t.directorIntentFlags))),
  ];

  if (input.targetDurationSeconds !== null) {
    const total = scenes.reduce(
      (sum, scene) => sum + scene.shots.reduce((inner, shot) => inner + shot.durationSeconds, 0),
      0,
    );
    const tolerance = Math.max(
      DIRECTOR_DURATION_TOLERANCE.minimumSeconds,
      Math.floor(
        (input.targetDurationSeconds + DIRECTOR_DURATION_TOLERANCE.divisor - 1) /
          DIRECTOR_DURATION_TOLERANCE.divisor,
      ),
    );
    if (Math.abs(total - input.targetDurationSeconds) > tolerance)
      findings.push(
        finding(
          'DURATION_SUM_MISMATCH',
          { sceneOrder: null, shotOrder: null, shotSpecId: null },
          allFlags,
          {
            targetSeconds: input.targetDurationSeconds,
            totalSeconds: total,
            toleranceSeconds: tolerance,
          },
        ),
      );
  }

  for (const scene of scenes) {
    const scenePlace = { sceneOrder: scene.sceneOrder, shotOrder: null, shotSpecId: null };
    const sceneFlags = scene.directorNotes?.intentFlags ?? [];
    for (const issue of scene.directorNoteIssues)
      findings.push(noteIssueFinding(issue, scenePlace));
    const namedLocation =
      (scene.directorNotes?.location.trim() ?? '') !== '' ||
      scene.shots.some((shot) => (shot.directorNotes?.location.trim() ?? '') !== '');
    if (
      namedLocation &&
      !scene.referenceRequirements.some((requirement) => requirement.type === 'location')
    )
      findings.push(finding('LOCATION_REQUIREMENT_MISSING', scenePlace, sceneFlags, {}));

    const hints = new Set(scene.characterHints.map((hint) => hint.trim().toLocaleLowerCase()));
    const shots = [...scene.shots].sort((a, b) => a.shotOrder - b.shotOrder);
    let previous: (typeof shots)[number] | null = null;
    for (const shot of shots) {
      const place = {
        sceneOrder: shot.sceneOrder,
        shotOrder: shot.shotOrder,
        shotSpecId: shot.shotSpecId,
      };
      const flags = shot.directorIntentFlags;
      for (const issue of shot.directorNoteIssues) findings.push(noteIssueFinding(issue, place));

      if (shot.durationCompatibility === 'unsupported')
        findings.push(
          finding('DURATION_PROVIDER_UNSUPPORTED', place, flags, {
            durationSeconds: shot.durationSeconds,
          }),
        );

      const tokens = spokenTokens(shot.dialogue) + spokenTokens(shot.voiceOver);
      if (tokens > shot.durationSeconds * DIRECTOR_SPEECH_TOKENS_PER_SECOND)
        findings.push(
          finding('SPEECH_DENSITY_HIGH', place, flags, {
            spokenTokens: tokens,
            durationSeconds: shot.durationSeconds,
          }),
        );

      const known = new Set([
        ...hints,
        ...shot.needs.characters.map((name) => name.trim().toLocaleLowerCase()),
      ]);
      for (const speaker of dialogueSpeakers(shot.dialogue))
        if (!known.has(speaker.toLocaleLowerCase()))
          findings.push(finding('SPEAKER_NOT_IN_HINTS', place, flags, { speaker: fact(speaker) }));

      if (
        previous &&
        shot.camera.shotSize !== null &&
        shot.camera.shotSize !== 'unknown' &&
        shot.camera.shotSize === previous.camera.shotSize &&
        shot.camera.angle !== 'unknown' &&
        shot.camera.angle === previous.camera.angle
      )
        findings.push(
          finding('CONSECUTIVE_IDENTICAL_FRAMING', place, flags, {
            previousShotOrder: previous.shotOrder,
            shotSize: shot.camera.shotSize,
          }),
        );

      // Judged against the text itself; axes a `director` object states are not the text's job.
      const reading = readCameraText(shot.camera.text);
      const stated = {
        shotSize: notesAxis(shot.directorNotes, scene.directorNotes, 'shotSize'),
        movement: notesAxis(shot.directorNotes, scene.directorNotes, 'cameraMovement'),
        angle: notesAxis(shot.directorNotes, scene.directorNotes, 'cameraAngle'),
      };
      if (
        reading.unparseable &&
        stated.shotSize === null &&
        stated.movement === null &&
        stated.angle === null
      )
        findings.push(finding('CAMERA_UNPARSEABLE', place, flags, {}));
      const ambiguous = reading.ambiguousAxes.filter((axis) => stated[axis] === null);
      if (ambiguous.length > 0)
        findings.push(finding('CAMERA_AMBIGUOUS', place, flags, { axes: ambiguous.join(',') }));

      if (
        shot.onScreenText.trim() !== '' &&
        shot.durationSeconds <= DIRECTOR_SHORT_TEXT_SHOT_SECONDS
      )
        findings.push(
          finding('ONSCREEN_TEXT_SHORT_SHOT', place, flags, {
            durationSeconds: shot.durationSeconds,
          }),
        );

      if (shot.needs.characters.length > DIRECTOR_MAX_SHOT_CHARACTERS)
        findings.push(
          finding('MANY_CHARACTERS', place, flags, { characters: shot.needs.characters.length }),
        );
      previous = shot;
    }
  }
  return findings.sort(compareFindings);
}

function noteIssueFinding(
  issue: { key: string; issue: string },
  place: FindingPlace,
): DirectorLintFindingV1 {
  const code =
    issue.issue === 'unknown_key' || issue.issue === 'unrecognized_value'
      ? 'DIRECTOR_NOTE_UNRECOGNIZED'
      : 'DIRECTOR_NOTES_INVALID';
  return finding(code, place, [], { key: fact(issue.key), issue: issue.issue });
}

/** Whether a spec may feed the Material/Prompt engines: no ERROR finding names it. */
export function isShotSpecUsable(
  findings: readonly DirectorLintFindingV1[],
  shotSpecId: string,
): boolean {
  return !findings.some((f) => f.shotSpecId === shotSpecId && f.severity === 'ERROR');
}
