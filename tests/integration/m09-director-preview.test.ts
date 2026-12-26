import { migrationOwnershipViolations } from '../helpers/migration-ownership';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { directorIntake } from '../../packages/application/src/director-intake-service';
import { EchooApplication } from '../../packages/application/src/index';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import type { DirectorPreviewView } from '../../packages/contracts/src/director-preview';
import type { ProviderCapabilityView, StudioContentView } from '../../packages/contracts/src/index';
import { MCP_TOOL_SPECS } from '../../packages/mcp-contracts/src/index';
import { SqliteStore } from '../../packages/persistence/src/index';
import { LoopbackServiceClient } from '../../packages/loopback-transport/src/service-client/index';
import {
  loopbackOperations,
  mutationOperations,
} from '../../packages/loopback-transport/src/contracts/index';
import { FakeClock } from '../helpers/runtime';
import { temporaryStudio } from '../helpers/studio';

/*
 * WS-M09-I1 — the stateless Director preview through the real application, SQLite store and
 * loopback route (task acceptance 1–3, 5–9, 11). The pure view, the library cap boundary (Q7) and
 * the size bound are in `tests/unit/director-preview-view.test.ts`; the panel in
 * `apps/studio-web/src/DirectorPreview.test.tsx`.
 */

const root = process.cwd();
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');
const V1 = read('docs/ECHOO_SCRIPT_V1.template.json');
const V2 = read('docs/ECHOO_SCRIPT_V2.template.json');
const v2Value = JSON.parse(V2) as {
  scenes: Array<Record<string, unknown> & { shots: Array<Record<string, unknown>> }>;
};
const withV2 = (edit: (doc: typeof v2Value) => void) => {
  const doc = structuredClone(v2Value);
  edit(doc);
  return JSON.stringify(doc);
};
const DIRECTED = withV2((doc) => {
  doc.scenes[0]!.director = {
    location: 'Đường ven biển',
    intent_flags: ['location_flexible'],
  };
  doc.scenes[0]!.shots[1]!.director = { shot_size: 'medium_close_up', camera_movement: 'tracking' };
});
/** A 7 s shot: the editorial duration Omni does not list (KI-280 stays visible, never rounded). */
const SEVEN = withV2((doc) => {
  doc.scenes[1]!.shots[0]!.duration_sec = 7;
});

/** The routes `apps/control-plane/src/runtime.ts` publishes for a live build (reduced to two). */
const FLOW: ProviderCapabilityView = {
  contractVersion: 1,
  id: 'google_flow',
  displayName: 'Google Flow',
  kind: 'browser_rpa',
  supported: true,
  capabilities: [
    {
      mediaType: 'image',
      aspectRatios: ['9:16', '16:9', '4:3', '1:1', '3:4'],
      durations: [],
      resolutions: [],
      models: ['Nano Banana 2.1'],
      batchCounts: [1],
      spendsMoney: false,
      referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
      referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 10 }],
      allowsMixedReferenceMedia: false,
    },
    {
      mediaType: 'video',
      aspectRatios: ['9:16', '16:9'],
      durations: ['4s', '6s', '8s', '10s'],
      resolutions: ['720p'],
      models: ['Omni 1.2 Flash'],
      batchCounts: [1],
      spendsMoney: true,
      referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
      referenceMediaInputs: [
        { mediaType: 'image', role: 'reference', maxCount: 5 },
        { mediaType: 'video', role: 'reference', maxCount: 1 },
      ],
      allowsMixedReferenceMedia: true,
    },
  ],
  costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
  readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
};
const VIDEO_TARGET = {
  providerId: 'google_flow',
  model: 'Omni 1.2 Flash',
  aspectRatio: '9:16',
  targetKind: 'shot_video',
} as const;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const PRIVATE_MARKER = 'GHI-CHU-RIENG-7f3a9c';

describe('WS-M09-I1 Director preview — application and store', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  });

  function harness() {
    const dir = mkdtempSync(path.join(tmpdir(), 'echoo-m09-i1-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const databasePath = path.join(dir, 'echoo.sqlite');
    const store = new SqliteStore(databasePath, new FakeClock());
    cleanups.push(() => store.close());
    const application = new EchooApplication(
      store,
      new ManagedAssetStore(path.join(dir, 'assets')),
      {
        liveProviderSupported: false,
        billableActionsSupported: false,
        networkProvidersEnabled: false,
        billableActionsEnabled: false,
        providerCapabilities: [FLOW],
      },
    );
    return { dir, databasePath, store, application };
  }
  type Harness = ReturnType<typeof harness>;

  async function seeded(h: Harness, options: { privateNote?: boolean } = {}) {
    const workspace = await h.application.studioWorkspacesCreate({
      name: 'KOC Tiểu Hoa',
      description: '',
      providerLink: null,
    });
    const content = await h.application.studioWorkspaceContentsCreate({
      projectId: workspace.projectId,
      contentDate: '2026-11-02',
      title: 'Đi biển',
      format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
    });
    const character = await h.application.studioCharactersCreate({
      projectId: workspace.projectId,
      name: 'Tiểu Hoa',
      invariantTraits: 'Tóc đen dài, khuôn mặt trái xoan',
      mimeType: 'image/png',
      bytesBase64: PNG.toString('base64'),
    });
    if (options.privateNote) {
      const reference = h.store.getKocReference(character.canonicalReferenceId);
      if (!reference) throw new Error('canonical reference missing');
      await h.application.kocReferencesUpdate({
        referenceId: reference.id,
        expectedRevision: reference.revision,
        profileId: reference.profileId,
        label: reference.label,
        kind: reference.kind,
        notes: `Không gửi: ${PRIVATE_MARKER}`,
        orchestratorVisibility: 'private',
      });
    }
    return { workspace, content, character };
  }

  /** Every table except the audit log, one digest each: "nothing else was written". */
  function snapshot(databasePath: string) {
    const db = new DatabaseSync(databasePath);
    try {
      const tables = (
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all() as Array<{ name: string }>
      ).map((row) => row.name);
      return Object.fromEntries(
        tables.map((name) => [
          name,
          createHash('sha256')
            .update(
              JSON.stringify(
                (db.prepare(`SELECT * FROM "${name}"`).all() as unknown[])
                  .map((row) => JSON.stringify(row))
                  .sort(),
              ),
            )
            .digest('hex'),
        ]),
      );
    } finally {
      db.close();
    }
  }
  function auditOperations(databasePath: string): string[] {
    const db = new DatabaseSync(databasePath);
    try {
      const table = (
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%audit%' ORDER BY name",
          )
          .all() as Array<{ name: string }>
      )[0]?.name;
      if (!table) throw new Error('audit table missing');
      return (db.prepare(`SELECT * FROM "${table}"`).all() as Array<Record<string, unknown>>).map(
        (row) => (typeof row.operation === 'string' ? row.operation : ''),
      );
    } finally {
      db.close();
    }
  }
  const auditTable = (databasePath: string) => {
    const db = new DatabaseSync(databasePath);
    try {
      return (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%audit%'")
          .all() as Array<{ name: string }>
      ).map((row) => row.name);
    } finally {
      db.close();
    }
  };

  async function preview(
    h: Harness,
    content: StudioContentView,
    sourceText: string,
    target: typeof VIDEO_TARGET | null = null,
  ): Promise<DirectorPreviewView> {
    return h.application.studioDirectorPreview({ contentId: content.id, sourceText, target });
  }

  it('1 — the preview equals studioScriptImport preview mode, the blueprint equals directorIntake', async () => {
    const h = harness();
    const { content } = await seeded(h);
    const script = h.store.getKocScript(content.scriptId)!;
    for (const source of [V1, V2, DIRECTED, `\`\`\`json\n${V2}\n\`\`\``, `\uFEFF${DIRECTED}`]) {
      const m06 = await h.application.studioScriptImport({
        mode: 'preview',
        contentId: content.id,
        sourceText: source,
      });
      const view = await preview(h, content, source);
      expect(view.preview).toStrictEqual(m06.preview);
      const direct = directorIntake(source, {
        characters: h.store.listStudioCharacters(content.projectId),
        providers: [FLOW],
        existingSceneCount: script.scenes.length,
      });
      expect(view.director).toMatchObject({
        state: 'ready',
        blueprintDigest: direct.sidecar.blueprintDigest,
        sourceDigest: direct.sidecar.sourceDigest,
      });
      expect(view.executionBoundary).toBe('m09_preview_only');
    }
  });

  it('2 — every source M06 refuses is refused with the same code and message, and no view', async () => {
    const h = harness();
    const { content } = await seeded(h);
    const refused = [
      '{ "schema_version": "echoo-script-v2", ',
      V2.replace('echoo-script-v2', 'echoo-script-v3'),
      withV2((doc) => {
        doc.scenes[0]!.shots[0]!.storyboard_prompt = 'https://example.com/a.png';
      }),
      withV2((doc) => {
        doc.scenes[0]!.shots[0]!.shot_id = 's';
      }),
      withV2((doc) => {
        doc.scenes[0]!.shots = [];
      }),
      V1.replace('"duration_sec": 8', '"duration_sec": 0'),
      `${V2}${' '.repeat(256 * 1024)}`,
    ];
    for (const source of refused) {
      const m06 = await h.application
        .studioScriptImport({ mode: 'preview', contentId: content.id, sourceText: source })
        .then(
          () => null,
          (error: unknown) => ({
            code: (error as { code: string }).code,
            message: (error as Error).message,
          }),
        );
      expect(m06, source.slice(0, 40)).not.toBeNull();
      const director = await preview(h, content, source).then(
        () => null,
        (error: unknown) => ({
          code: (error as { code: string }).code,
          message: (error as Error).message,
        }),
      );
      expect(director).toEqual(m06);
    }
  });

  it('3 — writes no product row; only its own named audit rows', async () => {
    const h = harness();
    const { content } = await seeded(h, { privateNote: true });
    expect(auditTable(h.databasePath)).toHaveLength(1);
    const before = snapshot(h.databasePath);
    const auditBefore = auditOperations(h.databasePath);
    const [table] = auditTable(h.databasePath);
    for (let i = 0; i < 3; i += 1) await preview(h, content, DIRECTED, VIDEO_TARGET);
    await preview(h, content, V1);
    const after = snapshot(h.databasePath);
    for (const name of Object.keys(before))
      if (name !== table) expect(after[name], name).toBe(before[name]);
    expect(after[table!]).not.toBe(before[table!]);
    const added = auditOperations(h.databasePath).slice(auditBefore.length);
    expect(added).toEqual(Array.from({ length: 4 }, () => 'studio_director_preview'));
  });

  it('5 — every paid plan item is an inert Rule 12 proposal beside a free action', async () => {
    const h = harness();
    const { content } = await seeded(h);
    // A shot naming a character that does not exist: truly missing material on a complete library.
    const source = withV2((doc) => {
      doc.scenes[0]!.character_hints = ['Tiểu Hoa', 'Minh An'];
    });
    const view = await preview(h, content, source, VIDEO_TARGET);
    if (view.material.state !== 'ready') throw new Error(view.material.state);
    expect(view.material.libraryComplete).toBe(true);
    const paid = view.material.items.filter((item) => item.paid);
    expect(paid.length).toBeGreaterThan(0);
    for (const item of paid) {
      expect(item.action).toMatch(/^generate_/u);
      expect(item.approval).toBe('rule12_individual');
      expect(item.executionBoundary).toBe('m09b_plan_only');
      expect(item.alternativeTo).not.toBeNull();
      expect(view.material.items.some((free) => free.planItemId === item.alternativeTo)).toBe(true);
    }
    for (const item of view.material.items.filter((i) => !i.paid))
      expect(item.approval).toBe('none');
  });

  it('6 — prompt text per usable shot, named refusals, no private note anywhere, named no-target state', async () => {
    const h = harness();
    const { content } = await seeded(h, { privateNote: true });
    const noTarget = await preview(h, content, V2);
    expect(noTarget.prompt).toEqual({ state: 'no_target' });
    expect(noTarget.material.state).toBe('ready');

    const view = await preview(h, content, SEVEN, VIDEO_TARGET);
    if (view.prompt.state !== 'ready') throw new Error(view.prompt.state);
    expect(view.prompt.target).toEqual(VIDEO_TARGET);
    expect(view.prompt.packages.map((p) => [p.sceneOrder, p.shotOrder])).toEqual([
      [1, 1],
      [1, 2],
      [2, 2],
    ]);
    for (const p of view.prompt.packages) {
      expect(p.renderedText.length).toBeGreaterThan(0);
      expect(p.usedChars).toBeLessThanOrEqual(p.maxChars);
      expect(p.duration).toBe('8s');
    }
    // The 7 s shot is refused by name, never rounded to a listed duration.
    expect(view.prompt.refusals).toEqual([
      {
        shotSpecId: expect.any(String) as string,
        sceneOrder: 2,
        shotOrder: 1,
        reasons: [{ reason: 'DURATION_UNSUPPORTED', ids: ['7s'] }],
      },
    ]);
    // The canonical reference's private note stays out of every string of the response.
    const text = JSON.stringify([noTarget, view]);
    expect(text).not.toContain(PRIVATE_MARKER);
    expect(text).not.toContain('localOnly');
    expect(text).not.toContain('privateReferenceNotes');
    // Control: the marker is really on the reference the prompt binds.
    expect(JSON.stringify(h.store.listKocReferences({ projectId: content.projectId }))).toContain(
      PRIVATE_MARKER,
    );
    expect(
      view.prompt.packages.some((p) => p.findings.some((f) => f.code === 'REFERENCE_NOTE_PRIVATE')),
    ).toBe(true);
  });

  it('6 — an unusable spec and an unknown provider are named, not silent', async () => {
    const h = harness();
    const { content } = await seeded(h);
    // An editorial duration no configured route can make in one pass is an ERROR finding (D-228 D4).
    const tooLong = withV2((doc) => {
      doc.scenes[0]!.shots[0]!.duration_sec = 30;
    });
    const view = await preview(h, content, tooLong, VIDEO_TARGET);
    if (view.director.state !== 'ready' || view.prompt.state !== 'ready') throw new Error('state');
    const unusable = view.director.shots.filter((s) => !s.usable).map((s) => s.shotSpecId);
    expect(unusable).toHaveLength(1);
    expect(view.prompt.refusals).toContainEqual(
      expect.objectContaining({
        shotSpecId: unusable[0],
        reasons: [expect.objectContaining({ reason: 'SHOT_SPEC_UNUSABLE' })],
      }),
    );
    // A provider the runtime does not publish: every shot is refused by name, none compiled.
    const unknown = await preview(h, content, V2, { ...VIDEO_TARGET, providerId: 'muse' } as never);
    if (unknown.prompt.state !== 'ready') throw new Error(unknown.prompt.state);
    expect(unknown.prompt.packages).toEqual([]);
    expect(unknown.prompt.refusals).toHaveLength(4);
    for (const r of unknown.prompt.refusals)
      expect(r.reasons.map((x) => x.reason)).toEqual(['CAPABILITY_REFUSED']);
  });

  it('8 — the same input gives the same view; a pathological script is a named director refusal', async () => {
    const h = harness();
    const { content } = await seeded(h);
    const a = await preview(h, content, DIRECTED, VIDEO_TARGET);
    const b = await preview(h, content, DIRECTED, VIDEO_TARGET);
    expect(b).toStrictEqual(a);
    // KI-267: a non-finite number in an unknown key — M06 accepts, the sidecar refuses by name.
    const nonFinite = V2.replace('"schema_version"', '"x_extra": 1e400, "schema_version"');
    const view = await preview(h, content, nonFinite, VIDEO_TARGET);
    expect(view.preview.scenes).toHaveLength(2);
    expect(view.director).toEqual({
      state: 'refused',
      reasons: [expect.objectContaining({ reason: 'NON_FINITE_NUMBER' })],
    });
    expect(view.material).toEqual({ state: 'blocked', reason: 'DIRECTOR_UNAVAILABLE' });
    expect(view.prompt).toEqual({ state: 'blocked', reason: 'DIRECTOR_UNAVAILABLE' });
  });

  it('9 — a commit after previews gives the same script as a commit without one', async () => {
    /** Identities and clocks differ between two contents; everything else must be equal. */
    const normalize = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(normalize)
        : value && typeof value === 'object'
          ? Object.fromEntries(
              Object.entries(value)
                .filter(([key]) => !/^id$|Id$|At$/u.test(key))
                .map(([key, v]) => [key, normalize(v)]),
            )
          : value;
    // Two stores: the imported title is unique per project, so each commit gets its own project.
    const commit = async (withPreview: boolean) => {
      const h = harness();
      const { content } = await seeded(h);
      if (withPreview) {
        await preview(h, content, DIRECTED, VIDEO_TARGET);
        await preview(h, content, DIRECTED);
      }
      const script = h.store.getKocScript(content.scriptId)!;
      const result = await h.application.studioScriptImport({
        mode: 'commit',
        contentId: content.id,
        sourceText: DIRECTED,
        strategy: 'replace',
        expectedScriptRevision: script.revision,
        acceptedCharacterIdsBySceneOrder: {},
      });
      return normalize({
        result: { committed: result.committed, scriptRevision: result.scriptRevision },
        scenes: h.store.getKocScript(content.scriptId)!.scenes,
        shots: h.store.getStudioContent(content.id)!.sceneDetails,
      });
    };
    const withPreview = await commit(true);
    expect(withPreview).toMatchObject({ result: { committed: true } });
    expect(withPreview).toStrictEqual(await commit(false));
  });

  it('9b — preserves WS-VS-01A Option 1A-Strict sourceDigest, shotSpecId provenance, and semantic spoof refusal across preview and commit', async () => {
    const h = harness();
    const { content } = await seeded(h);
    const view = await preview(h, content, DIRECTED, VIDEO_TARGET);
    if (view.director.state !== 'ready') throw new Error(view.director.state);
    const script = h.store.getKocScript(content.scriptId)!;
    await h.application.studioScriptImport({
      mode: 'commit',
      contentId: content.id,
      sourceText: DIRECTED,
      strategy: 'replace',
      expectedScriptRevision: script.revision,
      acceptedCharacterIdsBySceneOrder: {},
    });
    type ShotSpecProvenance = {
      sourceDigest: string;
      shotSpecs: Array<{
        sceneOrder: number;
        sourceSceneOrder: number;
        shotOrder: number;
        shotSpecId: string;
      }>;
    };
    /** The machine-only WS-VS-01A provenance rows the commit wrote for this content. */
    const provenance = (): ShotSpecProvenance[] => {
      const db = new DatabaseSync(h.databasePath);
      try {
        return (
          db
            .prepare(
              "SELECT safe_payload_json FROM audit_events WHERE operation = 'studio_script_import_shot_specs' AND subject_id = ? ORDER BY rowid ASC",
            )
            .all(content.id) as Array<{ safe_payload_json: string }>
        ).map((row) => JSON.parse(row.safe_payload_json) as ShotSpecProvenance);
      } finally {
        db.close();
      }
    };
    const rows = provenance();
    expect(rows).toHaveLength(1);
    const payload = rows[0]!;
    expect(payload.sourceDigest).toBe(view.director.sourceDigest);
    // Implicit specs have no studio shot row; every explicit spec maps 1:1 by source position.
    const byPosition = (a: { sceneOrder: number; shotOrder: number }, b: typeof a) =>
      a.sceneOrder - b.sceneOrder || a.shotOrder - b.shotOrder;
    const explicit = view.director.shots
      .filter((s) => !s.implicit)
      .map((s) => ({ sceneOrder: s.sceneOrder, shotOrder: s.shotOrder, shotSpecId: s.shotSpecId }))
      .sort(byPosition);
    expect(explicit.length).toBeGreaterThan(0);
    expect(
      payload.shotSpecs
        .map((s) => ({
          sceneOrder: s.sourceSceneOrder,
          shotOrder: s.shotOrder,
          shotSpecId: s.shotSpecId,
        }))
        .sort(byPosition),
    ).toEqual(explicit);

    // A source that keeps every order and duration but changes one visual description is still
    // refused by the store (Option 1A-Strict semantic validation) and writes no provenance row.
    const spoofed = (() => {
      const doc = JSON.parse(DIRECTED) as typeof v2Value;
      doc.scenes[0]!.shots[0]!.visual_description = `${String(
        doc.scenes[0]!.shots[0]!.visual_description,
      )} (đã đổi)`;
      return JSON.stringify(doc);
    })();
    const committed = h.store.getKocScript(content.scriptId)!;
    const fields = {
      contentId: content.id,
      scriptId: content.scriptId,
      expectedScriptRevision: committed.revision,
      strategy: 'replace' as const,
      title: view.preview.title,
      summary: view.preview.summary,
      scenes: view.preview.scenes,
      acceptedCharacterIdsBySceneOrder: {},
    };
    const refusal = (() => {
      try {
        h.store.importStudioScript({ ...fields, sourceText: spoofed }, 'ws-m09-i1-9b-spoof');
        return null;
      } catch (error) {
        return error;
      }
    })();
    expect(refusal).toMatchObject({ code: 'STUDIO_SCRIPT_IMPORT_INVALID' });
    expect(provenance()).toHaveLength(1);
    expect(h.store.getKocScript(content.scriptId)).toEqual(committed);
    // Control: the same fields with the genuine source are accepted and add one row, same digest.
    h.store.importStudioScript({ ...fields, sourceText: DIRECTED }, 'ws-m09-i1-9b-control');
    const after = provenance();
    expect(after).toHaveLength(2);
    expect(after[1]!.sourceDigest).toBe(view.director.sourceDigest);
  });

  it('refuses an invalid target by name, and an unknown content as M06 does', async () => {
    const h = harness();
    const { content } = await seeded(h);
    await expect(
      h.application.studioDirectorPreview({
        contentId: content.id,
        sourceText: V2,
        target: { ...VIDEO_TARGET, targetKind: 'film' },
      }),
    ).rejects.toMatchObject({ code: 'STUDIO_DIRECTOR_PREVIEW_INVALID' });
    const missing = { contentId: 'studio_content_missing', sourceText: V2 };
    const m06 = await h.application
      .studioScriptImport({ mode: 'preview', ...missing })
      .catch((error: unknown) => (error as { code: string }).code);
    await expect(h.application.studioDirectorPreview(missing)).rejects.toMatchObject({
      code: m06,
    });
  });
});

describe('WS-M09-I1 Director preview — the loopback route (real control-plane composition)', () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  it('is one read operation with a dispatch case and a method on both clients', () => {
    expect(
      loopbackOperations.filter((op) => /director|material|prompt|segment/iu.test(op)),
    ).toEqual([
      'studioDirectorPreview',
      'studioDirectorShotProposal',
      'studioSegmentIntelligenceEvaluate',
      'studioSegmentIntelligenceRead',
    ]);
    expect(mutationOperations.has('studioDirectorPreview')).toBe(false);
    expect(read('packages/loopback-transport/src/server/index.ts')).toMatch(
      /case 'studioDirectorPreview':[\s\S]{0,400}?return services\.studioDirectorPreview\(input, context\);/u,
    );
    for (const client of ['browser-client', 'service-client'])
      expect(read(`packages/loopback-transport/src/${client}/index.ts`)).toContain(
        "return this.call('studioDirectorPreview', input, context);",
      );
  });

  // The private runtime root needs Windows ACLs (bootstrap refuses elsewhere): Windows gate only.
  it.runIf(process.platform === 'win32')(
    'is served by the composed control plane over loopback',
    async () => {
      const holder = await temporaryStudio();
      cleanups.push(() => holder.cleanup());
      const client = new LoopbackServiceClient({ stateRoot: holder.stateRoot });
      const workspace = await client.studioWorkspacesCreate({
        name: 'KOC route',
        description: '',
        providerLink: null,
      });
      const content = await client.studioWorkspaceContentsCreate({
        projectId: workspace.projectId,
        contentDate: '2026-11-02',
        title: 'Route',
        format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
      });
      const view = await client.studioDirectorPreview({ contentId: content.id, sourceText: V2 });
      const m06 = await client.studioScriptImport({
        mode: 'preview',
        contentId: content.id,
        sourceText: V2,
      });
      expect(view.preview).toStrictEqual(m06.preview);
      expect(view.director.state).toBe('ready');
      expect(view.material.state).toBe('ready');
      expect(view.prompt).toEqual({ state: 'no_target' });
      // The composed runtime publishes the google_flow routes (`runtime.ts` build default). Without
      // the scene's character material every shot's manifest is blocked: named, nothing compiled.
      const blocked = await client.studioDirectorPreview({
        contentId: content.id,
        sourceText: V2,
        target: VIDEO_TARGET,
      });
      if (blocked.prompt.state !== 'ready') throw new Error(blocked.prompt.state);
      expect(blocked.prompt.packages).toEqual([]);
      expect(blocked.prompt.refusals.map((r) => r.reasons)).toEqual(
        blocked.prompt.refusals.map((r) => [{ reason: 'MANIFEST_BLOCKED', ids: [r.shotSpecId] }]),
      );
      expect(blocked.prompt.refusals).toHaveLength(4);
      await client.studioCharactersCreate({
        projectId: workspace.projectId,
        name: 'Tiểu Hoa',
        invariantTraits: 'Tóc đen dài, khuôn mặt trái xoan',
        mimeType: 'image/png',
        bytesBase64: PNG.toString('base64'),
      });
      // With it, the published route compiles prompt text over loopback for every shot.
      const compiled = await client.studioDirectorPreview({
        contentId: content.id,
        sourceText: V2,
        target: { ...VIDEO_TARGET, model: 'Veo 3.1 - Lite' },
      });
      if (compiled.prompt.state !== 'ready') throw new Error(compiled.prompt.state);
      expect(compiled.prompt.refusals).toEqual([]);
      expect(compiled.prompt.packages.map((p) => [p.sceneOrder, p.shotOrder, p.duration])).toEqual([
        [1, 1, '8s'],
        [1, 2, '8s'],
        [2, 1, '8s'],
        [2, 2, '8s'],
      ]);
      // Omni 1.2 still publishes no reference inputs: same material, named refusal per shot.
      const unverified = await client.studioDirectorPreview({
        contentId: content.id,
        sourceText: V2,
        target: VIDEO_TARGET,
      });
      if (unverified.prompt.state !== 'ready') throw new Error(unverified.prompt.state);
      expect(unverified.prompt.packages).toEqual([]);
      expect(unverified.prompt.refusals).toHaveLength(4);
      for (const refusal of unverified.prompt.refusals)
        expect(refusal.reasons).toEqual([
          { reason: 'CAPABILITY_REFUSED', ids: ['fit:CAPABILITY_REFUSED'] },
        ]);
      // A route the runtime does not publish is a named refusal per shot, not a call.
      const refused = await client.studioDirectorPreview({
        contentId: content.id,
        sourceText: V2,
        target: { ...VIDEO_TARGET, providerId: 'muse' },
      });
      if (refused.prompt.state !== 'ready') throw new Error(refused.prompt.state);
      expect(refused.prompt.packages).toEqual([]);
      expect(refused.prompt.refusals).toHaveLength(4);
      for (const r of refused.prompt.refusals)
        expect(r.reasons.map((x) => x.reason)).toEqual(['CAPABILITY_REFUSED']);
      const script = await client.kocScriptsGet(content.scriptId);
      expect(script?.scenes).toEqual([]);
    },
  );
});

describe('WS-M09-I1 boundaries (task acceptance 7, 11)', () => {
  const SERVICE = 'packages/application/src/director-preview-service.ts';
  const CONTRACT = 'packages/contracts/src/director-preview.ts';
  const COMPONENT = 'apps/studio-web/src/DirectorPreview.tsx';
  const specifiers = (source: string) =>
    [...source.matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/gu)].map((m) => m[1] ?? '');
  const code = (source: string) =>
    source
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/^\s*\/\/.*$/gmu, '')
      .replace(/\s\/\/\s.*$/gmu, '');
  const ASSIST =
    /prompt-assist|promptEngineAssist|supplier-cli|SupplierCliPort|packages\/adapters|\/adapters\//u;
  const PAID =
    /\b(?:approvalsPrepare|approvalsDecide|liveJobsEnqueue|generationIntent\w*|studioGenerationDraftSave|createApprovalRequest|studioShotSave|studioScriptImport)\b/u;

  it('7 — the service never reaches the prompt assist, a supplier or an adapter (with control)', () => {
    const service = read(SERVICE);
    expect(specifiers(service).filter((s) => ASSIST.test(s))).toEqual([]);
    expect(code(service)).not.toMatch(ASSIST);
    // control: an injected assist import is caught
    const injected = `${service}\nimport { promptEngineAssist } from './prompt-engine-service';`;
    expect(code(injected)).toMatch(ASSIST);
    // The only composition root does not build a supplier port either.
    expect(read('apps/control-plane/src/runtime.ts')).not.toMatch(/SupplierCli|supplier-cli/u);
  });

  it('5/7 — the service and the panel name no approval, enqueue, draft or commit path (with control)', () => {
    for (const file of [SERVICE, COMPONENT]) expect(code(read(file)), file).not.toMatch(PAID);
    expect(code('client.studioGenerationDraftSave({})')).toMatch(PAID);
  });

  it('11 — layer rules: no persistence, adapter, app or process import; a light contract', () => {
    for (const specifier of specifiers(read(SERVICE)))
      expect(specifier).not.toMatch(
        /persistence\/|adapters\/|apps\/|child_process|^node:(?:net|http|https|dgram|tls|fs)$/u,
      );
    expect(specifiers(read(CONTRACT)).sort()).toEqual(['./index', './studio', 'zod']);
    for (const specifier of specifiers(read(COMPONENT)))
      if (specifier.includes('/packages/'))
        expect(specifier).toMatch(/loopback-transport\/src\/contracts\//u);
  });

  it('10 — the panel lives only in the checked import preview, fed the checked source, unread by commit', () => {
    const studio = read('apps/studio-web/src/M06Studio.tsx');
    expect(studio.match(/<DirectorPreview\b/gu)).toHaveLength(1);
    const open = studio.indexOf('{importPreview && (');
    const block = studio.slice(open, studio.indexOf("{t('scriptImport.commit')}", open));
    expect(block).toContain('<DirectorPreview');
    expect(block).toContain('sourceText={importSource}');
    // Every source edit clears the checked preview, which unmounts the panel.
    expect(studio).toMatch(
      /setImportSource\(event\.target\.value\);\s*setImportPreview\(undefined\);/u,
    );
    expect(studio).toMatch(/setImportSource\(value\);\s*setImportPreview\(undefined\);/u);
    // The commit does not read the panel or its target.
    const start = studio.indexOf('const commitImport = async');
    const commit = studio.slice(start, studio.indexOf('\n  };\n', start));
    expect(commit).toContain("mode: 'commit'");
    expect(commit).not.toMatch(/director/iu);
  });

  it('11 — MCP stays at 11 tools; no migration is added by this slice', () => {
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    expect(MCP_TOOL_SPECS.map((s) => s.name).join(' ')).not.toMatch(/director|preview/u);
    // This branch adds no migration: the shipped head is still 040 (041 belongs to M08, PO Q3).
    const migrations = readdirSync(path.join(root, 'packages/persistence/migrations')).filter((m) =>
      /^\d{3}_/u.test(m),
    );
    expect(migrationOwnershipViolations(migrations, ['M09-I1'])).toEqual([]);
    expect(
      migrationOwnershipViolations([...migrations, '044_hypothetical.sql'], ['M09-I1']),
    ).toEqual(['044_hypothetical.sql']);
  });

  /**
   * Transitive reachability: from every wiring surface (barrels, loopback, MCP, apps), follow
   * relative imports and record which M09 engine modules can be reached and through which first
   * non-surface module. I1–I3 use their three application bridges. I4/I5 additionally use the
   * technical builder, selection service, selection repository and shared selection contract.
   */
  const ENGINES =
    /\/(?:director-(?:blueprint|linter|sidecar|intake-service)|material-(?:manifest|planner|consistency|engine-service)|prompt-(?:package|compiler|repair-delta|assist|engine-service)|segment-(?:intelligence(?:-service)?|candidates)|take-comparison|director-decision)(?:\.tsx?)?$/u;
  const SURFACES = [
    /^packages\/[^/]+\/src\/index\.tsx?$/u,
    /^packages\/loopback-transport\//u,
    /^packages\/mcp-contracts\//u,
    /^apps\//u,
  ];
  const walk = (dir: string): string[] =>
    readdirSync(path.join(root, dir)).flatMap((name) => {
      const relative = `${dir}/${name}`;
      if (['node_modules', 'dist', 'dist-web', 'coverage'].includes(name)) return [];
      return statSync(path.join(root, relative)).isDirectory()
        ? walk(relative)
        : /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name)
          ? [relative]
          : [];
    });
  const resolve = (from: string, specifier: string): string | null => {
    if (!specifier.startsWith('.')) return null;
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`])
      if (/\.tsx?$/u.test(candidate))
        try {
          if (statSync(path.join(root, candidate)).isFile()) return candidate;
        } catch {
          // not this candidate
        }
    return null;
  };
  function bridges(graph: Map<string, string[]>): string[] {
    const isSurface = (file: string) => SURFACES.some((s) => s.test(file));
    const isEngine = (file: string) => ENGINES.test(`/${file.replace(/\.tsx?$/u, '')}`);
    const reaches = new Map<string, boolean>();
    const reachesEngine = (file: string, seen = new Set<string>()): boolean => {
      if (isEngine(file)) return true;
      if (reaches.has(file)) return reaches.get(file)!;
      if (seen.has(file)) return false;
      seen.add(file);
      const result = (graph.get(file) ?? []).some((next) => reachesEngine(next, seen));
      reaches.set(file, result);
      return result;
    };
    const found = new Set<string>();
    const visit = (file: string, seen: Set<string>) => {
      for (const next of graph.get(file) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        if (isSurface(next)) visit(next, seen);
        else if (isEngine(next) || reachesEngine(next)) found.add(`${file} -> ${next}`);
      }
    };
    for (const file of graph.keys()) if (isSurface(file)) visit(file, new Set([file]));
    return [...found].sort();
  }

  it('11 — wiring surfaces reach M09 only through the exact shipped bridges (with controls)', () => {
    const files = [...walk('apps'), ...walk('packages')];
    const graph = new Map(
      files.map((file) => [
        file,
        specifiers(read(file))
          .map((s) => resolve(file, s))
          .filter((s): s is string => s !== null),
      ]),
    );
    expect(graph.get('packages/application/src/index.ts')).toContain(SERVICE);
    const allowed = Object.entries({
      // Standalone AI Cut composes evidence extraction, persistence, QC, and cut application.
      'apps/control-plane/src/ai-cut.ts': [
        'packages/adapters/src/ai-cut-storage.ts',
        'packages/adapters/src/ai-cut.ts',
        'packages/adapters/src/studio-ai-qc.ts',
        'packages/application/src/ai-cut-editor.ts',
        'packages/application/src/ai-cut.ts',
        'packages/application/src/studio-ai-qc.ts',
        'packages/contracts/src/ai-cut.ts',
      ],
      // Draft editing uses validated cut operations and the shared QC summaries.
      'apps/control-plane/src/ai-draft-cut.ts': [
        'packages/application/src/ai-draft-cut.ts',
        'packages/application/src/studio-ai-qc.ts',
      ],
      // The coordinator binds production stages and their board and workflow contracts.
      'apps/control-plane/src/production-run-service.ts': [
        'packages/contracts/src/production-board.ts',
      ],
      // Assembly validates take ranges and invokes the existing cut editor and draft builder.
      'apps/control-plane/src/production/assembly.ts': [
        'packages/application/src/ai-cut-editor.ts',
        'packages/application/src/ai-draft-cut.ts',
        'packages/contracts/src/production-run.ts',
      ],
      // The brief worker shares the supplier job log and filtering adapter.
      'apps/control-plane/src/production/brief-job.ts': [
        'packages/adapters/src/supplier-cli/prompt-assist-storage.ts',
      ],
      // Cut proposals use the shared editor contract, diagnostic job port, and workflow receipt.
      'apps/control-plane/src/production/cut-proposal.ts': [
        'packages/contracts/src/ai-cut.ts',
        'packages/contracts/src/studio-prompt-assist.ts',
        'packages/contracts/src/workflow-runtime.ts',
        'packages/domain/src/ai-cut.ts',
      ],
      // Generation status maps job progress to production item state.
      'apps/control-plane/src/production/generation-status.ts': [
        'packages/contracts/src/production-run.ts',
      ],
      // Job configuration validates the production item and quote contract.
      'apps/control-plane/src/production/job-config.ts': [
        'packages/contracts/src/production-run.ts',
      ],
      // Planning invokes the staged prompt assistant and records supplier manifests and job diagnostics.
      'apps/control-plane/src/production/planning.ts': [
        'packages/adapters/src/supplier-cli/outbound-manifest.ts',
        'packages/adapters/src/supplier-cli/prompt-assist-storage.ts',
        'packages/application/src/studio-prompt-assist.ts',
        'packages/contracts/src/production-run.ts',
        'packages/contracts/src/studio-prompt-assist.ts',
      ],
      // Production QC reuses Studio QC, its staging manifest and diagnostics, and records workflow findings.
      'apps/control-plane/src/production/quality.ts': [
        'packages/adapters/src/studio-ai-qc.ts',
        'packages/adapters/src/supplier-cli/outbound-manifest.ts',
        'packages/application/src/studio-ai-qc-brief.ts',
        'packages/application/src/studio-ai-qc.ts',
        'packages/contracts/src/studio-ai-qc.ts',
        'packages/contracts/src/studio-prompt-assist.ts',
        'packages/contracts/src/workflow-runtime.ts',
        'packages/domain/src/production-run.ts',
      ],
      // Repair compiles the current prompt package and logs staged inputs on the shared supplier path.
      'apps/control-plane/src/production/repair.ts': [
        'packages/adapters/src/supplier-cli/outbound-manifest.ts',
        'packages/application/src/prompt-engine-service.ts',
        'packages/contracts/src/prompt-package.ts',
        'packages/contracts/src/studio-prompt-assist.ts',
      ],
      // Reports read the pinned production run and its public receipt shapes.
      'apps/control-plane/src/production/report.ts': ['packages/contracts/src/production-run.ts'],
      // Runtime composes workflow supervision, local QC probes, and draft editing.
      'apps/control-plane/src/runtime.ts': [
        'packages/adapters/src/media-tooling.ts',
        'packages/adapters/src/media-tooling/qc-probes.ts',
        'packages/application/src/ai-draft-cut.ts',
        'packages/application/src/workflow-runtime-service.ts',
        'packages/application/src/workflow-runtime-supervisor.ts',
        'packages/contracts/src/workflow-runtime.ts',
      ],
      // Standalone QC composes the shared service, local evidence adapter, and diagnostic storage.
      'apps/control-plane/src/studio-ai-qc.ts': [
        'packages/adapters/src/studio-ai-qc-storage.ts',
        'packages/adapters/src/studio-ai-qc.ts',
        'packages/application/src/studio-ai-qc.ts',
      ],
      // Standalone assist composes local evidence, QC, job logs, and the preset lesson ledger.
      'apps/control-plane/src/studio-prompt-assist.ts': [
        'packages/adapters/src/studio-ai-qc.ts',
        'packages/adapters/src/studio-prompt-evidence.ts',
        'packages/adapters/src/supplier-cli/prompt-assist-storage.ts',
        'packages/adapters/src/supplier-cli/prompt-lesson-ledger.ts',
        'packages/application/src/studio-ai-qc.ts',
        'packages/application/src/studio-prompt-assist.ts',
        'packages/contracts/src/studio-prompt-assist.ts',
      ],
      // ApplicationService exposes the shipped director, prompt, QC, and workflow operations and contracts.
      'packages/application/src/index.ts': [
        'packages/application/src/ai-draft-cut.ts',
        'packages/application/src/current-shot-prompt.ts',
        'packages/application/src/director-preview-service.ts',
        'packages/application/src/director-shot-proposal-service.ts',
        'packages/application/src/director-source-service.ts',
        'packages/application/src/studio-segment-intelligence-service.ts',
        'packages/application/src/technical-qc-request-service.ts',
        'packages/contracts/src/prompt-package.ts',
        'packages/contracts/src/studio-ai-qc.ts',
        'packages/contracts/src/studio-prompt-assist.ts',
        'packages/contracts/src/workflow-runtime.ts',
      ],
      // The authenticated browser client encodes the shipped cut, QC, and prompt operations.
      'packages/loopback-transport/src/browser-client/index.ts': [
        'packages/contracts/src/ai-cut.ts',
      ],
      // The Studio facade exposes named production, cut, QC, and prompt helpers and view types.
      'packages/loopback-transport/src/contracts/studio-production.ts': [
        'packages/contracts/src/ai-cut.ts',
        'packages/contracts/src/production-board.ts',
        'packages/contracts/src/production-run.ts',
        'packages/contracts/src/studio-ai-qc.ts',
        'packages/contracts/src/studio-prompt-assist.ts',
        'packages/domain/src/studio-ai-qc.ts',
      ],
      // SQLite composition owns production assembly, workflow, segment intelligence, and QC reads.
      'packages/persistence/src/index.ts': [
        'packages/contracts/src/studio-segment-intelligence.ts',
        'packages/contracts/src/workflow-runtime.ts',
        'packages/domain/src/production-run.ts',
        'packages/persistence/src/production-assembly.ts',
        'packages/persistence/src/segment-intelligence-repository.ts',
        'packages/persistence/src/studio-ai-qc.ts',
        'packages/persistence/src/workflow-runtime-repository.ts',
      ],
    })
      .flatMap(([surface, targets]) => targets.map((target) => surface + ' -> ' + target))
      .sort();
    expect(bridges(graph)).toEqual(allowed);
    // An extra bridge is rejected even on each allowlisted surface.
    for (const surface of new Set(allowed.map((bridge) => bridge.split(' -> ')[0]!))) {
      const control = new Map(graph);
      control.set(surface!, [
        ...(graph.get(surface!) ?? []),
        'packages/application/src/unlisted-pilot-service.ts',
      ]);
      control.set('packages/application/src/unlisted-pilot-service.ts', [
        'packages/domain/src/segment-candidates.ts',
      ]);
      expect(
        bridges(control).filter((b) => !allowed.includes(b)),
        surface,
      ).toEqual([`${surface} -> packages/application/src/unlisted-pilot-service.ts`]);
    }
    // The preview service itself still cannot reach M09D.
    const service = graph.get(SERVICE) ?? [];
    expect(service.some((f) => /segment-|take-comparison|director-decision/u.test(f))).toBe(false);
    // Control 1: an app importing an engine service directly is a second, unlisted bridge.
    const direct = new Map(graph);
    direct.set('apps/mcp-server/src/server.ts', [
      ...(graph.get('apps/mcp-server/src/server.ts') ?? []),
      'packages/application/src/prompt-engine-service.ts',
    ]);
    expect(bridges(direct)).toContain(
      'apps/mcp-server/src/server.ts -> packages/application/src/prompt-engine-service.ts',
    );
    // Control 2: an indirect module that reaches M09D through a non-surface file is caught too.
    const indirect = new Map(graph);
    indirect.set('packages/application/src/later-service.ts', [
      'packages/application/src/segment-intelligence-service.ts',
    ]);
    indirect.set('packages/loopback-transport/src/server/index.ts', [
      ...(graph.get('packages/loopback-transport/src/server/index.ts') ?? []),
      'packages/application/src/later-service.ts',
    ]);
    expect(bridges(indirect)).toContain(
      'packages/loopback-transport/src/server/index.ts -> packages/application/src/later-service.ts',
    );
  });
});
