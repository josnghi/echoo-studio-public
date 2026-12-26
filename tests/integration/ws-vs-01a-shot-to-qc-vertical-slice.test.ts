import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import net from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRuntime, type EchooRuntime } from '../../apps/control-plane/src/runtime';
import { LiveGoogleFlowWorker } from '../../apps/browser-worker/src/live-worker';
import { ManagedAssetStore } from '../../packages/asset-store/src/index';
import { injectedChromeBroker } from '../helpers/live-ownership';
import * as composition from '../../apps/browser-worker/src/composition';
import * as chrome from '../../apps/browser-worker/src/chrome-composition';
import type { LiveProviderSession } from '../../apps/browser-worker/src/live-session';
import { GOOGLE_FLOW_EXPECTED_SUBMIT } from '../../apps/browser-worker/src/google-flow-surface';
import {
  nextGoogleFlowCandidateVersion,
  seedGoogleFlowLocatorCandidate,
} from '../../apps/browser-worker/src/google-flow-bootstrap';
import { directorIntake } from '../../packages/application/src/director-intake-service';
import { materialEnginePlan } from '../../packages/application/src/material-engine-service';
import {
  promptEngineCompile,
  promptEngineRepair,
} from '../../packages/application/src/prompt-engine-service';
import { WorkflowRunService } from '../../packages/application/src/workflow-runtime-service';
import {
  FfmpegToolchain,
  createSpawnRunner,
  nodeMediaToolingFiles,
} from '../../packages/adapters/src/media-tooling';
import { FfmpegQCProbeAdapter } from '../../packages/adapters/src/media-tooling/qc-probes';
import { StudioEditorRepository } from '../../packages/persistence/src/studio-editor';
import { MCP_TOOL_SPECS, McpToolRouter } from '../../packages/mcp-contracts/src/index';
import {
  ADAPTER_DEFINITE_FAILURE,
  ADAPTER_DEFINITE_SUCCESS,
  LIVE_PROVIDER,
  LIVE_SURFACE,
  LIVE_TARGET_SUBMIT,
  newClientRequestId,
  type GenerationIntent,
} from '../../packages/contracts/src/index';
import {
  WORKFLOW_PROPOSAL_PRODUCERS,
  type EditProposalV1,
  type EditorProbe,
  type TimelineDocumentV1,
} from '../../packages/contracts/src/studio-editor';
import type {
  ProductionScopeRefV1,
  QCFeedbackEnvelopeV1,
  ShotIntentSnapshotRefV1,
} from '../../packages/contracts/src/production-boundary';
import type {
  QCProbeRequest,
  QCProbeResult,
  QCPass0ReportV1,
} from '../../packages/contracts/src/cinematic-qc';
import {
  workflowRunStartV1Schema,
  type WorkflowRunStartV1,
} from '../../packages/contracts/src/workflow-runtime';
import { editorSha256 } from '../../packages/domain/src/editor-canonical';
import { toShotIntentSnapshotRef } from '../../packages/domain/src/director-sidecar';
import {
  parseFfprobeDocument,
  MEDIA_PROBE_PROFILE_DIGEST,
} from '../../packages/domain/src/media-probe';
import { validatePromptPackage } from '../../packages/domain/src/prompt-compiler';
import {
  computeQCAnalysisIdentityDigest,
  computeQCProfileDigest,
  computeQCPass0ReportDigest,
  computeQCCoverageReport,
  planAdaptiveTemporalSampling,
  deriveTechnicalOutcome,
  TechnicalTrimProposalProducer,
  buildTechnicalTrimRepairActionRef,
} from '../../packages/domain/src/cinematic-qc';
import {
  qcFeedbackEnvelopeDigest,
  shotIntentSnapshotDigest,
} from '../../packages/domain/src/production-boundary';
import { workflowManifestDigest } from '../../packages/domain/src/workflow-manifest';
import { FakeClock, RecordingPresenceChannel } from '../helpers/runtime';
import { multitrackEditorDocument } from '../helpers/editor';
import { manifestFixture } from '../helpers/workflow-manifest';
import { workflowConfig } from '../helpers/workflow-runtime-crash-worker';
import { action } from '../fixtures/m09c/envelopes';

// Locally generated H.264 recording: 300 frames, genuine black head [0,15), no network.
// The exact native frame clock was checked against real ffprobe during fixture preparation.
const OFFLINE_MP4_BASE64 =
  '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AAIAAAAAAQAADAAAAAABAAAEAAAAAAEAAAAAAAAAAgAAAgAAAAABAAAEAAAAAAEAABAAAAAAAQAABgAAAAACAAAAAAAAAAMAAAIAAAAAAQAAEAAAAAABAAAGAAAAAAIAAAAAAAAAAwAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAA4AAAAAAQAABgAAAAACAAAAAAAAAAIAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAACAAAEAAAAAAEAABIAAAAAAQAACAAAAAADAAAAAAAAAAMAAAIAAAAAAQAADgAAAAABAAAGAAAAAAIAAAAAAAAAAgAAAgAAAAABAAAIAAAAAAIAAAIAAAAAAQAAFAAAAAABAAAIAAAAAAMAAAAAAAAABAAAAgAAAAABAAAEAAAAAAEAAAYAAAAAAQAAAgAAAAABAAAEAAAAAAEAAAYAAAAAAQAAAgAAAAABAAAQAAAAAAEAAAYAAAAAAgAAAAAAAAADAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAAFAAAAAABAAAIAAAAAAMAAAAAAAAABAAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAgAAAAAAgAAAgAAAAABAAAEAAAAAAEAAA4AAAAAAQAABgAAAAACAAAAAAAAAAIAAAIAAAAAAQAAFAAAAAABAAAIAAAAAAMAAAAAAAAABAAAAgAAAAABAAAGAAAAAAEAAAIAAAAAAQAADgAAAAABAAAGAAAAAAIAAAAAAAAAAgAAAgAAAAABAAAOAAAAAAEAAAYAAAAAAgAAAAAAAAACAAACAAAAAAEAAAQAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAUAAAAAAEAAAgAAAAAAwAAAAAAAAAEAAACAAAAAAEAAA4AAAAAAQAABgAAAAACAAAAAAAAAAIAAAIAAAAAAQAAFAAAAAABAAAIAAAAAAMAAAAAAAAABAAAAgAAAAACAAAEAAAAAAEAABQAAAAAAQAACAAAAAADAAAAAAAAAAQAAAIAAAAAAQAACAAAAAACAAACAAAAAAEAAA4AAAAAAQAABgAAAAACAAAAAAAAAAIAAAIAAAAAAQAACAAAAAACAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAEAAAAAAEAABAAAAAAAQAABgAAAAACAAAAAAAAAAMAAAIAAAAAAQAABAAAAAABAAAOAAAAAAEAAAYAAAAAAgAAAAAAAAACAAACAAAAAAEAABAAAAAAAQAABgAAAAACAAAAAAAAAAMAAAIAAAAAAQAAEAAAAAABAAAGAAAAAAIAAAAAAAAAAwAAAgAAAAACAAAEAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAAEAAAAAABAAAGAAAAAAIAAAAAAAAAAwAAAgAAAAABAAAIAAAAAAIAAAIAAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAEsAAAAAQAABMRzdHN6AAAAAAAAAAAAAAEsAAACyQAAAA0AAAAMAAAADQAAAA0AAAANAAAADQAAAA0AAAANAAAADQAAABIAAAANAAAADQAAAA0AAAANAAABCwAAAA4AAAAMAAAADQAAABYAAAAMAAAADgAAAA0AAAANAAAADQAAAA0AAAANAAAADQAAABUAAAANAAAADQAAAA0AAAAmAAAADQAAAA8AAAAOAAAADQAAAA0AAAANAAAADQAAABcAAAANAAAADQAAAA0AAAANAAABQAAAABIAAAANAAAADQAAAA0AAAANAAAADQAAAA4AAAAOAAAADQAAABIAAAANAAAADQAAACEAAAAQAAAADgAAAA4AAAANAAAADQAAAA4AAAAVAAAADQAAAA0AAAANAAAADQAAABcAAAANAAAADQAAAA0AAAANAAABIgAAAAwAAAAMAAAADQAAAA0AAAANAAAADQAAAA0AAAAWAAAADgAAAA4AAAAOAAAADQAAAA0AAAANAAAAFQAAAA0AAAANAAAADQAAABYAAAAOAAAADQAAAA0AAAANAAAADQAAABsAAAANAAAADgAAAA0AAAAZAAABFAAAABAAAAANAAAADQAAAA4AAAAOAAAADQAAAA0AAAANAAAAFQAAAA0AAAAOAAAADQAAAA0AAAANAAAAEwAAAA0AAAANAAAAGAAAAA0AAAANAAAADQAAAA0AAAANAAAADQAAAA0AAAANAAAAFwAAABgAAAANAAABIwAAAA8AAAAMAAAAEQAAAA0AAAANAAAADQAAAA0AAAANAAAADQAAABIAAAANAAAADQAAAA0AAAAaAAAADQAAAA0AAAANAAAADQAAAA4AAAAOAAAADgAAAA0AAAAWAAAADQAAAA0AAAANAAAAGAAAAA0AAAANAAABBwAAAAwAAAAMAAAADQAAAA0AAAANAAAADQAAABcAAAANAAAADQAAAA0AAAANAAAADQAAAA0AAAANAAAADQAAABMAAAANAAAAFAAAAA0AAAANAAAADQAAAA0AAAANAAAAFgAAAA0AAAANAAAADQAAAA0AAAANAAABJgAAAA4AAAAMAAAADQAAAA0AAAAWAAAADgAAAA0AAAANAAAADQAAAA4AAAAOAAAADgAAAA4AAAAXAAAADQAAAA4AAAAOAAAADQAAAA0AAAAmAAAADgAAAA4AAAAOAAAADgAAAA0AAAAOAAAADgAAAA0AAAAXAAABJAAAABgAAAAMAAAADQAAAA0AAAAOAAAADQAAAA0AAAAOAAAADgAAABoAAAANAAAADgAAABcAAAAOAAAADgAAAA4AAAAOAAAADQAAABwAAAAOAAAADgAAADYAAAAOAAAADgAAAA0AAAAaAAAADgAAAA4AAAANAAABJwAAAA4AAAANAAAADgAAAA4AAAAOAAAADQAAAA0AAAAhAAAAFwAAAA8AAAAOAAAADgAAAA0AAAANAAAAHgAAAA0AAAAOAAAADgAAAA4AAAANAAAADQAAABgAAAAOAAAADgAAAA0AAAAOAAAADgAAAA0AAAAYAAABEQAAAAwAAAAMAAAADQAAAA0AAAAWAAAADQAAAA0AAAANAAAADQAAAA0AAAANAAAAFAAAAA0AAAANAAAAFHN0Y28AAAAAAAAAAQAAADAAAABidWR0YQAAAFptZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAC1pbHN0AAAAJal0b28AAAAdZGF0YQAAAAEAAAAATGF2ZjYzLjEwLjEwMA==';
const OFFLINE_SHA256 = 'cc371902d320f254bbad9e546825de8d6487494857c3c62859b28fecc03515f4';
const OFFLINE_PROBE_RECORDING = {
  streams: [
    {
      index: 0,
      codec_name: 'h264',
      codec_type: 'video',
      width: 32,
      height: 32,
      r_frame_rate: '30/1',
      avg_frame_rate: '30/1',
      time_base: '1/15360',
      start_pts: 0,
      duration_ts: 153600,
    },
  ],
  format: { duration: '10.000000', start_time: '0.000000' },
  frames: Array.from({ length: 300 }, (_, n) => ({
    media_type: 'video',
    stream_index: 0,
    pts: n * 512,
    duration: 512,
    key_frame: [0, 15, 45, 75, 105, 135, 165, 195, 225, 255, 285].includes(n) ? 1 : 0,
  })),
};

const DIRECTOR_NOTE = 'VS01A_PRIVATE_DIRECTOR_41cf';
const REFERENCE_NOTE = 'VS01A_PRIVATE_REFERENCE_5f93';
const model = 'Veo 3.1 - Lite';
const cleanup: Array<() => void | Promise<void>> = [];
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const signal = () => new AbortController().signal;
const base = {
  schemaVersion: 1 as const,
  expectedRevision: 0 as const,
  actorKind: 'person' as const,
};
const commandBase = { schemaVersion: 1 as const, actorKind: 'person' as const };

// A private, unrecognized director annotation stays in the sidecar's lossless director extension.
// It is never copied to the public preview or supplied as generation_notes/subject/action.
function source(duration = 8, shots = 1, variant = 'A', unsorted = false) {
  return `\uFEFF\`\`\`json\n${JSON.stringify({
    schema_version: 'echoo-script-v2',
    content: {
      title: `VS ${variant}`,
      summary: 'One KOC shot',
      media_type: 'video',
      default_aspect_ratio: '9:16',
      target_duration_sec: duration * shots,
    },
    scenes: [
      {
        order: 1,
        title: 'Greeting',
        narrative: 'Hoa waves.',
        character_hints: ['Hoa'],
        reference_requirements: [],
        audio_notes: '',
        shots: Array.from({ length: shots }, (_, index) => ({
          order: unsorted ? shots - index : index + 1,
          duration_sec: duration,
          visual_description: 'Hoa waves.',
          camera: 'Medium shot, static, eye level',
          dialogue: '',
          voice_over: '',
          on_screen_text: '',
          storyboard_prompt: '',
          generation_notes: '',
          director: {
            characters: ['Hoa'],
            intent_flags: ['silent_visual_only'],
            private_note: DIRECTOR_NOTE,
          },
        })),
      },
    ],
  })}\n\`\`\``;
}

beforeEach(() => {
  // Any accidental construction of a real browser/network fallback fails the test immediately.
  vi.spyOn(composition, 'lazyLiveProviderSession').mockImplementation(() => {
    throw Error('LIVE_FALLBACK_FORBIDDEN');
  });
  vi.spyOn(chrome, 'registerChromeBroker').mockImplementation(() => {
    throw Error('CDP_FORBIDDEN');
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw Error('NETWORK_FORBIDDEN');
  });
  vi.spyOn(net, 'connect').mockImplementation(() => {
    throw Error('SOCKET_FORBIDDEN');
  });
});
afterEach(async () => {
  try {
    for (const close of cleanup.splice(0).reverse()) await close();
    expect(composition.lazyLiveProviderSession).not.toHaveBeenCalled();
    expect(chrome.registerChromeBroker).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(net.connect).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});

function replaySession(bytes: Uint8Array) {
  const received: Array<{ prompt: string; settings: unknown; references: unknown }> = [];
  let reject = false;
  const session: LiveProviderSession = {
    async runGeneration(input) {
      received.push({
        prompt: input.prompt,
        settings: input.settings,
        references: input.references?.map((r) => r.intent),
      });
      if (reject)
        return {
          kind: 'rejected',
          outcome: ADAPTER_DEFINITE_FAILURE,
          errorCode: 'OFFLINE_REPLAY_REJECTED',
        };
      await input.onSurfaceReady([]);
      const observation = {
        elementKey: 'flow_submit',
        ...GOOGLE_FLOW_EXPECTED_SUBMIT,
        stableAttributes: { 'aria-disabled': 'false' },
      };
      const probe = {
        probeExact: async () => [observation],
        probeDescriptor: async () => [observation],
      };
      const resolved = await input.resolveSubmit(probe);
      if (!resolved.resolved)
        return { kind: 'unresolved', outcome: ADAPTER_DEFINITE_FAILURE, evidence: resolved };
      await input.beforeConsequentialAction({
        appliedSettings: input.settings!,
        appliedReferences: (input.references ?? []).map((r, n) => ({
          ...r.intent,
          providerAttachmentId: `offline_attachment_${n}`,
        })),
        quotedCredits: 0,
      });
      await input.resolveSubmit(probe);
      await input.onConsequentialActionStarting();
      await input.onProviderLifecycle({ state: 'submitted', elapsedMilliseconds: 1 });
      await input.onReconciliationObservation();
      await input.onProviderLifecycle({ state: 'processing', elapsedMilliseconds: 2 });
      await input.onProviderLifecycle({ state: 'completed', elapsedMilliseconds: 3 });
      const providerResultId = 'fe_id_12345678-1234-4234-8234-123456789abc';
      return {
        kind: 'batch',
        outcome: ADAPTER_DEFINITE_SUCCESS,
        batchOutcome: 'completed',
        accepted: true,
        candidates: [
          {
            ordinal: 1,
            disposition: 'completed',
            providerResultId,
            failureCopy: null,
            pageSessionOrdinal: 0,
          },
        ],
        outputs: [
          {
            candidateOrdinal: 1,
            providerResultId,
            bytes,
            mimeType: 'video/mp4',
            canonicalMediaUrl: null,
          },
        ],
        diagnosticKey: 'flow.compose.result:outcome=completed',
      };
    },
  };
  return {
    session,
    received,
    reject: () => {
      reject = true;
    },
  };
}

type FixtureOptions = {
  unsorted?: boolean;
  shotIndex?: number;
  shots?: number;
  legacy?: boolean;
  rollback?: boolean;
  replace?: boolean;
  media?: {
    bytes: Uint8Array;
    probe: EditorProbe;
    directory: string;
    tools: FfmpegToolchain;
    adapter: FfmpegQCProbeAdapter;
  };
};

async function fixture(options: FixtureOptions = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'echoo-vs01a-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const stateRoot = path.join(root, 'state'),
    assetRoot = path.join(root, 'assets');
  const bytes = options.media?.bytes ?? Buffer.from(OFFLINE_MP4_BASE64, 'base64');
  if (!options.media) expect(hash(bytes)).toBe(OFFLINE_SHA256);
  const replay = replaySession(bytes),
    clock = new FakeClock(new Date('2026-11-03T00:00:00Z')),
    presence = new RecordingPresenceChannel();
  const runtimeOptions = {
    stateRoot,
    assetRoot,
    clock,
    presenceChannel: presence,
    liveExecution: { enabled: true, session: replay.session },
  };
  for (const dir of [stateRoot, assetRoot]) {
    expect(path.dirname(dir)).toBe(root);
    expect(dir).not.toMatch(/\.echoo-data|LOCALAPPDATA/iu);
  }
  expect(runtimeOptions.liveExecution).not.toHaveProperty('chromeDebugPort');
  expect(runtimeOptions.liveExecution).not.toHaveProperty('composeUrl');
  let runtime: EchooRuntime = createRuntime(runtimeOptions);
  cleanup.push(async () => {
    await runtime.close();
  });
  expect(runtime.browserWorker).toBeUndefined();
  expect(runtime.browserSupervisor).toBeUndefined();
  const databasePath = path.join(stateRoot, 'echoo-studio.sqlite');
  let db = new DatabaseSync(databasePath);
  cleanup.push(() => db.close());
  const row = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args)!;
  const rows = (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).all(...args);
  const app = runtime.application;
  const project = await app.studioWorkspacesCreate({
    name: 'VS01A',
    description: '',
    providerLink: {
      providerId: 'google_flow',
      value: 'https://labs.google/fx/tools/flow/project/12345678-1234-4234-8234-123456789abc',
    },
  });
  const character = await app.studioCharactersCreate({
    projectId: project.projectId,
    name: 'Hoa',
    invariantTraits: 'Black hair',
    mimeType: 'image/png',
    bytesBase64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'),
  });
  const ref = (await app.kocReferencesGet(character.canonicalReferenceId))!;
  await app.kocReferencesUpdate({
    referenceId: ref.id,
    expectedRevision: ref.revision,
    profileId: ref.profileId,
    label: ref.label,
    kind: ref.kind,
    notes: REFERENCE_NOTE,
    orchestratorVisibility: 'private',
  });
  const reference = (await app.kocReferencesGet(ref.id))!;
  const content = await app.studioWorkspaceContentsCreate({
    projectId: project.projectId,
    contentDate: '2026-11-03',
    title: 'Slice',
    format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
  });
  const providers = await app.providerCapabilitiesList();
  // Migration 032 requires a durable infrastructure lease even for injected sessions. The
  // existing engine-test broker uses a synthetic resource and a connection port that throws;
  // it cannot attach to Chrome or open CDP. No runtime chromeDebugPort/composeUrl is configured.
  runtime.liveWorker = new LiveGoogleFlowWorker(
    runtime.store,
    new ManagedAssetStore(assetRoot),
    replay.session,
    { cdpBroker: injectedChromeBroker(runtime.store), providerCapability: providers[0]! },
  );
  const intake = (text: string) =>
    directorIntake(text, { characters: [character], providers, existingSceneCount: 0 });
  const initialText = source(8, options.shots ?? 1, 'A', options.unsorted ?? false),
    original = intake(initialText);
  const importFields = (text: string, strategy: 'replace' | 'append' = 'replace') => {
    const { preview } = intake(text),
      script = runtime.store.getKocScript(content.scriptId)!;
    return {
      contentId: content.id,
      scriptId: script.id,
      expectedScriptRevision: script.revision,
      strategy,
      title: preview.title,
      summary: preview.summary,
      scenes: preview.scenes,
      acceptedCharacterIdsBySceneOrder: { '1': [character.id] },
    };
  };
  const importText = async (text: string, strategy: 'replace' | 'append' = 'replace') => {
    const fields = importFields(text, strategy);
    return runtime.application.studioScriptImport({
      mode: 'commit',
      contentId: content.id,
      sourceText: text,
      strategy,
      expectedScriptRevision: fields.expectedScriptRevision,
      acceptedCharacterIdsBySceneOrder: fields.acceptedCharacterIdsBySceneOrder,
    });
  };
  if (options.rollback) {
    const before = runtime.store.getKocScript(content.scriptId);
    await expect(
      app.studioScriptImport({
        mode: 'commit',
        contentId: content.id,
        sourceText: initialText,
        strategy: 'replace',
        expectedScriptRevision: 999,
        acceptedCharacterIdsBySceneOrder: { '1': [character.id] },
      }),
    ).rejects.toMatchObject({ code: 'KOC_SCRIPT_REVISION_CONFLICT' });
    expect(() =>
      runtime.store.importStudioScript(
        { ...importFields(initialText), sourceText: source(7) },
        'spoof',
      ),
    ).toThrow(expect.objectContaining({ code: 'STUDIO_SCRIPT_IMPORT_INVALID' }));
    expect(runtime.store.getKocScript(content.scriptId)).toEqual(before);
    expect(
      row(
        "SELECT count(*) n FROM audit_events WHERE operation='studio_script_import_shot_specs' AND subject_id=?",
        content.id,
      ).n,
    ).toBe(0);
    expect(runtime.store.listStudioShots(content.id, 1)).toEqual([]);
    const semanticFields = {
      content: ['title', 'summary'],
      scene: ['title', 'narrative', 'audio_notes'],
      shot: [
        'visual_description',
        'camera',
        'dialogue',
        'voice_over',
        'on_screen_text',
        'storyboard_prompt',
        'generation_notes',
      ],
    };
    for (const [level, keys] of Object.entries(semanticFields)) {
      for (const key of keys) {
        const changed = JSON.parse(
          initialText.slice(initialText.indexOf('{'), initialText.lastIndexOf('}') + 1),
        ) as {
          content: Record<string, unknown>;
          scenes: Array<Record<string, unknown> & { shots: Array<Record<string, unknown>> }>;
        };
        const scene = changed.scenes[0];
        const shot = scene?.shots[0];
        if (!scene || !shot) throw Error('Expected the semantic control source shot');
        const target = level === 'content' ? changed.content : level === 'scene' ? scene : shot;
        target[key] = 'Different semantic value';
        expect(() =>
          runtime.store.importStudioScript(
            { ...importFields(initialText), sourceText: JSON.stringify(changed) },
            'spoof',
          ),
        ).toThrow(expect.objectContaining({ code: 'STUDIO_SCRIPT_IMPORT_INVALID' }));
        expect(runtime.store.getKocScript(content.scriptId)).toEqual(before);
        expect(
          row(
            "SELECT count(*) n FROM audit_events WHERE operation='studio_script_import_shot_specs' AND subject_id=?",
            content.id,
          ).n,
        ).toBe(0);
        expect(runtime.store.listStudioShots(content.id, 1)).toEqual([]);
      }
    }
  }
  if (options.legacy) runtime.store.importStudioScript(importFields(initialText), 'legacy');
  else await importText(initialText);
  const text = options.replace ? source(8, options.shots ?? 1, 'replacement') : initialText;
  if (options.replace) await importText(text);
  const { sidecar, preview } = intake(text);
  const shotIndex = options.shotIndex ?? 0;
  const shot = runtime.store.listStudioShots(content.id, 1)[shotIndex]!;
  const spec = sidecar.scenes[0]!.shots.find((s) => s.shotOrder === shot.shotOrder)!;
  const catalogInput = {
    projectId: project.projectId,
    libraryComplete: true,
    characters: [character],
    references: [reference],
    library: await app.studioProjectLibraryList(project.projectId),
  };
  const planFor = (blueprint: typeof sidecar) =>
    materialEnginePlan(blueprint, catalogInput, {
      fit: { providers, providerId: 'google_flow', model, mediaType: 'video' },
    });
  const planned = planFor(sidecar);
  const scope: ProductionScopeRefV1 = {
    schemaVersion: 1,
    workspaceId: 'vs_workspace',
    projectId: project.projectId,
    contentId: content.id,
    scopeKind: 'shot',
    sceneOrder: 1,
    shotId: shot.shotId,
    takeAssetId: null,
    assemblyId: null,
    contentRevision: runtime.store.getStudioContent(content.id)!.revision,
    scriptRevision: runtime.store.getKocScript(content.scriptId)!.revision,
  };
  const compile = (blueprint: typeof sidecar, material = planFor(blueprint)) =>
    promptEngineCompile(
      blueprint,
      { ...material, fits: material.fits! },
      {
        providers,
        target: { providerId: 'google_flow', model, targetKind: 'shot_video', aspectRatio: '9:16' },
        characters: [character],
        references: [reference],
        snapshots: Object.fromEntries(
          blueprint.scenes.flatMap((s) =>
            s.shots.map((v) => [v.shotSpecId, { scope, fps: 30 as const }]),
          ),
        ),
      },
    );
  const compiled = compile(sidecar, planned);
  expect(compiled.refusals).toEqual([]);
  const pkg = validatePromptPackage(
    compiled.packages.find((p) => p.lineage.shotSpecId === spec.shotSpecId)!,
  );
  const intentSnapshot = toShotIntentSnapshotRef(spec, scope, { aspectRatio: '9:16', fps: 30 });
  const draft = await app.studioGenerationDraftSave({
    contentId: content.id,
    sceneOrder: 1,
    shotId: shot.shotId,
    targetKind: 'content_result',
    expectedRevision: 0,
    configuration: {
      providerId: 'google_flow',
      model,
      aspect: '9:16',
      resolution: '720p',
      duration: '8s',
      batchCount: 1,
      budget: 40,
      promptOverride: pkg.renderedText,
      pickedReferenceKeys: [],
      detachedKeys: [],
    },
  });
  const intent: GenerationIntent = {
    prompt: pkg.renderedText,
    settings: {
      mediaType: 'video',
      model,
      duration: '8s',
      aspectRatio: '9:16',
      resolution: '720p',
      batchCount: 1,
    },
    references: [
      {
        kind: 'local_managed_asset',
        referenceId: reference.id,
        referenceRevision: reference.revision,
        sha256: reference.assetSha256,
        mediaType: 'image',
        role: 'reference',
      },
    ],
    outputDelivery: 'provider_original',
    authorizedCreditBudget: 40,
  };
  expect(pkg.referenceBindings.map((b) => b.sha256)).toContain(reference.assetSha256);
  const preflight = await app.preflightRun(content.scriptId);
  expect(preflight.verdict).toBe('ready');
  const script = runtime.store.getKocScript(content.scriptId)!;
  const requestApproval = await app.approvalsPrepare({
    scriptId: script.id,
    kind: 'live_google_flow',
    summary: {
      scriptRevision: script.revision,
      profileRevision: preflight.profileRevision,
      sceneCount: script.scenes.length,
      referenceCount: intent.references.length,
      capabilityCount: preflight.requiredCapabilities.length,
      estimatedCredits: preflight.estimatedCredits,
      preflightVerdict: preflight.verdict,
      preflightReportId: preflight.id,
    },
    generationIntent: intent,
  });
  const challenge = await runtime.decisions.presenceChallengeCreate({
    purpose: 'approval_decision',
    subjectId: requestApproval.id,
    subjectRevision: requestApproval.revision,
    decision: 'approve',
  });
  const approval = await runtime.decisions.approvalsDecide({
    requestId: requestApproval.id,
    expectedRevision: requestApproval.revision,
    decision: 'approve',
    note: '',
    presence: { proofId: challenge.proofId, code: presence.codeFor(challenge.proofId) },
  });
  expect(approval.state).toBe('approved');
  const enqueueInput = {
    scriptId: script.id,
    approvalRequestId: approval.id,
    clientRequestId: newClientRequestId(),
    intent,
    studioTarget: {
      kind: 'content_result' as const,
      projectId: project.projectId,
      contentId: content.id,
      sceneOrder: 1,
      shotId: shot.shotId,
      expectedShotContentRevision: shot.contentRevision,
    },
  };
  const promote = () => {
    const version = nextGoogleFlowCandidateVersion(runtime.store);
    seedGoogleFlowLocatorCandidate(runtime.store, version);
    for (const [fixtureKey, controlKind, selectedElementKey] of [
      ['observed_compose', 'positive', 'flow_submit'],
      ['observed_ambiguous', 'negative', null],
    ] as const)
      runtime.store.recordLocatorRegression({
        provider: LIVE_PROVIDER,
        surface: LIVE_SURFACE,
        targetKey: LIVE_TARGET_SUBMIT,
        candidateVersion: version,
        fixtureKey,
        controlKind,
        intendedElementKey: 'flow_submit',
        selectedElementKey,
      });
    runtime.store.promoteLocator({
      provider: LIVE_PROVIDER,
      surface: LIVE_SURFACE,
      targetKey: LIVE_TARGET_SUBMIT,
      version,
      correlationId: 'vs_promote',
    });
  };
  const acquire = async () => {
    promote();
    const job = await runtime.live!.liveJobsEnqueue(enqueueInput, { origin: 'studio' });
    expect(await runtime.liveWorker!.processOne()).toBe(true);
    return job;
  };
  const job = await acquire();
  expect((await app.jobsGetStatus(job.id))!.state).toBe('succeeded');
  const result = runtime.store.listProviderResults(job.id)[0]!;
  const asset = runtime.store.getAsset(result.assetId!)!;
  expect(asset.origin).toBe('live_provider');
  expect(asset.sha256).toBe(hash(bytes));
  const parsedProbe = options.media
    ? null
    : parseFfprobeDocument(OFFLINE_PROBE_RECORDING, {
        profileDigest: MEDIA_PROBE_PROFILE_DIGEST,
        toolDigest: 'c'.repeat(64),
      });
  if (parsedProbe) expect(parsedProbe.status).toBe('supported');
  const probe = options.media?.probe ?? parsedProbe!.probe!;
  const store = runtime.store;
  store.editorCreate(
    {
      ...base,
      commandId: 'vs_workspace',
      id: 'vs_workspace',
      kind: 'workspace',
      projectId: project.projectId,
    },
    'vs',
  );
  store.editorCreate(
    {
      ...base,
      commandId: 'vs_owner',
      id: 'vs_owner',
      kind: 'owner',
      workspaceId: 'vs_workspace',
      contentId: content.id,
      scope: 'shot',
      sceneOrder: 1,
      shotId: shot.shotId,
    },
    'vs',
  );
  store.editorRegisterProbedSource(
    {
      ...base,
      commandId: 'vs_source',
      id: 'vs_source',
      kind: 'generatedSource',
      workspaceId: 'vs_workspace',
      ownerId: 'vs_owner',
      assetId: asset.id,
      sha256: asset.sha256,
      probe,
    },
    'vs',
  );
  store.editorCreate(
    {
      ...base,
      commandId: 'vs_segment',
      id: 'vs_segment',
      kind: 'segment',
      ownerId: 'vs_owner',
      sourceId: 'vs_source',
      probeProfileDigest: probe.profileDigest,
      sha256: asset.sha256,
      inPTS: '0',
      outPTS: '300',
      timebase: { num: 1, den: 30 },
      streams: [0],
    },
    'vs',
  );
  store.editorCreate(
    {
      ...base,
      commandId: 'vs_assembly',
      id: 'vs_assembly',
      kind: 'assembly',
      ownerId: 'vs_owner',
      expectedOwnerRevision: 1,
      title: 'VS take cut',
    },
    'vs',
  );
  const document = multitrackEditorDocument(1);
  document.tracks = document.tracks.slice(0, 1);
  document.clips[0]!.segmentId = 'vs_segment';
  document.clips[0]!.sourceOutPTS = '300';
  document.clips[0]!.durationFrames = '300';
  store.editorCreate(
    {
      ...base,
      commandId: 'vs_timeline',
      id: 'vs_timeline',
      kind: 'timeline',
      assemblyId: 'vs_assembly',
      expectedAssemblyRevision: 1,
      document: { ...document, tracks: [], clips: [] },
    },
    'vs',
  );
  store.editorCommand(
    {
      ...commandBase,
      commandId: 'vs_insert',
      timelineId: 'vs_timeline',
      expectedTimelineRevision: 1,
      expectedHistoryCursorId: null,
      operations: [
        { kind: 'addTrack', track: document.tracks[0]! },
        {
          kind: 'insert',
          clip: document.clips[0]!,
          mode: 'overwrite',
          rippleTrackIds: [],
          overwriteClipIds: [],
        },
      ],
    },
    'vs',
  );
  store.editorRootCommand(
    {
      ...commandBase,
      commandId: 'vs_activate',
      kind: 'setActiveAssembly',
      ownerId: 'vs_owner',
      expectedOwnerRevision: 1,
      assemblyId: 'vs_assembly',
      expectedAssemblyRevision: 1,
    },
    'vs',
  );
  let probes = 0;
  function composeWorkflow() {
    const editor = new StudioEditorRepository(
      db,
      runtime.store,
      () => {
        throw Error('READ_ONLY_BINDING');
      },
      () => clock.now().toISOString(),
    );
    const binding = editor.proposalSourceBinding('vs_segment', 1);
    const port = runtime.store.workflowRepository({
      verifyEvidenceArtifact: (e) => {
        const stored = runtime.store.getAssetStorage(e.assetId);
        if (!stored) return false;
        const actual = readFileSync(path.join(assetRoot, stored.internalRelativePath));
        return actual.length === e.sizeBytes && hash(actual) === e.sha256;
      },
    });
    runtime.workflow = new WorkflowRunService(
      port,
      {
        resolveProbe: async (item, abort): Promise<QCProbeRequest> => {
          const stored = runtime.store.getAssetStorage(item.asset.assetId)!;
          const file = path.join(assetRoot, stored.internalRelativePath);
          expect(hash(readFileSync(file))).toBe(item.asset.sha256);
          if (options.media)
            expect((await options.media.tools.verify(options.media.directory)).toolDigest).toBe(
              item.identity.toolDigest,
            );
          const pinned = runtime.store.workflowSourceProbe(item.identity);
          return {
            directory: options.media?.directory ?? 'offline-recorded',
            absoluteMediaPath: file,
            managedRoot: assetRoot,
            asset: item.asset,
            clipRange: item.clipRange,
            config: item.config,
            expectedToolDigest: item.identity.toolDigest,
            expectedWidth: pinned.streams[0]!.width!,
            expectedHeight: pinned.streams[0]!.height!,
            hasVideo: true,
            hasAudio: pinned.streams.some((s) => s.kind === 'audio'),
            sourceProbe: pinned,
            ...(abort ? { signal: abort } : {}),
          };
        },
      },
      {
        probe: async (p): Promise<QCProbeResult> => {
          probes++;
          if (options.media) return options.media.adapter.probe(p);
          return {
            findings: [
              {
                findingId: 'head',
                kind: 'black_segment',
                detector: 'blackdetect',
                inPTS: '0',
                outPTS: '7680',
                timebase: p.clipRange.timebase,
                severity: 'FAIL',
                metrics: {},
              },
            ],
            ebur128: null,
            cropBox: {
              x: 0,
              y: 0,
              width: probe.streams[0]!.width!,
              height: probe.streams[0]!.height!,
            },
            inspected: [p.clipRange],
            evidence: [
              {
                evidenceId: 'offline_full_motion',
                assetId: asset.id,
                sha256: asset.sha256,
                sizeBytes: bytes.length,
                sourceRange: p.clipRange,
                coverage: 'full_motion',
                detectorName: 'ffmpeg_signal_v1',
                detectorVersion: 2,
              },
            ],
            isSimulatedFixture: true,
          };
        },
      },
      clock,
    );
    return { port, binding };
  }
  let composed = composeWorkflow();
  const request = (): WorkflowRunStartV1 => {
    const currentContent = runtime.store.getStudioContent(content.id)!,
      currentScript = runtime.store.getKocScript(content.scriptId)!;
    const currentShot = runtime.store.getStudioShot(shot.shotId)!;
    const freshScope = {
      ...scope,
      contentRevision: currentContent.revision,
      scriptRevision: currentScript.revision,
    };
    const snap = toShotIntentSnapshotRef(spec, freshScope, { aspectRatio: '9:16', fps: 30 });
    const head = runtime.store.editorRead({ kind: 'timeline', id: 'vs_timeline' })!;
    const currentDocument = head.data.document as TimelineDocumentV1;
    const assembly = runtime.store.editorRead({ kind: 'assembly', id: 'vs_assembly' })!;
    const m = manifestFixture('review');
    m.steps = m.steps.slice(0, 2);
    m.workspaceId = scope.workspaceId;
    m.projectId = project.projectId;
    m.contentId = content.id;
    m.scope.orderedOwnerIds = ['vs_owner'];
    m.scope.orderedSourceIds = ['vs_source'];
    m.inputSnapshot.contentRevision = currentContent.revision;
    m.inputSnapshot.scriptRevision = currentScript.revision;
    m.inputSnapshot.shotChoiceRevisions = [];
    const fields = {
      durationSeconds: currentShot.durationSeconds,
      visualDescription: currentShot.visualDescription,
      dialogue: currentShot.dialogue,
    };
    m.inputSnapshot.shotSpecs = [
      {
        ownerId: 'vs_owner',
        shotSpecRevision: currentShot.contentRevision,
        scriptRevision: currentScript.revision,
        snapshot: fields,
        snapshotDigest: editorSha256(fields),
      },
    ];
    m.inputSnapshot.sources = [
      {
        sourceId: 'vs_source',
        sourceKind: 'generated_take',
        assetId: asset.id,
        sha256: asset.sha256,
        probeDigest: probe.resultDigest,
      },
    ];
    m.inputSnapshot.segments = [
      { segmentId: 'vs_segment', revision: 1, digest: editorSha256(composed.binding) },
    ];
    m.inputSnapshot.assemblies = [
      {
        assemblyId: 'vs_assembly',
        revision: assembly.revision,
        timelineId: 'vs_timeline',
        timelineRevision: head.revision,
        documentDigest: editorSha256(currentDocument),
      },
    ];
    m.inputSnapshot.orderDigest = editorSha256({
      orderedOwnerIds: m.scope.orderedOwnerIds,
      orderedSourceIds: m.scope.orderedSourceIds,
    });
    m.executionPolicy.maxLocalConcurrency = 1;
    const profileDigest = computeQCProfileDigest(workflowConfig);
    m.profiles.technicalAnalysis = { id: 'vs_profile', version: 1, digest: profileDigest };
    m.profiles.trim.digest = profileDigest;
    const video = probe.streams.find((s) => s.kind === 'video')!;
    for (const step of m.steps) {
      step.parameters =
        step.kind === 'technical_analysis'
          ? {
              profileDigest,
              toolDigest: probe.toolDigest,
              range: { inPTS: '0', outPTS: video.endPTS! },
            }
          : { profileDigest };
      for (const b of step.inputBindings)
        if (b.from.kind === 'snapshot')
          b.from.ids = [b.type === 'source' ? 'vs_source' : 'vs_assembly'];
    }
    m.manifestDigest = workflowManifestDigest(m);
    const identityBody = {
      identityId: 'vs_identity',
      workspaceId: scope.workspaceId,
      sourceId: 'vs_source',
      assetId: asset.id,
      assetSha256: asset.sha256,
      probeDigest: probe.resultDigest,
      scope: freshScope,
      intentSnapshotDigest: snap.intentDigest,
      evaluationScope: 'shot_clip' as const,
      profileId: 'vs_profile',
      profileVersion: 1,
      profileDigest,
      toolDigest: probe.toolDigest,
    };
    return {
      schemaVersion: 1,
      clientRequestId: randomUUID(),
      manifest: m,
      executionInput: {
        schemaVersion: 1,
        items: [
          {
            itemId: 'vs_item',
            ownerId: 'vs_owner',
            sourceId: 'vs_source',
            stepIds: m.steps.map((s) => s.stepId),
            identity: {
              ...identityBody,
              identityDigest: computeQCAnalysisIdentityDigest(identityBody),
            },
            intent: snap,
            asset: {
              schemaVersion: 1,
              assetId: asset.id,
              sha256: asset.sha256,
              assetRole: 'generated_take',
              mimeType: 'video/mp4',
              sizeBytes: bytes.length,
              probeDigest: probe.resultDigest,
            },
            clipRange: {
              sourceId: 'vs_source',
              inPTS: '0',
              outPTS: video.endPTS!,
              timebase: video.timebase,
            },
            config: workflowConfig,
            target: {
              contentId: content.id,
              assemblyId: 'vs_assembly',
              assemblyRevision: assembly.revision,
              timelineId: 'vs_timeline',
              timelineRevision: head.revision,
              documentDigest: editorSha256(currentDocument),
              document: currentDocument,
            },
            sourceBindings: [composed.binding],
            clipId: 'clip_0',
            segmentTimebase: { num: 1, den: 30 },
            requiredDuration: { frames: '240', fps: { num: 30, den: 1 } },
          },
        ],
      },
    };
  };
  return {
    root,
    stateRoot,
    assetRoot,
    clock,
    presence,
    row,
    rows,
    project,
    character,
    content,
    shot,
    spec,
    sidecar,
    original,
    preview,
    planned,
    pkg,
    draft,
    intentSnapshot,
    intent,
    approval,
    job,
    asset,
    probe,
    bytes,
    replay,
    enqueueInput,
    importFields,
    importText,
    intake,
    planFor,
    compile,
    request,
    get runtime() {
      return runtime;
    },
    get db() {
      return db;
    },
    get port() {
      return composed.port;
    },
    get probes() {
      return probes;
    },
    head: () => runtime.store.editorRead({ kind: 'timeline', id: 'vs_timeline' })!,
    async reopen() {
      db.close();
      await runtime.close();
      runtime = createRuntime(runtimeOptions);
      db = new DatabaseSync(databasePath);
      composed = composeWorkflow();
      expect(runtime.browserWorker).toBeUndefined();
      expect(runtime.browserSupervisor).toBeUndefined();
    },
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
const proposal = (f: Fixture): EditProposalV1 =>
  JSON.parse(
    String(f.row('SELECT document_json FROM studio_edit_proposals').document_json),
  ) as EditProposalV1;
const report = (f: Fixture): QCPass0ReportV1 =>
  JSON.parse(
    String(f.row('SELECT report_json FROM studio_qc_pass0_reports').report_json),
  ) as QCPass0ReportV1;
const feedback = (f: Fixture): QCFeedbackEnvelopeV1 =>
  JSON.parse(
    String(f.row('SELECT envelope_json FROM studio_qc_feedback_envelopes').envelope_json),
  ) as QCFeedbackEnvelopeV1;
async function complete(f: Fixture, request = f.request()) {
  const parsed = workflowRunStartV1Schema.safeParse(request);
  expect(parsed.error?.issues).toBeUndefined();
  const head = f.head(),
    run = await f.runtime.workflow.start(request);
  for (let n = 0; n < 2; n++) {
    const claim = f.port.claim(`vs_worker_${n}`)!;
    expect(claim).not.toBeNull();
    await f.runtime.workflow.execute(claim, signal());
  }
  expect(f.runtime.workflow.get(run.runId).state).toBe('completed');
  expect(f.head()).toEqual(head);
  expect(f.row('SELECT actor_kind,state FROM studio_proposal_reviews')).toMatchObject({
    actor_kind: 'workflow',
    state: 'pending',
  });
  expect(proposal(f).producer).toEqual({
    kind: 'm08_qc_pass0',
    name: 'technical_trim_producer',
    version: 1,
  });
  expect(f.rows('PRAGMA foreign_key_check')).toEqual([]);
  return { run: f.runtime.workflow.get(run.runId), request, head };
}

function changedIntent(request: WorkflowRunStartV1, change: (i: ShotIntentSnapshotRefV1) => void) {
  const next = structuredClone(request);
  next.clientRequestId = randomUUID();
  const i = next.executionInput.items[0]!;
  change(i.intent);
  i.intent.intentDigest = shotIntentSnapshotDigest(i.intent);
  i.identity.scope = i.intent.scope;
  i.identity.intentSnapshotDigest = i.intent.intentDigest;
  i.identity.identityDigest = computeQCAnalysisIdentityDigest(i.identity);
  return next;
}
async function admitted(f: Fixture, request = f.request()) {
  const r = await f.runtime.workflow.start(request);
  f.runtime.workflow.cancel(r.runId);
  return r;
}
async function stale(f: Fixture, request: WorkflowRunStartV1) {
  await expect(f.runtime.workflow.start(request)).rejects.toMatchObject({
    code: 'WORKFLOW_INPUT_STALE',
  });
}

describe('WS-VS-01A Shot-to-QC controlled integration slice', () => {
  it('executes the complete deterministic Shot-to-QC vertical slice from Echoo Script v2 to a pending M07 Editor proposal', async () => {
    const f = await fixture(),
      { request } = await complete(f),
      p = proposal(f);
    expect(f.head().revision).toBe(2);
    expect((f.head().data.document as TimelineDocumentV1).clips[0]).toMatchObject({
      sourceInPTS: '0',
      sourceOutPTS: '300',
      durationFrames: '300',
    });
    expect(f.intent.settings).toMatchObject({ duration: '8s' });
    expect(f.approval.summary).toMatchObject({
      requestedDuration: '8s',
      requestedModel: model,
      requestedBatchCount: 1,
      authorizedCreditBudget: 40,
    });
    expect(f.row('SELECT duration FROM generation_intents').duration).toBe('8s');
    expect(
      JSON.parse(
        String(f.row('SELECT metadata_json FROM assets WHERE id=?', f.asset.id).metadata_json),
      ),
    ).toMatchObject({ requestedSettings: { duration: '8s' } });
    expect(
      JSON.parse(
        String(f.row('SELECT input_pins_json FROM studio_workflow_items').input_pins_json),
      ),
    ).toMatchObject({
      intent: { targetDurationTicks: '8000000' },
      requiredDuration: { frames: '240', fps: { num: 30, den: 1 } },
    });
    expect(f.probe.streams[0]).toMatchObject({
      endPTS: '153600',
      timebase: { num: 1, den: 15360 },
    });
    expect(
      JSON.parse(String(f.row('SELECT document_json FROM studio_media_probes').document_json)),
    ).toMatchObject({
      containerDuration: '10000000',
      streams: [expect.objectContaining({ endPTS: '153600' })],
    });
    expect(f.runtime.store.editorRead({ kind: 'segment', id: 'vs_segment' })!.data).toMatchObject({
      snapshot: { in_pts: '0', out_pts: '300', timebase_num: 1, timebase_den: 30 },
    });
    // Amendment 1 diagnostic: f55d111 and Lite have identical timelines/probes and
    // both shorten this unlinked clip on track_0. Preserve the producer's existing
    // explicit scope, so genuine shortening closes the tail on that track only.
    const timeline = f.head().data.document as TimelineDocumentV1;
    expect(timeline.tracks.map((track) => track.id)).toEqual(['track_0']);
    expect(timeline.clips.map((clip) => clip.trackId)).toEqual(['track_0']);
    expect(p.operations).toEqual([
      {
        kind: 'trim',
        clipId: 'clip_0',
        edge: 'in',
        sourceInPTS: '15',
        sourceOutPTS: '300',
        rippleTrackIds: ['track_0'],
      },
    ]);
    expect(p.assessments).toContainEqual(
      expect.objectContaining({
        verdict: 'USABLE',
        reasons: ['pass0_signal_only'],
        range: expect.objectContaining({ inPTS: '15', outPTS: '300' }),
      }),
    );
    expect(f.row('SELECT count(*) n FROM studio_workflow_outputs').n).toBe(2);
    expect(
      f.row('SELECT count(*) n FROM studio_edit_receipts WHERE target_kind=?', 'review').n,
    ).toBe(1);
    f.runtime.store.editorRootCommand(
      {
        ...commandBase,
        commandId: 'vs_apply',
        kind: 'applyProposal',
        proposalId: p.proposalId,
        proposalDigest: p.proposalDigest,
        expectedReviewRevision: 1,
        expectedTimelineRevision: 2,
        applyPolicy: {
          id: 'review_each',
          version: 1,
          digest: request.manifest.applyPolicy.digest,
          mode: 'review_each',
        },
      },
      'vs',
    );
    expect((f.head().data.document as TimelineDocumentV1).clips[0]).toMatchObject({
      sourceInPTS: '15',
      sourceOutPTS: '300',
      durationFrames: '285',
    });
    const head = f.head();
    f.runtime.store.editorCommand(
      {
        ...commandBase,
        commandId: 'vs_editorial_slot',
        timelineId: 'vs_timeline',
        expectedTimelineRevision: head.revision,
        expectedHistoryCursorId: f.row('SELECT history_cursor_id FROM studio_timelines')
          .history_cursor_id as string | null,
        operations: [
          {
            kind: 'trim',
            clipId: 'clip_0',
            edge: 'out',
            sourceInPTS: '15',
            sourceOutPTS: '255',
            rippleTrackIds: [],
          },
        ],
      },
      'vs',
    );
    expect((f.head().data.document as TimelineDocumentV1).clips[0]).toMatchObject({
      sourceInPTS: '15',
      sourceOutPTS: '255',
      durationFrames: '240',
    });
  });

  it('verifies unbroken cryptographic digest, three-namespace shot identity binding, and negative provenance controls across all stages', async () => {
    const f = await fixture({ rollback: true });
    const { request, run } = await complete(f),
      pkg = f.pkg,
      r = report(f),
      p = proposal(f);
    expect(pkg.lineage).toMatchObject({
      blueprintDigest: f.sidecar.blueprintDigest,
      planDigest: f.planned.plan.planDigest,
      manifestDigest: f.planned.manifests[0]!.manifestDigest,
      fitDigest: f.planned.fits![0]!.fitDigest,
      intentSnapshotDigest: f.intentSnapshot.intentDigest,
    });
    expect(f.planned.plan.blueprintDigest).toBe(f.sidecar.blueprintDigest);
    expect(f.planned.fits![0]!.manifestDigest).toBe(f.planned.manifests[0]!.manifestDigest);
    expect(validatePromptPackage(pkg).packageDigest).toBe(pkg.packageDigest);
    expect(
      f.row('SELECT canonical_discriminator FROM studio_edit_content_owners')
        .canonical_discriminator,
    ).toBe('legacy_primary');
    expect(f.intentSnapshot.scope.shotId).toBe(f.shot.shotId);
    expect(f.intentSnapshot.shotSpecId).toBe(`shs_${f.sidecar.sourceDigest.slice(0, 16)}_1_1`);
    const provenance = JSON.parse(
      String(
        f.row(
          "SELECT safe_payload_json FROM audit_events WHERE operation='studio_script_import_shot_specs'",
        ).safe_payload_json,
      ),
    ) as Record<string, unknown> & { shotSpecs: Array<Record<string, unknown>> };
    expect(provenance).toEqual({
      schemaVersion: 1,
      revision: f.intentSnapshot.scope.scriptRevision,
      strategy: 'replace',
      sourceDigest: f.sidecar.sourceDigest,
      shotSpecs: [
        {
          shotId: f.shot.shotId,
          sceneOrder: 1,
          sourceSceneOrder: 1,
          shotOrder: 1,
          shotSpecId: f.spec.shotSpecId,
        },
      ],
    });
    expect(
      f.row("SELECT safe_payload_json FROM audit_events WHERE operation='studio_script_import'")
        .safe_payload_json,
    ).toBe('{"strippedFieldCount":2}');
    expect(f.row('SELECT sha256 FROM studio_editor_sources').sha256).toBe(f.asset.sha256);
    expect(f.asset.sha256).toBe(hash(f.bytes));
    expect(
      f.row('SELECT intent_digest FROM generation_intents WHERE job_id=?', f.job.id).intent_digest,
    ).toBe(f.approval.summary.generationIntentDigest);
    expect(f.row('SELECT prompt FROM generation_intents WHERE job_id=?', f.job.id).prompt).toBe(
      pkg.renderedText,
    );
    expect(
      JSON.parse(
        String(
          f.row('SELECT references_json FROM generation_intents WHERE job_id=?', f.job.id)
            .references_json,
        ),
      ),
    ).toEqual(f.intent.references);
    expect(
      JSON.parse(
        String(f.row('SELECT metadata_json FROM assets WHERE id=?', f.asset.id).metadata_json),
      ),
    ).toMatchObject({
      generationJobId: f.job.id,
      generationIntentDigest: f.approval.summary.generationIntentDigest,
    });
    expect(
      f.row('SELECT manifest_digest FROM studio_workflow_runs WHERE id=?', run.runId)
        .manifest_digest,
    ).toBe(request.manifest.manifestDigest);
    expect(
      f.row('SELECT execution_input_digest FROM studio_workflow_runs WHERE id=?', run.runId)
        .execution_input_digest,
    ).toBe(editorSha256(request.executionInput));
    expect(f.row('SELECT input_digest FROM studio_workflow_items').input_digest).toBe(
      editorSha256(request.executionInput.items[0]),
    );
    expect(r.reportDigest).toBe(computeQCPass0ReportDigest(r));
    const { proposalDigest, ...unsigned } = p;
    expect(proposalDigest).toBe(editorSha256(unsigned));
    expect(p.workflowRunId).toBe(run.runId);
    expect(r.assetSha256).toBe(f.asset.sha256);
    const output = f.row(
      "SELECT proposal_id,editor_receipt_id,result_digest FROM studio_workflow_outputs WHERE result_kind='editor_proposal'",
    );
    expect(output).toMatchObject({ proposal_id: p.proposalId, result_digest: p.proposalDigest });
    expect(
      f.row(
        'SELECT command_id FROM studio_edit_receipts WHERE command_id=?',
        output.editor_receipt_id!,
      ).command_id,
    ).toBe(output.editor_receipt_id);
    const other = f.intake(source(8, 1, 'B')).sidecar;
    expect(other.scenes[0]!.shots[0]!.visualDescription).toBe(f.spec.visualDescription);
    await stale(
      f,
      changedIntent(f.request(), (i) => {
        i.shotSpecId = other.scenes[0]!.shots[0]!.shotSpecId;
      }),
    );
    for (const id of ['legacy_primary', f.shot.shotId])
      await stale(
        f,
        changedIntent(f.request(), (i) => {
          i.shotSpecId = id;
        }),
      );
    await f.reopen();
    await admitted(f);
    const saved = f.row(
      "SELECT id,safe_payload_json FROM audit_events WHERE operation='studio_script_import_shot_specs'",
    );
    // Dedicated corruption injection: never used to fabricate any happy-path transition.
    for (const altered of [
      '{',
      '{}',
      JSON.stringify({ ...provenance, revision: 999 }),
      JSON.stringify({ ...provenance, sourceDigest: 'broken' }),
      JSON.stringify({
        ...provenance,
        shotSpecs: [{ ...provenance.shotSpecs[0], shotSpecId: 'shs_foreign' }],
      }),
    ]) {
      f.db
        .prepare('UPDATE audit_events SET safe_payload_json=? WHERE id=?')
        .run(altered, saved.id!);
      try {
        await stale(f, f.request());
      } finally {
        f.db
          .prepare('UPDATE audit_events SET safe_payload_json=? WHERE id=?')
          .run(saved.safe_payload_json!, saved.id!);
      }
    }
    await admitted(f);
    const old = f.request();
    await f.importText(source(8, 1, 'append'), 'append');
    await stale(f, old);
    await admitted(f);
    const foreignSceneShot = f.runtime.store.listStudioShots(f.content.id, 2)[0]!;
    await stale(
      f,
      changedIntent(f.request(), (i) => {
        i.scope.shotId = foreignSceneShot.shotId;
      }),
    );
    const secondary = await fixture({ shots: 2, shotIndex: 1, unsorted: true });
    expect(
      secondary.row('SELECT canonical_discriminator FROM studio_edit_content_owners')
        .canonical_discriminator,
    ).toBe(secondary.shot.shotId);
    expect(secondary.spec.shotSpecId).toMatch(/_1_2$/u);
    await admitted(secondary);
    await stale(
      secondary,
      changedIntent(secondary.request(), (i) => {
        i.scope.shotId = 'legacy_primary';
      }),
    );
    const ordered = secondary.runtime.store.listStudioShots(secondary.content.id, 1);
    await secondary.runtime.application.studioShotReorder({
      contentId: secondary.content.id,
      sceneOrder: 1,
      shotIds: ordered.map((s) => s.shotId).reverse(),
    });
    await admitted(secondary);
    await stale(
      secondary,
      changedIntent(secondary.request(), (i) => {
        i.shotSpecId = secondary.sidecar.scenes[0]!.shots[0]!.shotSpecId;
      }),
    );
    await stale(
      secondary,
      changedIntent(secondary.request(), (i) => {
        i.scope.shotId = f.shot.shotId;
      }),
    );
    const legacy = await fixture({ legacy: true });
    await stale(legacy, legacy.request());
    await admitted(
      legacy,
      changedIntent(legacy.request(), (i) => {
        i.shotSpecId = 'legacy_primary';
      }),
    );
    const replaced = await fixture({ replace: true });
    await admitted(replaced);
    await stale(
      replaced,
      changedIntent(replaced.request(), (i) => {
        i.shotSpecId = replaced.original.sidecar.scenes[0]!.shots[0]!.shotSpecId;
      }),
    );
    // Dedicated rollback fault at the actual proposal/output transaction boundary.
    const atomic = await fixture();
    const atomicRun = await atomic.runtime.workflow.start(atomic.request());
    await atomic.runtime.workflow.execute(atomic.port.claim('atomic_qc')!, signal());
    const receiptCount = atomic.row('SELECT count(*) n FROM studio_edit_receipts').n;
    atomic.db.exec(
      "CREATE TRIGGER vs_reject_output BEFORE INSERT ON studio_workflow_outputs WHEN NEW.result_kind='editor_proposal' BEGIN SELECT RAISE(ABORT,'VS_OUTPUT_FAULT'); END",
    );
    await atomic.runtime.workflow.execute(atomic.port.claim('atomic_proposal')!, signal());
    expect(atomic.runtime.workflow.get(atomicRun.runId).state).toBe('needs_review');
    expect(atomic.runtime.workflow.get(atomicRun.runId).steps).toContainEqual(
      expect.objectContaining({ state: 'needs_review', reason: 'WORKFLOW_LOCAL_FAILURE' }),
    );
    expect(atomic.row('SELECT count(*) n FROM studio_edit_proposals').n).toBe(0);
    expect(atomic.row('SELECT count(*) n FROM studio_proposal_reviews').n).toBe(0);
    expect(atomic.row('SELECT count(*) n FROM studio_edit_receipts').n).toBe(receiptCount);
    expect(atomic.row('SELECT count(*) n FROM studio_workflow_outputs').n).toBe(1);

    // M06 supplies omitted-string defaults and compiles descriptions without splitting pairs.
    for (const narrative of [undefined, `${'a'.repeat(499)}😀tail`, '   ']) {
      const label = narrative === undefined ? 'omitted' : narrative.trim() ? 'long' : 'blank';
      const normalized = await f.runtime.application.studioWorkspaceContentsCreate({
        projectId: f.project.projectId,
        contentDate: '2026-11-03',
        title: `Normalization ${label}`,
        format: { kind: 'video', aspect: '9:16', duration: '8s', resolution: '720p' },
      });
      const visual = `${'v'.repeat(499)}😀tail`;
      const sourceText = JSON.stringify({
        schema_version: 'echoo-script-v2',
        content: { title: `Defaults ${label}` },
        scenes: [
          {
            order: 1,
            narrative,
            shots: [{ order: 1, duration_sec: 8, visual_description: visual }],
          },
        ],
      });
      const preview = await f.runtime.application.studioScriptImport({
        mode: 'preview',
        contentId: normalized.id,
        sourceText,
      });
      expect(preview.preview).toMatchObject({
        summary: '',
        scenes: [
          {
            title: '',
            narrative: narrative ?? '',
            audioNotes: '',
            visualDescription: (narrative?.trim() ? 'a' : 'v').repeat(499),
            shots: [
              {
                camera: '',
                dialogue: '',
                voiceOver: '',
                onScreenText: '',
                storyboardPrompt: '',
                generationNotes: '',
              },
            ],
          },
        ],
      });
      const script = f.runtime.store.getKocScript(normalized.scriptId);
      if (!script) throw Error('Expected the normalization content script');
      await f.runtime.application.studioScriptImport({
        mode: 'commit',
        contentId: normalized.id,
        sourceText,
        strategy: 'replace',
        expectedScriptRevision: script.revision,
        acceptedCharacterIdsBySceneOrder: {},
      });
      expect(f.runtime.store.listStudioShots(normalized.id, 1)).toHaveLength(1);
      expect(
        f.row(
          "SELECT count(*) n FROM audit_events WHERE operation='studio_script_import_shot_specs' AND subject_id=?",
          normalized.id,
        ).n,
      ).toBe(1);
    }
  }, 120000);

  it('enforces strict private director-note and private reference-note isolation across every downstream artifact and table', async () => {
    const f = await fixture();
    await complete(f);
    expect(JSON.stringify(f.sidecar)).toContain(DIRECTOR_NOTE);
    expect(JSON.stringify(f.pkg.localOnly)).toContain(REFERENCE_NOTE);
    const publicArtifacts: unknown[] = [
      f.preview,
      f.pkg.renderedText,
      f.pkg.constraints,
      f.replay.received,
    ];
    for (const table of [
      'generation_intents',
      'approval_requests',
      'audit_events',
      'assets',
      'studio_workflow_runs',
      'studio_workflow_items',
      'studio_qc_pass0_reports',
      'studio_edit_proposals',
      'studio_edit_receipts',
    ])
      publicArtifacts.push(f.rows(`SELECT * FROM ${table}`));
    for (const item of publicArtifacts)
      for (const canary of [DIRECTOR_NOTE, REFERENCE_NOTE])
        expect(JSON.stringify(item)).not.toContain(canary);
  });

  it('reconciles exact microsecond and stream timebases and pins the KI-280 unsupported-duration and no-handle INSUFFICIENT_FOOTAGE boundaries', async () => {
    const f = await fixture();
    await complete(f);
    const seven = f.intake(source(7)).sidecar,
      plan = f.planFor(seven),
      refused = f.compile(seven, plan);
    expect(seven.scenes[0]!.shots[0]!.durationSeconds).toBe(7);
    expect(plan.manifests).toHaveLength(1);
    expect(refused.packages).toEqual([]);
    expect(refused.refusals[0]!.reasons).toContainEqual({
      reason: 'DURATION_UNSUPPORTED',
      ids: ['7s'],
    });
    expect(f.intentSnapshot.targetDurationTicks).toBe('8000000');
    expect(report(f).findings[0]).toMatchObject({
      inPTS: '0',
      outPTS: '7680',
      timebase: { num: 1, den: 15360 },
    });
    expect(feedback(f).recommendedActions[0]!.faultRangeTicks).toEqual({
      inPTS: '0',
      outPTS: '500000',
    });
    expect((7680n * 1000000n) / 15360n).toBe(500000n);
    expect(proposal(f).operations[0]).toMatchObject({ sourceInPTS: '15', sourceOutPTS: '300' });
    const r = report(f),
      body = structuredClone(r);
    const range = { ...r.coverage.clipRange, outPTS: '122880' };
    body.coverage = computeQCCoverageReport(range, [range]);
    body.samplingPlan = planAdaptiveTemporalSampling({
      clipRange: range,
      findings: body.findings,
      maxDenseFramesPerWindow: 64,
      coarseSamplesTarget: 16,
      budgetMaxWindows: 128,
      fps: { num: 30, den: 1 },
    });
    body.technicalOutcome = deriveTechnicalOutcome(body.findings, body.coverage);
    const doc = structuredClone(f.request().executionInput.items[0]!.target!.document);
    doc.clips[0]!.sourceOutPTS = '240';
    doc.clips[0]!.durationFrames = '240';
    // The producer only reads coverage bounds, findings and pins; this pure negative control is
    // distinct from the service-produced/persisted positive report and cannot manufacture a run.
    body.reportDigest = computeQCPass0ReportDigest(body);
    const item = f.request().executionInput.items[0]!;
    const insufficient = new TechnicalTrimProposalProducer({
      report: body,
      evidence: [],
      clipId: 'clip_0',
      segmentTimebase: { num: 1, den: 30 },
      requiredDuration: item.requiredDuration!,
      profileId: 'vs_profile',
      profileVersion: 1,
      createdAt: f.clock.now().toISOString(),
    }).produce({
      requestId: 'no_handle',
      targetSnapshot: { ...item.target!, document: doc, documentDigest: editorSha256(doc) },
      sourceBindings: item.sourceBindings,
      profileDigest: r.profileDigest,
      findingsRefs: [r.attemptId],
      cancellation: { cancelled: false },
    });
    expect(insufficient).toEqual({
      kind: 'insufficient',
      reason: 'INSUFFICIENT_FOOTAGE',
      requiredDuration: { frames: '240', fps: { num: 30, den: 1 } },
      availableDuration: { frames: '225', fps: { num: 30, den: 1 } },
    });
    expect(300n - 15n).toBe(285n);
    expect(255n - 15n).toBe(240n);
  });

  it('refuses liveJobsEnqueue under Rule 12 when prompt text, references, or model move after approval', async () => {
    const f = await fixture(),
      before = f.replay.received.length;
    for (const intent of [
      { ...f.intent, prompt: f.intent.prompt + ' changed' },
      { ...f.intent, references: [] },
    ])
      await expect(
        f.runtime.live!.liveJobsEnqueue(
          { ...f.enqueueInput, clientRequestId: newClientRequestId(), intent },
          { origin: 'studio' },
        ),
      ).rejects.toMatchObject({ code: 'LIVE_APPROVAL_SNAPSHOT_MISMATCH' });
    // Isolate model movement from reference compatibility with its own immutable approval.
    const textOnly = { ...f.intent, references: [] };
    expect(textOnly.settings.model).toBe('Veo 3.1 - Lite');
    const textApproval = await f.runtime.application.approvalsPrepare({
      scriptId: f.content.scriptId,
      kind: 'live_google_flow',
      summary: f.approval.summary,
      generationIntent: textOnly,
    });
    const textProof = await f.runtime.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: textApproval.id,
      subjectRevision: textApproval.revision,
      decision: 'approve',
    });
    const textDecision = await f.runtime.decisions.approvalsDecide({
      requestId: textApproval.id,
      expectedRevision: textApproval.revision,
      decision: 'approve',
      note: '',
      presence: { proofId: textProof.proofId, code: f.presence.codeFor(textProof.proofId) },
    });
    const jobsBefore = f.runtime.store.listJobs({ limit: 100 }).length;
    await expect(
      f.runtime.live!.liveJobsEnqueue(
        {
          ...f.enqueueInput,
          approvalRequestId: textDecision.id,
          clientRequestId: newClientRequestId(),
          intent: { ...textOnly, settings: { ...textOnly.settings, model: 'Omni 1.2 Flash' } },
        },
        { origin: 'studio' },
      ),
    ).rejects.toMatchObject({ code: 'LIVE_APPROVAL_SNAPSHOT_MISMATCH' });
    // With the original references, the reference-route refusal deliberately comes first.
    await expect(
      f.runtime.live!.liveJobsEnqueue(
        {
          ...f.enqueueInput,
          clientRequestId: newClientRequestId(),
          intent: { ...f.intent, settings: { ...f.intent.settings, model: 'Omni 1.2 Flash' } },
        },
        { origin: 'studio' },
      ),
    ).rejects.toMatchObject({ code: 'LIVE_REFERENCE_CAPABILITY_UNAVAILABLE' });
    expect(f.runtime.store.listJobs({ limit: 100 })).toHaveLength(jobsBefore);
    expect(f.replay.received).toHaveLength(before);
    expect(f.row('SELECT count(*) n FROM studio_workflow_runs').n).toBe(0);
    expect(f.row('SELECT count(*) n FROM studio_edit_proposals').n).toBe(0);
    // A separate approved job uses a deliberately rejected offline double. No browser fallback.
    f.replay.reject();
    f.clock.advance(1000);
    const approved = await f.runtime.application.approvalsPrepare({
      scriptId: f.content.scriptId,
      kind: 'live_google_flow',
      summary: f.approval.summary,
      generationIntent: f.intent,
    });
    const challenge = await f.runtime.decisions.presenceChallengeCreate({
      purpose: 'approval_decision',
      subjectId: approved.id,
      subjectRevision: approved.revision,
      decision: 'approve',
    });
    const decision = await f.runtime.decisions.approvalsDecide({
      requestId: approved.id,
      expectedRevision: approved.revision,
      decision: 'approve',
      note: '',
      presence: { proofId: challenge.proofId, code: f.presence.codeFor(challenge.proofId) },
    });
    const rejected = await f.runtime.live!.liveJobsEnqueue(
      { ...f.enqueueInput, clientRequestId: newClientRequestId(), approvalRequestId: decision.id },
      { origin: 'studio' },
    );
    expect(await f.runtime.liveWorker!.processOne()).toBe(true);
    expect((await f.runtime.application.jobsGetStatus(rejected.id))!.state).toBe('failed');
    expect(f.replay.received).toHaveLength(before + 1);
    expect(f.runtime.store.listProviderResults(rejected.id)).toEqual([]);
    expect(await f.runtime.liveWorker!.processOne()).toBe(false);
  });

  it('settles technical_trim_proposal as needs_review without overwriting the timeline when the pinned segment revision moves during QC', async () => {
    const f = await fixture(),
      head = f.head(),
      run = await f.runtime.workflow.start(f.request());
    await f.runtime.workflow.execute(f.port.claim('qc')!, signal());
    const claim = f.port.claim('trim')!;
    f.runtime.store.editorRootCommand(
      {
        ...commandBase,
        commandId: 'vs_revise_segment',
        kind: 'reviseSegment',
        segmentId: 'vs_segment',
        expectedSegmentRevision: 1,
        sourceId: 'vs_source',
        probeProfileDigest: f.probe.profileDigest,
        sha256: f.asset.sha256,
        inPTS: '0',
        outPTS: '299',
        timebase: { num: 1, den: 30 },
        streams: [0],
      },
      'vs',
    );
    await f.runtime.workflow.execute(claim, signal());
    expect(f.runtime.workflow.get(run.runId).state).toBe('needs_review');
    expect(JSON.stringify(f.runtime.workflow.get(run.runId))).toContain('WORKFLOW_INPUT_STALE');
    expect(f.row('SELECT count(*) n FROM studio_edit_proposals').n).toBe(0);
    expect(f.head()).toEqual(head);
  });

  it('preserves pending-only proposal governance, single registered technical producer, and 11 MCP tools at contractVersion 1', async () => {
    const f = await fixture();
    await complete(f);
    expect(f.head().revision).toBe(2);
    expect(WORKFLOW_PROPOSAL_PRODUCERS).toEqual(['m08_qc_pass0:technical_trim_producer:1']);
    expect(MCP_TOOL_SPECS).toHaveLength(11);
    expect(
      await new McpToolRouter(f.runtime.application).invoke('system_status', {}),
    ).toMatchObject({ ok: true, contractVersion: 1 });
    expect(f.row('SELECT count(*) n FROM studio_proposal_applications').n).toBe(0);
  });

  it('recovers idempotently from worker interruption after qc_pass0_local without re-probing the replay-acquired media', async () => {
    const f = await fixture(),
      run = await f.runtime.workflow.start(f.request());
    await f.runtime.workflow.execute(f.port.claim('first')!, signal());
    expect(f.probes).toBe(1);
    const lost = f.port.claim('lost_worker')!;
    expect(lost.kind).toBe('technical_trim_proposal');
    f.clock.advance(30000);
    f.port.recover();
    expect(() => f.port.heartbeat(lost)).toThrow('WORKFLOW_LEASE_FENCED');
    f.clock.advance(250);
    const recovered = f.port.claim('new_worker')!;
    expect(recovered.epoch).toBeGreaterThan(lost.epoch);
    await f.runtime.workflow.execute(recovered, signal());
    expect(f.runtime.workflow.get(run.runId).state).toBe('completed');
    expect(f.probes).toBe(1);
    expect(f.row('SELECT count(*) n FROM studio_edit_proposals').n).toBe(1);
    expect(f.row('SELECT state FROM studio_proposal_reviews').state).toBe('pending');
  });

  it('routes Pass-0 QCRepairActionRefV1 envelopes deterministically through M09C promptEngineRepair', async () => {
    const f = await fixture();
    await complete(f);
    const envelope = feedback(f),
      routed = promptEngineRepair(f.pkg, envelope);
    expect(routed.routing.routes.map((r) => r.route)).toEqual(['m07_editor']);
    expect(routed.package.packageDigest).toBe(f.pkg.packageDigest);
    const tail = buildTechnicalTrimRepairActionRef(
      'tail_control',
      { inPTS: '145920', outPTS: '153600' },
      ['black_segment'],
      { num: 1, den: 15360 },
    );
    const body = {
      ...envelope,
      recommendedActions: [
        ...envelope.recommendedActions,
        tail,
        action('mapped_visual_brief', 'prompt_constraint_patch', ['black_segment']),
      ],
    };
    body.envelopeDigest = qcFeedbackEnvelopeDigest(body);
    const repaired = promptEngineRepair(f.pkg, body);
    expect(repaired.routing.routes.map((r) => r.route)).toEqual([
      'm07_editor',
      'm07_editor',
      'm09c',
    ]);
    expect(repaired.package).toMatchObject({
      origin: 'repair',
      parentPackageDigest: f.pkg.packageDigest,
    });
    expect(promptEngineRepair(f.pkg, body)).toEqual(repaired);
  });

  it.skipIf(!(process.env.ECHOO_FFMPEG_DIR ?? process.env.ECHOO_FFMPEG_BIN))(
    'opt-in real FFmpeg end-to-end Shot-to-QC slice synthesizes H.264+ALAC media, acquires it via offline replay, probes with real ffprobe, and persists a pending workflow trim proposal',
    async () => {
      const directory = process.env.ECHOO_FFMPEG_DIR ?? process.env.ECHOO_FFMPEG_BIN!;
      const root = mkdtempSync(path.join(tmpdir(), 'echoo-vs01a-'));
      cleanup.push(() => rmSync(root, { recursive: true, force: true }));
      const file = path.join(root, 'synthetic-handle.mp4');
      const generated = spawnSync(
        path.join(directory, 'ffmpeg.exe'),
        [
          '-hide_banner',
          '-v',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc=size=320x240:rate=30',
          '-f',
          'lavfi',
          '-i',
          "aevalsrc='if(lt(t,0.5),0,0.25*cos(2*PI*440*t))':s=48000:c=mono",
          '-t',
          '10',
          '-vf',
          "drawbox=color=black:t=fill:enable='lt(t,0.5)'",
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-g',
          '15',
          '-c:a',
          'alac',
          file,
        ],
        { shell: false, windowsHide: true, timeout: 120000 },
      );
      expect(generated.error).toBeUndefined();
      expect(generated.status, generated.stderr?.toString()).toBe(0);
      const runner = createSpawnRunner(),
        files = nodeMediaToolingFiles(path.join(root, 'scratch')),
        tools = new FfmpegToolchain({ runner, files, now: () => new Date() });
      const ready = await tools.check(directory);
      expect(ready.state).toBe('ready');
      const parsed = await tools.probe(directory, file);
      expect(parsed.status).toBe('supported');
      expect(parsed.probe!.evidence).toBe('ffprobe');
      const f = await fixture({
        media: {
          directory,
          tools,
          adapter: new FfmpegQCProbeAdapter({ runner, files, toolchain: tools }),
          probe: parsed.probe!,
          bytes: readFileSync(file),
        },
      });
      await complete(f);
      expect(
        f.row('SELECT is_simulated_fixture FROM studio_qc_analysis_attempts').is_simulated_fixture,
      ).toBe(0);
      expect(proposal(f).operations[0]).toMatchObject({ sourceInPTS: '15', sourceOutPTS: '300' });
      expect(f.asset.sha256).toBe(hash(readFileSync(file)));
      expect(f.intent.settings).toMatchObject({ duration: '8s' });
      console.info('VS01A_REAL_TOOLCHAIN', JSON.stringify(ready.identity));
    },
    120000,
  );
});
