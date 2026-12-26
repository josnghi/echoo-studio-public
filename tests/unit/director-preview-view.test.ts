import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { directorIntake } from '../../packages/application/src/director-intake-service';
import {
  boundView,
  directorPreview,
  materialSection,
  type DirectorPreviewInputs,
} from '../../packages/application/src/director-preview-service';
import { EchooApplication } from '../../packages/application/src/index';
import { materialEnginePlan } from '../../packages/application/src/material-engine-service';
import {
  DIRECTOR_PREVIEW_LIBRARY_CAP,
  DIRECTOR_PREVIEW_MAX_VIEW_BYTES,
  DIRECTOR_PREVIEW_TARGET_KINDS,
  DIRECTOR_PREVIEW_TARGET_MEDIA,
  type DirectorPreviewView,
} from '../../packages/contracts/src/director-preview';
import { MATERIAL_PAID_ACTIONS } from '../../packages/contracts/src/material-manifest';
import {
  PROMPT_TARGET_KINDS,
  PROMPT_TARGET_MEDIA,
} from '../../packages/contracts/src/prompt-package';
import type {
  ApplicationPersistencePort,
  KocReferenceView,
  ProviderCapabilityView,
  StudioProjectLibraryAssetView,
} from '../../packages/contracts/src/index';
import { PROJECT_ID, reference, upload } from '../fixtures/m09b/materials';

/*
 * WS-M09-I1 — the pure view and the application's capped catalog read (PO Q7), without a store:
 * a stub persistence port records what was asked and returns exactly the rows a test sets.
 */

const V2 = readFileSync(path.join(process.cwd(), 'docs/ECHOO_SCRIPT_V2.template.json'), 'utf8');
/** One prop the scene asks for; nothing else needs material. */
const PROP_SCRIPT = (() => {
  const doc = JSON.parse(V2) as {
    scenes: Array<Record<string, unknown>>;
  };
  for (const scene of doc.scenes) {
    scene.character_hints = [];
    scene.reference_requirements = [];
  }
  doc.scenes[0]!.reference_requirements = [
    { type: 'product', label: 'Nón lá', description: 'Nón lá trắng.' },
  ];
  return JSON.stringify(doc);
})();
const FLOW: ProviderCapabilityView = {
  contractVersion: 1,
  id: 'google_flow',
  displayName: 'Google Flow',
  kind: 'browser_rpa',
  supported: true,
  capabilities: [
    {
      mediaType: 'video',
      aspectRatios: ['9:16'],
      durations: ['4s', '6s', '8s', '10s'],
      resolutions: ['720p'],
      models: ['Omni 1.2 Flash'],
      batchCounts: [1],
      spendsMoney: true,
      referenceInputs: ['local_managed_asset', 'managed_asset'],
      referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 5 }],
      allowsMixedReferenceMedia: false,
    },
  ],
  costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
  readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
};

/** `count` uploads, newest first; the prop the script needs is the oldest (the last row). */
function library(count: number): {
  rows: StudioProjectLibraryAssetView[];
  references: KocReferenceView[];
} {
  const ids = Array.from(
    { length: count },
    (_, i) => `koc_reference_r${String(i).padStart(5, '0')}`,
  );
  return {
    rows: ids.map((id, i) =>
      upload(id, i === count - 1 ? 'Nón lá' : `Tư liệu ${String(i)}`, 'product'),
    ),
    references: ids.map((id) => reference(id)),
  };
}

function stubApplication(count: number) {
  const { rows, references } = library(count);
  const calls = {
    library: [] as Array<number | undefined>,
    references: [] as unknown[],
    audit: [] as string[],
  };
  const store = {
    getStudioContent: (id: string) =>
      id === 'studio_content_q7'
        ? { id, projectId: PROJECT_ID, scriptId: 'koc_script_q7', kind: 'video' }
        : null,
    getKocScript: () => ({ id: 'koc_script_q7', scenes: [] }),
    listStudioCharacters: () => [],
    listStudioProjectLibrary: (_projectId: string, limit?: number) => {
      calls.library.push(limit);
      return rows.slice(0, limit ?? 100);
    },
    listKocReferences: (options: { limit?: number }) => {
      calls.references.push(options);
      return references.slice(0, options.limit ?? 50);
    },
    recordAudit: (_correlation: string, operation: string) => calls.audit.push(operation),
  } as unknown as ApplicationPersistencePort;
  const application = new EchooApplication(store, undefined, {
    liveProviderSupported: false,
    billableActionsSupported: false,
    networkProvidersEnabled: false,
    billableActionsEnabled: false,
    providerCapabilities: [FLOW],
  });
  return { application, calls };
}

const propOf = (view: DirectorPreviewView) => {
  if (view.material.state !== 'ready') throw new Error(view.material.state);
  const requirement = view.material.requirements.find((r) => r.subjectLabel === 'Nón lá');
  if (!requirement) throw new Error('prop requirement missing');
  const paid = view.material.items.filter(
    (item) => item.paid && item.requirementIds.includes(requirement.requirementId),
  );
  return { material: view.material, requirement, paid };
};

describe('WS-M09-I1 capped catalog read (PO Q7, task acceptance 4 and a)', () => {
  it('reads one row past the cap, for the library and the references, and audits once', async () => {
    const { application, calls } = stubApplication(10);
    await application.studioDirectorPreview({ contentId: 'studio_content_q7', sourceText: V2 });
    expect(calls.library).toEqual([DIRECTOR_PREVIEW_LIBRARY_CAP + 1]);
    expect(calls.references).toEqual([
      { projectId: PROJECT_ID, includeArchived: true, limit: DIRECTOR_PREVIEW_LIBRARY_CAP + 1 },
    ]);
    expect(calls.audit).toEqual(['studio_director_preview']);
  });

  it('exactly 2,000 rows: complete, and the oldest row is matched', async () => {
    expect(DIRECTOR_PREVIEW_LIBRARY_CAP).toBe(2_000);
    const { application } = stubApplication(2_000);
    const view = await application.studioDirectorPreview({
      contentId: 'studio_content_q7',
      sourceText: PROP_SCRIPT,
    });
    const { material, requirement, paid } = propOf(view);
    expect(material.libraryComplete).toBe(true);
    expect(material.libraryRowsRead).toBe(2_000);
    expect(material.referenceRowsRead).toBe(2_000);
    expect(requirement.matchState).toBe('matched');
    expect(requirement.selectedLabel).toBe('Nón lá');
    expect(paid).toEqual([]);
  });

  it('2,001 rows: truncated to 2,000, incomplete, and the cut row is catalog_incomplete, never paid', async () => {
    const { application } = stubApplication(2_001);
    const view = await application.studioDirectorPreview({
      contentId: 'studio_content_q7',
      sourceText: PROP_SCRIPT,
    });
    const { material, requirement, paid } = propOf(view);
    expect(material.libraryComplete).toBe(false);
    expect(material.libraryRowsRead).toBe(2_000);
    expect(requirement.matchState).toBe('catalog_incomplete');
    expect(paid).toEqual([]);
    // Paid items that remain (the pre-commit start frame, KI-277) never rest on incomplete data.
    const incomplete = new Set(
      material.requirements
        .filter((r) => r.matchState === 'catalog_incomplete')
        .map((r) => r.requirementId),
    );
    for (const item of material.items.filter((i) =>
      (MATERIAL_PAID_ACTIONS as readonly string[]).includes(i.action),
    ))
      expect(item.requirementIds.some((id) => incomplete.has(id))).toBe(false);
  });

  it('control: the old 100-row page taken as complete turns the same prop into a paid proposal', () => {
    const { rows, references } = library(150);
    const base: Omit<DirectorPreviewInputs, 'library' | 'references' | 'libraryComplete'> = {
      sourceText: PROP_SCRIPT,
      characters: [],
      providers: [FLOW],
      existingSceneCount: 0,
      projectId: PROJECT_ID,
      target: null,
    };
    const page = { library: rows.slice(0, 100), references: references.slice(0, 100) };
    const wrong = propOf(directorPreview({ ...base, ...page, libraryComplete: true }));
    expect(wrong.requirement.matchState).toBe('missing');
    expect(wrong.paid.length).toBeGreaterThan(0);
    const honest = propOf(directorPreview({ ...base, ...page, libraryComplete: false }));
    expect(honest.requirement.matchState).toBe('catalog_incomplete');
    expect(honest.paid).toEqual([]);
    const full = propOf(
      directorPreview({ ...base, library: rows, references, libraryComplete: true }),
    );
    expect(full.requirement.matchState).toBe('matched');
  });

  it('a requirement without a match record refuses the section by name, never a false missing (Cowork O2)', () => {
    const inputs: DirectorPreviewInputs = {
      sourceText: PROP_SCRIPT,
      characters: [],
      providers: [FLOW],
      existingSceneCount: 0,
      projectId: PROJECT_ID,
      library: [],
      references: [],
      libraryComplete: true,
      target: null,
    };
    const { sidecar } = directorIntake(PROP_SCRIPT, {
      characters: [],
      providers: [FLOW],
      existingSceneCount: 0,
    });
    const result = materialEnginePlan(sidecar, {
      projectId: PROJECT_ID,
      libraryComplete: true,
      characters: [],
      library: [],
      references: [],
      shotFrames: [],
    });
    // Control: with its match record the prop is truly missing on a complete, empty library, and
    // that is exactly the state that offers a paid `generate_*` item.
    const ready = propOf({ material: materialSection(result, inputs) } as DirectorPreviewView);
    expect(ready.requirement.matchState).toBe('missing');
    expect(ready.paid.map((item) => item.action)).toContainEqual(
      expect.stringMatching(/^generate_/u),
    );
    const { requirementId } = ready.requirement;
    const dropped = {
      ...result,
      plan: {
        ...result.plan,
        matches: result.plan.matches.filter((m) => m.requirementId !== requirementId),
      },
    };
    const section = materialSection(dropped, inputs);
    expect(section).toEqual({
      state: 'refused',
      reasons: [{ reason: 'MATERIAL_UNAVAILABLE', ids: [requirementId] }],
    });
    expect(JSON.stringify(section)).not.toMatch(/generate_|"missing"/u);
  });
});

describe('WS-M09-I1 view contract (task acceptance 8, 11)', () => {
  it('restates the M09C target kinds and media exactly', () => {
    expect([...DIRECTOR_PREVIEW_TARGET_KINDS]).toEqual([...PROMPT_TARGET_KINDS]);
    expect(DIRECTOR_PREVIEW_TARGET_MEDIA).toEqual(PROMPT_TARGET_MEDIA);
  });

  const maxDocument = JSON.stringify({
    schema_version: 'echoo-script-v2',
    content: { title: 'Tối đa', media_type: 'video', default_aspect_ratio: '9:16' },
    scenes: Array.from({ length: 20 }, (_, s) => ({
      order: s + 1,
      title: `Cảnh ${String(s + 1)}`,
      narrative: 'Một ngày ở biển.',
      shots: Array.from({ length: 20 }, (_, i) => ({
        order: i + 1,
        duration_sec: 8,
        visual_description: `Shot ${String(i + 1)}: ${'Tiểu Hoa đi dọc bờ biển lúc hoàng hôn. '.repeat(10)}`,
        camera: 'Wide shot, máy đứng yên.',
      })),
    })),
  });
  const inputs: DirectorPreviewInputs = {
    sourceText: maxDocument,
    characters: [],
    providers: [FLOW],
    existingSceneCount: 0,
    projectId: PROJECT_ID,
    library: [],
    references: [],
    libraryComplete: true,
    target: {
      providerId: 'google_flow',
      model: 'Omni 1.2 Flash',
      aspectRatio: '9:16',
      targetKind: 'shot_video',
    },
  };

  it('a 400-shot document stays under the view bound with every section ready', () => {
    expect(new TextEncoder().encode(maxDocument).length).toBeLessThanOrEqual(256 * 1024);
    const view = directorPreview(inputs);
    expect(new TextEncoder().encode(JSON.stringify(view)).length).toBeLessThanOrEqual(
      DIRECTOR_PREVIEW_MAX_VIEW_BYTES,
    );
    expect([view.director.state, view.material.state, view.prompt.state]).toEqual([
      'ready',
      'ready',
      'ready',
    ]);
    if (view.prompt.state !== 'ready') throw new Error('prompt');
    expect(view.prompt.packages).toHaveLength(400);
  });

  it('above the bound every engine section is refused by name and the M06 preview stays', () => {
    const view = directorPreview(inputs);
    const bounded = boundView(view, 1_024);
    const refused = {
      state: 'refused',
      reasons: [{ reason: 'DIRECTOR_PREVIEW_TOO_LARGE', ids: ['1024'] }],
    };
    expect(bounded.director).toEqual(refused);
    expect(bounded.material).toEqual(refused);
    expect(bounded.prompt).toEqual(refused);
    expect(bounded.preview).toBe(view.preview);
    // control: within the bound the view is returned unchanged
    expect(boundView(view)).toBe(view);
  });

  it('is deterministic and detached from its inputs', () => {
    const a = directorPreview(inputs);
    const b = directorPreview(structuredClone(inputs));
    expect(b).toStrictEqual(a);
    if (a.prompt.state !== 'ready') throw new Error('prompt');
    a.prompt.target.model = 'changed';
    expect(inputs.target?.model).toBe('Omni 1.2 Flash');
  });
});
