import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as Rtl from '@testing-library/react';
import { createElement, type ReactElement } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EchooApplication } from '../../packages/application/src/index';
import type {
  StudioBrowserClient,
  StudioDecisionClient,
  StudioLiveClient,
} from '../../packages/loopback-transport/src/browser-client/index';
import type { JobView } from '../../packages/loopback-transport/src/contracts/index';
import type {
  StudioGenerationResultView,
  StudioSceneResultView,
} from '../../packages/loopback-transport/src/contracts/studio';
import { SqliteStore } from '../../packages/persistence/src/index';

/**
 * M06-1j2 §5. The refresh evidence chain, read back from `audit_events`.
 *
 * The Studio renders for real, in a DOM, with a person standing on Tạo. Its reads are scripted; its
 * evidence is not: every `studioUiEvidence` call goes through the real application service — schema,
 * observability allowlist, persistence — into a real SQLite file, and the assertions read the rows
 * that landed there. The web unit test asserts the same phases against a mock, which proves the calls
 * were made and nothing about what was kept.
 *
 * The file runs in Node, because the store needs `node:sqlite`, and Vitest's jsdom environment loads
 * modules as browser code. So the same jsdom environment is installed here by hand, before React DOM
 * and Testing Library are loaded — both read the DOM when they are first imported.
 */
type WebApp = {
  App: (props: {
    client: StudioBrowserClient;
    decisionClient: StudioDecisionClient;
    liveClient: StudioLiveClient;
  }) => ReactElement;
  STUDIO_JOB_POLL_MILLISECONDS: number;
};

// A non-literal specifier keeps the web module out of the Node typecheck; Vitest still transforms it.
const webModule = pathToFileURL(path.resolve('apps/studio-web/src/App.tsx')).href;

let rtl: typeof Rtl;
let web: WebApp;
let teardownDom: ((global: typeof globalThis) => unknown) | undefined;

beforeAll(async () => {
  const { builtinEnvironments } = await import('vitest/environments');
  const dom = await builtinEnvironments.jsdom.setup(globalThis, {});
  teardownDom = dom.teardown;
  rtl = await import('@testing-library/react');
  web = (await import(webModule)) as WebApp;
});

afterAll(async () => {
  await teardownDom?.(globalThis);
});

/** The installed DOM, typed for the two reads this file makes (the Node program has no DOM lib). */
const page = () =>
  (
    globalThis as unknown as {
      document: {
        querySelector(selector: string): unknown;
        body: { textContent: string | null };
      };
    }
  ).document;

const at = '2026-09-17T15:45:00.000Z';
const projectId = 'project_evidence';
const contentId = 'studio_content_evidence';
const okJob = 'job_evidence_ok';
const refusedJob = 'job_evidence_refused';

/** A client whose unscripted reads answer "nothing": an empty list or no record. */
function scripted<T extends object>(overrides: Record<string, unknown>): T {
  return new Proxy(overrides, {
    get(target, name) {
      if (typeof name !== 'string' || name === 'then') return undefined;
      if (name in target) return target[name];
      return async () => (/(?:List|Results|Events|Bindings)$/u.test(name) ? [] : null);
    },
  }) as T;
}

const job = (id: string, state: JobView['state']): JobView => ({
  id,
  contractVersion: 1,
  projectId,
  workflowId: `workflow_${id}`,
  state,
  retryOfJobId: null,
  executionClass: 'live_google_flow',
  origin: 'studio',
  progress: state === 'running' ? 50 : 100,
  cancelRequested: false,
  inputHash: `hash_${id}`,
  estimate: {
    kind: 'provider_credit',
    amount: 1,
    unit: 'credit',
    confidence: 'estimated',
    maximum: { amount: 1, unit: 'credit' },
    estimatedAt: at,
    source: 'preflight',
  },
  error: null,
  createdAt: at,
  updatedAt: at,
  runIds: [],
  assetIds: [],
});

const generation = (jobId: string, state: string, usable: boolean): StudioGenerationResultView => ({
  contractVersion: 1,
  projectId,
  jobId,
  providerId: 'google_flow',
  providerDisplayName: 'Google Flow',
  targetKind: 'content_result',
  state,
  terminal: state !== 'running',
  failure:
    state === 'failed'
      ? { code: 'LIVE_BATCH_ALL_CANDIDATES_FAILED', detail: 'refused', retryable: false }
      : null,
  requestedOutputCount: 1,
  usableOutputCount: usable ? 1 : 0,
  candidates:
    state === 'running'
      ? []
      : [
          {
            resultId: usable ? `result_${jobId}` : null,
            ordinal: 1,
            disposition: usable ? 'completed' : 'rejected_provider',
            progress: 100,
            providerMessage: usable ? null : 'Refused',
            providerMessageSource: usable ? null : 'Google Flow',
            assetId: usable ? `asset_${jobId}` : null,
            mimeType: usable ? 'video/mp4' : null,
            usable,
          },
        ],
  createdAt: at,
  execution: null,
  updatedAt: at,
});

/**
 * One content with two scenes and one running job in each. `finish()` ends both: scene 1 with a
 * usable result, scene 2 refused.
 */
function scenario(studioUiEvidence: (input: unknown) => Promise<{ recorded: true }>) {
  let finished = false;
  const results = (): StudioSceneResultView[] => [
    {
      sceneOrder: 1,
      sceneLabel: 'Một',
      requestedOutputCount: 1,
      usableOutputCount: finished ? 1 : 0,
      generations: [generation(okJob, finished ? 'succeeded' : 'running', finished)],
    },
    {
      sceneOrder: 2,
      sceneLabel: 'Hai',
      requestedOutputCount: 1,
      usableOutputCount: 0,
      generations: [generation(refusedJob, finished ? 'failed' : 'running', false)],
    },
  ];
  const content = {
    contractVersion: 1,
    id: contentId,
    projectId,
    contentDate: '2026-09-17',
    title: 'Vũng Tàu',
    kind: 'video',
    scriptId: 'script_evidence',
    sceneCount: 2,
    completedSceneCount: 0,
    state: 'in_progress',
    revision: 1,
    createdAt: at,
    updatedAt: at,
  };
  const client = scripted<StudioBrowserClient>({
    studioProjectsList: async () => [
      {
        contractVersion: 1,
        projectId,
        projectName: 'Bằng chứng',
        targetFormat: '9:16',
        channel: {
          profileId: 'koc_profile_evidence',
          profileName: 'Kênh',
          platform: 'TikTok',
          aspectRatio: '9:16',
        },
        character: null,
        contentCount: 1,
        completedContentCount: 0,
        updatedAt: at,
        providerLink: null,
      },
    ],
    studioContentsList: async () => [content],
    studioContentsGet: async () => content,
    kocScriptsGet: async () => ({
      id: 'script_evidence',
      contractVersion: 1,
      projectId,
      profileId: 'koc_profile_evidence',
      title: 'Vũng Tàu',
      brief: '',
      burnSubtitles: false,
      scenes: [
        { order: 1, description: 'Một', durationSeconds: 8 },
        { order: 2, description: 'Hai', durationSeconds: 8 },
      ],
      referenceIds: [],
      revision: 1,
      createdAt: at,
      updatedAt: at,
    }),
    jobsList: async () => [
      job(okJob, finished ? 'succeeded' : 'running'),
      job(refusedJob, finished ? 'failed' : 'running'),
    ],
    studioContentResults: async () => results(),
    studioManagedAssetUrl: (assetId: string) => `/__echoo/ui/assets/${assetId}`,
    studioReferenceImageUrl: (referenceId: string) => `/__echoo/ui/references/${referenceId}`,
    studioUiEvidence,
  });
  return {
    client,
    finish: () => {
      finished = true;
    },
  };
}

async function openContent(web: WebApp, client: StudioBrowserClient, tab: string) {
  rtl.render(
    createElement(web.App, {
      client,
      decisionClient: scripted<StudioDecisionClient>({}),
      liveClient: scripted<StudioLiveClient>({}),
    }),
  );
  rtl.fireEvent.click(await rtl.screen.findByRole('button', { name: 'Mở dự án' }));
  rtl.fireEvent.click(await rtl.screen.findByRole('button', { name: 'Mở nội dung' }));
  rtl.fireEvent.click(await rtl.screen.findByRole('button', { name: tab }));
}

async function poll(web: WebApp) {
  await rtl.act(async () => {
    await vi.advanceTimersByTimeAsync(web.STUDIO_JOB_POLL_MILLISECONDS);
  });
}

const chain = [
  'moving_set_departure',
  'result_refresh_requested',
  'results_request_sent',
  'results_response_received',
  'state_update_requested',
  'state_update_applied',
];

describe('Studio refresh evidence, durable', () => {
  afterEach(() => {
    rtl.cleanup();
    vi.useRealTimers();
  });

  it('records every phase per job, including projection membership while Tạo is open', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'echoo-ui-evidence-'));
    const store = new SqliteStore(path.join(root, 'studio.sqlite'));
    try {
      const application = new EchooApplication(store);
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const studio = scenario((input) => application.studioUiEvidence(input));

      // Standing on Tạo, not Kết quả: the tab the Product Owner was on for six of eight runs.
      await openContent(web, studio.client, 'Tạo');
      await rtl.screen.findByRole('heading', { name: /^Tạo video ·/u });
      await poll(web);
      expect(store.auditPayloads('studio_ui_result_refresh')).toEqual([]);

      studio.finish();
      await poll(web);

      const phasesOf = (jobId: string) =>
        store
          .auditPayloads('studio_ui_result_refresh')
          .filter((row) => row.jobId === jobId)
          .map((row) => row.phase);
      await rtl.waitFor(() =>
        expect(phasesOf(okJob)).toEqual([...chain, 'projection_contains_result']),
      );
      // The refused sibling has its own complete chain and, holding no result, no membership row.
      await rtl.waitFor(() => expect(phasesOf(refusedJob)).toEqual(chain));
      // Still on Tạo.
      expect(rtl.screen.getByRole('heading', { name: /^Tạo video ·/u })).toBeTruthy();

      const rows = store.auditPayloads('studio_ui_result_refresh');
      expect(rows.find((row) => row.phase === 'projection_contains_result')).toEqual({
        projectId,
        contentId,
        phase: 'projection_contains_result',
        jobId: okJob,
        sceneOrder: 1,
        resultCount: 1,
        resultIds: [`result_${okJob}`],
        jobIds: [okJob],
      });
      expect(rows.filter((row) => row.jobId === refusedJob).map((row) => row.sceneOrder)).toEqual(
        chain.map(() => 2),
      );
      const allowed = [
        'projectId',
        'contentId',
        'phase',
        'jobId',
        'sceneOrder',
        'resultCount',
        'resultIds',
        'jobIds',
      ];
      for (const row of rows)
        expect(Object.keys(row).filter((key) => !allowed.includes(key))).toEqual([]);
    } finally {
      rtl.cleanup();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('applies the result even when no evidence row can be written', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // The negative control for the chain above: every emission fails, and the Studio still applies
    // the result with nothing on screen about it — diagnostics are fire-and-forget (§5.3).
    const failing = vi.fn(async (): Promise<{ recorded: true }> => {
      throw new Error('audit unavailable');
    });
    const studio = scenario(failing);
    await openContent(web, studio.client, 'Kết quả');
    await poll(web);
    expect(page().querySelector(`[src="/__echoo/ui/assets/asset_${okJob}"]`)).toBeNull();

    studio.finish();
    await poll(web);
    await rtl.waitFor(() =>
      expect(page().querySelector(`[src="/__echoo/ui/assets/asset_${okJob}"]`)).not.toBeNull(),
    );
    await rtl.waitFor(() =>
      expect(failing).toHaveBeenCalledWith(
        expect.objectContaining({ phase: 'projection_contains_result', jobId: okJob }),
      ),
    );
    expect(failing.mock.calls.length).toBeGreaterThanOrEqual(chain.length * 2 + 1);
    // Nothing about the lost evidence reaches the person.
    expect(page().querySelector('.studio-error-surface')).toBeNull();
    expect(page().body.textContent).not.toContain('audit unavailable');
  });
});
