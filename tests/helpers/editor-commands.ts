import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { EchooApplication } from '../../packages/application/src/index';
import { SqliteStore, type SqliteStoreOptions } from '../../packages/persistence/src/index';
import type {
  EditorCommand,
  EditorOperation,
  EditorRootCommand,
  TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import { FakeClock } from './runtime';
import {
  editorFixtureDigest as digest,
  editorFixtureProbe,
  emptyEditorDocument,
  multitrackEditorDocument,
} from './editor';

export const editorNow = '2026-10-16T00:00:00.000Z';
export async function commandFixture(options: SqliteStoreOptions = {}, sceneCount = 1) {
  const dir = mkdtempSync(path.join(tmpdir(), 'echoo-editor-command-')),
    dbFile = path.join(dir, 'editor.sqlite');
  let store = new SqliteStore(dbFile, new FakeClock(new Date(editorNow)), {
    editorFixturesForTesting: true,
    ...options,
  });
  let app = new EchooApplication(store);
  const db = new DatabaseSync(dbFile);
  db.exec('PRAGMA foreign_keys=ON');
  const run = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args);
  const project = await app.studioWorkspacesCreate({
    name: 'Synthetic editor commands',
    description: '',
    providerLink: null,
  });
  const content = await app.studioWorkspaceContentsCreate({
    projectId: project.projectId,
    contentDate: '2026-10-16',
    title: 'Commands',
    format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
  });
  const scriptText = JSON.stringify({
    schema_version: 'echoo-script-v1',
    content: { title: 'Commands', summary: '', media_type: 'video' },
    scenes: Array.from({ length: sceneCount }, (_, i) => ({
      order: i + 1,
      duration_sec: 8,
      visual_description: 'Synthetic',
    })),
  });
  const importScript = (strategy: 'append' | 'replace') =>
    app.studioScriptImport({
      mode: 'commit',
      contentId: content.id,
      strategy,
      expectedScriptRevision: store.getKocScript(content.scriptId)!.revision,
      acceptedCharacterIdsBySceneOrder: {},
      sourceText: scriptText,
    });
  await importScript('replace');
  const base = {
    schemaVersion: 1 as const,
    expectedRevision: 0 as const,
    actorKind: 'fixture' as const,
  };
  store.editorCreate(
    {
      ...base,
      commandId: 'workspace',
      id: 'workspace',
      kind: 'workspace',
      projectId: project.projectId,
    },
    'corr',
  );
  store.editorCreate(
    {
      ...base,
      commandId: 'owner',
      id: 'owner',
      kind: 'owner',
      workspaceId: 'workspace',
      contentId: content.id,
      scope: 'shot',
      sceneOrder: 1,
      shotId: null,
    },
    'corr',
  );
  for (const kind of ['video', 'audio'] as const) {
    store.editorImportFixture(
      {
        ...base,
        commandId: `source_${kind}`,
        id: `source_${kind}`,
        kind: 'importFixture',
        workspaceId: 'workspace',
        contentId: content.id,
        importedAssetId: `asset_${kind}`,
        sha256: digest,
        mediaKind: kind,
        mimeType: kind === 'video' ? 'video/mp4' : 'audio/wav',
        sizeBytes: 100,
        originalBasename: 'fixture',
        provenance: { origin: 'synthetic_fixture', fixtureId: 'fixture' },
        probe: editorFixtureProbe(kind),
      },
      'corr',
    );
    store.editorCreate(
      {
        ...base,
        commandId: `segment_${kind}`,
        id: `segment_${kind}`,
        kind: 'segment',
        ownerId: 'owner',
        sourceId: `source_${kind}`,
        probeProfileDigest: digest,
        sha256: digest,
        inPTS: '0',
        outPTS: kind === 'video' ? '300' : '480000',
        timebase: { num: 1, den: kind === 'video' ? 30 : 48000 },
        streams: [0],
      },
      'corr',
    );
  }
  store.editorCreate(
    {
      ...base,
      commandId: 'assembly',
      id: 'assembly',
      kind: 'assembly',
      ownerId: 'owner',
      expectedOwnerRevision: 1,
      title: 'Synthetic cut',
    },
    'corr',
  );
  store.editorCreate(
    {
      ...base,
      commandId: 'timeline',
      id: 'timeline',
      kind: 'timeline',
      assemblyId: 'assembly',
      expectedAssemblyRevision: 1,
      document: emptyEditorDocument(),
    },
    'corr',
  );
  let sequence = 0;
  const head = () => store.editorRead({ kind: 'timeline', id: 'timeline' })!;
  const envelope = (
    operations: EditorOperation[],
    commandId = `command_${++sequence}`,
  ): EditorCommand => ({
    schemaVersion: 1,
    commandId,
    timelineId: 'timeline',
    expectedTimelineRevision: head().revision,
    expectedHistoryCursorId: head().data.history_cursor_id as string | null,
    actorKind: 'fixture',
    operations,
  });
  const command = (operations: EditorOperation[], commandId?: string) =>
    store.editorCommand(envelope(operations, commandId), 'corr');
  const root = (
    input: Omit<EditorRootCommand, 'schemaVersion' | 'commandId' | 'actorKind'> &
      Record<string, unknown>,
  ) =>
    store.editorRootCommand(
      {
        schemaVersion: 1,
        commandId: `root_${++sequence}`,
        actorKind: 'fixture',
        ...input,
      } as EditorRootCommand,
      'corr',
    );
  const snapshot = () =>
    Object.fromEntries(
      (
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all() as { name: string }[]
      ).map(({ name }) => {
        const st = db.prepare(`SELECT * FROM ${name}`);
        st.setReadBigInts(true);
        return [
          name,
          JSON.stringify(st.all(), (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
        ];
      }),
    );
  return {
    dir,
    dbFile,
    db,
    run,
    head,
    envelope,
    command,
    root,
    snapshot,
    content,
    project,
    base,
    importScript,
    get store() {
      return store;
    },
    get app() {
      return app;
    },
    reopen(overrides: SqliteStoreOptions = {}) {
      store.close();
      store = new SqliteStore(dbFile, new FakeClock(new Date(editorNow)), {
        editorFixturesForTesting: true,
        ...options,
        ...overrides,
      });
      app = new EchooApplication(store);
    },
    close() {
      db.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
export type CommandFixture = Awaited<ReturnType<typeof commandFixture>>;
export function coreDocument(count = 0): TimelineDocumentV1 {
  const d = multitrackEditorDocument(Math.max(count, 1));
  d.markers = [];
  d.ducking = [];
  d.transitions = [];
  d.compositionGroups = [];
  d.linkedGroups = [];
  for (const item of [...d.tracks, ...d.clips]) {
    item.audioRole = 'source';
    item.gainDb = 0;
    item.fades = { in: null, out: null };
  }
  for (const c of d.clips) c.linkedGroupId = null;
  d.clips = d.clips.slice(0, count);
  return d;
}
export function insertOperation(c: TimelineDocumentV1['clips'][number]): EditorOperation {
  return { kind: 'insert', clip: c, mode: 'overwrite', rippleTrackIds: [], overwriteClipIds: [] };
}
export function setupOperations(d: TimelineDocumentV1): EditorOperation[] {
  return [
    ...d.tracks.map((track): EditorOperation => ({ kind: 'addTrack', track })),
    ...d.clips.map(insertOperation),
  ];
}
/** Durable synthetic generation records only; no adapter, process or provider is invoked. */
export function seedEditorTake(h: CommandFixture, key: string, shotId: string | null = null) {
  const project = h.project.projectId,
    now = editorNow;
  h.run(
    "INSERT INTO workflow_definitions(id,project_id,contract_version,input_hash,snapshot_json,plan_json,created_at) VALUES (?,?,1,?,'{}','{}',?)",
    `workflow_${key}`,
    project,
    'hash',
    now,
  );
  h.run(
    "INSERT INTO jobs(id,project_id,workflow_id,state,input_hash,input_snapshot_json,cost_estimate_json,fake_scenario,created_at,updated_at) VALUES (?,?,?,'partially_succeeded','hash','{}','{}','success',?,?)",
    `job_${key}`,
    project,
    `workflow_${key}`,
    now,
    now,
  );
  h.run(
    "INSERT INTO runs(id,job_id,attempt_number,state) VALUES (?,?,1,'succeeded')",
    `run_${key}`,
    `job_${key}`,
  );
  h.run(
    "INSERT INTO node_runs(id,run_id,node_id,state) VALUES (?,?,'generate','succeeded')",
    `node_${key}`,
    `run_${key}`,
  );
  h.run(
    "INSERT INTO action_attempts(id,node_run_id,attempt_number,idempotency_key,state,created_at) VALUES (?,?,1,?,'succeeded',?)",
    `attempt_${key}`,
    `node_${key}`,
    key,
    now,
  );
  h.run(
    "INSERT INTO assets(id,project_id,sha256,mime_type,size_bytes,origin,internal_relative_path,job_id,run_id,node_run_id,action_attempt_id,created_at,metadata_json) VALUES (?,?,?,'video/mp4',100,'synthetic_fake','fixture.mp4',?,?,?,?,?,'{}')",
    `take_${key}`,
    project,
    digest,
    `job_${key}`,
    `run_${key}`,
    `node_${key}`,
    `attempt_${key}`,
    now,
  );
  h.run(
    "INSERT INTO provider_executions(id,job_id,idempotency_key,requested_settings_json,applied_settings_json,applied_references_json,authorized_credit_budget,quoted_credits,reserved_credits,state,created_at,updated_at) VALUES (?,?,?,'{}','{}','[]',0,0,0,'completed',?,?)",
    `execution_${key}`,
    `job_${key}`,
    key,
    now,
    now,
  );
  h.run(
    "INSERT INTO provider_results(id,job_id,provider_execution_id,provider_result_id,output_index,asset_id,variant,created_at,updated_at) VALUES (?,?,?,?,1,?,'original',?,?)",
    `result_${key}`,
    `job_${key}`,
    `execution_${key}`,
    `provider_${key}`,
    `take_${key}`,
    now,
    now,
  );
  h.run(
    "INSERT INTO provider_candidates VALUES (?,?,?,1,'completed',?,0,?,'{}',?)",
    `candidate_${key}`,
    `job_${key}`,
    `execution_${key}`,
    `result_${key}`,
    now,
    now,
  );
  h.run(
    "INSERT INTO studio_generation_targets(job_id,target_kind,project_id,content_id,scene_order,character_id,created_at,shot_id) VALUES (?,'content_result',?,?,1,NULL,?,?)",
    `job_${key}`,
    project,
    h.content.id,
    now,
    shotId,
  );
  return `take_${key}`;
}
