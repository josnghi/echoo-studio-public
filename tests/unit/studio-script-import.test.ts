import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseStudioPlanImport,
  parseStudioScriptImport,
} from '../../packages/application/src/studio-script-import';
import {
  ECHOO_PLAN_V1_TEMPLATE,
  ECHOO_SCRIPT_V1_TEMPLATE,
  ECHOO_SCRIPT_V2_PROMPT_VI,
  ECHOO_SCRIPT_V2_TEMPLATE,
  type ProviderCapabilityView,
  type StudioCharacterView,
} from '../../packages/contracts/src/index';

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

function document(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schema_version: 'echoo-script-v1',
    content: { title: 'Một ngày bên biển', media_type: 'video', mystery: true },
    scenes: [
      {
        order: 1,
        duration_sec: 24,
        visual_description: 'Tiểu Hoa đi gần biển',
        character_hints: ['tiểu hoa'],
        reference_requirements: [
          { type: 'product', label: 'Túi', description: 'Túi cói sáng màu' },
        ],
      },
    ],
    ...overrides,
  });
}

function firstDocumentScene(): Record<string, unknown> {
  return (JSON.parse(document()) as { scenes: Record<string, unknown>[] }).scenes[0]!;
}

describe('echoo-script-v1 importer boundary', () => {
  it('accepts a fenced document, preserves creative duration, and suggests one exact character', () => {
    const preview = parseStudioScriptImport(
      `\uFEFF  \`\`\`json\n${document()}\n\`\`\`  `,
      [character],
      [provider],
      2,
    );
    expect(preview).toMatchObject({
      schemaVersion: 'echoo-script-v1',
      totalDurationSeconds: 24,
      unknownKeyCount: 1,
      existingSceneCount: 2,
    });
    expect(preview.scenes[0]).toMatchObject({
      durationSeconds: 24,
      durationCompatibility: 'unsupported',
      characterSuggestions: [
        {
          state: 'unique_match',
          characterId: character.id,
          characterName: character.name,
        },
      ],
    });
  });

  it.each([
    ['malformed JSON', '{'],
    ['trailing comma', '{"schema_version":"echoo-script-v1",}'],
    ['wrong version', document({ schema_version: 'echoo-script-v2' })],
    ['duplicate order', document({ scenes: [firstDocumentScene(), firstDocumentScene()] })],
    ['identity injection', document({ provider_id: 'google_flow' })],
    [
      'prototype pollution key',
      '{"schema_version":"echoo-script-v1","content":{"title":"x"},"scenes":[],"__proto__":{}}',
    ],
  ])('refuses %s without repairing it', (_label, source) => {
    expect(() => parseStudioScriptImport(source, [character], [provider], 0)).toThrow();
  });

  it('keeps an unknown character hint unbound', () => {
    const raw = JSON.parse(document()) as { scenes: Array<Record<string, unknown>> };
    raw.scenes[0]!.character_hints = ['Người chưa có'];
    const preview = parseStudioScriptImport(JSON.stringify(raw), [character], [provider], 0);
    expect(preview.scenes[0]?.characterSuggestions).toEqual([
      {
        hint: 'Người chưa có',
        characterId: null,
        characterName: null,
        state: 'unknown',
      },
    ]);
  });
});

/**
 * §8.2. The plan document, validated by the same core as the single-content one.
 *
 * Each rule below is asserted on the **plan** document specifically. Asserting them only on the
 * script document would leave exactly the drift the shared core exists to prevent invisible: a plan
 * validator that had quietly forked would still pass every script test.
 */
function planDocument(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schema_version: 'echoo-plan-v1',
    plan: { title: 'Ba ngày ra mắt', day_count: 3, start_date: '2026-09-10', mystery: true },
    days: [
      {
        day: 1,
        date: '2026-09-10',
        note: 'Ra mắt',
        contents: [
          {
            content: { title: 'Ngày 1', media_type: 'image' },
            scenes: [
              {
                order: 1,
                duration_sec: 1,
                visual_description: 'Chân dung ra mắt',
                character_hints: ['tiểu hoa'],
              },
            ],
          },
        ],
      },
      {
        day: 2,
        contents: [
          {
            content: { title: 'Ngày 2', media_type: 'video' },
            scenes: [
              { order: 1, duration_sec: 24, visual_description: 'Đi dạo' },
              { order: 2, duration_sec: 8, visual_description: 'Ngắm biển' },
            ],
          },
        ],
      },
    ],
    ...overrides,
  });
}

describe('echoo-plan-v1 importer boundary', () => {
  it('reads the whole shape and resolves a hint the same way the script importer does', () => {
    const preview = parseStudioPlanImport(planDocument(), [character], [provider], 0);
    expect(preview.schemaVersion).toBe('echoo-plan-v1');
    expect(preview.dayCount).toBe(2);
    expect(preview.contentCount).toBe(2);
    expect(preview.sceneCount).toBe(3);
    expect(preview.declaredDayCount).toBe(3);
    expect(preview.existingContentCount).toBe(0);
    // `day_count` is informational: a document that miscounts its own days is still a valid plan,
    // and the mismatch is reported rather than refused.
    expect(preview.dayCount).not.toBe(preview.declaredDayCount);
    // The unknown key on `plan` is counted, not silently dropped.
    expect(preview.unknownKeyCount).toBe(1);
    const firstScene = preview.days[0]?.contents[0]?.scenes[0];
    expect(firstScene?.characterSuggestions[0]).toMatchObject({
      state: 'unique_match',
      characterId: character.id,
    });
    // Day 2 has no date; the ordering is the day number, and the date is derived at write time.
    expect(preview.days[1]?.date).toBeNull();
  });

  it('imports a duration no provider can produce, flags it, and changes the number by nothing', () => {
    const preview = parseStudioPlanImport(planDocument(), [character], [provider], 0);
    const long = preview.days[1]?.contents[0]?.scenes[0];
    expect(long?.durationSeconds).toBe(24);
    expect(long?.durationCompatibility).toBe('unsupported');
    // The positive control beside it: a duration the provider does offer is compatible.
    expect(preview.days[1]?.contents[0]?.scenes[1]?.durationCompatibility).toBe('compatible');
  });

  it('refuses a duplicate day and names it', () => {
    const duplicated = JSON.parse(planDocument()) as { days: Array<{ day: number }> };
    duplicated.days[1]!.day = 1;
    expect(() =>
      parseStudioPlanImport(JSON.stringify(duplicated), [character], [provider], 0),
    ).toThrow(/Ngày 1 bị trùng/u);
    // Positive control: the same document with distinct days is accepted.
    expect(parseStudioPlanImport(planDocument(), [character], [provider], 0).dayCount).toBe(2);
  });

  it('refuses an identity field anywhere inside a plan, naming the field', () => {
    const withIdentity = JSON.parse(planDocument()) as {
      days: Array<{ contents: Array<{ scenes: Array<Record<string, unknown>> }> }>;
    };
    withIdentity.days[0]!.contents[0]!.scenes[0]!.character_id = 'studio_character_x';
    expect(() =>
      parseStudioPlanImport(JSON.stringify(withIdentity), [character], [provider], 0),
    ).toThrow(/character_id/u);
  });

  it('refuses a provider or model choice inside a plan', () => {
    const withModel = JSON.parse(planDocument()) as {
      days: Array<{ contents: Array<{ content: Record<string, unknown> }> }>;
    };
    withModel.days[0]!.contents[0]!.content.model = 'Nano Banana Pro';
    expect(() =>
      parseStudioPlanImport(JSON.stringify(withModel), [character], [provider], 0),
    ).toThrow(/model/u);
  });

  it('refuses an unknown schema version, stating what it found and what is accepted', () => {
    expect(() =>
      parseStudioPlanImport(
        planDocument({ schema_version: 'echoo-plan-v2' }),
        [character],
        [provider],
        0,
      ),
    ).toThrow(/echoo-plan-v2.*echoo-plan-v1/u);
  });

  it('accepts a fenced plan and still refuses a trailing comma', () => {
    const fenced = `\`\`\`json\n${planDocument()}\n\`\`\``;
    expect(parseStudioPlanImport(fenced, [character], [provider], 0).dayCount).toBe(2);
    // Leniency stops at the wrapper. The document itself is parsed strictly.
    expect(() =>
      parseStudioPlanImport(planDocument().replace('}]}', '}],}'), [character], [provider], 0),
    ).toThrow(/JSON không hợp lệ/u);
  });

  it('refuses a duplicate scene order inside one content item', () => {
    const duplicated = JSON.parse(planDocument()) as {
      days: Array<{ contents: Array<{ scenes: Array<{ order: number }> }> }>;
    };
    duplicated.days[1]!.contents[0]!.scenes[1]!.order = 1;
    expect(() =>
      parseStudioPlanImport(JSON.stringify(duplicated), [character], [provider], 0),
    ).toThrow(/Thứ tự cảnh/u);
  });
});

describe('shipped JSON templates', () => {
  const repositoryRoot = path.resolve(__dirname, '..', '..');

  it('ships the script template as the exact document the dialog downloads, and it is valid', () => {
    const shipped = readFileSync(
      path.join(repositoryRoot, 'docs', 'ECHOO_SCRIPT_V1.template.json'),
      'utf8',
    );
    expect(ECHOO_SCRIPT_V1_TEMPLATE).toBe(shipped);
    const preview = parseStudioScriptImport(ECHOO_SCRIPT_V1_TEMPLATE, [], [provider], 0);
    expect(preview.schemaVersion).toBe('echoo-script-v1');
    expect(preview.scenes.length).toBeGreaterThan(0);
    // A template carrying an unknown key would be teaching the shape wrongly.
    expect(preview.unknownKeyCount).toBe(0);
  });

  it('ships the plan template as the exact document the dialog downloads, and it is valid', () => {
    const shipped = readFileSync(
      path.join(repositoryRoot, 'docs', 'ECHOO_PLAN_V1.template.json'),
      'utf8',
    );
    expect(ECHOO_PLAN_V1_TEMPLATE).toBe(shipped);
    const preview = parseStudioPlanImport(ECHOO_PLAN_V1_TEMPLATE, [], [provider], 0);
    expect(preview.schemaVersion).toBe('echoo-plan-v1');
    expect(preview.dayCount).toBe(3);
    expect(preview.declaredDayCount).toBe(3);
    expect(preview.unknownKeyCount).toBe(0);
  });

  it('ships the v2 template as the exact document the dialog downloads, and it is valid', () => {
    const shipped = readFileSync(
      path.join(repositoryRoot, 'docs', 'ECHOO_SCRIPT_V2.template.json'),
      'utf8',
    );
    expect(ECHOO_SCRIPT_V2_TEMPLATE).toBe(shipped);
    const preview = parseStudioScriptImport(ECHOO_SCRIPT_V2_TEMPLATE, [], [provider], 0);
    expect(preview.schemaVersion).toBe('echoo-script-v2');
    expect(preview.unknownKeyCount).toBe(0);
    expect(preview.scenes.map((scene) => scene.shots?.length)).toEqual([2, 2]);
    expect(preview.totalDurationSeconds).toBe(32);
  });

  it('prints the v2 template and the v2 prompt verbatim in docs/ECHOO_SCRIPT_V2.md', () => {
    const doc = readFileSync(path.join(repositoryRoot, 'docs', 'ECHOO_SCRIPT_V2.md'), 'utf8');
    expect(doc).toContain(ECHOO_SCRIPT_V2_TEMPLATE);
    expect(doc).toContain(ECHOO_SCRIPT_V2_PROMPT_VI);
    expect(ECHOO_SCRIPT_V2_PROMPT_VI).toContain('schema_version luôn là echoo-script-v2.');
  });
});
