import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ProjectStorageView,
  StudioBrowserClient,
  StudioDecisionClient,
  StudioLiveClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import { BrowserApplicationError } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  GenerationPreflightView,
  ProviderCapabilityView,
  StudioGenerationPreflightInput,
  StudioGenerationResultView,
  StudioContentView,
  StudioDraftKey,
  StudioGenerationDraftSaveInput,
  StudioSceneResultView,
  StudioShotView,
} from '../../../packages/loopback-transport/src/contracts/studio';
import type {
  GenerationIntent,
  JobView,
} from '../../../packages/loopback-transport/src/contracts/index';
import type {
  SystemSettingsSetInput,
  SystemSettingsView,
  StudioDraftConfiguration,
} from '../../../packages/contracts/src/index';
import { parseStudioScriptImport } from '../../../packages/application/src/studio-script-import';
import { App, STUDIO_JOB_POLL_MILLISECONDS } from './App';
import * as StudioSurfaces from './M06Studio';
import { launchDelayMilliseconds, launchDelaySeconds } from './SystemSettingsView';
import {
  createSceneGenerationInputs,
  defaultSlotConfiguration,
  referenceSlotsStale,
  toggleEligibleShotSelection,
  M06_1_PLACEHOLDER_REGISTRY,
  planSceneGeneration,
  ProductPlaceholder,
  storyboardFramePrompt,
} from './M06Studio';
import {
  errorReportBlock,
  GenerationConfirmation,
  HumanState,
  ProviderChoices,
  ReadinessBadge,
} from './StudioPrimitives';
import { LibraryView } from './StudioViews';
import { I18nProvider, providerMessage, studioMessages } from './i18n';
import { formatClockTime } from './GenerationLifecycle';
import { GenerationAttention } from './StudioPrimitives';
import { StudioErrorProvider } from './StudioErrors';
import { ControlPlaneTransportError } from '../../../packages/loopback-transport/src/contracts/errors';
import {
  LIBRARY_GRID_STORAGE_KEY,
  STORYBOARD_GRID_STORAGE_KEY,
  readLibraryGridSize,
  readStoryboardGridSize,
  storeStoryboardGridSize,
} from './storyboard-preference';
import './styles.css';

const project = {
  id: 'project_ui_test',
  contractVersion: 1 as const,
  name: 'Chiến dịch mùa thu',
  createdAt: '2026-09-07T00:00:00.000Z',
  updatedAt: '2026-09-07T00:00:00.000Z',
};

const studioProject = {
  contractVersion: 1 as const,
  projectId: project.id,
  projectName: project.name,
  targetFormat: '9:16',
  channel: {
    profileId: 'koc_profile_ui',
    profileName: 'Kênh Tiểu Hoa',
    platform: 'TikTok',
    aspectRatio: '9:16',
  },
  character: {
    contractVersion: 1 as const,
    id: 'studio_character_ui',
    projectId: project.id,
    name: 'Tiểu Hoa',
    invariantTraits: 'Tóc đen dài, nụ cười tự nhiên',
    canonicalReferenceId: 'koc_reference_ui',
    lookReferenceIds: [],
    projectCount: 1,
    revision: 1,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  },
  contentCount: 0,
  completedContentCount: 0,
  updatedAt: project.updatedAt,
  providerLink: null,
};

// A clearly synthetic route for generic reference/confirmation/capacity UI controls.
// Its five-image + one-video quota is test data, never an Omni 1.2 capability claim.
// It preserves the original mixed-media and over-limit assertions. Lite-specific
// controls below still declare its real three-image/no-video limit; production
// offerings and the real Omni 1.2 unverified-reference default are tested separately.
const flowCapability: ProviderCapabilityView = {
  contractVersion: 1,
  id: 'google_flow',
  displayName: 'Google Flow',
  kind: 'browser_rpa',
  supported: true,
  capabilities: [
    {
      mediaType: 'video',
      aspectRatios: ['9:16'],
      durations: ['8s'],
      resolutions: ['360p'],
      models: ['Synthetic Test Video Model'],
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

/**
 * The same provider with its image route, used by the reference-picker guards.
 *
 * Kept separate from `flowCapability` on purpose: one existing control asserts what happens when the
 * chosen provider cannot serve the requested media type, and it needs a provider that genuinely
 * cannot.
 */
const flowWithImage: ProviderCapabilityView = {
  ...flowCapability,
  capabilities: [
    ...flowCapability.capabilities,
    {
      mediaType: 'image',
      aspectRatios: ['9:16'],
      durations: [],
      resolutions: [],
      models: ['Nano Banana 2'],
      batchCounts: [1],
      spendsMoney: false,
      referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
      referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 10 }],
      allowsMixedReferenceMedia: false,
    },
  ],
};

function client(overrides: Partial<StudioBrowserClient> = {}): StudioBrowserClient {
  return {
    initialize: vi.fn(async () => undefined),
    systemStatus: vi.fn(async () => ({
      contractVersion: 1 as const,
      status: 'ready' as const,
      milestone: 'M06' as const,
      executionMode: 'live_provider_capable' as const,
      liveProviderSupported: true,
      billableActionsSupported: true,
      networkProvidersEnabled: false,
      billableActionsEnabled: false,
      providerReadiness: [
        {
          providerId: 'google_flow',
          readiness: { state: 'unknown' as const, reason: 'not_checked', checkedAt: null },
        },
      ],
      approvalToolsExposed: false as const,
      databaseMigrations: Array.from({ length: 22 }, (_, index) => index + 1),
    })),
    providerCapabilitiesList: vi.fn(async () => [flowCapability]),
    studioProjectsGet: vi.fn(async () => studioProject),
    studioProjectsList: vi.fn(async () => [studioProject]),
    studioProjectsCreate: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioWorkspacesCreate: vi.fn(async () => studioProject),
    studioCharactersList: vi.fn(async () => []),
    studioCharactersGet: vi.fn(async () => null),
    studioCharactersCreate: vi.fn(async () => studioProject.character),
    studioCharacterUpload: vi.fn(async () => studioProject.character),
    studioCharacterLooksAdd: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioContentsCreate: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioWorkspaceContentsCreate: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioSceneCharactersSet: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioContentsList: vi.fn(async () => []),
    studioContentsGet: vi.fn(async () => null),
    studioPlanImport: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioSceneFrameChoose: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioShotSave: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioShotReorder: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioShotRemove: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioShotRestore: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioImplicitShotSave: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioSceneReferenceRequirementResolve: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioProjectLibraryRemove: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioCharacterLookRemove: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioScriptImport: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioGenerationDraftGet: vi.fn(async () => null),
    studioGenerationDraftSave: vi.fn(),
    studioUiEvidence: vi.fn(async () => ({ recorded: true as const })),
    studioContentResults: vi.fn(async () => []),
    studioJobCenter: vi.fn(async () => ({
      contractVersion: 1 as const,
      projects: [],
      contents: [],
      sceneLabels: [],
      entries: [],
      truncated: false,
      totalJobCount: 0,
    })),
    studioJobRetryPlan: vi.fn(async () => null),
    studioContentGenerationLink: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioGenerationPreflight: vi.fn(async (input: StudioGenerationPreflightInput) => ({
      contractVersion: 1 as const,
      providerId: input.providerId,
      request: input.request,
      quote: {
        state: 'not_requested' as const,
        reason: 'provider_quote_is_read_by_the_guarded_execution_path',
      },
      authorizedBudget: { amount: input.authorizedBudget, unit: 'credit' as const },
      canSubmit: false,
      refusalReason: 'network_provider_policy_disabled',
    })),
    studioReferenceImage: vi.fn(async () => null),
    studioReferenceImageUrl: vi.fn((referenceId) => `/__echoo/ui/references/${referenceId}`),
    studioProjectResults: vi.fn(async () => []),
    studioProjectProviderLinkSet: vi.fn(async () => {
      throw new Error('unused');
    }),
    externalManagedAssetsImport: vi.fn(async () => {
      throw new Error('unused');
    }),
    externalManagedAssetsList: vi.fn(async () => []),
    studioProjectLibraryRename: vi.fn(),
    studioProjectLibraryAutoName: vi.fn(async () => ({ count: 0 })),
    studioProjectLibraryList: vi.fn(async () => []),
    studioProjectLibraryUpload: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioProjectLibraryUploadBinary: vi.fn(async () => {
      throw new Error('unused');
    }),
    studioProjectLibraryLink: vi.fn(async () => {
      throw new Error('unused');
    }),
    projectsList: vi.fn(async () => [project]),
    projectsGet: vi.fn(async () => project),
    projectsCreate: vi.fn(async (name) => ({ ...project, name })),
    kocProfilesCreate: vi.fn(async () => {
      throw new Error('unused');
    }),
    kocProfilesList: vi.fn(async () => []),
    kocProfilesGet: vi.fn(async () => null),
    kocProfilesUpdate: vi.fn(async () => null),
    kocScriptsCreate: vi.fn(async () => {
      throw new Error('unused');
    }),
    kocScriptsList: vi.fn(async () => []),
    kocScriptsGet: vi.fn(async () => null),
    kocScriptsUpdate: vi.fn(async () => null),
    kocScriptsBuildWorkflow: vi.fn(async () => {
      throw new Error('unused');
    }),
    kocScriptsEnqueue: vi.fn(async () => {
      throw new Error('unused');
    }),
    kocScriptsJobBinding: vi.fn(async () => null),
    kocScriptsBindings: vi.fn(async () => []),
    preflightRun: vi.fn(async () => {
      throw new Error('unused');
    }),
    preflightLatest: vi.fn(async () => null),
    preflightList: vi.fn(async () => []),
    approvalsPrepare: vi.fn(async () => {
      throw new Error('unused');
    }),
    kocReferencesCreate: vi.fn(async () => {
      throw new Error('unused');
    }),
    kocReferencesList: vi.fn(async () => []),
    kocReferencesGet: vi.fn(async () => null),
    kocReferencesUpdate: vi.fn(async () => null),
    kocReferencesArchive: vi.fn(async () => null),
    kocReferencesDelete: vi.fn(async () => false),
    kocReferencesUpload: vi.fn(async () => {
      throw new Error('unused');
    }),
    workflowsValidate: vi.fn(async () => ({ valid: false as const, errors: [] })),
    fakeJobsEnqueue: vi.fn(async () => {
      throw new Error('fake enqueue must stay unreachable');
    }),
    fakeJobsCancel: vi.fn(async () => null),
    jobsGetStatus: vi.fn(async () => null),
    jobsList: vi.fn(async () => []),
    jobEvents: vi.fn(async () => []),
    runsGetStatus: vi.fn(async () => null),
    runsList: vi.fn(async () => []),
    assetsList: vi.fn(async () => []),
    assetsGet: vi.fn(async () => null),
    ...overrides,
  };
}

function decisionClient(overrides: Partial<StudioDecisionClient> = {}): StudioDecisionClient {
  return {
    initialize: vi.fn(async () => undefined),
    approvalsList: vi.fn(async () => []),
    approvalsGet: vi.fn(async () => null),
    approvalsDecide: vi.fn(async () => {
      throw new Error('unused');
    }),
    presenceChallengeCreate: vi.fn(async () => {
      throw new Error('unused');
    }),
    reconciliationsList: vi.fn(async () => []),
    reconciliationsGet: vi.fn(async () => null),
    reconciliationsRecord: vi.fn(async () => {
      throw new Error('unused');
    }),
    // M06-1c §6. The default fixture is a fresh database: presence required, nothing unlocked,
    // which is the state the Studio must render without anybody having chosen it.
    presenceState: vi.fn(async () => ({
      contractVersion: 1 as const,
      runtimeInstanceId: 'runtime_00000000000000000000000000000000',
      policy: {
        contractVersion: 1 as const,
        presenceRequired: true,
        sessionTtlSeconds: 8 * 60 * 60,
        revision: 1,
        updatedAt: null,
      },
      session: null,
    })),
    presenceSessionOpen: vi.fn(async () => {
      throw new Error('unused');
    }),
    presenceSessionEnd: vi.fn(async () => {
      throw new Error('unused');
    }),
    presencePolicySet: vi.fn(async () => {
      throw new Error('unused');
    }),
    ...overrides,
  };
}

function liveClient(overrides: Partial<StudioLiveClient> = {}): StudioLiveClient {
  return {
    initialize: vi.fn(async () => undefined),
    liveSliceStatus: vi.fn(async () => {
      throw new Error('not configured');
    }),
    liveJobsEnqueue: vi.fn(async () => {
      throw new Error('not configured');
    }),
    liveJobAuthorization: vi.fn(async () => null),
    liveAuthorizationRelease: vi.fn(async () => {
      throw new Error('not configured');
    }),
    ...overrides,
  };
}

/** The Tạo scene rows: an accordion, one row per scene (M06-1j2 §7). */
function sceneRows(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('button.create-scene-row')];
}

/** Opens the scene row at this position, directly above its own form. */
function openScene(index: number) {
  const row = sceneRows()[index];
  if (!row) throw new Error(`no scene row ${String(index)}`);
  fireEvent.click(row);
  const expanded = document.querySelector<HTMLDetailsElement>(
    '.production-detail .production-expanded-settings',
  );
  if (expanded) expanded.open = true;
}

/** Legacy confirmation scenarios now explicitly save before reviewing a shot (M06-2e). */
async function saveDetailBeforeReview(browserClient: StudioBrowserClient) {
  vi.mocked(browserClient.studioGenerationDraftSave).mockImplementation(async (raw) => {
    const input = raw as StudioGenerationDraftSaveInput;
    return {
      ...input,
      contractVersion: 1,
      revision: input.expectedRevision + 1,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    };
  });
  const detail = document.querySelector<HTMLElement>('.production-detail');
  if (!detail) throw new Error('No open production detail');
  await waitFor(() =>
    expect(detail.querySelector('.draft-state')).not.toHaveTextContent(
      studioMessages.vi['generation.draftLoading'],
    ),
  );
  const save = within(detail).getByRole('button', { name: /^(Lưu cấu hình cảnh|Lưu)$/u });
  if (!save.hasAttribute('disabled')) {
    fireEvent.click(save);
    await waitFor(() => expect(detail.querySelector('.draft-state')).toHaveTextContent('✓ Đã lưu'));
  }
}

/** The existing-media stat tiles, as the text a person reads in each. */
function statTileTexts(form: HTMLElement): string[] {
  return [...form.querySelectorAll('.project-storage-stat')].map((tile) => tile.textContent ?? '');
}

function viRender(node: React.ReactNode) {
  return render(<I18nProvider locale="vi">{node}</I18nProvider>);
}

describe('M06 Studio product surface', () => {
  beforeEach(() => {
    window.localStorage.removeItem('echoo.locale');
    window.sessionStorage.removeItem('echoo.editor.route');
    document.documentElement.lang = 'en';
  });

  it('keeps milestone and issue identifiers out of application-owned Studio copy', () => {
    const engineeringIdentifier = /\bM\d{2}(?:-\d)?\b|\bKI-\d+\b|\bD-\d+\b/u;
    for (const catalogue of Object.values(studioMessages))
      for (const value of Object.values(catalogue))
        expect(value).not.toMatch(engineeringIdentifier);
  });

  it('uses the three-level navigation and keeps project resources out of the global rail', async () => {
    render(<App client={client()} decisionClient={decisionClient()} liveClient={liveClient()} />);
    expect(await screen.findByText('Dự án')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nhân vật' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mở dự án' }));
    expect(await screen.findByRole('button', { name: 'Nội dung' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nhân vật' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
    expect(screen.getByRole('button', { name: 'Content' })).toBeInTheDocument();
  });

  it('lets the person choose light or dark beside the language switch, and remembers it', async () => {
    try {
      const { unmount } = render(
        <App client={client()} decisionClient={decisionClient()} liveClient={liveClient()} />,
      );
      const group = await screen.findByRole('group', { name: 'Giao diện' });
      const system = within(group).getByRole('button', { name: 'Theo hệ thống' });
      const dark = within(group).getByRole('button', { name: 'Tối' });
      const light = within(group).getByRole('button', { name: 'Sáng' });
      expect(system).toHaveAttribute('aria-pressed', 'true');
      expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
      fireEvent.click(dark);
      expect(dark).toHaveAttribute('aria-pressed', 'true');
      expect(system).toHaveAttribute('aria-pressed', 'false');
      expect(document.documentElement.dataset.theme).toBe('dark');
      fireEvent.click(light);
      expect(document.documentElement.dataset.theme).toBe('light');
      // A reload starts from the stored choice, not the system one.
      unmount();
      render(<App client={client()} decisionClient={decisionClient()} liveClient={liveClient()} />);
      expect(
        await screen.findByRole('button', { name: 'Sáng', pressed: true }),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Theo hệ thống' }));
      expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: 'EN' }));
      expect(screen.getByRole('group', { name: 'Appearance' })).toBeInTheDocument();
    } finally {
      window.localStorage.clear();
      delete document.documentElement.dataset.theme;
    }
  });

  it('remembers the chosen locale per browser and falls back to Vietnamese when storage is blocked', async () => {
    try {
      const { unmount } = render(
        <App client={client()} decisionClient={decisionClient()} liveClient={liveClient()} />,
      );
      expect(document.documentElement.lang).toBe('vi');
      fireEvent.click(await screen.findByRole('button', { name: 'EN' }));
      expect(document.documentElement.lang).toBe('en');
      expect(window.localStorage.getItem('echoo.locale')).toBe('en');
      unmount();
      render(<App client={client()} decisionClient={decisionClient()} liveClient={liveClient()} />);
      expect(await screen.findByRole('button', { name: 'Projects' })).toBeInTheDocument();
      window.localStorage.clear();
      const blocked = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('storage blocked');
      });
      try {
        render(
          <App client={client()} decisionClient={decisionClient()} liveClient={liveClient()} />,
        );
        expect(await screen.findByRole('button', { name: 'Dự án' })).toBeInTheDocument();
      } finally {
        blocked.mockRestore();
      }
    } finally {
      window.localStorage.clear();
    }
  });

  it('keeps Georgia out of the display font stack', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'apps', 'studio-web', 'src', 'styles.css'),
      'utf8',
    );
    const display = /--display:\s*([^;]+);/u.exec(css)?.[1] ?? '';
    expect(display).toContain('Cambria');
    expect(display).not.toContain('Georgia');
  });

  it('persists system settings as complete revisions, reloads conflicts, and keeps secrets non-actionable', async () => {
    const initial = {
      providerLibraryReconEnabled: false,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 500,
      defaultMediaOutputParent: 'D:\\Media',
      revision: 4,
      presence: { required: true, sessionTtlSeconds: 28_800, revision: 1 },
    };
    const reloaded = { ...initial, defaultMediaOutputParent: 'D:\\Elsewhere', revision: 5 };
    const systemSettingsGet = vi
      .fn()
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(reloaded);
    const systemSettingsSet = vi.fn(async (input: SystemSettingsSetInput) => {
      if (input.providerLibraryReconEnabled)
        throw new BrowserApplicationError(
          'SYSTEM_SETTINGS_REVISION_CONFLICT',
          false,
          'Settings changed elsewhere',
        );
      return { ...initial, ...input, revision: initial.revision + 1 };
    });
    render(
      <App
        client={client({ systemSettingsGet, systemSettingsSet })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Hệ thống' }));
    expect(await screen.findByRole('heading', { name: 'Cài đặt hệ thống' })).toBeInTheDocument();
    // PROVIDER-LIBRARY-RECON-01: the setting is in effect, so the help says what it does and the
    // "not yet in effect" line is gone.
    expect(
      screen.getByText(/trước mỗi lần tạo Studio sẽ quét toàn bộ thư viện Flow/u),
    ).toBeInTheDocument();
    expect(screen.queryByText(/chưa có hiệu lực/u)).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Quét thư viện nhà cung cấp' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('đã tải lại');
    expect(systemSettingsSet).toHaveBeenCalledWith({
      providerLibraryReconEnabled: true,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 500,
      defaultMediaOutputParent: 'D:\\Media',
      expectedRevision: 4,
    });
    expect(screen.getByLabelText('Đường dẫn thư mục cha')).toHaveValue('D:\\Elsewhere');
    expect(screen.getByText('Kho bí mật').closest('section')?.querySelector('form')).toBeNull();
  });

  it('validates, persists and reloads both concurrency limits with VI/EN safety copy', async () => {
    let stored: SystemSettingsView = {
      providerLibraryReconEnabled: true,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 500,
      defaultMediaOutputParent: 'D:\\Media',
      revision: 4,
      presence: { required: true, sessionTtlSeconds: 28_800, revision: 1 },
    };
    const systemSettingsGet = vi.fn(async () => stored);
    const systemSettingsSet = vi.fn(async (input: SystemSettingsSetInput) => {
      expect(input.expectedRevision).toBe(stored.revision);
      stored = { ...stored, ...input, revision: stored.revision + 1 };
      return stored;
    });
    const props = {
      client: client({ systemSettingsGet, systemSettingsSet }),
      decisionClient: decisionClient(),
      liveClient: liveClient(),
    };
    try {
      const { unmount } = render(<App {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Hệ thống' }));
      const jobs = await screen.findByLabelText('Số việc tạo chạy cùng lúc (1–4)');
      const credits = screen.getByLabelText('Ngưỡng cảnh báo credit đang xử lý (0–400.000)');
      expect(jobs).toHaveValue(1);
      expect(credits).toHaveValue(100000);
      expect(screen.getByText(/Tối đa 1 việc tạo có thể chạy cùng lúc/u)).toBeInTheDocument();
      expect(screen.getByText(/tổng credit đang giữ cho các việc chưa xong/u)).toBeInTheDocument();
      expect(screen.getByText(/Ngưỡng 0 nghĩa là việc nào/u)).toBeInTheDocument();
      expect(
        screen.getByText(/Giảm một trong hai giới hạn không dừng việc đang chạy/u),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/Chỉ chương trình đang điều khiển Chrome mới nhận việc tạo/u),
      ).toBeInTheDocument();

      fireEvent.change(jobs, { target: { value: '5' } });
      fireEvent.click(screen.getByRole('button', { name: 'Lưu giới hạn' }));
      expect(screen.getByRole('alert')).toHaveTextContent('từ 1 đến 4');
      expect(systemSettingsSet).not.toHaveBeenCalled();
      fireEvent.change(jobs, { target: { value: '2' } });
      fireEvent.change(credits, { target: { value: '400001' } });
      fireEvent.click(screen.getByRole('button', { name: 'Lưu giới hạn' }));
      expect(screen.getByRole('alert')).toHaveTextContent('từ 0 đến 400.000');
      expect(systemSettingsSet).not.toHaveBeenCalled();

      fireEvent.change(credits, { target: { value: '250000' } });
      fireEvent.click(screen.getByRole('button', { name: 'Lưu giới hạn' }));
      await waitFor(() => expect(systemSettingsSet).toHaveBeenCalledTimes(1));
      expect(systemSettingsSet).toHaveBeenCalledWith({
        providerLibraryReconEnabled: true,
        maxConcurrentJobs: 2,
        maxInFlightCredits: 250000,
        liveLaunchStaggerMs: 500,
        defaultMediaOutputParent: 'D:\\Media',
        expectedRevision: 4,
      });
      await waitFor(() => expect(jobs).toHaveValue(2));
      unmount();

      render(<App {...props} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Hệ thống' }));
      expect(await screen.findByLabelText('Số việc tạo chạy cùng lúc (1–4)')).toHaveValue(2);
      expect(screen.getByLabelText('Ngưỡng cảnh báo credit đang xử lý (0–400.000)')).toHaveValue(
        250000,
      );
      // D-191: the credit number is a warning threshold. No blocking wording, and the Vietnamese
      // copy carries no untranslated jargon.
      const vi = screen.getByText(/Tối đa 2 việc tạo có thể chạy cùng lúc/u).textContent ?? '';
      expect(vi).toContain('ngưỡng cảnh báo, không phải giới hạn');
      expect(vi).toContain('Echoo vẫn chạy việc đó và hiện cảnh báo');
      expect(vi).toContain('Ngưỡng 0 nghĩa là việc nào có ngân sách lớn hơn 0 cũng được cảnh báo');
      for (const jargon of [
        /reservation/iu,
        /exposure/iu,
        /claim/iu,
        /process/iu,
        /(?:^|\s)H(?:\s|$)/u,
        /chặn/u,
      ])
        expect(vi).not.toMatch(jargon);
      expect(
        screen.getByText(/vượt ngưỡng credit chỉ cảnh báo, không bắt chờ/u),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'EN' }));
      const en = screen.getByText(/Up to 2 generation jobs can run at once/u).textContent ?? '';
      expect(en).toContain('is a warning threshold, not a limit');
      expect(en).toContain('Echoo still runs the job and shows a warning');
      expect(en).toContain('A threshold of 0 warns for any job with a budget above 0');
      expect(en).not.toMatch(/blocks|admitted only/u);
      expect(en).toContain('Only the process that owns Chrome');
      expect(
        screen.getByText(/going over the credit threshold only warns and never makes a job wait/u),
      ).toBeInTheDocument();
      expect(screen.getByLabelText('In-flight credit warning threshold (0–400,000)')).toHaveValue(
        250000,
      );
      expect(screen.getByLabelText('Concurrent generation jobs (1–4)')).toHaveValue(2);
    } finally {
      window.localStorage.clear();
    }
  });

  it('converts the launch delay between seconds shown and integer milliseconds stored', () => {
    expect(launchDelaySeconds(500)).toBe('0.5');
    expect(launchDelaySeconds(0)).toBe('0.0');
    expect(launchDelaySeconds(10000)).toBe('10.0');
    for (const [seconds, milliseconds] of [
      ['0.0', 0],
      ['0', 0],
      ['0.1', 100],
      ['0.5', 500],
      ['1.2', 1200],
      ['10.0', 10000],
      ['10', 10000],
    ] as const) {
      expect(launchDelayMilliseconds(seconds)).toBe(milliseconds);
      expect(Number.isInteger(launchDelayMilliseconds(seconds))).toBe(true);
    }
    for (const invalid of ['', '0.55', '0.05', '10.1', '11', '-1', '-0.1', '1e3', '.5', 'abc'])
      expect(launchDelayMilliseconds(invalid)).toBeNull();
  });

  it('edits the launch delay in seconds, rejects bad input without an API call, and keeps other settings', async () => {
    let stored: SystemSettingsView = {
      providerLibraryReconEnabled: true,
      maxConcurrentJobs: 3,
      maxInFlightCredits: 120000,
      liveLaunchStaggerMs: 500,
      defaultMediaOutputParent: 'D:\\Media',
      revision: 7,
      presence: { required: true, sessionTtlSeconds: 28_800, revision: 1 },
    };
    const systemSettingsGet = vi.fn(async () => stored);
    const systemSettingsSet = vi.fn(async (input: SystemSettingsSetInput) => {
      expect(input.expectedRevision).toBe(stored.revision);
      stored = { ...stored, ...input, revision: stored.revision + 1 };
      return stored;
    });
    try {
      render(
        <App
          client={client({ systemSettingsGet, systemSettingsSet })}
          decisionClient={decisionClient()}
          liveClient={liveClient()}
        />,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Hệ thống' }));
      const delay = await screen.findByLabelText('Giãn cách mở việc (giây)');
      await waitFor(() => expect(delay).toHaveValue(0.5));
      expect(delay).toHaveAttribute('min', '0');
      expect(delay).toHaveAttribute('max', '10');
      expect(delay).toHaveAttribute('step', '0.1');
      expect(
        screen.getByText(
          'Khi chạy nhiều việc, Echoo mở từng cửa sổ Chrome cách nhau khoảng này để máy và mạng kịp tải. 0 = mở cùng lúc.',
        ),
      ).toBeInTheDocument();
      const save = screen.getByRole('button', { name: 'Lưu giới hạn' });

      for (const invalid of ['0.55', '10.1', '-1', '']) {
        fireEvent.change(delay, { target: { value: invalid } });
        fireEvent.click(save);
        expect(screen.getByRole('alert')).toHaveTextContent('từ 0 đến 10');
      }
      expect(systemSettingsSet).not.toHaveBeenCalled();

      for (const [seconds, milliseconds] of [
        ['0.1', 100],
        ['10.0', 10000],
        ['0', 0],
        ['0.5', 500],
      ] as const) {
        const calls = systemSettingsSet.mock.calls.length;
        const revision = stored.revision;
        fireEvent.change(delay, { target: { value: seconds } });
        fireEvent.click(save);
        await waitFor(() => expect(systemSettingsSet).toHaveBeenCalledTimes(calls + 1));
        expect(systemSettingsSet).toHaveBeenLastCalledWith({
          providerLibraryReconEnabled: true,
          maxConcurrentJobs: 3,
          maxInFlightCredits: 120000,
          liveLaunchStaggerMs: milliseconds,
          defaultMediaOutputParent: 'D:\\Media',
          expectedRevision: revision,
        });
        await waitFor(() => expect(delay).toHaveValue(milliseconds / 1000));
      }
      expect(stored).toMatchObject({ liveLaunchStaggerMs: 500, revision: 11 });

      fireEvent.click(screen.getByRole('button', { name: 'EN' }));
      expect(screen.getByLabelText('Delay between job starts (seconds)')).toHaveValue(0.5);
      expect(
        screen.getByText(/opens each Chrome window this far apart.*0 = open together/u),
      ).toBeInTheDocument();
    } finally {
      window.localStorage.clear();
    }
  });

  it('keeps a stored launch delay the display rounds when only another limit changes', async () => {
    const stored: SystemSettingsView = {
      providerLibraryReconEnabled: false,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 250,
      defaultMediaOutputParent: null,
      revision: 2,
      presence: { required: true, sessionTtlSeconds: 28_800, revision: 1 },
    };
    const systemSettingsSet = vi.fn(async (input: SystemSettingsSetInput) => ({
      ...stored,
      ...input,
      revision: 3,
    }));
    render(
      <App
        client={client({ systemSettingsGet: vi.fn(async () => stored), systemSettingsSet })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Hệ thống' }));
    const jobs = await screen.findByLabelText('Số việc tạo chạy cùng lúc (1–4)');
    await waitFor(() => expect(jobs).toHaveValue(1));
    fireEvent.change(jobs, { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu giới hạn' }));
    await waitFor(() =>
      expect(systemSettingsSet).toHaveBeenCalledWith(
        expect.objectContaining({ maxConcurrentJobs: 2, liveLaunchStaggerMs: 250 }),
      ),
    );
  });

  it('shows data-root refusal and can clear the default output parent', async () => {
    const settings = {
      providerLibraryReconEnabled: false,
      maxConcurrentJobs: 1,
      maxInFlightCredits: 100000,
      liveLaunchStaggerMs: 500,
      defaultMediaOutputParent: 'D:\\Media',
      revision: 4,
      presence: { required: true, sessionTtlSeconds: 28_800, revision: 1 },
    };
    const systemSettingsSet = vi
      .fn<(input: SystemSettingsSetInput) => Promise<SystemSettingsView>>()
      .mockRejectedValueOnce(
        new BrowserApplicationError('path_inside_data_root', false, 'Folder is internal'),
      )
      .mockResolvedValueOnce({ ...settings, defaultMediaOutputParent: null, revision: 5 });
    render(
      <App
        client={client({ systemSettingsGet: vi.fn(async () => settings), systemSettingsSet })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Hệ thống' }));
    const field = await screen.findByLabelText('Đường dẫn thư mục cha');
    fireEvent.change(field, { target: { value: 'D:\\Echoo-data' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thư mục cha' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Không thể dùng thư mục dữ liệu nội bộ của Echoo.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Xoá thư mục cha' }));
    await waitFor(() =>
      expect(systemSettingsSet).toHaveBeenLastCalledWith({
        providerLibraryReconEnabled: false,
        maxConcurrentJobs: 1,
        maxInFlightCredits: 100000,
        liveLaunchStaggerMs: 500,
        defaultMediaOutputParent: null,
        expectedRevision: 4,
      }),
    );
  });

  it('prefills but never saves a suggested project folder', async () => {
    const projectStorageSet = vi.fn();
    const projectStorageSuggestFolder = vi.fn(async () => ({
      suggestion: 'D:\\Media\\Chiến dịch mùa thu',
    }));
    render(
      <App
        client={client({
          projectStorageGet: vi.fn(async () => null),
          projectStorageSet,
          projectStorageSuggestFolder,
        })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt dự án' }));
    expect(await screen.findByLabelText('Đường dẫn thư mục')).toHaveValue(
      'D:\\Media\\Chiến dịch mùa thu',
    );
    expect(screen.getByText(/chưa được lưu hay tạo thư mục/u)).toBeInTheDocument();
    expect(projectStorageSet).not.toHaveBeenCalled();
  });

  it('shows project media-folder validation from the server without inventing a default folder', async () => {
    const projectStorageSet = vi.fn(async () => {
      throw new BrowserApplicationError(
        'path_not_absolute',
        false,
        'Project storage action refused',
      );
    });
    render(
      <App
        client={client({
          projectStorageGet: vi.fn(async () => null),
          projectStorageExports: vi.fn(async () => []),
          projectStorageSet,
        })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt dự án' }));
    const form = await screen.findByRole('form', { name: 'Thư mục xuất media' });
    expect(within(form).getByText('Chưa cấu hình thư mục')).toBeInTheDocument();
    fireEvent.change(within(form).getByLabelText('Đường dẫn thư mục'), {
      target: { value: 'relative-folder' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Lưu thư mục media' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'Thư mục phải là đường dẫn Windows tuyệt đối.',
    );
    expect(projectStorageSet).toHaveBeenCalledWith(
      expect.objectContaining({ mediaOutputFolder: 'relative-folder' }),
    );
  });

  it('shows counts and directly queues the counted existing media in one click', async () => {
    const projectStorageExportExistingPreview = vi.fn(async () => ({
      eligible: 5,
      alreadyExportedAtCurrentRevision: 1,
      pendingAtCurrentRevision: 1,
      nonRetryableAtCurrentRevision: 1,
      willQueue: 2,
    }));
    const projectStorageExportExistingRun = vi.fn(async () => ({
      queued: 2,
      failed: 1,
      skipped: 2,
    }));
    render(
      <App
        client={client({
          projectStorageGet: vi.fn(async () => ({
            projectId: project.id,
            mediaOutputFolder: 'D:\\Media\\Existing',
            autoExportGeneratedMedia: true,
            revision: 7,
            destinationRevision: 3,
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
          })),
          projectStorageExports: vi.fn(async () => []),
          projectStorageExportExistingPreview,
          projectStorageExportExistingRun,
        })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt dự án' }));
    const form = await screen.findByRole('form', { name: 'Thư mục xuất media' });
    const action = await within(form).findByRole('button', { name: 'Xuất 2 media hiện có' });
    expect(action).toBeEnabled();
    // Each tile says its number once and its label once; the counted sentence is the banner's.
    expect(statTileTexts(form)).toEqual([
      '5media đủ điều kiện',
      '1đã xuất',
      '1đang chờ xuất',
      '2chưa xuất',
      '1lỗi',
    ]);
    expect(within(form).getByText('2 media chưa được xuất')).toBeInTheDocument();
    expect(projectStorageExportExistingPreview).toHaveBeenCalledTimes(1);
    fireEvent.click(within(form).getByRole('button', { name: 'Làm mới' }));
    await waitFor(() => expect(projectStorageExportExistingPreview).toHaveBeenCalledTimes(2));
    fireEvent.click(action);
    await waitFor(() =>
      expect(projectStorageExportExistingRun).toHaveBeenCalledWith({
        projectId: project.id,
        expectedRevision: 7,
      }),
    );
    await waitFor(() => expect(projectStorageExportExistingPreview).toHaveBeenCalledTimes(3));
    expect(await within(form).findByRole('status')).toHaveTextContent('Đã xếp 2, lỗi 1, bỏ qua 2');
  });

  it('shows a non-actionable completion line when no existing media needs export', async () => {
    render(
      <App
        client={client({
          projectStorageGet: vi.fn(async () => ({
            projectId: project.id,
            mediaOutputFolder: 'D:\\Media\\Existing',
            autoExportGeneratedMedia: true,
            revision: 7,
            destinationRevision: 3,
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
          })),
          projectStorageExports: vi.fn(async () => []),
          projectStorageExportExistingPreview: vi.fn(async () => ({
            eligible: 5,
            alreadyExportedAtCurrentRevision: 5,
            pendingAtCurrentRevision: 0,
            nonRetryableAtCurrentRevision: 0,
            willQueue: 0,
          })),
        })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt dự án' }));
    const form = await screen.findByRole('form', { name: 'Thư mục xuất media' });
    expect(await within(form).findByText('Đã xuất hết media hiện có')).toBeInTheDocument();
    expect(within(form).queryByRole('button', { name: /Xuất .*media hiện có/u })).toBeNull();
  });

  it.each([
    [
      {
        eligible: 0,
        alreadyExportedAtCurrentRevision: 0,
        pendingAtCurrentRevision: 0,
        nonRetryableAtCurrentRevision: 0,
        willQueue: 0,
      },
      'Chưa có media nào',
    ],
    [
      {
        eligible: 3,
        alreadyExportedAtCurrentRevision: 0,
        pendingAtCurrentRevision: 0,
        nonRetryableAtCurrentRevision: 2,
        willQueue: 0,
      },
      'Không còn media có thể xuất',
    ],
  ])('renders the non-actionable existing-media banner %s', async (preview, banner) => {
    render(
      <App
        client={client({
          projectStorageGet: vi.fn(async () => ({
            projectId: project.id,
            mediaOutputFolder: 'D:\\Media\\Existing',
            autoExportGeneratedMedia: true,
            revision: 7,
            destinationRevision: 3,
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
          })),
          projectStorageExports: vi.fn(async () => []),
          projectStorageExportExistingPreview: vi.fn(async () => preview),
        })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt dự án' }));
    const form = await screen.findByRole('form', { name: 'Thư mục xuất media' });
    expect(await within(form).findByText(banner)).toBeInTheDocument();
    expect(within(form).queryByRole('button', { name: /Xuất .*media hiện có/u })).toBeNull();
  });

  it('shows the no-folder banner while retaining the five stat tiles', async () => {
    render(
      <App
        client={client({
          projectStorageGet: vi.fn(async () => null),
          projectStorageExports: vi.fn(async () => []),
        })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt dự án' }));
    const form = await screen.findByRole('form', { name: 'Thư mục xuất media' });
    expect(
      await within(form).findByText('Lưu thư mục xuất trước để xuất media hiện có.'),
    ).toBeInTheDocument();
    expect(statTileTexts(form)).toEqual([
      '0media đủ điều kiện',
      '0đã xuất',
      '0đang chờ xuất',
      '0chưa xuất',
      '0lỗi',
    ]);
    expect(within(form).queryByRole('button', { name: /Xuất .*media hiện có/u })).toBeNull();
  });

  it('refetches counts silently when the direct existing-media action is stale', async () => {
    const projectStorageGet = vi
      .fn()
      .mockResolvedValueOnce({
        projectId: project.id,
        mediaOutputFolder: 'D:\\Media\\Existing',
        autoExportGeneratedMedia: true,
        revision: 7,
        destinationRevision: 3,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      })
      .mockResolvedValue({
        projectId: project.id,
        mediaOutputFolder: 'D:\\Media\\Existing',
        autoExportGeneratedMedia: true,
        revision: 8,
        destinationRevision: 4,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      });
    const projectStorageExportExistingPreview = vi
      .fn()
      .mockResolvedValueOnce({
        eligible: 2,
        alreadyExportedAtCurrentRevision: 0,
        pendingAtCurrentRevision: 0,
        nonRetryableAtCurrentRevision: 0,
        willQueue: 2,
      })
      .mockResolvedValue({
        eligible: 2,
        alreadyExportedAtCurrentRevision: 1,
        pendingAtCurrentRevision: 0,
        nonRetryableAtCurrentRevision: 0,
        willQueue: 1,
      });
    const projectStorageExportExistingRun = vi.fn(async () => {
      throw new BrowserApplicationError(
        'STUDIO_PROJECT_STORAGE_REVISION_CONFLICT',
        false,
        'Project storage action refused',
      );
    });
    render(
      <App
        client={client({
          projectStorageGet,
          projectStorageExports: vi.fn(async () => []),
          projectStorageExportExistingPreview,
          projectStorageExportExistingRun,
        })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt dự án' }));
    const form = await screen.findByRole('form', { name: 'Thư mục xuất media' });
    fireEvent.click(await within(form).findByRole('button', { name: 'Xuất 2 media hiện có' }));
    await waitFor(() => expect(projectStorageGet).toHaveBeenCalledTimes(2));
    expect(await within(form).findByRole('button', { name: 'Xuất 1 media hiện có' })).toBeEnabled();
    expect(within(form).queryByRole('alert')).toBeNull();
  });

  it('fills only the draft field from a picked folder and keeps cancel and failure distinct', async () => {
    const projectStoragePickFolder = vi
      .fn()
      .mockResolvedValueOnce({ status: 'selected' as const, path: 'D:\\Phim\\Tết' })
      .mockResolvedValueOnce({ status: 'cancelled' as const })
      .mockResolvedValueOnce({ status: 'failed' as const, reason: 'picker_failed' as const });
    render(
      <App
        client={client({
          projectStorageGet: vi.fn(async () => null),
          projectStorageExports: vi.fn(async () => []),
          projectStoragePickFolder,
        })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt dự án' }));
    const form = await screen.findByRole('form', { name: 'Thư mục xuất media' });
    const picker = within(form).getByRole('button', { name: 'Chọn thư mục…' });
    fireEvent.click(picker);
    await waitFor(() =>
      expect(within(form).getByLabelText('Đường dẫn thư mục')).toHaveValue('D:\\Phim\\Tết'),
    );
    fireEvent.click(picker);
    await waitFor(() => expect(projectStoragePickFolder).toHaveBeenCalledTimes(2));
    expect(within(form).queryByRole('alert')).toBeNull();
    fireEvent.click(picker);
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'Không thể mở trình chọn thư mục.',
    );
  });

  it('shows the picker-pending label until the local dialog returns', async () => {
    let complete: ((result: { status: 'selected'; path: string }) => void) | undefined;
    const projectStoragePickFolder = vi.fn(
      () =>
        new Promise<{ status: 'selected'; path: string }>((resolve) => {
          complete = resolve;
        }),
    );
    render(
      <App
        client={client({
          projectStorageGet: vi.fn(async () => null),
          projectStorageExports: vi.fn(async () => []),
          projectStoragePickFolder,
        })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt dự án' }));
    const form = await screen.findByRole('form', { name: 'Thư mục xuất media' });
    fireEvent.click(within(form).getByRole('button', { name: 'Chọn thư mục…' }));
    const pending = await within(form).findByRole('button', {
      name: 'Đang mở hộp thoại chọn thư mục…',
    });
    expect(pending).toBeDisabled();
    complete?.({ status: 'selected', path: 'D:\\Phim\\Tết' });
    await waitFor(() =>
      expect(within(form).getByLabelText('Đường dẫn thư mục')).toHaveValue('D:\\Phim\\Tết'),
    );
  });

  it('keeps a UNC folder returned by the picker out of the draft field', async () => {
    const projectStorageSet = vi.fn();
    render(
      <App
        client={client({
          projectStorageGet: vi.fn(async () => null),
          projectStorageExports: vi.fn(async () => []),
          projectStorageSet,
          projectStoragePickFolder: vi.fn(async () => ({
            status: 'failed' as const,
            reason: 'path_unc_refused' as const,
          })),
        })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt dự án' }));
    const form = await screen.findByRole('form', { name: 'Thư mục xuất media' });
    fireEvent.click(within(form).getByRole('button', { name: 'Chọn thư mục…' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'Không hỗ trợ đường dẫn mạng UNC.',
    );
    expect(within(form).getByLabelText('Đường dẫn thư mục')).toHaveValue('');
    expect(projectStorageSet).not.toHaveBeenCalled();
  });

  it('saves the auto-export switch with the stored folder, not unsaved draft text', async () => {
    let complete: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const projectStorageSet = vi.fn(async () => {
      await pending;
      return {
        projectId: project.id,
        mediaOutputFolder: 'D:\\Media\\Stored',
        autoExportGeneratedMedia: false,
        revision: 8,
        destinationRevision: 3,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      };
    });
    render(
      <App
        client={client({
          projectStorageGet: vi.fn(async () => ({
            projectId: project.id,
            mediaOutputFolder: 'D:\\Media\\Stored',
            autoExportGeneratedMedia: true,
            revision: 7,
            destinationRevision: 3,
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
          })),
          projectStorageExports: vi.fn(async () => []),
          projectStorageSet,
        })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt dự án' }));
    const form = await screen.findByRole('form', { name: 'Thư mục xuất media' });
    fireEvent.change(within(form).getByLabelText('Đường dẫn thư mục'), {
      target: { value: 'D:\\Media\\Unsaved' },
    });
    const toggle = within(form).getByRole('switch');
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(projectStorageSet).toHaveBeenCalledWith({
        projectId: project.id,
        mediaOutputFolder: 'D:\\Media\\Stored',
        autoExportGeneratedMedia: false,
        expectedRevision: 7,
      }),
    );
    expect(toggle).toBeDisabled();
    expect(within(form).getByText('Đang lưu…')).toBeInTheDocument();
    complete?.();
    await waitFor(() => expect(toggle).toBeEnabled());
  });

  it('reverts a failed auto-export toggle and keeps its typed error in that card', async () => {
    const projectStorageSet = vi.fn(async () => {
      throw new BrowserApplicationError(
        'path_inside_data_root',
        false,
        'Project storage action refused',
      );
    });
    render(
      <App
        client={client({
          projectStorageGet: vi.fn(async () => ({
            projectId: project.id,
            mediaOutputFolder: 'D:\\Media\\Stored',
            autoExportGeneratedMedia: true,
            revision: 7,
            destinationRevision: 3,
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
          })),
          projectStorageExports: vi.fn(async () => []),
          projectStorageSet,
        })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt dự án' }));
    const form = await screen.findByRole('form', { name: 'Thư mục xuất media' });
    const toggle = within(form).getByRole('switch');
    fireEvent.click(toggle);
    const alert = await within(form).findByRole('alert');
    expect(alert).toHaveTextContent('Không thể dùng thư mục dữ liệu nội bộ của Echoo.');
    expect(alert.closest('section')).toContainElement(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
  });

  it('keeps the stored auto-export value when saving a changed folder', async () => {
    const projectStorageSet = vi.fn(async () => ({
      projectId: project.id,
      mediaOutputFolder: 'D:\\Media\\New folder',
      autoExportGeneratedMedia: false,
      revision: 8,
      destinationRevision: 4,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    }));
    render(
      <App
        client={client({
          projectStorageGet: vi.fn(async () => ({
            projectId: project.id,
            mediaOutputFolder: 'D:\\Media\\Stored',
            autoExportGeneratedMedia: false,
            revision: 7,
            destinationRevision: 3,
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
          })),
          projectStorageExports: vi.fn(async () => []),
          projectStorageSet,
        })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt dự án' }));
    const form = await screen.findByRole('form', { name: 'Thư mục xuất media' });
    fireEvent.change(within(form).getByLabelText('Đường dẫn thư mục'), {
      target: { value: 'D:\\Media\\New folder' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Lưu thư mục media' }));
    await waitFor(() =>
      expect(projectStorageSet).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaOutputFolder: 'D:\\Media\\New folder',
          autoExportGeneratedMedia: false,
        }),
      ),
    );
  });

  /**
   * The parent refresh is fired and forgotten, so the `storage` prop can still carry the revision a
   * save has just superseded. Every save must send the revision the previous save returned.
   */
  function storedView(overrides: Partial<ProjectStorageView> = {}): ProjectStorageView {
    return {
      projectId: project.id,
      mediaOutputFolder: 'D:\\Media\\Stored',
      autoExportGeneratedMedia: true,
      revision: 7,
      destinationRevision: 3,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      ...overrides,
    };
  }

  async function openStorageSettings(overrides: Partial<StudioBrowserClient>) {
    render(
      <App
        client={client({ projectStorageExports: vi.fn(async () => []), ...overrides })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cài đặt dự án' }));
    return screen.findByRole('form', { name: 'Thư mục xuất media' });
  }

  it('sends the revision the previous toggle returned, not the stale prop revision', async () => {
    const projectStorageSet = vi
      .fn()
      .mockResolvedValueOnce(storedView({ autoExportGeneratedMedia: false, revision: 8 }))
      .mockResolvedValueOnce(storedView({ autoExportGeneratedMedia: true, revision: 9 }));
    const form = await openStorageSettings({
      // The server keeps answering with the old view, as a refresh that has not landed would.
      projectStorageGet: vi.fn(async () => storedView()),
      projectStorageSet,
    });
    const toggle = within(form).getByRole('switch');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    await waitFor(() => expect(projectStorageSet).toHaveBeenCalledTimes(2));
    expect(projectStorageSet).toHaveBeenNthCalledWith(1, {
      projectId: project.id,
      mediaOutputFolder: 'D:\\Media\\Stored',
      autoExportGeneratedMedia: false,
      expectedRevision: 7,
    });
    expect(projectStorageSet).toHaveBeenNthCalledWith(2, {
      projectId: project.id,
      mediaOutputFolder: 'D:\\Media\\Stored',
      autoExportGeneratedMedia: true,
      expectedRevision: 8,
    });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(within(form).queryByRole('alert')).toBeNull();
  });

  it('toggles with the revision and folder the folder save returned', async () => {
    const projectStorageSet = vi
      .fn()
      .mockResolvedValueOnce(storedView({ mediaOutputFolder: 'D:\\Media\\New', revision: 8 }))
      .mockResolvedValueOnce(
        storedView({
          mediaOutputFolder: 'D:\\Media\\New',
          autoExportGeneratedMedia: false,
          revision: 9,
        }),
      );
    const form = await openStorageSettings({
      projectStorageGet: vi.fn(async () => storedView()),
      projectStorageSet,
    });
    fireEvent.change(within(form).getByLabelText('Đường dẫn thư mục'), {
      target: { value: 'D:\\Media\\New' },
    });
    const save = within(form).getByRole('button', { name: 'Lưu thư mục media' });
    fireEvent.click(save);
    await waitFor(() => expect(save).toBeEnabled());
    expect(within(form).getByText('D:\\Media\\New')).toBeInTheDocument();
    fireEvent.click(within(form).getByRole('switch'));
    await waitFor(() => expect(projectStorageSet).toHaveBeenCalledTimes(2));
    expect(projectStorageSet).toHaveBeenLastCalledWith({
      projectId: project.id,
      mediaOutputFolder: 'D:\\Media\\New',
      autoExportGeneratedMedia: false,
      expectedRevision: 8,
    });
  });

  it('reloads the stored settings on a revision conflict instead of showing the folder error', async () => {
    const projectStorageGet = vi
      .fn()
      .mockResolvedValueOnce(storedView())
      .mockResolvedValue(
        storedView({
          mediaOutputFolder: 'D:\\Media\\Elsewhere',
          autoExportGeneratedMedia: false,
          revision: 11,
          destinationRevision: 4,
        }),
      );
    const projectStorageSet = vi
      .fn()
      .mockRejectedValueOnce(
        new BrowserApplicationError(
          'STUDIO_PROJECT_STORAGE_REVISION_CONFLICT',
          false,
          'Project storage action refused',
        ),
      )
      .mockResolvedValueOnce(
        storedView({
          mediaOutputFolder: 'D:\\Media\\Elsewhere',
          autoExportGeneratedMedia: true,
          revision: 12,
          destinationRevision: 4,
        }),
      );
    const form = await openStorageSettings({ projectStorageGet, projectStorageSet });
    const toggle = within(form).getByRole('switch');
    const callsBeforeToggle = projectStorageGet.mock.calls.length;
    fireEvent.click(toggle);
    const alert = await within(form).findByRole('alert');
    expect(alert).toHaveTextContent(
      'Cài đặt vừa thay đổi ở nơi khác — đã tải lại. Thử lại nếu cần.',
    );
    expect(alert).not.toHaveTextContent('Echoo không thể lưu thư mục này.');
    expect(alert.closest('section')).toContainElement(toggle);
    expect(projectStorageGet.mock.calls.length).toBeGreaterThan(callsBeforeToggle);
    expect(projectStorageSet).toHaveBeenCalledTimes(1);
    // The switch and the saved folder now show what the server holds, not a local revert.
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(within(form).getByText('D:\\Media\\Elsewhere')).toBeInTheDocument();
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(projectStorageSet).toHaveBeenLastCalledWith({
        projectId: project.id,
        mediaOutputFolder: 'D:\\Media\\Elsewhere',
        autoExportGeneratedMedia: true,
        expectedRevision: 11,
      }),
    );
  });

  it('describes an unknown auto-export failure without calling it a folder error', async () => {
    const form = await openStorageSettings({
      projectStorageGet: vi.fn(async () => storedView()),
      projectStorageSet: vi.fn(async () => {
        throw new BrowserApplicationError('SOMETHING_NEW', false, 'Project storage action refused');
      }),
    });
    const toggle = within(form).getByRole('switch');
    fireEvent.click(toggle);
    expect(await within(form).findByRole('alert')).toHaveTextContent(
      'Không thể lưu cài đặt tự động xuất.',
    );
    expect(toggle).toHaveAttribute('aria-checked', 'true');
  });

  /**
   * M06-1k §3.0. The Job Center is a peer of Dự án, not a tab inside one.
   *
   * It answers *across everything I have, what needs me?*, which is unanswerable from inside a single
   * project — and a surface reachable only after choosing a project could not show the jobs that
   * belong to no project at all. A beautiful route nobody can find is not a deliverable.
   */
  it('reaches the Job Center from the top-level rail without entering a project', async () => {
    const mocked = client();
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    const entry = await screen.findByRole('button', { name: 'Trung tâm việc' });
    // Still on the gallery: no project has been opened, and none needs to be.
    expect(screen.getByRole('button', { name: 'Mở dự án' })).toBeInTheDocument();
    fireEvent.click(entry);
    expect(
      await screen.findByText('Toàn bộ lần tạo của anh, theo dự án — nội dung — cảnh.'),
    ).toBeInTheDocument();
    expect(mocked.studioJobCenter).toHaveBeenCalled();
    // A global read, not a per-project one: nothing about this surface names a project.
    expect(vi.mocked(mocked.studioJobCenter).mock.calls[0]?.[0]).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'EN' }));
    expect(screen.getByRole('button', { name: 'Job Center' })).toBeInTheDocument();
  });

  /**
   * M06-1k §6. Edit is a deep link, not a second editor.
   *
   * From a job in the global Job Center, the person lands on the project, the content, the scene and
   * the surface that already configures a generation for that target — the one that loads the saved
   * per-target draft on its own. Nothing about the configuration travels with the link, because a
   * second source for it is a second place a generation can be described.
   */
  it('deep-links from a Job Center job to the surface that configures that target', async () => {
    const contentItem = {
      contractVersion: 1 as const,
      id: 'studio_content_ui',
      projectId: project.id,
      contentDate: '2026-09-07',
      title: 'Nhảy trước camera',
      kind: 'video' as const,
      scriptId: 'script_ui',
      sceneCount: 1,
      completedSceneCount: 0,
      state: 'needs_attention' as const,
      revision: 1,
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    };
    const failedJob = {
      contractVersion: 1 as const,
      projectId: project.id,
      jobId: 'job_edit_me',
      providerId: 'google_flow',
      providerDisplayName: 'Google Flow',
      targetKind: 'content_result' as const,
      state: 'failed',
      terminal: true,
      failure: { code: 'LIVE_SURFACE_CHANGED', detail: 'surface', retryable: false },
      requestedOutputCount: 1,
      usableOutputCount: 0,
      candidates: [],
      createdAt: '2026-09-07T00:00:00.000Z',
      runs: [],
      retryOfJobId: null,
      updatedAt: '2026-09-07T00:01:00.000Z',
    };
    const mocked = client({
      studioContentsList: vi.fn(async () => [contentItem]),
      studioContentsGet: vi.fn(async () => contentItem),
      studioContentResults: vi.fn(async () => []),
      kocScriptsGet: vi.fn(async () => ({
        id: 'script_ui',
        contractVersion: 1 as const,
        projectId: project.id,
        profileId: 'koc_profile_ui',
        title: contentItem.title,
        brief: '',
        burnSubtitles: false,
        scenes: [{ order: 1, description: 'Cảnh nhảy', durationSeconds: 8 }],
        referenceIds: [],
        revision: 1,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      })),
      studioJobCenter: vi.fn(async () => ({
        contractVersion: 1 as const,
        projects: [{ projectId: project.id, projectName: project.name }],
        contents: [
          { contentId: contentItem.id, projectId: project.id, contentTitle: contentItem.title },
        ],
        sceneLabels: [{ contentId: contentItem.id, sceneOrder: 1, sceneLabel: 'Cảnh nhảy' }],
        entries: [
          {
            generation: failedJob,
            projectId: project.id,
            contentId: contentItem.id,
            sceneOrder: 1,
          },
        ],
        truncated: false,
        totalJobCount: 1,
      })),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Trung tâm việc' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa cấu hình' }));
    // Landed inside the project, on that content, on the surface that configures a video generation.
    expect(await screen.findByRole('button', { name: 'Tạo' })).toHaveClass('active');
    await waitFor(() => expect(mocked.studioContentsGet).toHaveBeenCalledWith(contentItem.id));
    // The draft is read by the surface, keyed by its own target — not carried by the link.
    await waitFor(() =>
      expect(mocked.studioGenerationDraftGet).toHaveBeenCalledWith(
        expect.objectContaining({ contentId: contentItem.id, sceneOrder: 1 }),
      ),
    );
  });

  it('keeps deterministic fake enqueue out of every creative screen', async () => {
    const mocked = client();
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    await screen.findByText('Dự án');
    expect(screen.queryByText(/fake job|deterministic fake/iu)).not.toBeInTheDocument();
    expect(mocked.fakeJobsEnqueue).not.toHaveBeenCalled();
  });

  it('primary submit text has a computed colour distinct from its background', async () => {
    render(
      <App
        client={client({ studioProjectsList: vi.fn(async () => []) })}
        decisionClient={decisionClient()}
        liveClient={liveClient()}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Dự án mới' }));
    const submit = screen.getByRole('button', { name: 'Tạo dự án' });
    const style = getComputedStyle(submit);
    expect(style.color).not.toBe('');
    expect(style.backgroundColor).not.toBe('');
    expect(style.color).not.toBe(style.backgroundColor);
  });

  it.each(M06_1_PLACEHOLDER_REGISTRY)(
    'placeholder $id renders the shared badge and no posting control',
    ({ titleKey, bodyKey }) => {
      const rendered = viRender(<ProductPlaceholder titleKey={titleKey} bodyKey={bodyKey} />);
      expect(screen.getByText('Đang phát triển')).toBeInTheDocument();
      expect(rendered.container.querySelector(`[data-placeholder="${titleKey}"]`)).not.toBeNull();
      expect(rendered.container.querySelector('form')).toBeNull();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    },
  );

  it('shows the provider-link form only in project settings', async () => {
    const enabled = client({
      systemStatus: vi.fn(async () => ({
        contractVersion: 1 as const,
        status: 'ready' as const,
        milestone: 'M06' as const,
        executionMode: 'live_provider_capable' as const,
        liveProviderSupported: true,
        billableActionsSupported: true,
        networkProvidersEnabled: true,
        billableActionsEnabled: true,
        providerReadiness: [],
        approvalToolsExposed: false as const,
        databaseMigrations: Array.from({ length: 22 }, (_, index) => index + 1),
      })),
    });
    render(<App client={enabled} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    expect(screen.queryByLabelText('Mã dự án phía nhà cung cấp')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cài đặt dự án' }));
    expect(await screen.findByLabelText('Mã dự án phía nhà cung cấp')).toBeInTheDocument();
  });

  it('renders unknown readiness honestly without claiming ready or unavailable', () => {
    viRender(<ReadinessBadge provider={flowCapability} />);
    expect(screen.getByText(/Chưa kiểm tra/u)).toBeInTheDocument();
    expect(screen.queryByText(/^Sẵn sàng$/u)).not.toBeInTheDocument();
    expect(screen.queryByText(/Không sẵn sàng/u)).not.toBeInTheDocument();
  });

  it('explains an unsupported provider choice while preserving readiness as a separate fact', () => {
    viRender(
      <ProviderChoices
        providers={[flowCapability]}
        request={{
          mediaType: 'image',
          aspectRatio: '9:16',
          model: 'image',
          batchCount: 1,
        }}
        selectedId=""
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText(/không hỗ trợ tạo ảnh/iu)).toBeInTheDocument();
    expect(screen.getByRole('radio')).toBeDisabled();
  });

  it.each([
    [
      { state: 'readable', amount: 0, unit: 'credit', noCharge: true } as const,
      /Không tốn phí/u,
      false,
    ],
    [
      { state: 'readable', amount: 12, unit: 'credit', noCharge: false } as const,
      /12 credit/u,
      false,
    ],
    [{ state: 'unreadable', reason: 'not_supplied' } as const, /Không đọc được/u, true],
  ])(
    'shows request preflight quote truth and blocks only unreadable quotes',
    (quote, label, disabled) => {
      const preflight: GenerationPreflightView = {
        contractVersion: 1,
        providerId: 'google_flow',
        request: {
          mediaType: 'video',
          aspectRatio: '9:16',
          duration: '8s',
          resolution: '360p',
          model: 'Synthetic Test Video Model',
          batchCount: 1,
        },
        quote,
        authorizedBudget: { amount: 12, unit: 'credit' },
        canSubmit: !disabled,
        refusalReason: disabled ? 'quote_unreadable' : null,
      };
      viRender(
        <GenerationConfirmation
          open
          preflight={preflight}
          description="Cảnh 1"
          onClose={vi.fn()}
          onConfirm={vi.fn()}
        />,
      );
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
      expect(screen.getByRole('button', { name: /Chuẩn bị yêu cầu/u })).toHaveProperty(
        'disabled',
        disabled,
      );
    },
  );

  it('offers no retry action for an uncertain side effect', () => {
    viRender(<HumanState state="uncertain" onAction={vi.fn()} />);
    expect(screen.getByText(/Chưa rõ kết quả/u)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Kiểm tra lại/u })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Thử lại/u })).not.toBeInTheDocument();
  });

  it.each([
    [
      'LIVE_AUTHORIZATION_STALE',
      'Nội dung hoặc cấu hình đã thay đổi sau lần phê duyệt trước.',
      'Mở để review lại',
    ],
    ['LIVE_REFERENCE_UNRESOLVED', 'Tư liệu đã thiếu hoặc thay đổi.', 'Mở cấu hình tư liệu'],
    ['LIVE_SPEND_CAP_EXCEEDED', 'không thể chạy lại', 'Mở cảnh để tạo lần mới'],
    [
      'LIVE_SURFACE_CHANGED',
      'Giao diện nhà cung cấp cần được kiểm tra lại.',
      'Mở cảnh để kiểm tra nhà cung cấp',
    ],
  ])('renders reason-specific waiting_for_user navigation for %s', (code, explanation, action) => {
    const onOpen = vi.fn();
    const mocked = client();
    const generation: StudioGenerationResultView = {
      contractVersion: 1,
      projectId: project.id,
      jobId: `job_${code}`,
      providerId: 'google_flow',
      providerDisplayName: 'Google Flow',
      createdAt: '2026-09-07T00:00:00.000Z',
      targetKind: 'content_result',
      state: 'waiting_for_user',
      terminal: false,
      failure: { code, detail: code, retryable: false },
      requestedOutputCount: 1,
      usableOutputCount: 0,
      candidates: [],
      updatedAt: project.updatedAt,
    };
    render(
      <I18nProvider locale="vi">
        <StudioErrorProvider locale="vi">
          <GenerationAttention
            generation={generation}
            onOpen={onOpen}
            onRefresh={vi.fn(async () => undefined)}
            client={mocked}
          />
        </StudioErrorProvider>
      </I18nProvider>,
    );
    expect(screen.getByText(new RegExp(explanation, 'u'))).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: action }));
    expect(onOpen).toHaveBeenCalledOnce();
    expect(mocked.fakeJobsCancel).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Thử lại/u })).not.toBeInTheDocument();
    // No cause approves, rebinds or resumes the job that is waiting (M06-1j2 §4, D-151).
    expect(screen.queryByRole('button', { name: /phê duyệt|Xác nhận|tiếp tục/iu })).toBeNull();
  });

  it('discards an eligible waiting job through the existing cancellation path', async () => {
    const mocked = client();
    const generation: StudioGenerationResultView = {
      contractVersion: 1,
      projectId: project.id,
      jobId: 'job_waiting_discard',
      providerId: 'google_flow',
      providerDisplayName: 'Google Flow',
      createdAt: '2026-09-07T00:00:00.000Z',
      targetKind: 'content_result',
      state: 'waiting_for_user',
      terminal: false,
      canDiscard: true,
      failure: { code: 'LIVE_SPEND_CAP_EXCEEDED', detail: 'cap', retryable: false },
      requestedOutputCount: 1,
      usableOutputCount: 0,
      candidates: [],
      updatedAt: project.updatedAt,
    };
    render(
      <I18nProvider locale="vi">
        <StudioErrorProvider locale="vi">
          <GenerationAttention
            generation={generation}
            onOpen={vi.fn()}
            onRefresh={vi.fn(async () => undefined)}
            client={mocked}
          />
        </StudioErrorProvider>
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ việc' }));
    await waitFor(() => expect(mocked.fakeJobsCancel).toHaveBeenCalledWith('job_waiting_discard'));
  });

  it.each([
    ['queued', 'Đang chờ tới lượt'],
    ['running', 'Đang tạo…'],
    ['waiting_for_user', 'Cần xử lý'],
    ['manual_review', 'Cần xem lại'],
    ['completed', 'Đã có media'],
    ['rejected', 'Nhà cung cấp từ chối'],
    ['failed', 'Không tạo được'],
    ['cancelled', 'Đã huỷ'],
  ])('renders the %s core state in human vocabulary', (state, wording) => {
    viRender(<HumanState state={state} />);
    expect(screen.getByText(wording)).toBeInTheDocument();
  });

  it('renders project and system pages in the collapsed sidebar and remembers the choice', async () => {
    const first = render(
      <App client={client()} decisionClient={decisionClient()} liveClient={liveClient()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Thu gọn thanh điều hướng' }));
    expect(first.container.querySelector('.product-shell')).toHaveClass('sidebar-collapsed');
    expect(localStorage.getItem('echoo.sidebar.collapsed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Hệ thống' }));
    expect(first.container.querySelector('.product-shell')).toHaveClass('sidebar-collapsed');
    expect(screen.getByRole('button', { name: 'Mở rộng thanh điều hướng' })).toBeInTheDocument();
    first.unmount();
    const second = render(
      <App client={client()} decisionClient={decisionClient()} liveClient={liveClient()} />,
    );
    expect(second.container.querySelector('.product-shell')).toHaveClass('sidebar-collapsed');
    fireEvent.click(screen.getByRole('button', { name: 'Mở rộng thanh điều hướng' }));
    expect(second.container.querySelector('.product-shell')).not.toHaveClass('sidebar-collapsed');
  });
  // M07 2b-i: Dựng phim sits after Kết quả and before Hoạt động, and opens the editor library.
  it('places Dựng phim after Kết quả and before Hoạt động and leaves the other stages as they were', async () => {
    const content = {
      contractVersion: 1 as const,
      id: 'studio_content_editor',
      projectId: project.id,
      contentDate: '2026-10-18',
      title: 'Chuyến đi biển',
      kind: 'video' as const,
      scriptId: 'script_ui',
      sceneCount: 1,
      completedSceneCount: 0,
      state: 'in_progress' as const,
      revision: 1,
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    };
    const studioEditorLibrary = vi.fn(async () => ({
      contractVersion: 1 as const,
      contentId: content.id,
      projectId: project.id,
      workspaceId: null,
      filmOwner: null,
      scenes: [],
    }));
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      studioEditorLibrary,
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    await screen.findByText('Dự án');
    fireEvent.click(screen.getByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    const tabs = await screen.findByRole('button', { name: 'Dựng phim' });
    const names = Array.from(tabs.parentElement!.querySelectorAll('button')).map((b) =>
      b.textContent?.trim(),
    );
    expect(names.slice(0, 6)).toEqual([
      'Kịch bản',
      'Storyboard',
      'Tạo',
      'Kết quả',
      'Dựng phim',
      expect.stringMatching(/^Hoạt động/u),
    ]);
    expect(studioEditorLibrary).not.toHaveBeenCalled();
    fireEvent.click(tabs);
    expect(await screen.findByRole('button', { name: 'Chọn footage' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await waitFor(() =>
      expect(studioEditorLibrary).toHaveBeenCalledWith({ contentId: content.id }),
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'Chuyển bước nội dung' }), {
      key: 'Enter',
    });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Kết quả' }));
    expect(screen.queryByRole('button', { name: 'Chọn footage' })).toBeNull();
  });

  it('preserves an unknown provider message and translates a known one at the presentation boundary', () => {
    expect(providerMessage('vi', 'Quota exceeded for provider cohort')).toBe(
      'Quota exceeded for provider cohort',
    );
    expect(providerMessage('vi', 'Unable to edit the speech in this video')).not.toBe(
      'Unable to edit the speech in this video',
    );
  });

  it('reports usable outputs independently from a completed job state', async () => {
    const completedButUnusable: StudioGenerationResultView[] = [
      {
        contractVersion: 1,
        projectId: project.id,
        jobId: 'job_completed_quarantined',
        providerId: 'google_flow',
        providerDisplayName: 'Google Flow',
        createdAt: '2026-09-07T00:00:00.000Z',
        targetKind: null,
        state: 'completed',
        terminal: true,
        failure: null,
        requestedOutputCount: 1,
        usableOutputCount: 0,
        candidates: [
          {
            ordinal: 1,
            disposition: 'provider_failed',
            progress: 100,
            providerMessage: 'Provider output quarantined',
            providerMessageSource: 'Google Flow',
            assetId: null,
            mimeType: null,
            usable: false,
          },
        ],
        updatedAt: '2026-09-07T00:00:00.000Z',
      },
    ];
    const content = {
      contractVersion: 1 as const,
      id: 'studio_content_ui',
      projectId: project.id,
      contentDate: '2026-09-07',
      title: 'Nhảy trước camera',
      kind: 'video' as const,
      scriptId: 'script_ui',
      sceneCount: 1,
      completedSceneCount: 0,
      state: 'needs_attention' as const,
      revision: 1,
      // Declared rather than assumed: the generation surface reads the frame shape from the
      // content item and refuses when it says none (M06-1f §7).
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    };
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => ({
        id: 'script_ui',
        contractVersion: 1 as const,
        projectId: project.id,
        profileId: 'koc_profile_ui',
        title: content.title,
        brief: '',
        burnSubtitles: false,
        scenes: [{ order: 1, description: 'Cảnh nhảy', durationSeconds: 8 }],
        referenceIds: [],
        revision: 1,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      })),
      studioContentResults: vi.fn(async () => [
        {
          sceneOrder: 1,
          sceneLabel: 'Cảnh nhảy',
          requestedOutputCount: 1,
          usableOutputCount: 0,
          generations: completedButUnusable,
        },
      ]),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    await screen.findByText('Dự án');
    fireEvent.click(screen.getByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    await waitFor(() => expect(mocked.studioContentResults).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Kết quả' }));
    // Completed is a job state; whether anything is usable is said separately, on the run itself.
    expect(await screen.findByText('0/1 phương án dùng được')).toBeInTheDocument();
    expect(screen.getByText('1 lần tạo · 0 phương án dùng được')).toBeInTheDocument();
    expect(screen.getByText('Provider output quarantined')).toBeInTheDocument();
    // The provider did not say whether this attempt was charged, so Echoo does not invent it.
    expect(screen.queryByText(/không (?:có credit|tốn phí)/iu)).not.toBeInTheDocument();
  });

  it('builds the complete copyable error report without a filesystem path', () => {
    const report = errorReportBlock({
      time: '2026-09-07T00:00:00.000Z',
      project: 'Project',
      scene: '1',
      errorCode: 'PROVIDER_FAILED',
      correlationId: 'corr_safe',
      jobId: 'job_safe',
      provider: 'Google Flow',
      locatorVersion: 'v12',
      appVersion: '0.1.0',
    });
    for (const label of [
      'time:',
      'project:',
      'scene:',
      'error code:',
      'correlation id:',
      'job id:',
      'provider:',
      'locator version:',
      'app version:',
    ])
      expect(report).toContain(label);
    expect(report).not.toMatch(/[A-Z]:\\/u);
  });

  it('promotes a managed generated image through the existing reference contract', async () => {
    const createReference = vi.fn(async () => ({
      id: 'koc_reference_promoted',
      contractVersion: 1 as const,
      projectId: project.id,
      profileId: 'profile_ui',
      label: 'Media đã tạo 1',
      kind: 'product',
      assetSha256: 'a'.repeat(64),
      mimeType: 'image/png',
      sizeBytes: 12,
      orchestratorVisibility: 'private',
      notes: '',
      revision: 1,
      archived: false,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    }));
    const mocked = client({ kocReferencesCreate: createReference });
    viRender(
      <LibraryView
        client={mocked}
        projects={[project]}
        profiles={[
          {
            id: 'profile_ui',
            contractVersion: 1,
            projectId: project.id,
            profileName: 'Beauty',
            platform: 'TikTok',
            language: 'vi',
            aspectRatio: '9:16',
            speakingVoice: '',
            targetAudience: '',
            channelTopics: [],
            tone: '',
            callToAction: '',
            brandRules: [],
            prohibitedClaims: [],
            revision: 1,
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
          },
        ]}
        references={[]}
        assets={[
          {
            id: 'asset_generated_image',
            contractVersion: 1,
            projectId: project.id,
            sha256: 'a'.repeat(64),
            mimeType: 'image/png',
            sizeBytes: 12,
            origin: 'live_provider',
            jobId: 'job_image',
            runId: 'run_image',
            nodeRunId: 'node_run_image',
            actionAttemptId: 'attempt_image',
            createdAt: project.createdAt,
            resourceUri: 'echoo://assets/asset_generated_image',
            metadata: {},
          },
        ]}
        externalAssets={[]}
        onRefresh={vi.fn(async () => undefined)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Dùng làm tư liệu' }));
    await waitFor(() => expect(createReference).toHaveBeenCalledTimes(1));
    expect(createReference).toHaveBeenCalledWith(
      expect.objectContaining({
        assetId: 'asset_generated_image',
        projectId: project.id,
        profileId: 'profile_ui',
      }),
    );
  });
});

describe('M06-1 person-completes-the-work UI guards', () => {
  const channel = {
    id: 'koc_profile_existing',
    contractVersion: 1 as const,
    projectId: 'project_source',
    profileName: 'Kênh Tiểu Hoa',
    platform: 'TikTok',
    language: 'vi',
    aspectRatio: '9:16',
    speakingVoice: '',
    targetAudience: '',
    channelTopics: [],
    tone: '',
    callToAction: '',
    brandRules: [],
    prohibitedClaims: [],
    revision: 1,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
  const content = {
    contractVersion: 1 as const,
    id: 'studio_content_flow',
    projectId: project.id,
    contentDate: '2026-09-07',
    title: 'Nhảy trước camera',
    kind: 'video' as const,
    scriptId: 'script_flow',
    sceneCount: 2,
    completedSceneCount: 0,
    state: 'in_progress' as const,
    revision: 1,
    // Declared rather than assumed (M06-1f §7).
    defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
  const script = {
    id: 'script_flow',
    contractVersion: 1 as const,
    projectId: project.id,
    profileId: channel.id,
    title: content.title,
    brief: '',
    burnSubtitles: false,
    scenes: [
      { order: 1, description: 'Cảnh một', durationSeconds: 8 },
      { order: 2, description: 'Cảnh hai', durationSeconds: 8 },
    ],
    referenceIds: [],
    revision: 1,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };

  it('pilot P4 isolates content immediately on project switch while the next response is pending', async () => {
    const second = { ...studioProject, projectId: 'second_project', projectName: 'KOC AI' };
    const firstContent = { ...content, title: 'Pilot content' };
    const nextContent = {
      ...content,
      id: 'second_content',
      projectId: second.projectId,
      title: 'KOC content',
    };
    let resolveNext!: (items: StudioContentView[]) => void;
    const pending = new Promise<StudioContentView[]>((resolve) => {
      resolveNext = resolve;
    });
    const mocked = client({
      studioProjectsList: vi.fn(async () => [studioProject, second]),
      studioProjectsGet: vi.fn(async (id) => (id === second.projectId ? second : studioProject)),
      studioContentsList: vi.fn(async (id) => (id === second.projectId ? pending : [firstContent])),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    const open = async (name: string) => {
      const heading = await screen.findByRole('heading', { name });
      fireEvent.click(
        within(heading.closest('article')!).getByRole('button', { name: 'Mở dự án' }),
      );
    };
    await open(studioProject.projectName);
    await screen.findByText('Pilot content');
    fireEvent.click(screen.getByRole('button', { name: 'Dự án' }));
    await open('KOC AI');
    expect(screen.queryByText('Pilot content')).not.toBeInTheDocument();
    await act(async () => {
      resolveNext([nextContent]);
    });
    expect(await screen.findByText('KOC content')).toBeInTheDocument();
    expect(screen.queryByText('Pilot content')).not.toBeInTheDocument();
  });

  it('pilot P5 starts clean from loaded script, shows edits, and clears when reverted', async () => {
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      studioContentsGet: vi.fn(async () => content),
      kocScriptsGet: vi.fn(async () => script),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    await screen.findByRole('button', { name: 'Lưu kịch bản' });
    expect(screen.queryByText('Có thay đổi chưa lưu')).not.toBeInTheDocument();
    const field = screen.getAllByLabelText('Mô tả hình ảnh')[0]!;
    fireEvent.change(field, { target: { value: 'Edited' } });
    expect(screen.getByText('Có thay đổi chưa lưu')).toBeInTheDocument();
    fireEvent.change(field, { target: { value: script.scenes[0]!.description } });
    expect(screen.queryByText('Có thay đổi chưa lưu')).not.toBeInTheDocument();
  });

  it('creates a workspace from name, description, and no provider link', async () => {
    const create = vi.fn(async () => studioProject);
    const mocked = client({
      studioProjectsList: vi.fn(async () => []),
      studioWorkspacesCreate: create,
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dự án mới' }));
    fireEvent.change(screen.getByLabelText('Tên dự án'), { target: { value: 'KOC Tiểu Hoa' } });
    fireEvent.change(screen.getByLabelText('Mô tả'), {
      target: { value: 'Không gian sản xuất hằng ngày' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo dự án' }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        name: 'KOC Tiểu Hoa',
        description: 'Không gian sản xuất hằng ngày',
        providerLink: null,
      }),
    );
    expect(await screen.findByRole('heading', { name: project.name })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Kênh' })).not.toBeInTheDocument();
  });

  it('cancel then reopen clears every project field', async () => {
    const mocked = client({ studioProjectsList: vi.fn(async () => []) });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dự án mới' }));
    fireEvent.change(screen.getByLabelText('Tên dự án'), { target: { value: 'Bản nháp' } });
    fireEvent.change(screen.getByLabelText('Mô tả'), { target: { value: 'Sẽ bỏ' } });
    fireEvent.change(screen.getByLabelText('Liên kết dự án nhà cung cấp (tuỳ chọn)'), {
      target: { value: 'flow-draft' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Dự án mới' }));
    expect(screen.getByLabelText('Tên dự án')).toHaveValue('');
    expect(screen.getByLabelText('Mô tả')).toHaveValue('');
    expect(screen.getByLabelText('Liên kết dự án nhà cung cấp (tuỳ chọn)')).toHaveValue('');
  });

  it('create-new remains selected and a project renders both characters', async () => {
    const secondCharacter = {
      ...studioProject.character,
      id: 'studio_character_second',
      name: 'Minh An',
      canonicalReferenceId: 'koc_reference_second',
      isMain: false,
    };
    const mainCharacter = { ...studioProject.character, isMain: true };
    const mocked = client({
      studioCharactersList: vi.fn(async () => [mainCharacter, secondCharacter]),
      studioProjectsGet: vi.fn(async () => ({
        ...studioProject,
        character: mainCharacter,
        characters: [mainCharacter, secondCharacter],
      })),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Nhân vật' }));
    expect(document.querySelectorAll('.character-grid .character-card')).toHaveLength(2);
    const selector = screen.getByLabelText('Chọn hoặc tạo nhân vật');
    fireEvent.change(selector, { target: { value: '__new__' } });
    expect(selector).toHaveValue('__new__');
    expect(screen.getByRole('heading', { name: 'Nhân vật mới' })).toBeInTheDocument();
  });

  it('flow: adds content, writes two scenes, and raises the project content count', async () => {
    const items = [{ ...content, id: 'existing_content', title: 'Ảnh ra mắt', sceneCount: 0 }];
    let currentScript = { ...script, scenes: [] as typeof script.scenes };
    const createContent = vi.fn(async () => {
      items.push(content);
      return content;
    });
    const updateScript = vi.fn(async (input: unknown) => {
      const fields = input as typeof script & { expectedRevision: number };
      currentScript = { ...currentScript, scenes: fields.scenes, revision: 2 };
      return currentScript;
    });
    const mocked = client({
      studioContentsList: vi.fn(async () => items),
      studioContentsGet: vi.fn(async () => content),
      studioWorkspaceContentsCreate: createContent,
      kocScriptsGet: vi.fn(async () => currentScript),
      kocScriptsUpdate: updateScript,
      studioSceneCharactersSet: vi.fn(async () => content),
      studioProjectsGet: vi.fn(async () => ({ ...studioProject, contentCount: items.length })),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Nội dung mới' }));
    fireEvent.change(screen.getByLabelText('Tên nội dung'), { target: { value: content.title } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo nội dung' }));
    await screen.findByRole('heading', { name: content.title });
    expect(screen.getByText('0/2 cảnh')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.click(screen.getByRole('button', { name: 'Thêm cảnh' }));
    await waitFor(() => expect(screen.getAllByLabelText('Mô tả hình ảnh')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Thêm cảnh' }));
    await waitFor(() => expect(screen.getAllByLabelText('Mô tả hình ảnh')).toHaveLength(2));
    fireEvent.change(screen.getAllByLabelText('Mô tả hình ảnh')[0]!, {
      target: { value: 'Mở hộp sản phẩm' },
    });
    fireEvent.change(screen.getAllByLabelText('Mô tả hình ảnh')[1]!, {
      target: { value: 'Dùng sản phẩm' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu kịch bản' }));
    await waitFor(() => expect(updateScript).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: /Tất cả dự án/u }));
    expect(await screen.findByText('2 nội dung')).toBeInTheDocument();
  });

  it('flow: previews and confirms an imported script without clamping creative duration', async () => {
    const importCall = vi.fn(async (input: unknown) => {
      const request = input as { mode: 'preview' | 'commit' };
      return {
        contractVersion: 1 as const,
        committed: request.mode === 'commit',
        scriptRevision: request.mode === 'commit' ? 2 : null,
        preview: {
          contractVersion: 1 as const,
          schemaVersion: 'echoo-script-v1' as const,
          title: 'Đi biển',
          summary: 'Một cảnh dài',
          mediaType: 'video' as const,
          defaultAspectRatio: '9:16',
          targetDurationSeconds: 24,
          totalDurationSeconds: 24,
          unknownKeyCount: 1,
          existingSceneCount: 2,
          scenes: [
            {
              sceneOrder: 1,
              title: 'Ra biển',
              durationSeconds: 24,
              visualDescription: 'Tiểu Hoa bước đi gần biển',
              characterHints: ['Tiểu Hoa'],
              characterSuggestions: [
                {
                  hint: 'Tiểu Hoa',
                  characterId: studioProject.character.id,
                  characterName: studioProject.character.name,
                  state: 'unique_match' as const,
                },
              ],
              dialogue: '',
              voiceOver: '',
              onScreenText: '',
              camera: '',
              audioNotes: '',
              storyboardPrompt: 'Tiểu Hoa gần biển',
              generationNotes: '',
              durationCompatibility: 'unsupported' as const,
              referenceRequirements: [],
            },
          ],
        },
      };
    });
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
      studioCharactersList: vi.fn(async () => [studioProject.character]),
      studioScriptImport: importCall,
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Nhập JSON kịch bản' }));
    fireEvent.change(screen.getByLabelText('Dán JSON'), { target: { value: '{"valid":true}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra JSON' }));
    expect(await screen.findByText('24 giây')).toBeInTheDocument();
    expect(screen.getByText(/Giữ nguyên thời lượng sáng tạo/iu)).toBeInTheDocument();
    expect(screen.getByText(/1 trường chưa biết/iu)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Thay toàn bộ cảnh hiện tại'));
    fireEvent.click(screen.getByRole('button', { name: 'Nhập vào kịch bản' }));
    await waitFor(() => expect(importCall).toHaveBeenCalledTimes(2));
    expect(importCall.mock.calls[1]?.[0]).toMatchObject({
      mode: 'commit',
      strategy: 'replace',
      expectedScriptRevision: 1,
      acceptedCharacterIdsBySceneOrder: { '1': [studioProject.character.id] },
    });
  });

  it('flow: the import dialog accepts echoo-script-v2 and previews the shots of each scene', async () => {
    const v2Shot = (shotOrder: number, visualDescription: string, durationSeconds: number) => ({
      shotOrder,
      visualDescription,
      durationSeconds,
      camera: '',
      dialogue: '',
      voiceOver: '',
      onScreenText: '',
      storyboardPrompt: '',
      generationNotes: '',
      durationCompatibility: 'compatible' as const,
    });
    const importCall = vi.fn(async (input: unknown) => {
      const request = input as { mode: 'preview' | 'commit' };
      return {
        contractVersion: 1 as const,
        committed: request.mode === 'commit',
        scriptRevision: request.mode === 'commit' ? 2 : null,
        preview: {
          contractVersion: 1 as const,
          schemaVersion: 'echoo-script-v2' as const,
          title: 'Đi biển nhiều shot',
          summary: '',
          mediaType: 'video' as const,
          defaultAspectRatio: '9:16',
          targetDurationSeconds: 24,
          totalDurationSeconds: 24,
          unknownKeyCount: 0,
          existingSceneCount: 0,
          scenes: [
            {
              sceneOrder: 1,
              title: 'Bắt đầu chuyến đi',
              durationSeconds: 24,
              visualDescription: 'Tiểu Hoa đến con đường ven biển.',
              narrative: 'Tiểu Hoa đến con đường ven biển.',
              characterHints: [],
              characterSuggestions: [],
              dialogue: '',
              voiceOver: '',
              onScreenText: '',
              camera: '',
              audioNotes: '',
              storyboardPrompt: '',
              generationNotes: '',
              durationCompatibility: 'compatible' as const,
              referenceRequirements: [],
              shots: [
                v2Shot(1, 'Toàn cảnh con đường ven biển', 8),
                v2Shot(2, 'Cận cảnh Tiểu Hoa mỉm cười', 8),
                v2Shot(3, 'Tiểu Hoa đi xa dần', 8),
              ],
            },
          ],
        },
      };
    });
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
      studioScriptImport: importCall,
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Nhập JSON kịch bản' }));
    expect(screen.getByRole('button', { name: 'Sao chép prompt v2 (nhiều shot)' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Tải template v2' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Dán JSON'), { target: { value: '{"valid":true}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra JSON' }));
    expect(await screen.findByText('3 shot · 24 giây')).toBeInTheDocument();
    expect(screen.getByText('echoo-script-v2')).toBeInTheDocument();
    const shots = within(screen.getByRole('list', { name: 'Các shot của cảnh' }));
    expect(shots.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Shot 1 Toàn cảnh con đường ven biển 8 giây',
      'Shot 2 Cận cảnh Tiểu Hoa mỉm cười 8 giây',
      'Shot 3 Tiểu Hoa đi xa dần 8 giây',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Nhập vào kịch bản' }));
    await waitFor(() => expect(importCall).toHaveBeenCalledTimes(2));
    expect(importCall.mock.calls[1]?.[0]).toMatchObject({ mode: 'commit' });
  });

  it('flow: reads results by scene and preserves a failed candidate provider message verbatim', async () => {
    const results = [
      {
        sceneOrder: 1,
        sceneLabel: 'Cảnh một',
        requestedOutputCount: 2,
        usableOutputCount: 1,
        generations: [
          {
            contractVersion: 1 as const,
            projectId: project.id,
            jobId: 'job_result',
            providerId: 'google_flow',
            providerDisplayName: 'Google Flow',
            createdAt: '2026-09-07T00:00:00.000Z',
            targetKind: null,
            state: 'completed',
            terminal: true,
            failure: null,
            requestedOutputCount: 2,
            usableOutputCount: 1,
            candidates: [
              {
                ordinal: 1,
                disposition: 'completed' as const,
                progress: 100,
                providerMessage: null,
                providerMessageSource: null,
                assetId: 'asset_one',
                mimeType: 'video/mp4',
                usable: true,
              },
              {
                ordinal: 2,
                disposition: 'provider_failed' as const,
                progress: 100,
                providerMessage: 'Unable to edit the speech in this video',
                providerMessageSource: 'Google Flow',
                assetId: null,
                mimeType: null,
                usable: false,
              },
            ],
            updatedAt: project.updatedAt,
          },
        ],
      },
      {
        sceneOrder: 2,
        sceneLabel: 'Cảnh hai',
        requestedOutputCount: 1,
        usableOutputCount: 1,
        generations: [],
      },
    ];
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
      studioContentResults: vi.fn(async () => results),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kết quả' }));
    expect(screen.getByRole('heading', { name: 'Cảnh một' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Cảnh hai' })).toBeInTheDocument();
    expect(screen.getByText('1/2 phương án dùng được')).toBeInTheDocument();
    expect(screen.getByText('1 lần tạo · 1 phương án dùng được')).toBeInTheDocument();
    expect(screen.getByText('0 lần tạo · 0 phương án dùng được')).toBeInTheDocument();
    expect(screen.getByText('Unable to edit the speech in this video')).toBeInTheDocument();
    // M06-1f §2: "Dùng cho cảnh này" now records the choice rather than navigating, so the control
    // that goes back to the script is the branch-from-history one beside it.
    fireEvent.click(screen.getByRole('button', { name: 'Tạo lại có sửa' }));
    expect(screen.getByRole('heading', { name: 'Kịch bản theo từng cảnh' })).toBeInTheDocument();
  });

  /**
   * M06-1e §3. The reference picker is one component on three surfaces, and a generation may carry
   * more than one reference.
   *
   * The Product Owner's case is the ordinary one, not an advanced one: keep this face and body,
   * change these clothes. That needs two references in one request, and it needs the person to be
   * able to tell which of them is the anchor.
   */
  const outfitLibraryItem = {
    contractVersion: 1 as const,
    projectId: project.id,
    assetId: 'asset_outfit_ui',
    referenceId: 'koc_reference_outfit_ui',
    sha256: 'c'.repeat(64),
    mimeType: 'image/jpeg',
    mediaType: 'image' as const,
    sizeBytes: 4096,
    source: 'uploaded' as const,
    provenance: { origin: 'uploaded' as const },
    label: 'Bộ áo mới',
    kind: 'product' as const,
    createdAt: project.createdAt,
    resourceUri: 'echoo://assets/asset_outfit_ui',
    generatedFor: null,
    usages: [],
  };
  const outfitReference = {
    id: 'koc_reference_outfit_ui',
    contractVersion: 1 as const,
    projectId: project.id,
    profileId: channel.id,
    label: 'Bộ áo mới',
    kind: 'product',
    assetSha256: 'c'.repeat(64),
    mimeType: 'image/jpeg',
    sizeBytes: 4096,
    orchestratorVisibility: 'metadata_only',
    notes: '',
    archived: false,
    assetId: 'asset_outfit_ui',
    revision: 1,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };

  /**
   * M06-1h §4 and §5. The library says where a generated item came from, and a person can take one
   * out of it — having first been told what uses it and that the image itself stays.
   *
   * Thư viện had no remove action at all, including for images already attached to something. The
   * store half of this is proven in `live-slice.test.ts`, where the frame, the asset and its bytes
   * survive the removal. This is the half a person sees: nothing is removed on the first press, the
   * uses are listed by name, and only the confirmation calls the store.
   */
  describe('PROJECT-LIBRARY-VIDEO-CARD-01', () => {
    beforeEach(() => {
      window.localStorage.removeItem(LIBRARY_GRID_STORAGE_KEY);
      window.localStorage.removeItem(STORYBOARD_GRID_STORAGE_KEY);
    });
    afterEach(() => {
      vi.restoreAllMocks();
      window.localStorage.removeItem(LIBRARY_GRID_STORAGE_KEY);
      window.localStorage.removeItem(STORYBOARD_GRID_STORAGE_KEY);
    });
    const css = readFileSync(resolve(import.meta.dirname, 'styles.css'), 'utf8');
    const rule = (selector: string) => css.slice(css.indexOf(selector + ' {')).split('}')[0]!;
    const openLibrary = async (mocked: StudioBrowserClient) => {
      render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Thư viện' }));
      await screen.findByRole('heading', { name: 'Thư viện dự án' });
    };
    it.each(['portrait', 'landscape', 'square'])(
      '%s video next to images keeps uniform card size and does not widen its column',
      async (shape) => {
        const video = {
          ...outfitLibraryItem,
          assetId: 'asset_video_' + shape,
          label: shape,
          mediaType: 'video' as const,
          mimeType: 'video/mp4',
        };
        const mocked = client({
          studioProjectLibraryList: vi.fn(async () => [outfitLibraryItem, video]),
          studioManagedAssetUrl: vi.fn((id: string) => '/asset/' + id),
        });
        await openLibrary(mocked);
        const cards = document.querySelectorAll('.library-asset');
        expect(cards).toHaveLength(2);
        for (const card of cards)
          expect(card.querySelector('.library-media-preview')).toBeInTheDocument();
        expect(rule('.library-media-preview')).toContain('aspect-ratio: 1');
        expect(rule('.library-media-preview')).toContain('overflow: hidden');
        expect(rule('.library-media-preview > .media-file')).toContain('height: 100%');
        expect(rule('.library-media-preview > .media-file')).toContain('width: 100%');
        expect(rule('.library-media-preview > .media-file')).toContain('object-fit: contain');
        expect(rule('.library-asset')).toContain('min-width: 0');
        expect(css).toContain('minmax(min(100%, 150px), 1fr)');
        const player = cards[1]!.querySelector('video')!;
        expect(player).toHaveAttribute('controls');
        expect(player).toHaveAttribute('src', '/asset/' + video.assetId);
        const before = cards[1]!.outerHTML;
        fireEvent.play(player);
        expect(cards[1]!.outerHTML).toBe(before);
        expect(cards[0]!.querySelector('img')).toHaveAttribute(
          'src',
          mocked.studioReferenceImageUrl(outfitLibraryItem.referenceId),
        );
        expect(
          within(cards[0] as HTMLElement).getByRole('button', { name: 'Gỡ khỏi thư viện dự án' }),
        ).toBeEnabled();
      },
    );
    it('long titles and metadata stay inside the card', () => {
      expect(rule('.library-asset strong')).toContain('white-space: normal');
      expect(rule('.library-asset strong')).not.toContain('text-overflow');
      expect(css).toContain('overflow-wrap: anywhere');
    });
    it('library card title shows the full name without ellipsis', async () => {
      const label = 'canh01-shot02-anh03-pa1-very-long-descriptive-label.png';
      await openLibrary(
        client({ studioProjectLibraryList: vi.fn(async () => [{ ...outfitLibraryItem, label }]) }),
      );
      const title = document.querySelector('.library-asset strong')!;
      expect(title).toHaveTextContent(label);
      expect(title).toHaveAccessibleName(label);
      expect(title).toHaveAttribute('title', label);
      expect(title.className).not.toMatch(/ellipsis|truncate|clamp/u);
      expect(title.getAttribute('style') ?? '').not.toMatch(/ellipsis|nowrap|clamp/u);
      expect(rule('.library-asset strong')).toContain('white-space: normal');
      expect(rule('.library-asset strong')).not.toMatch(
        /text-overflow|ellipsis|nowrap|line-clamp/u,
      );
    });
    it('long unbroken names wrap inside the card', async () => {
      const label = 'canh01_shot02.anh03_pa1'.repeat(5);
      await openLibrary(
        client({ studioProjectLibraryList: vi.fn(async () => [{ ...outfitLibraryItem, label }]) }),
      );
      expect(document.querySelector('.library-asset strong')).toHaveTextContent(label);
      expect(rule('.library-asset code')).toContain('overflow-wrap: anywhere');
      expect(rule('.library-asset')).toContain('min-width: 0');
    });
    it('library S/M/L defaults to M', async () => {
      await openLibrary(client());
      expect(document.querySelector('.project-library')).toHaveClass('library-size-M');
      expect(screen.getByRole('button', { name: 'M' })).toHaveAttribute('aria-pressed', 'true');
      expect(document.querySelector('.library-filters .board-size-control')).toBeInTheDocument();
    });
    it('library S/M/L choice persists and restores', async () => {
      await openLibrary(client());
      for (const size of ['S', 'L', 'M', 'L']) {
        fireEvent.click(screen.getByRole('button', { name: size }));
        expect(window.localStorage.getItem(LIBRARY_GRID_STORAGE_KEY)).toBe(size);
        expect(document.querySelector('.project-library')).toHaveClass('library-size-' + size);
      }
      fireEvent.click(screen.getByRole('button', { name: 'Nhân vật' }));
      fireEvent.click(screen.getByRole('button', { name: 'Thư viện' }));
      expect(document.querySelector('.project-library')).toHaveClass('library-size-L');
    });
    it.each([null, 'invalid', '', 'm'])(
      'invalid or missing storage %s falls back to M',
      async (value) => {
        if (value !== null) window.localStorage.setItem(LIBRARY_GRID_STORAGE_KEY, value);
        await openLibrary(client());
        expect(document.querySelector('.project-library')).toHaveClass('library-size-M');
      },
    );
    it('throwing storage falls back to M and a failed write still updates this session', async () => {
      const get = Storage.prototype.getItem;
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
        if (key === LIBRARY_GRID_STORAGE_KEY) throw new Error('Storage unavailable');
        return get.call(this, key);
      });
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('Storage unavailable');
      });
      expect(readLibraryGridSize()).toBe('M');
      await openLibrary(client());
      expect(document.querySelector('.project-library')).toHaveClass('library-size-M');
      fireEvent.click(screen.getByRole('button', { name: 'L' }));
      expect(document.querySelector('.project-library')).toHaveClass('library-size-L');
      fireEvent.click(screen.getByRole('button', { name: 'Nhân vật' }));
      fireEvent.click(screen.getByRole('button', { name: 'Thư viện' }));
      expect(document.querySelector('.project-library')).toHaveClass('library-size-M');
    });
    it('library size is independent of the board size preference in both directions', async () => {
      storeStoryboardGridSize('S');
      await openLibrary(client());
      expect(document.querySelector('.project-library')).toHaveClass('library-size-M');
      fireEvent.click(screen.getByRole('button', { name: 'L' }));
      expect(readStoryboardGridSize()).toBe('S');
      storeStoryboardGridSize('M');
      expect(readLibraryGridSize()).toBe('L');
      expect(document.querySelector('.project-library')).toHaveClass('library-size-L');
    });
    it.each(['S', 'M', 'L'])('media frame stays contained at %s', async (size) => {
      const video = {
        ...outfitLibraryItem,
        assetId: 'asset_video',
        mediaType: 'video' as const,
        mimeType: 'video/mp4',
        label: 'Video',
      };
      await openLibrary(
        client({
          studioProjectLibraryList: vi.fn(async () => [outfitLibraryItem, video]),
          studioManagedAssetUrl: (id) => '/asset/' + id,
        }),
      );
      fireEvent.click(screen.getByRole('button', { name: size }));
      expect(document.querySelector('.project-library')).toHaveClass('library-size-' + size);
      for (const card of document.querySelectorAll('.library-asset')) {
        expect(card.querySelectorAll('.library-media-preview')).toHaveLength(1);
        expect(
          card.querySelector('.library-media-preview > img, .library-media-preview > video'),
        ).toBeInTheDocument();
      }
      expect(rule('.library-media-preview > .media-file')).toContain('object-fit: contain');
      expect(rule('.library-media-preview')).toContain('aspect-ratio: 1');
      expect(rule('.library-asset')).toContain('min-width: 0');
      expect(screen.getAllByRole('button', { name: 'Đổi tên' })).toHaveLength(2);
      expect(screen.getAllByRole('button', { name: 'Gỡ khỏi thư viện dự án' })).toHaveLength(2);
    });
    it('rename saves with Enter or Lưu and cancels with Esc', async () => {
      let item = { ...outfitLibraryItem };
      const rename = vi.fn(async (raw: unknown) => {
        const input = raw as { label: string };
        item = { ...item, label: input.label };
        return { projectId: project.id, assetId: item.assetId, label: item.label };
      });
      await openLibrary(
        client({
          studioProjectLibraryList: vi.fn(async () => [item]),
          studioProjectLibraryRename: rename,
        }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Đổi tên' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Đổi tên' }), {
        target: { value: 'Cancelled' },
      });
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Đổi tên' }), { key: 'Escape' });
      expect(rename).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Đổi tên' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Đổi tên' }), {
        target: { value: '  New name  ' },
      });
      fireEvent.submit(screen.getByRole('textbox', { name: 'Đổi tên' }).closest('form')!);
      await waitFor(() =>
        expect(rename).toHaveBeenCalledWith({
          projectId: project.id,
          assetId: item.assetId,
          label: 'New name',
        }),
      );
      await screen.findByText('New name');
      fireEvent.click(screen.getByRole('button', { name: 'Đổi tên' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Đổi tên' }), {
        target: { value: 'Saved name' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
      await screen.findByText('Saved name');
    });
    it('Đặt tên tự động previews the count and writes only after confirmation', async () => {
      const autoName = vi.fn(async () => ({ count: 2 }));
      await openLibrary(
        client({
          studioProjectLibraryList: vi.fn(async () => [outfitLibraryItem]),
          studioProjectLibraryAutoName: autoName,
        }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Đặt tên tự động' }));
      await screen.findByText('Sẽ đặt tên cho 2 mục có tên Generated · …');
      expect(autoName).toHaveBeenCalledExactlyOnceWith({ projectId: project.id, confirm: false });
      fireEvent.click(screen.getByRole('button', { name: 'Xác nhận đặt tên' }));
      await waitFor(() =>
        expect(autoName).toHaveBeenLastCalledWith({ projectId: project.id, confirm: true }),
      );
    });
  });

  it('removes a library item only after naming what uses it and saying the image stays', async () => {
    const generatedLook = {
      ...outfitLibraryItem,
      assetId: 'asset_look_ui',
      referenceId: null,
      source: 'generated' as const,
      provenance: {
        origin: 'generated' as const,
        providerId: 'google_flow',
        model: 'Nano Banana 2',
      },
      label: 'Generated · Nano Banana 2',
      kind: 'generated' as const,
      resourceUri: 'echoo://assets/asset_look_ui',
      generatedFor: {
        target: 'storyboard' as const,
        contentTitle: 'Debut Tiểu Hoa',
        sceneOrder: 1,
        characterName: null,
      },
      usages: [
        { kind: 'storyboard_frame' as const, contentTitle: 'Debut Tiểu Hoa', sceneOrder: 1 },
      ],
    };
    const remove = vi.fn(async () => ({
      contractVersion: 1 as const,
      projectId: project.id,
      assetId: generatedLook.assetId,
      usageCount: 1,
    }));
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
      studioProjectLibraryList: vi.fn(async () => [generatedLook]),
      studioManagedAssetUrl: vi.fn((assetId: string) => `/__echoo/ui/assets/${assetId}`),
      studioProjectLibraryRemove: remove,
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Thư viện' }));

    // §4: where it came from, from its generation's own target.
    expect(
      await screen.findByText('Khung hình cảnh · Debut Tiểu Hoa · cảnh 1'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Gỡ khỏi thư viện dự án' }));
    // Nothing removed yet: the first press only explains.
    expect(remove).not.toHaveBeenCalled();
    const panel = screen.getByRole('group', { name: 'Gỡ khỏi thư viện dự án' });
    expect(within(panel).getByText('Mục này đang được dùng ở 1 chỗ:')).toBeInTheDocument();
    expect(within(panel).getByText('Ảnh của cảnh 1 trong "Debut Tiểu Hoa"')).toBeInTheDocument();
    expect(within(panel).getByText(/Ảnh vẫn được Echoo giữ nguyên/u)).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole('button', { name: 'Gỡ khỏi thư viện' }));
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith({ projectId: project.id, assetId: 'asset_look_ui' }),
    );
  });

  it('offers the project library as references on the library image surface', async () => {
    // Before this, the library surface had no reference input at all and every confirmation there
    // read "Không đính kèm tư liệu nào." The negative control is the picker being absent; this is
    // the positive one.
    const mocked = client({
      providerCapabilitiesList: vi.fn(async () => [flowWithImage]),
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
      studioProjectLibraryList: vi.fn(async () => [outfitLibraryItem]),
      kocReferencesList: vi.fn(async () => [outfitReference]),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Thư viện' }));
    expect(await screen.findByText('Tư liệu tham chiếu')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Bộ áo mới' })).toBeInTheDocument();
  });

  /**
   * M06-1f §1, §2, §3. The results a person paid for, and the decision they now owe.
   *
   * Three failures in one screen. The candidates rendered as *"Đã có media"* beside an empty box,
   * because nothing ever drew the bytes. A chosen image never became the scene's frame, because
   * nothing wrote one. And the next step would have taken whichever candidate happened to be first.
   *
   * The negative control is the create surface: while the choice is owed it refuses, and it stops
   * refusing for the right reason rather than because the scene is empty.
   */
  /**
   * M06-1h §3. A generation that finishes reaches the screen without a reload.
   *
   * Twice in one sitting the Product Owner watched Flow finish, Echoo detect it and download the
   * bytes, the progress line disappear — and nothing new on screen until F5. The poll reads the
   * project in parallel, and the poll that sees the last job finish is also the poll after which the
   * watch stops, so a read answered a moment before the result was filed was the last read there was.
   *
   * This reproduces exactly that: the first results read after the job finishes comes back empty, as
   * it would from before the capture. The result must still appear, because a finished job now
   * triggers one more full read. The negative control is the call count — the extra read happened,
   * once — and the watch then stops rather than polling for ever.
   */
  it('shows a result that finished between reads, without a reload, then stops watching', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let finished = false;
      let resultReadsAfterFinish = 0;
      const job = {
        id: 'job_finishing',
        contractVersion: 1 as const,
        projectId: project.id,
        workflowId: 'workflow_finishing',
        executionClass: 'live_google_flow' as const,
        origin: 'studio' as const,
        progress: 90,
        cancelRequested: false,
        retryOfJobId: null,
        inputHash: 'hash',
        estimate: {
          kind: 'provider_credit' as const,
          amount: 0,
          unit: 'credit',
          confidence: 'estimated' as const,
          maximum: { amount: 0, unit: 'credit' },
          estimatedAt: project.createdAt,
          source: 'preflight',
        },
        error: null,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        runIds: [],
        assetIds: [],
      };
      const finishedResult = [
        {
          sceneOrder: 1,
          sceneLabel: 'Cảnh một',
          requestedOutputCount: 1,
          usableOutputCount: 1,
          generations: [
            {
              contractVersion: 1 as const,
              projectId: project.id,
              jobId: job.id,
              providerId: 'google_flow',
              providerDisplayName: 'Google Flow',
              createdAt: '2026-09-07T00:00:00.000Z',
              targetKind: null,
              state: 'succeeded',
              terminal: true,
              failure: null,
              requestedOutputCount: 1,
              usableOutputCount: 1,
              candidates: [
                {
                  ordinal: 1,
                  disposition: 'completed' as const,
                  progress: null,
                  providerMessage: null,
                  providerMessageSource: null,
                  assetId: 'asset_finished',
                  mimeType: 'image/jpeg',
                  usable: true,
                },
              ],
              updatedAt: project.updatedAt,
            },
          ],
        },
      ];
      const jobsList = vi.fn(async () => [
        { ...job, state: finished ? ('succeeded' as const) : ('running' as const) },
      ]);
      const studioContentResults = vi.fn(async () => {
        if (!finished) return [];
        resultReadsAfterFinish += 1;
        // Answered from before the capture on the poll that saw the finish; from after it thereafter.
        return resultReadsAfterFinish === 1 ? [] : finishedResult;
      });
      render(
        <App
          client={client({
            studioContentsList: vi.fn(async () => [content]),
            kocScriptsGet: vi.fn(async () => script),
            jobsList,
            studioContentResults,
            studioManagedAssetUrl: vi.fn((assetId: string) => `/__echoo/ui/assets/${assetId}`),
          })}
          decisionClient={decisionClient()}
          liveClient={liveClient()}
        />,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
      fireEvent.click(screen.getByRole('button', { name: 'Kết quả' }));
      expect(screen.queryByAltText('Phương án 1')).not.toBeInTheDocument();

      finished = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STUDIO_JOB_POLL_MILLISECONDS);
      });

      // The result is on screen with no navigation and no reload.
      expect(await screen.findByAltText('Phương án 1')).toBeInTheDocument();
      expect(resultReadsAfterFinish, 'one read that saw the finish, and one more after it').toBe(2);

      // And the watch stops: nothing is moving, so time passing reads nothing more.
      const jobReads = jobsList.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STUDIO_JOB_POLL_MILLISECONDS * 3);
      });
      expect(jobsList.mock.calls.length).toBe(jobReads);
    } finally {
      vi.useRealTimers();
    }
  });

  type RefreshScenario = {
    initial: Record<string, JobView['state']>;
    transitions: Array<{
      states: Record<string, JobView['state']>;
      expectedAssets: string[];
      expectedTexts?: string[];
    }>;
    expectPollingStopped?: boolean;
  };

  async function exerciseIndependentResultRefresh(scenario: RefreshScenario) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const states = { ...scenario.initial };
    const ids = Object.keys(states);
    const job = (id: string): JobView => ({
      id,
      contractVersion: 1,
      projectId: project.id,
      workflowId: `workflow_${id}`,
      state: states[id]!,
      executionClass: 'live_google_flow',
      origin: 'studio',
      progress: states[id] === 'succeeded' || states[id] === 'failed' ? 100 : 50,
      cancelRequested: false,
      retryOfJobId: null,
      inputHash: `hash_${id}`,
      estimate: {
        kind: 'provider_credit',
        amount: 1,
        unit: 'credit',
        confidence: 'estimated',
        maximum: { amount: 1, unit: 'credit' },
        estimatedAt: project.createdAt,
        source: 'preflight',
      },
      error:
        states[id] === 'failed'
          ? {
              code: 'LIVE_BATCH_ALL_CANDIDATES_FAILED',
              message: 'Provider refusal',
              category: 'worker',
              retryable: false,
            }
          : null,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      runIds: [],
      assetIds: states[id] === 'succeeded' ? [`asset_${id}`] : [],
    });
    const results = (): StudioSceneResultView[] =>
      ids.map((id, index) => {
        const state = states[id]!;
        const succeeded = state === 'succeeded';
        const refused = state === 'failed';
        return {
          sceneOrder: index + 1,
          sceneLabel: `Cảnh ${id}`,
          requestedOutputCount: succeeded || refused ? 1 : 0,
          usableOutputCount: succeeded ? 1 : 0,
          generations: [
            {
              contractVersion: 1,
              projectId: project.id,
              jobId: id,
              providerId: 'google_flow',
              providerDisplayName: 'Google Flow',
              createdAt: '2026-09-07T00:00:00.000Z',
              targetKind: 'content_result',
              state,
              terminal: succeeded || refused,
              failure: refused
                ? {
                    code: 'LIVE_BATCH_ALL_CANDIDATES_FAILED',
                    detail: 'Provider refusal',
                    retryable: false,
                  }
                : null,
              requestedOutputCount: succeeded || refused ? 1 : 0,
              usableOutputCount: succeeded ? 1 : 0,
              candidates: succeeded
                ? [
                    {
                      resultId: `result_${id}`,
                      ordinal: 1,
                      disposition: 'completed',
                      progress: 100,
                      providerMessage: null,
                      providerMessageSource: null,
                      assetId: `asset_${id}`,
                      mimeType: 'image/jpeg',
                      usable: true,
                    },
                  ]
                : refused
                  ? [
                      {
                        resultId: null,
                        ordinal: 1,
                        disposition: 'rejected_provider',
                        progress: 100,
                        providerMessage: `Provider refused ${id}`,
                        providerMessageSource: 'Google Flow',
                        assetId: null,
                        mimeType: null,
                        usable: false,
                      },
                    ]
                  : [],
              updatedAt: project.updatedAt,
            },
          ],
        };
      });
    const jobsList = vi.fn(async () => ids.map(job));
    const studioUiEvidence = vi.fn(async () => ({ recorded: true as const }));
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
      jobsList,
      studioContentResults: vi.fn(async () => results()),
      studioUiEvidence,
      studioManagedAssetUrl: vi.fn((assetId: string) => `/__echoo/ui/assets/${assetId}`),
    });
    const view = render(
      <App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />,
    );
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
      fireEvent.click(screen.getByRole('button', { name: 'Kết quả' }));
      for (const transition of scenario.transitions) {
        Object.assign(states, transition.states);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(STUDIO_JOB_POLL_MILLISECONDS);
        });
        for (const assetId of transition.expectedAssets)
          await waitFor(() =>
            expect(document.querySelector(`img[src$="${assetId}"]`)).not.toBeNull(),
          );
        for (const expectedText of transition.expectedTexts ?? [])
          expect((await screen.findAllByText(expectedText)).length).toBeGreaterThan(0);
        for (const jobId of Object.keys(transition.states).filter(
          (id) => states[id] === 'succeeded' || states[id] === 'failed',
        )) {
          for (const phase of [
            'moving_set_departure',
            'result_refresh_requested',
            'results_request_sent',
            'results_response_received',
            'state_update_requested',
            'state_update_applied',
          ]) {
            await waitFor(() =>
              expect(studioUiEvidence).toHaveBeenCalledWith(
                expect.objectContaining({ phase, jobId, sceneOrder: ids.indexOf(jobId) + 1 }),
              ),
            );
          }
          if (states[jobId] === 'succeeded') {
            await waitFor(() =>
              expect(studioUiEvidence).toHaveBeenCalledWith(
                expect.objectContaining({ phase: 'projection_contains_result', jobId }),
              ),
            );
          }
        }
      }
      if (scenario.expectPollingStopped) {
        const reads = jobsList.mock.calls.length;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(STUDIO_JOB_POLL_MILLISECONDS * 3);
        });
        expect(jobsList).toHaveBeenCalledTimes(reads);
      }
      return { jobsList, studioUiEvidence };
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  }

  it('refreshes Job A while sibling jobs are still running and queued', async () => {
    await exerciseIndependentResultRefresh({
      initial: { job_a: 'running', job_b: 'running', job_c: 'queued' },
      transitions: [{ states: { job_a: 'succeeded' }, expectedAssets: ['asset_job_a'] }],
    });
  });

  it('projects a refusal independently and refreshes a later successful sibling', async () => {
    await exerciseIndependentResultRefresh({
      initial: { job_a: 'running', job_b: 'running', job_c: 'queued' },
      transitions: [
        {
          states: { job_a: 'succeeded', job_b: 'failed' },
          expectedAssets: ['asset_job_a'],
          expectedTexts: ['Provider refused job_b'],
        },
        { states: { job_c: 'succeeded' }, expectedAssets: ['asset_job_a', 'asset_job_c'] },
      ],
    });
  });

  it('does not let a waiting_for_user sibling sustain polling or suppress a success', async () => {
    await exerciseIndependentResultRefresh({
      initial: { job_a: 'running', job_b: 'waiting_for_user' },
      transitions: [{ states: { job_a: 'succeeded' }, expectedAssets: ['asset_job_a'] }],
      expectPollingStopped: true,
    });
  });

  it('refreshes two successful jobs on their own out-of-order terminal transitions', async () => {
    await exerciseIndependentResultRefresh({
      initial: { job_a: 'running', job_b: 'running' },
      transitions: [
        { states: { job_b: 'succeeded' }, expectedAssets: ['asset_job_b'] },
        { states: { job_a: 'succeeded' }, expectedAssets: ['asset_job_b', 'asset_job_a'] },
      ],
    });
  });

  /**
   * M06-1h §2. Kết quả offers no action the store is guaranteed to refuse.
   *
   * "Debut Tiểu Hoa" scene 1 showed *7 trong 9 dùng được* with **Dùng cho cảnh này** under every
   * candidate, and every press produced *"Cảnh này không thuộc nội dung đang mở."* — because the
   * scene had no record. The rule that answers "may this become the frame?" is now read by the
   * surface as well as enforced by the store, so a candidate the rule refuses says why instead.
   *
   * Two candidates of one generation make the negative control: the image and the video are rendered
   * side by side, and the reasons differ. The third case is the same image once the scene has its
   * record, where the button returns.
   */
  it('renders no frame action the rule refuses, and says why in its place', async () => {
    const withoutRecord = {
      ...content,
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
    };
    const results = [
      {
        sceneOrder: 1,
        sceneLabel: 'Cảnh một',
        requestedOutputCount: 2,
        usableOutputCount: 2,
        generations: [
          {
            contractVersion: 1 as const,
            projectId: project.id,
            jobId: 'job_rule_ui',
            providerId: 'google_flow',
            providerDisplayName: 'Google Flow',
            createdAt: '2026-09-07T00:00:00.000Z',
            targetKind: null,
            state: 'succeeded',
            terminal: true,
            failure: null,
            requestedOutputCount: 2,
            usableOutputCount: 2,
            candidates: [
              {
                ordinal: 1,
                disposition: 'completed' as const,
                progress: null,
                providerMessage: null,
                providerMessageSource: null,
                assetId: 'asset_rule_image',
                mimeType: 'image/jpeg',
                usable: true,
              },
              {
                ordinal: 2,
                disposition: 'completed' as const,
                progress: null,
                providerMessage: null,
                providerMessageSource: null,
                assetId: 'asset_rule_video',
                mimeType: 'video/mp4',
                usable: true,
              },
            ],
            updatedAt: project.updatedAt,
          },
        ],
      },
    ];
    const render_ = (current: StudioContentView) =>
      render(
        <App
          client={client({
            providerCapabilitiesList: vi.fn(async () => [flowWithImage]),
            studioContentsList: vi.fn(async () => [current]),
            studioContentsGet: vi.fn(async () => current),
            kocScriptsGet: vi.fn(async () => script),
            studioContentResults: vi.fn(async () => results),
            studioManagedAssetUrl: vi.fn((assetId: string) => `/__echoo/ui/assets/${assetId}`),
          })}
          decisionClient={decisionClient()}
          liveClient={liveClient()}
        />,
      );

    const first = render_(withoutRecord);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(screen.getByRole('button', { name: 'Kết quả' }));
    // The scene has no record: no candidate offers the action, and the image says why.
    expect(await screen.findByAltText('Phương án 1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dùng cho cảnh này' })).not.toBeInTheDocument();
    expect(screen.getAllByText(/cảnh này chưa có bản ghi trong nội dung/u).length).toBe(2);
    first.unmount();

    render_({
      ...withoutRecord,
      sceneDetails: {
        '1': {
          sceneOrder: 1,
          title: '',
          characterHints: [],
          dialogue: '',
          voiceOver: '',
          onScreenText: '',
          camera: '',
          audioNotes: '',
          storyboardPrompt: '',
          generationNotes: '',
          durationCompatibility: 'unknown' as const,
          referenceRequirements: [],
          storyboardFrame: null,
        },
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(screen.getByRole('button', { name: 'Kết quả' }));
    // With the record: exactly one action, under the image, and the video says why it has none.
    expect(await screen.findAllByRole('button', { name: 'Dùng cho cảnh này' })).toHaveLength(1);
    expect(screen.getByText('Video không dùng làm khung hình của cảnh.')).toBeInTheDocument();
    expect(screen.queryByText(/chưa có bản ghi/u)).not.toBeInTheDocument();
  });

  it('shows every candidate, records the chosen one, and refuses the next step until then', async () => {
    const twoCandidates = {
      sceneOrder: 1,
      sceneLabel: 'Cảnh một',
      requestedOutputCount: 2,
      usableOutputCount: 2,
      generations: [
        {
          contractVersion: 1 as const,
          projectId: project.id,
          jobId: 'job_batch_ui',
          providerId: 'google_flow',
          providerDisplayName: 'Google Flow',
          createdAt: '2026-09-07T00:00:00.000Z',
          targetKind: null,
          state: 'succeeded',
          terminal: true,
          failure: null,
          requestedOutputCount: 2,
          usableOutputCount: 2,
          candidates: [1, 2].map((ordinal) => ({
            ordinal,
            disposition: 'completed' as const,
            progress: null,
            providerMessage: null,
            providerMessageSource: null,
            assetId: `asset_candidate_${String(ordinal)}`,
            mimeType: 'image/jpeg',
            usable: true,
          })),
          updatedAt: project.updatedAt,
        },
      ],
    };
    const unchosen = {
      ...content,
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
      // A scene with its record, as every scene has after M06-1h §1. Without one the rule withholds
      // the action, which the next test proves on its own.
      sceneDetails: {
        '1': {
          sceneOrder: 1,
          title: '',
          characterHints: [],
          dialogue: '',
          voiceOver: '',
          onScreenText: '',
          camera: '',
          audioNotes: '',
          storyboardPrompt: '',
          generationNotes: '',
          durationCompatibility: 'unknown' as const,
          referenceRequirements: [],
          storyboardFrame: null,
        },
      },
    };
    const choose = vi.fn(async () => unchosen);
    const mocked = client({
      providerCapabilitiesList: vi.fn(async () => [flowWithImage]),
      studioContentsList: vi.fn(async () => [unchosen]),
      studioContentsGet: vi.fn(async () => unchosen),
      kocScriptsGet: vi.fn(async () => script),
      studioContentResults: vi.fn(async () => [twoCandidates]),
      studioSceneFrameChoose: choose,
      // The route the candidate media is actually fetched from. Absent in the default fixture, and
      // its absence is its own rendered state — a stated reason, never a broken image (§1).
      studioManagedAssetUrl: vi.fn((assetId: string) => `/__echoo/ui/assets/${assetId}`),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kết quả' }));

    // §1: the bytes, not a sentence about the bytes.
    expect(screen.getByAltText('Phương án 1')).toHaveAttribute(
      'src',
      '/__echoo/ui/assets/asset_candidate_1',
    );
    expect(screen.getByAltText('Phương án 2')).toBeInTheDocument();
    // §3: the scene says a choice is owed rather than leaving it to be inferred.
    expect(screen.getByText(/chưa chọn ảnh nào/u)).toBeInTheDocument();

    // §2: choosing records it against the scene rather than highlighting it in the browser.
    fireEvent.click(screen.getAllByRole('button', { name: 'Dùng cho cảnh này' })[0]!);
    await waitFor(() =>
      expect(choose).toHaveBeenCalledWith({
        contentId: unchosen.id,
        sceneOrder: 1,
        assetId: 'asset_candidate_1',
      }),
    );

    // §3: and until it is recorded, the next step refuses rather than guessing.
    fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
    openScene(0);
    expect(screen.getByText(/Sang tab Kết quả chọn một ảnh trước/u)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u })).toBeDisabled();
  });

  /**
   * M06-1f §5. A declared reference requirement is answerable from the surface that needs it.
   *
   * The video surface showed *Trang phục đi biển · chưa có tư liệu* as a chip with no way to act on
   * it: M06-1c §7.4 made the requirement durable and the resolving action was never built, so the
   * generation it gates could never become possible. The chip is now the control.
   *
   * The negative control is the picker being filtered: a `product` requirement must not offer a
   * character reference, or "filtered to the type" would be a claim the markup does not support.
   */
  it('resolves a scene reference requirement from its chip, filtered to the requirement type', async () => {
    const characterLibraryItem = {
      ...outfitLibraryItem,
      assetId: 'asset_face_ui',
      referenceId: 'koc_reference_face_ui',
      label: 'Ảnh chuẩn Tiểu Hoa',
      kind: 'character' as const,
    };
    const characterReference = {
      ...outfitReference,
      id: 'koc_reference_face_ui',
      label: 'Ảnh chuẩn Tiểu Hoa',
      kind: 'character',
    };
    const withRequirement = {
      ...content,
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
      sceneDetails: {
        '1': {
          sceneOrder: 1,
          title: 'Cảnh một',
          characterHints: [],
          dialogue: '',
          voiceOver: '',
          onScreenText: '',
          camera: '',
          audioNotes: '',
          storyboardPrompt: 'Cảnh một',
          generationNotes: '',
          durationCompatibility: 'compatible' as const,
          referenceRequirements: [
            {
              order: 1,
              type: 'product' as const,
              label: 'Trang phục đi biển',
              description: 'Váy xanh',
              resolvedReferenceId: null,
            },
          ],
        },
      },
    };
    const resolve = vi.fn(async () => ({
      ...withRequirement,
      sceneDetails: {
        '1': {
          ...withRequirement.sceneDetails['1'],
          referenceRequirements: [
            {
              ...withRequirement.sceneDetails['1'].referenceRequirements[0]!,
              resolvedReferenceId: outfitReference.id,
            },
          ],
        },
      },
    }));
    const mocked = client({
      providerCapabilitiesList: vi.fn(async () => [flowWithImage]),
      studioContentsList: vi.fn(async () => [withRequirement]),
      studioContentsGet: vi.fn(async () => withRequirement),
      kocScriptsGet: vi.fn(async () => script),
      studioProjectLibraryList: vi.fn(async () => [outfitLibraryItem, characterLibraryItem]),
      kocReferencesList: vi.fn(async () => [outfitReference, characterReference]),
      studioSceneReferenceRequirementResolve: resolve,
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Storyboard' }));
    // M06-2c1: settings appear on demand, in the detail area of the card a person opens.
    fireEvent.click(await screen.findByRole('button', { name: 'Mở Cảnh 1' }));

    // Before: a chip a person can read. After M06-1f: a chip a person can press.
    const chip = await screen.findByRole('button', {
      name: 'Trang phục đi biển · chưa có tư liệu',
    });
    fireEvent.click(chip);
    const resolver = await screen.findByRole('region', { name: 'Trang phục đi biển' });
    expect(within(resolver).getByText('Đang lọc theo loại mà cảnh yêu cầu.')).toBeInTheDocument();
    expect(within(resolver).getByRole('button', { name: /Bộ áo mới/u })).toBeInTheDocument();
    // The negative control: a character reference is not offered for a product requirement.
    expect(
      within(resolver).queryByRole('button', { name: /Ảnh chuẩn Tiểu Hoa/u }),
    ).not.toBeInTheDocument();

    fireEvent.click(within(resolver).getByRole('button', { name: /Bộ áo mới/u }));
    await waitFor(() =>
      expect(resolve).toHaveBeenCalledWith({
        contentId: withRequirement.id,
        sceneOrder: 1,
        requirementOrder: 1,
        referenceId: outfitReference.id,
      }),
    );
  });

  it('marks the character canonical image as the anchor and never offers to remove it', async () => {
    const canonicalReference = {
      ...outfitReference,
      id: studioProject.character.canonicalReferenceId,
      label: 'Ảnh chuẩn Tiểu Hoa',
      kind: 'character',
      assetSha256: 'a'.repeat(64),
    };
    const mocked = client({
      providerCapabilitiesList: vi.fn(async () => [flowWithImage]),
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
      studioCharactersList: vi.fn(async () => [studioProject.character]),
      studioProjectLibraryList: vi.fn(async () => [outfitLibraryItem]),
      kocReferencesList: vi.fn(async () => [outfitReference, canonicalReference]),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Nhân vật' }));
    expect(
      await screen.findByText('Ảnh mỏ neo · giữ nguyên khuôn mặt và dáng người'),
    ).toBeInTheDocument();
    // The anchor is not a checkbox. The only checkbox on this surface is the outfit.
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    expect(screen.getByRole('checkbox', { name: 'Bộ áo mới' })).toBeInTheDocument();
  });

  it('renders no asset id anywhere on a generation surface that offers references', async () => {
    // M06-1b §4, restated for the picker: an asset is something you look at, never a label you read.
    const mocked = client({
      providerCapabilitiesList: vi.fn(async () => [flowWithImage]),
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
      studioProjectLibraryList: vi.fn(async () => [outfitLibraryItem]),
      kocReferencesList: vi.fn(async () => [outfitReference]),
    });
    const rendered = render(
      <App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Thư viện' }));
    await screen.findByText('Tư liệu tham chiếu');
    const text = rendered.container.textContent ?? '';
    expect(text).not.toContain('asset_outfit_ui');
    expect(text).not.toContain('koc_reference_outfit_ui');
  });

  it('refuses an image quota overrun, naming that media limit', async () => {
    // Spec §9: a provider that cannot satisfy the request says so with the reason, before any money
    // is discussed. The limit comes from the provider's own capability, so a provider that accepts
    // more is not held to this one.
    const oneReferenceOnly: ProviderCapabilityView = {
      ...flowWithImage,
      capabilities: flowWithImage.capabilities.map((capability) =>
        capability.mediaType === 'image'
          ? {
              ...capability,
              referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 1 }],
            }
          : capability,
      ),
    };
    const canonicalReference = {
      ...outfitReference,
      id: studioProject.character.canonicalReferenceId,
      label: 'Ảnh chuẩn Tiểu Hoa',
      assetSha256: 'a'.repeat(64),
    };
    const mocked = client({
      providerCapabilitiesList: vi.fn(async () => [oneReferenceOnly]),
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
      studioCharactersList: vi.fn(async () => [studioProject.character]),
      studioProjectLibraryList: vi.fn(async () => [outfitLibraryItem]),
      kocReferencesList: vi.fn(async () => [outfitReference, canonicalReference]),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Nhân vật' }));
    await screen.findByText('Ảnh mỏ neo · giữ nguyên khuôn mặt và dáng người');

    // The anchor alone is within the limit, so the surface is usable.
    expect(
      screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }),
    ).not.toBeDisabled();

    // Adding the outfit makes two, and two is one more than this provider accepts.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bộ áo mới' }));
    expect(screen.getByText(/chỉ nhận tối đa 1 nguồn hình ảnh/u)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u })).toBeDisabled();

    // The positive control: removing it again restores the surface rather than latching the refusal.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bộ áo mới' }));
    expect(screen.queryByText(/chỉ nhận tối đa 1 nguồn hình ảnh/u)).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }),
    ).not.toBeDisabled();
  });

  /**
   * M06-1f §4. A storyboard generation carries the scene's characters.
   *
   * The storyboard surface showed *Đang đính kèm 0/10* for a scene whose script had Tiểu Hoa
   * attached, and Flow duly produced a stranger in Italy. The character-look surface already did the
   * right thing with identical knowledge — attach the canonical image and mark it the anchor — so
   * what was missing was not information, it was that this surface did not use it.
   *
   * The negative control is the second scene, which carries no character and must therefore attach
   * nothing: a test where everything is attached everywhere would pass against a build that always
   * attaches.
   */
  it('opens a storyboard generation with the scene character already attached as the anchor', async () => {
    const canonical = {
      id: studioProject.character.canonicalReferenceId,
      contractVersion: 1 as const,
      projectId: project.id,
      profileId: channel.id,
      label: 'Ảnh chuẩn Tiểu Hoa',
      kind: 'character',
      assetSha256: 'a'.repeat(64),
      mimeType: 'image/jpeg',
      sizeBytes: 1234,
      orchestratorVisibility: 'metadata_only',
      notes: 'Tóc đen dài',
      revision: 4,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    };
    // Scene one carries the character; scene two carries a character with no canonical image, which
    // must be named rather than silently left out.
    const storyboardContent = {
      ...content,
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
      sceneCharacterIds: { '1': [studioProject.character.id], '2': ['studio_character_faceless'] },
    };
    const faceless = {
      ...studioProject.character,
      id: 'studio_character_faceless',
      name: 'Bé Bơ',
      canonicalReferenceId: '',
    };
    const mocked = client({
      providerCapabilitiesList: vi.fn(async () => [flowWithImage]),
      studioContentsList: vi.fn(async () => [storyboardContent]),
      studioContentsGet: vi.fn(async () => storyboardContent),
      studioCharactersList: vi.fn(async () => [studioProject.character, faceless]),
      kocReferencesList: vi.fn(async () => [canonical]),
      kocScriptsGet: vi.fn(async () => script),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Storyboard' }));
    // M06-2c1: one detail area at a time, opened from the scene's card.
    fireEvent.click(await screen.findByRole('button', { name: 'Mở Cảnh 1' }));

    // B amends D1: the scene character is a visible, removable default in its role slot.
    const surfaces = await screen.findAllByRole('group', { name: 'Nhân vật' });
    expect(surfaces).toHaveLength(1);
    expect(screen.getAllByAltText('Ảnh chuẩn Tiểu Hoa').length).toBeGreaterThan(0);
    expect(screen.getByText('Ảnh 1/10')).toBeInTheDocument();
    expect(
      within(surfaces[0]!).getByRole('button', { name: 'Bỏ Ảnh chuẩn Tiểu Hoa khỏi Nhân vật' }),
    ).toBeInTheDocument();

    // And the composed prompt carries what Echoo knows about that character, visibly (§8).
    expect(screen.getByLabelText('Nội dung gửi cho nhà cung cấp')).toHaveValue(
      [
        'Cảnh một',
        'Nhân vật Tiểu Hoa: Tóc đen dài, nụ cười tự nhiên',
        'Tư liệu Ảnh chuẩn Tiểu Hoa: Tóc đen dài',
      ].join('\n'),
    );
    // The negative control: the scene with no usable character image attaches nothing and says so.
    fireEvent.click(screen.getByRole('button', { name: 'Mở Cảnh 2' }));
    expect(await screen.findByText('Ảnh 0/10')).toBeInTheDocument();
    expect(screen.queryByText('Ảnh 1/10')).not.toBeInTheDocument();
    expect(screen.getByText(/chưa có ảnh gốc nên Echoo không đính kèm được: Bé Bơ/u)).toBeVisible();
  });

  /**
   * M06-1g §3. The half of §6 a person actually experiences.
   *
   * M06-1f made the silent attachment step write evidence to disk, and the durable
   * `reference_attach_progress` events were written too. Nothing read them: the screen a person
   * watches during a run showed a spinner for up to 180 seconds per reference, which is exactly
   * what 2026-09-10 looked like. Four references is twelve minutes inside a 25-minute watch.
   *
   * What is pinned here is the read: which reference of how many, what is being waited for, and
   * elapsed against the bound the run itself reported — never a constant restated in the browser.
   */
  /**
   * Everything a generation surface needs to reach a held approval, and nothing more.
   *
   * Policy on, a preflight that can submit, a ready report, a prepared approval, and a presence
   * challenge — so a test can put a real approval in a surface's local state and then prove it does
   * not survive a change of subject.
   */
  function approvalReady() {
    const report = {
      id: 'preflight_subject',
      contractVersion: 1 as const,
      capabilityRegistryVersion: 1,
      scriptId: script.id,
      sequence: 1,
      scriptRevision: script.revision,
      profileRevision: channel.revision,
      referenceFingerprint: 'fingerprint',
      verdict: 'ready' as const,
      requiredCapabilities: ['image_to_video' as const],
      estimatedCredits: 10,
      estimateBreakdown: {
        base: 10,
        sceneSeconds: 16,
        sceneSecondsCredits: 32,
        capabilityCount: 1,
        capabilityCredits: 5,
        total: 47,
      },
      blockingReasons: [],
      createdAt: project.createdAt,
    };
    const approval = {
      id: 'approval_subject',
      contractVersion: 1 as const,
      jobId: null,
      scriptId: script.id,
      kind: 'live_google_flow',
      summary: {
        scriptRevision: script.revision,
        profileRevision: channel.revision,
        sceneCount: script.scenes.length,
        referenceCount: 0,
        capabilityCount: 1,
        estimatedCredits: 10,
        preflightVerdict: 'ready',
        preflightReportId: report.id,
      },
      state: 'pending' as const,
      requestedAt: project.createdAt,
      expiresAt: '2026-09-07T01:00:00.000Z',
      decidedAt: null,
      decidedBy: null,
      decisionNote: '',
      liveAuthorizationReleaseCount: 0,
      revision: 1,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    };
    const prepare = vi.fn(async () => approval);
    return {
      prepare,
      client: {
        systemStatus: vi.fn(async () => ({
          contractVersion: 1 as const,
          status: 'ready' as const,
          milestone: 'M06' as const,
          executionMode: 'live_provider_capable' as const,
          liveProviderSupported: true,
          billableActionsSupported: true,
          networkProvidersEnabled: true,
          billableActionsEnabled: true,
          providerReadiness: [],
          approvalToolsExposed: false as const,
          databaseMigrations: [],
        })),
        providerCapabilitiesList: vi.fn(async () => [flowWithImage]),
        studioGenerationPreflight: vi.fn(async (input: StudioGenerationPreflightInput) => ({
          contractVersion: 1 as const,
          providerId: input.providerId,
          request: input.request,
          quote: {
            state: 'not_requested' as const,
            reason: 'provider_quote_is_read_by_the_guarded_execution_path',
          },
          authorizedBudget: { amount: input.authorizedBudget, unit: 'credit' as const },
          canSubmit: true,
          refusalReason: null,
        })),
        preflightRun: vi.fn(async () => report),
        approvalsPrepare: prepare,
      },
      decisions: decisionClient({
        presenceChallengeCreate: vi.fn(async () => ({
          contractVersion: 1 as const,
          proofId: 'proof_subject',
          purpose: 'approval_decision' as const,
          subjectId: approval.id,
          subjectRevision: approval.revision,
          decision: 'approve' as const,
          snapshotDigest: 'digest',
          nonce: 'nonce',
          issuedAt: project.createdAt,
          expiresAt: '2026-09-07T01:00:00.000Z',
          channel: 'terminal',
        })),
      }),
    };
  }

  /**
   * M06-1g review F1. A request's local state belongs to its subject.
   *
   * The Tạo surface rendered one `GenerationSurface` with no key, so React kept one instance when
   * the person selected a different scene: scene 1's edited prompt was pre-filled for scene 2 and
   * would have been sent, and scene 1's approval was still held with the start button live. The core
   * refuses that approval, so no money was at risk, but the person got an error they could not
   * interpret. No existing test switched subject, which is how it got through.
   *
   * The first half is the negative control: scene 1 really does hold an edited prompt and an
   * approval before the switch, so the second half cannot pass by never having had either.
   */
  for (const stage of ['prepare', 'challenge', 'approve', 'enqueue'] as const) {
    for (const status of [401, 403]) {
      it(`C-b actual generation ${stage} HTTP ${status} is visible with reload and never auto-replays`, async () => {
        const ready = approvalReady();
        const approved = await ready.prepare();
        ready.prepare.mockClear();
        vi.mocked(ready.decisions.approvalsDecide).mockImplementation(async () => ({
          ...approved,
          kind: 'live_google_flow' as const,
          summary: { ...approved.summary, preflightVerdict: 'ready' as const },
          state: 'approved' as const,
          revision: 2,
          decidedBy: 'human',
          decidedAt: project.createdAt,
        }));
        const refusal = new ControlPlaneTransportError(
          'CONTROL_PLANE_UNAUTHORIZED',
          status === 401 ? 'HTTP 401' : 'HTTP 403 CSRF',
          true,
        );
        const formatted = {
          ...content,
          defaultFormat: {
            kind: 'video' as const,
            aspect: '9:16',
            duration: '8s',
            resolution: '360p',
          },
        };
        const mocked = client({
          ...ready.client,
          studioContentsList: vi.fn(async () => [formatted]),
          studioContentsGet: vi.fn(async () => formatted),
          kocScriptsGet: vi.fn(async () => script),
        });
        const enqueue = vi.fn<StudioLiveClient['liveJobsEnqueue']>(async () => {
          throw refusal;
        });
        const failed =
          stage === 'prepare'
            ? ready.prepare
            : stage === 'challenge'
              ? vi.mocked(ready.decisions.presenceChallengeCreate)
              : stage === 'approve'
                ? vi.mocked(ready.decisions.approvalsDecide)
                : enqueue;
        failed.mockRejectedValue(refusal);
        const rendered = render(
          <App
            client={mocked}
            decisionClient={ready.decisions}
            liveClient={liveClient({ liveJobsEnqueue: enqueue })}
          />,
        );
        try {
          fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
          fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
          fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
          openScene(0);
          fireEvent.click(
            await screen.findByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }),
          );
          fireEvent.click(await screen.findByRole('button', { name: 'Yêu cầu mã xác nhận' }));
          if (stage === 'approve' || stage === 'enqueue') {
            fireEvent.change(await screen.findByLabelText('Mã hiện diện từ terminal runtime'), {
              target: { value: '123456' },
            });
            fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận và bắt đầu' }));
          }
          expect(await screen.findByRole('button', { name: 'Tải lại phiên' })).toBeVisible();
          expect(screen.getByText(/Phiên làm việc đã hết hiệu lực hoặc bị từ chối/u)).toBeVisible();
          expect(screen.getAllByText('CONTROL_PLANE_UNAUTHORIZED').length).toBeGreaterThan(0);
          await waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
          expect(enqueue).toHaveBeenCalledTimes(stage === 'enqueue' ? 1 : 0);
          if (stage === 'prepare' || stage === 'challenge')
            expect(ready.decisions.approvalsDecide).not.toHaveBeenCalled();
          if (stage === 'enqueue')
            expect(StudioSurfaces.pendingLiveEnqueueStore.list()).toHaveLength(1);
        } finally {
          rendered.unmount();
          // Only this test's synthetic failed enqueue, after asserting that recovery retained it.
          for (const entry of StudioSurfaces.pendingLiveEnqueueStore.list())
            if (entry.record?.approvalRequestId === 'approval_subject')
              StudioSurfaces.pendingLiveEnqueueStore.remove(entry.record);
        }
      });
    }
  }

  it('studio_separate_scene_launches_while_a_running', async () => {
    const ready = approvalReady();
    const baseApproval = await ready.prepare();
    ready.prepare.mockClear();
    let ordinal = 0;
    ready.prepare.mockImplementation(async () => ({
      ...baseApproval,
      id: `approval_concurrent_${++ordinal}`,
    }));
    const jobs: Awaited<ReturnType<StudioBrowserClient['jobsList']>> = [];
    const formatted = {
      ...content,
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
    };
    const mocked = client({
      ...ready.client,
      studioContentsList: vi.fn(async () => [formatted]),
      studioContentsGet: vi.fn(async () => formatted),
      kocScriptsGet: vi.fn(async () => script),
      jobsList: vi.fn(async () => [...jobs]),
    });
    const decisions = decisionClient({
      ...ready.decisions,
      approvalsDecide: vi.fn(async (input: unknown) => ({
        ...baseApproval,
        id: (input as { requestId: string }).requestId,
        state: 'approved' as const,
        revision: 2,
        decidedBy: 'human',
        decidedAt: project.createdAt,
      })),
      presenceChallengeCreate: vi.fn(async (input: unknown) => ({
        contractVersion: 1 as const,
        proofId: `proof_${(input as { subjectId: string }).subjectId}`,
        purpose: 'approval_decision' as const,
        subjectId: (input as { subjectId: string }).subjectId,
        subjectRevision: (input as { subjectRevision: number }).subjectRevision,
        decision: 'approve' as const,
        snapshotDigest: 'synthetic',
        nonce: 'synthetic',
        issuedAt: project.createdAt,
        expiresAt: '2026-09-07T01:00:00.000Z',
        channel: 'terminal',
      })),
    });
    const enqueue = vi.fn<StudioLiveClient['liveJobsEnqueue']>(async () => {
      const job = {
        id: `job_scene_${jobs.length + 1}`,
        contractVersion: 1 as const,
        projectId: project.id,
        workflowId: 'workflow_concurrent',
        state: 'running' as const,
        executionClass: 'live_google_flow' as const,
        origin: 'studio' as const,
        progress: 45,
        cancelRequested: false,
        retryOfJobId: null,
        inputHash: 'synthetic',
        estimate: {
          kind: 'provider_credit' as const,
          amount: 0,
          unit: 'credit',
          confidence: 'estimated' as const,
          maximum: { amount: 0, unit: 'credit' },
          estimatedAt: project.createdAt,
          source: 'preflight',
        },
        error: null,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        runIds: [],
        assetIds: [],
      };
      jobs.push(job);
      return job;
    });
    render(
      <App
        client={mocked}
        decisionClient={decisions}
        liveClient={liveClient({ liveJobsEnqueue: enqueue })}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    for (const index of [0, 1]) {
      openScene(index);
      const review = await screen.findByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u });
      expect(review).toBeEnabled();
      fireEvent.click(review);
      fireEvent.click(await screen.findByRole('button', { name: 'Yêu cầu mã xác nhận' }));
      fireEvent.change(await screen.findByLabelText('Mã hiện diện từ terminal runtime'), {
        target: { value: '123456' },
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận và bắt đầu' }));
      await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(index + 1));
      expect(jobs[0]?.state).toBe('running');
    }
    const submitted = enqueue.mock.calls.map(
      ([input]) =>
        input as {
          studioTarget: { kind: string; sceneOrder: number };
          approvalRequestId: string;
          clientRequestId: string;
        },
    );
    expect(
      submitted.map((input) =>
        input.studioTarget.kind === 'content_result' ? input.studioTarget.sceneOrder : null,
      ),
    ).toEqual([1, 2]);
    const [a, b] = submitted;
    expect(a!.approvalRequestId).not.toBe(b!.approvalRequestId);
    expect(a!.clientRequestId).not.toBe(b!.clientRequestId);
    expect(jobs.map((job) => job.id)).toEqual(['job_scene_1', 'job_scene_2']);
  });

  it('drops the edited prompt and the held approval when the Tạo surface changes scene', async () => {
    const ready = approvalReady();
    const formatted = {
      ...content,
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
    };
    const mocked = client({
      ...ready.client,
      studioContentsList: vi.fn(async () => [formatted]),
      studioContentsGet: vi.fn(async () => formatted),
      kocScriptsGet: vi.fn(async () => script),
    });
    render(<App client={mocked} decisionClient={ready.decisions} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    openScene(0);

    fireEvent.change(screen.getByLabelText('Nội dung gửi cho nhà cung cấp'), {
      target: { value: 'Bản sửa riêng cho cảnh một' },
    });
    await saveDetailBeforeReview(mocked);
    fireEvent.click(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }));
    expect(await screen.findByRole('region', { name: 'Xác nhận một lần' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Yêu cầu mã xác nhận' }));
    await waitFor(() => expect(ready.prepare).toHaveBeenCalled());
    expect(
      await screen.findByRole('button', { name: 'Xác nhận và bắt đầu' }),
      'scene 1 holds an approval before the switch',
    ).toBeInTheDocument();

    openScene(1);

    // Scene 2's own composed proposal, not scene 1's edit.
    expect(screen.getByLabelText('Nội dung gửi cho nhà cung cấp')).toHaveValue('Cảnh hai');
    // And no approval carried across: no confirmation, no live start button.
    expect(screen.queryByRole('region', { name: 'Xác nhận một lần' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Xác nhận và bắt đầu' })).not.toBeInTheDocument();
  });

  it('shows the advisory credit warning on the confirmation card and still offers the code (D-191)', async () => {
    const ready = approvalReady();
    const formatted = {
      ...content,
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
    };
    const mocked = client({
      ...ready.client,
      studioGenerationPreflight: vi.fn(async (input: StudioGenerationPreflightInput) => ({
        contractVersion: 1 as const,
        providerId: input.providerId,
        request: input.request,
        quote: {
          state: 'not_requested' as const,
          reason: 'provider_quote_is_read_by_the_guarded_execution_path',
        },
        authorizedBudget: { amount: input.authorizedBudget, unit: 'credit' as const },
        canSubmit: true,
        refusalReason: null,
        creditCeilingWarning: { held: 90, requested: 40, ceiling: 100 },
      })),
      studioContentsList: vi.fn(async () => [formatted]),
      studioContentsGet: vi.fn(async () => formatted),
      kocScriptsGet: vi.fn(async () => script),
    });
    render(<App client={mocked} decisionClient={ready.decisions} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    openScene(0);
    await saveDetailBeforeReview(mocked);
    fireEvent.click(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }));
    const card = await screen.findByRole('region', { name: 'Xác nhận một lần' });
    expect(within(card).getByRole('status')).toHaveTextContent(
      'Vượt hạn mức credit đang xử lý (đang giữ 90 + việc này 40 > trần 100). Việc vẫn được chạy.',
    );
    // Advisory: the person can still ask for the code and run it.
    fireEvent.click(within(card).getByRole('button', { name: 'Yêu cầu mã xác nhận' }));
    await waitFor(() => expect(ready.prepare).toHaveBeenCalled());
  });

  it('loads a durable draft without restoring approval and preserves unsupported values until explicit save', async () => {
    const ready = approvalReady();
    const savedConfiguration = {
      providerId: 'google_flow',
      model: 'Retired provider model',
      aspect: '9:16',
      resolution: '360p',
      duration: '8s',
      batchCount: 1,
      budget: 7,
      promptOverride: 'Bản nháp đã lưu',
      pickedReferenceKeys: [],
      detachedKeys: [],
    };
    const save = vi.fn(async (input: unknown) => {
      const request = input as {
        contentId: string;
        sceneOrder: number;
        targetKind: 'storyboard' | 'content_result';
        expectedRevision: number;
        configuration: typeof savedConfiguration;
      };
      return {
        contentId: request.contentId,
        sceneOrder: request.sceneOrder,
        targetKind: request.targetKind,
        configuration: request.configuration,
        revision: request.expectedRevision + 1,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      };
    });
    const mocked = client({
      ...ready.client,
      studioContentsList: vi.fn(async () => [content]),
      studioContentsGet: vi.fn(async () => content),
      kocScriptsGet: vi.fn(async () => script),
      studioGenerationDraftGet: vi.fn(async () => ({
        contractVersion: 1 as const,
        contentId: content.id,
        sceneOrder: 1,
        targetKind: 'content_result' as const,
        configuration: savedConfiguration,
        revision: 3,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      })),
      studioGenerationDraftSave: save,
    });
    render(<App client={mocked} decisionClient={ready.decisions} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    openScene(0);

    expect((await screen.findAllByText(/Retired provider model/u)).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Nội dung gửi cho nhà cung cấp')).toHaveValue('Bản nháp đã lưu');
    expect(screen.queryByRole('region', { name: 'Xác nhận một lần' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Xác nhận và bắt đầu' })).not.toBeInTheDocument();
    expect(ready.prepare).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('combobox', { name: 'Mô hình' }), {
      target: { value: 'Synthetic Test Video Model' },
    });
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^(Lưu cấu hình cảnh|Lưu)$/u }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          contentId: content.id,
          sceneOrder: 1,
          targetKind: 'content_result',
          expectedRevision: 3,
          configuration: expect.objectContaining({
            model: 'Synthetic Test Video Model',
            promptOverride: 'Bản nháp đã lưu',
          }),
        }),
      ),
    );
  });

  /**
   * FLOW-MODEL-CATALOG-01. A scene saved with the retired free Lite keeps that name, shown as no
   * longer available: no free label, no silent swap to the renamed paid Lite, and nothing to review
   * until the person chooses a model.
   */
  it('shows a stored Veo 3.1 - Lite [Lower Priority] as unavailable, never free and never replaced', async () => {
    const ready = approvalReady();
    const renamed: ProviderCapabilityView = {
      ...flowCapability,
      capabilities: [
        flowCapability.capabilities[0]!,
        {
          ...flowCapability.capabilities[0]!,
          models: ['Veo 3.1 - Lite'],
          spendsMoney: true,
          referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 3 }],
          allowsMixedReferenceMedia: false,
        },
      ],
    };
    const preflight = vi.fn();
    const mocked = client({
      ...ready.client,
      providerCapabilitiesList: vi.fn(async () => [renamed]),
      studioContentsList: vi.fn(async () => [content]),
      studioContentsGet: vi.fn(async () => content),
      kocScriptsGet: vi.fn(async () => script),
      studioGenerationPreflight:
        preflight as unknown as StudioBrowserClient['studioGenerationPreflight'],
      studioGenerationDraftGet: vi.fn(async () => ({
        contractVersion: 1 as const,
        contentId: content.id,
        sceneOrder: 1,
        targetKind: 'content_result' as const,
        configuration: {
          providerId: 'google_flow',
          model: 'Veo 3.1 - Lite [Lower Priority]',
          aspect: '9:16',
          resolution: '360p',
          duration: '8s',
          batchCount: 1,
          budget: 7,
          promptOverride: null,
          pickedReferenceKeys: [],
          detachedKeys: [],
        },
        revision: 2,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      })),
    });
    render(<App client={mocked} decisionClient={ready.decisions} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    openScene(0);

    const select = await screen.findByRole('combobox', { name: 'Mô hình' });
    await waitFor(() => expect(select).toHaveValue('Veo 3.1 - Lite [Lower Priority]'));
    const unavailable = within(select).getByRole('option', {
      name: 'Veo 3.1 - Lite [Lower Priority] · không còn khả dụng, hãy chọn model khác',
    });
    expect(unavailable).toBeDisabled();
    expect((unavailable as HTMLOptionElement).selected).toBe(true);
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([
      'Veo 3.1 - Lite [Lower Priority] · không còn khả dụng, hãy chọn model khác',
      'Synthetic Test Video Model · tốn credit',
      'Veo 3.1 - Lite · tốn credit',
    ]);
    expect(document.body.textContent).not.toContain('không tốn credit');
    expect(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u })).toBeDisabled();
    expect(preflight).not.toHaveBeenCalled();
  });

  describe('FLOW-MODEL-CATALOG-02 image models', () => {
    // The image capability exactly as the runtime declares it after FLOW-MODEL-CATALOG-02.
    const imageCatalog: ProviderCapabilityView = {
      ...flowCapability,
      capabilities: [
        ...flowCapability.capabilities,
        {
          mediaType: 'image',
          aspectRatios: ['9:16', '16:9', '4:3', '1:1', '3:4'],
          durations: [],
          resolutions: [],
          models: ['Nano Banana 2.1', 'Nano Banana Pro', 'Nano Banana 2 Lite'],
          batchCounts: [1, 2, 3, 4],
          spendsMoney: false,
          referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
          referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 10 }],
          allowsMixedReferenceMedia: false,
        },
      ],
    };
    const imageContent = {
      ...content,
      kind: 'image' as const,
      defaultFormat: { kind: 'image' as const, aspect: '9:16', duration: null, resolution: null },
    };
    const imageConfiguration = (model: string) => ({
      providerId: 'google_flow',
      model,
      aspect: '9:16',
      resolution: '',
      duration: '',
      batchCount: 1,
      budget: 7,
      promptOverride: null,
      pickedReferenceKeys: [] as string[],
      detachedKeys: [] as string[],
    });
    type ImageConfiguration = ReturnType<typeof imageConfiguration>;
    const pick = (order: number) =>
      screen.getByRole<HTMLInputElement>('checkbox', {
        name: `Chọn cảnh ${String(order)} để tạo cùng lúc`,
      });
    const pickReason = (order: number) => {
      const id = pick(order).getAttribute('aria-describedby');
      return id ? (document.getElementById(id)?.textContent ?? '') : '';
    };

    function imageMocks(stored: ImageConfiguration | null) {
      const ready = approvalReady();
      const drafts: Record<number, { configuration: ImageConfiguration; revision: number }> = {};
      if (stored) {
        drafts[1] = { configuration: stored, revision: 3 };
        drafts[2] = { configuration: stored, revision: 3 };
      }
      const draft = (sceneOrder: number) => {
        const entry = drafts[sceneOrder];
        return entry
          ? {
              contractVersion: 1 as const,
              contentId: imageContent.id,
              sceneOrder,
              targetKind: 'content_result' as const,
              configuration: entry.configuration,
              revision: entry.revision,
              createdAt: project.createdAt,
              updatedAt: project.updatedAt,
            }
          : null;
      };
      const save = vi.fn(async (input: unknown) => {
        const request = input as {
          sceneOrder: number;
          expectedRevision: number;
          configuration: ImageConfiguration;
        };
        drafts[request.sceneOrder] = {
          configuration: request.configuration,
          revision: request.expectedRevision + 1,
        };
        return draft(request.sceneOrder)!;
      });
      const preflight = vi.fn();
      const mocked = client({
        ...ready.client,
        providerCapabilitiesList: vi.fn(async () => [imageCatalog]),
        studioContentsList: vi.fn(async () => [imageContent]),
        studioContentsGet: vi.fn(async () => imageContent),
        kocScriptsGet: vi.fn(async () => script),
        studioGenerationPreflight:
          preflight as unknown as StudioBrowserClient['studioGenerationPreflight'],
        studioGenerationDraftGet: vi.fn(async (key: StudioDraftKey) => draft(key.sceneOrder)),
        studioGenerationDraftSave:
          save as unknown as StudioBrowserClient['studioGenerationDraftSave'],
      });
      return { ready, mocked, save, preflight };
    }

    async function openImageScene(mocks: ReturnType<typeof imageMocks>) {
      render(
        <App
          client={mocks.mocked}
          decisionClient={mocks.ready.decisions}
          liveClient={liveClient()}
        />,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
      openScene(0);
      return screen.findByRole('combobox', { name: 'Mô hình' });
    }

    it('starts a new image draft on Nano Banana 2.1, and offers 2 Lite as its own model', async () => {
      const select = await openImageScene(imageMocks(null));
      await waitFor(() => expect(select).toHaveValue('Nano Banana 2.1'));
      expect(
        within(select)
          .getAllByRole('option')
          .map((option) => [option.textContent, (option as HTMLOptionElement).value]),
      ).toEqual([
        ['Nano Banana 2.1 · không tốn credit', 'Nano Banana 2.1'],
        ['Nano Banana Pro · không tốn credit', 'Nano Banana Pro'],
        ['Nano Banana 2 Lite · không tốn credit', 'Nano Banana 2 Lite'],
      ]);
      expect(screen.queryByRole('button', { name: /^Đổi sang/u })).not.toBeInTheDocument();
      fireEvent.change(select, { target: { value: 'Nano Banana 2 Lite' } });
      expect(select).toHaveValue('Nano Banana 2 Lite');
    });

    it('shows a stored Nano Banana 2 as unavailable, blocks both launches, and switches only on click and save', async () => {
      const mocks = imageMocks(imageConfiguration('Nano Banana 2'));
      const select = await openImageScene(mocks);

      // Shown as it is stored, never remapped — not to 2.1, and not to 2 Lite.
      await waitFor(() => expect(select).toHaveValue('Nano Banana 2'));
      const unavailable = within(select).getByRole('option', {
        name: 'Nano Banana 2 · không còn khả dụng, hãy chọn model khác',
      });
      expect(unavailable).toBeDisabled();
      expect((unavailable as HTMLOptionElement).selected).toBe(true);

      // The single launch is blocked, with the reason, and nothing reaches preflight.
      const actions = document.querySelector<HTMLElement>(
        '.production-detail[data-scene-order="1"] .generation-actions',
      )!;
      expect(
        within(actions).getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }),
      ).toBeDisabled();
      expect(actions).toHaveTextContent('Model không còn khả dụng');
      // The multi-scene launch is blocked for the same reason, on every scene that stores it.
      await waitFor(() => expect(pickReason(2)).toBe('Model không còn khả dụng'));
      expect(pickReason(1)).toBe('Model không còn khả dụng');
      expect(pick(1)).toBeDisabled();
      expect(pick(2)).toBeDisabled();

      // One click sets the model in the unsaved draft. Nothing is written yet.
      fireEvent.click(screen.getByRole('button', { name: 'Đổi sang Nano Banana 2.1' }));
      expect(select).toHaveValue('Nano Banana 2.1');
      expect(
        within(select).queryByRole('option', { name: /không còn khả dụng/u }),
      ).not.toBeInTheDocument();
      expect(mocks.save).not.toHaveBeenCalled();
      await waitFor(() => expect(pickReason(1)).toBe('Có thay đổi chưa lưu'));
      expect(actions).not.toHaveTextContent('Model không còn khả dụng');

      // Saved by the person, it launches.
      fireEvent.click(within(actions).getByRole('button', { name: /^(Lưu cấu hình cảnh|Lưu)$/u }));
      await waitFor(() =>
        expect(mocks.save).toHaveBeenCalledWith(
          expect.objectContaining({
            sceneOrder: 1,
            expectedRevision: 3,
            configuration: expect.objectContaining({ model: 'Nano Banana 2.1' }),
          }),
        ),
      );
      await waitFor(() => expect(pick(1)).toBeEnabled());
      expect(pickReason(1)).toBe('');
      // Scene 2 was not touched and still stores the removed model.
      expect(pickReason(2)).toBe('Model không còn khả dụng');
      expect(mocks.preflight).not.toHaveBeenCalled();
    });
  });

  /**
   * M06-1g review F1, the character-look surface. The same defect with a different subject: the
   * previous character's approval stayed held after the person picked another character.
   */
  it('drops the held approval when the character-look surface changes character', async () => {
    const ready = approvalReady();
    const formatted = {
      ...content,
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
    };
    const secondCharacter = {
      ...studioProject.character,
      id: 'studio_character_second',
      name: 'Minh An',
      canonicalReferenceId: 'koc_reference_second',
      isMain: false,
    };
    const mocked = client({
      ...ready.client,
      studioContentsList: vi.fn(async () => [formatted]),
      kocScriptsGet: vi.fn(async () => script),
      studioCharactersList: vi.fn(async () => [studioProject.character, secondCharacter]),
    });
    render(<App client={mocked} decisionClient={ready.decisions} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Nhân vật' }));
    fireEvent.change(
      await screen.findByLabelText('Mô tả diện mạo; ảnh chuẩn luôn đi kèm làm mỏ neo nhất quán'),
      { target: { value: 'Áo khoác đỏ' } },
    );
    fireEvent.click(await screen.findByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }));
    expect(await screen.findByRole('region', { name: 'Xác nhận một lần' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Yêu cầu mã xác nhận' }));
    await waitFor(() => expect(ready.prepare).toHaveBeenCalled());
    expect(
      await screen.findByRole('button', { name: 'Xác nhận và bắt đầu' }),
      'the first character holds an approval before the switch',
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Chọn hoặc tạo nhân vật'), {
      target: { value: secondCharacter.id },
    });

    expect(screen.queryByRole('region', { name: 'Xác nhận một lần' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Xác nhận và bắt đầu' })).not.toBeInTheDocument();
  });

  it('shows which reference the run is attaching, the step, and the time against its deadline', async () => {
    const movingJob = {
      id: 'job_attaching',
      contractVersion: 1 as const,
      projectId: project.id,
      workflowId: 'workflow_attaching',
      state: 'running' as const,
      executionClass: 'live_google_flow' as const,
      origin: 'studio' as const,
      progress: 45,
      cancelRequested: false,
      retryOfJobId: null,
      inputHash: 'hash',
      estimate: {
        kind: 'provider_credit' as const,
        amount: 0,
        unit: 'credit',
        confidence: 'estimated' as const,
        maximum: { amount: 0, unit: 'credit' },
        estimatedAt: project.createdAt,
        source: 'preflight',
      },
      error: null,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      runIds: [],
      assetIds: [],
    };
    const running = {
      ...content,
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
    };
    const mocked = client({
      providerCapabilitiesList: vi.fn(async () => [flowWithImage]),
      studioContentsList: vi.fn(async () => [running]),
      studioContentsGet: vi.fn(async () => running),
      kocScriptsGet: vi.fn(async () => script),
      jobsList: vi.fn(async () => [movingJob]),
      jobEvents: vi.fn(async () => [
        {
          contractVersion: 1 as const,
          jobId: movingJob.id,
          sequence: 7,
          eventType: 'reference_attach_progress',
          state: 'running' as const,
          progress: 45,
          correlationId: 'correlation',
          payload: {
            referenceOrdinal: 2,
            referenceCount: 4,
            step: 'confirming_chip',
            stepDeadlineMilliseconds: 30_000,
          },
          createdAt: new Date().toISOString(),
        },
      ]),
      studioContentResults: vi.fn(async () => [
        {
          sceneOrder: 1,
          sceneLabel: 'Cảnh một',
          requestedOutputCount: 1,
          usableOutputCount: 0,
          generations: [
            {
              contractVersion: 1 as const,
              projectId: project.id,
              jobId: movingJob.id,
              providerId: 'google_flow',
              providerDisplayName: 'Google Flow',
              createdAt: '2026-09-07T00:00:00.000Z',
              targetKind: null,
              state: 'running',
              terminal: false,
              failure: null,
              requestedOutputCount: 1,
              usableOutputCount: 0,
              candidates: [],
              updatedAt: project.updatedAt,
            },
          ],
        },
      ]),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    openScene(0);

    // Not a spinner: which reference, out of how many, and what is being waited for.
    const status = (await screen.findByText('Đang đính kèm tư liệu 2/4')).closest('p');
    // Announced rather than merely drawn: a person who is not looking at this corner still hears it.
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveTextContent('đang chờ nhà cung cấp xác nhận đã đính kèm');
    // And the bound, which is the number the run reported rather than one this file believes in.
    expect(status).toHaveTextContent(/trong tối đa 30s/u);
  });

  /**
   * M06-1g §3. A refusal names the sub-step it stopped at.
   *
   * `flow.compose.reference:<stage>` already carried it into the diagnostic; it now reaches the job
   * error, which is what the person reads. "A reference could not be attached" is true of fourteen
   * different failures and actionable for none of them.
   */
  it('names the attachment sub-step a refusal stopped at, in the language of the reader', async () => {
    const failedContent = {
      ...content,
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
    };
    const mocked = client({
      providerCapabilitiesList: vi.fn(async () => [flowWithImage]),
      studioContentsList: vi.fn(async () => [failedContent]),
      studioContentsGet: vi.fn(async () => failedContent),
      kocScriptsGet: vi.fn(async () => script),
      studioContentResults: vi.fn(async () => [
        {
          sceneOrder: 1,
          sceneLabel: 'Cảnh một',
          requestedOutputCount: 1,
          usableOutputCount: 0,
          generations: [
            {
              contractVersion: 1 as const,
              projectId: project.id,
              jobId: 'job_refused',
              providerId: 'google_flow',
              providerDisplayName: 'Google Flow',
              createdAt: '2026-09-07T00:00:00.000Z',
              targetKind: null,
              state: 'failed',
              terminal: true,
              failure: {
                code: 'LIVE_REFERENCE_UNRESOLVED',
                detail:
                  'A required reference could not be resolved and attached; nothing was submitted (flow.compose.reference:picker_not_opened)',
                retryable: false,
              },
              requestedOutputCount: 1,
              usableOutputCount: 0,
              candidates: [],
              updatedAt: project.updatedAt,
            },
          ],
        },
      ]),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    openScene(0);

    // The stage, in the person's language, where they are standing when it happens.
    expect(
      await screen.findByText('Dừng ở bước: bảng chọn tư liệu không mở ra.'),
    ).toBeInTheDocument();
    // The worker's own words are still shown verbatim beneath it, unchanged from M06-1c.
    expect(
      screen.getAllByText(/flow\.compose\.reference:picker_not_opened/u).length,
    ).toBeGreaterThan(0);
  });

  /**
   * M06-1g §2. A refusal a person cannot act on is a dead end, not a refusal.
   *
   * The automatic set is assembled from four independent sources — the script, every scene
   * character's canonical image, every resolved requirement, and the storyboard frame — and none of
   * them had a control. A scene that produced more of them than the provider accepts stated the
   * limit over a list nobody could shorten, so that scene could never be generated by anybody.
   *
   * The negative control is the first assertion: the surface really is refusing before the
   * detachment, so the second half is not passing vacuously.
   */
  it('brings an over-limit scene under the limit by detaching, and sends exactly what it showed', async () => {
    const canonical = {
      ...outfitReference,
      id: studioProject.character.canonicalReferenceId,
      label: 'Ảnh chuẩn Tiểu Hoa',
      kind: 'character',
      assetSha256: 'a'.repeat(64),
    };
    const storyboardAsset = {
      id: 'asset_storyboard_limit',
      contractVersion: 1 as const,
      projectId: project.id,
      sha256: 'b'.repeat(64),
      mimeType: 'image/jpeg',
      sizeBytes: 2048,
      origin: 'live_provider' as const,
      jobId: 'job_storyboard_limit',
      runId: 'run_storyboard_limit',
      nodeRunId: 'node_storyboard_limit',
      actionAttemptId: 'attempt_storyboard_limit',
      createdAt: project.createdAt,
      resourceUri: 'echoo://assets/asset_storyboard_limit',
      metadata: {},
    };
    // Two references arrive without being asked for — the scene's character as the anchor, and the
    // scene's storyboard frame — against a provider that accepts one.
    const oneImageIngredient: ProviderCapabilityView = {
      ...flowWithImage,
      capabilities: flowWithImage.capabilities.map((capability) =>
        capability.mediaType === 'video'
          ? {
              ...capability,
              referenceMediaInputs: [
                { mediaType: 'image', role: 'reference', maxCount: 1 },
                { mediaType: 'video', role: 'reference', maxCount: 1 },
              ],
            }
          : capability,
      ),
    };
    const overLimitContent = {
      ...content,
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
      sceneCharacterIds: { '1': [studioProject.character.id] },
      sceneDetails: {
        '1': {
          sceneOrder: 1,
          title: 'Cảnh một',
          characterHints: [],
          dialogue: '',
          voiceOver: '',
          onScreenText: '',
          camera: '',
          audioNotes: '',
          storyboardPrompt: 'Cảnh một',
          generationNotes: '',
          durationCompatibility: 'compatible' as const,
          referenceRequirements: [],
          storyboardFrame: {
            assetId: storyboardAsset.id,
            providerId: 'google_flow',
            model: 'Nano Banana Pro',
            createdAt: project.createdAt,
            chosenBy: 'person' as const,
            jobId: 'job_storyboard_limit',
          },
        },
      },
    };
    const prepare = vi.fn(async () => {
      throw new Error('approval must not be prepared while the surface is refusing');
    });
    const mocked = client({
      providerCapabilitiesList: vi.fn(async () => [oneImageIngredient]),
      studioContentsList: vi.fn(async () => [overLimitContent]),
      studioContentsGet: vi.fn(async () => overLimitContent),
      studioCharactersList: vi.fn(async () => [studioProject.character]),
      kocReferencesList: vi.fn(async () => [canonical]),
      assetsList: vi.fn(async () => [storyboardAsset]),
      kocScriptsGet: vi.fn(async () => script),
      approvalsPrepare: prepare,
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    openScene(0);

    // The dead end, reproduced: two automatic references, a limit of one, and no way forward.
    expect(screen.getByText(/chỉ nhận tối đa 1 nguồn hình ảnh/u)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u })).toBeDisabled();
    // Each one says where it came from, so a person knows which to remove.
    expect(screen.getByRole('group', { name: 'Ảnh mở đầu' })).toBeInTheDocument();
    // B makes the character default removable too, rather than a mandatory hidden attachment.
    expect(
      screen.getByRole('button', { name: 'Bỏ Ảnh chuẩn Tiểu Hoa khỏi Nhân vật' }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Bỏ ảnh mở đầu' }));
    expect(screen.queryByText(/chỉ nhận tối đa 1 nguồn hình ảnh/u)).not.toBeInTheDocument();
    // Review must wait for the durable draft read; the selected default and references stay intact.
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }),
      ).not.toBeDisabled(),
    );
    expect(screen.getByLabelText('Mô hình')).toHaveValue('Synthetic Test Video Model');

    // And what is about to be sent is what the confirmation lists — the detachment reached the
    // intent, not only the picker.
    await saveDetailBeforeReview(mocked);
    fireEvent.click(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }));
    const confirmed = await screen.findByRole('region', { name: 'Xác nhận một lần' });
    expect(
      within(confirmed)
        .getAllByRole('img')
        .map((image) => image.getAttribute('alt')),
    ).toEqual(['Ảnh chuẩn Tiểu Hoa']);
  });

  it('flow: sends canonical and storyboard references through approval, presence, and live enqueue', async () => {
    const canonical = {
      id: studioProject.character.id.replace('studio_character', 'koc_reference'),
      contractVersion: 1 as const,
      projectId: project.id,
      profileId: channel.id,
      label: 'Ảnh chuẩn Tiểu Hoa',
      kind: 'character',
      assetSha256: 'a'.repeat(64),
      mimeType: 'image/jpeg',
      sizeBytes: 1234,
      orchestratorVisibility: 'metadata_only',
      notes: '',
      revision: 1,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    };
    const storyboardAsset = {
      id: 'asset_storyboard_ui',
      contractVersion: 1 as const,
      projectId: project.id,
      sha256: 'b'.repeat(64),
      mimeType: 'image/jpeg',
      sizeBytes: 2048,
      origin: 'live_provider' as const,
      jobId: 'job_storyboard_ui',
      runId: 'run_storyboard_ui',
      nodeRunId: 'node_run_storyboard_ui',
      actionAttemptId: 'attempt_storyboard_ui',
      createdAt: project.createdAt,
      resourceUri: 'echoo://assets/asset_storyboard_ui',
      metadata: {},
    };
    const linkedProject = {
      ...studioProject,
      providerLink: {
        contractVersion: 1 as const,
        projectId: project.id,
        providerId: 'google_flow',
        providerProjectId: 'flow_project_123',
        providerProjectName: 'Tiểu Hoa production',
        providerProjectUrl: 'https://labs.google/fx/tools/flow/project/flow_project_123',
        revision: 3,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
        mirror: {
          items: [],
          lastSyncedAt: null,
          ageSeconds: null,
          provenance: 'never_synced' as const,
          sync: { available: false, reason: 'not_checked' },
        },
      },
    };
    const liveContent = {
      ...content,
      defaultFormat: { kind: 'video' as const, aspect: '9:16', duration: '8s', resolution: '360p' },
      sceneCharacterIds: { '1': [studioProject.character.id] },
      sceneDetails: {
        '1': {
          sceneOrder: 1,
          title: 'Cảnh một',
          characterHints: ['Tiểu Hoa'],
          dialogue: '',
          voiceOver: '',
          onScreenText: '',
          camera: '',
          audioNotes: '',
          storyboardPrompt: 'Tiểu Hoa giới thiệu sản phẩm',
          generationNotes: 'Chuyển động tự nhiên',
          durationCompatibility: 'compatible' as const,
          referenceRequirements: [],
          storyboardFrame: {
            assetId: storyboardAsset.id,
            providerId: 'google_flow',
            model: 'Nano Banana Pro',
            createdAt: project.createdAt,
            chosenBy: 'generation' as const,
            jobId: 'job_storyboard_ui',
          },
        },
      },
    };
    const report = {
      id: 'preflight_ui',
      contractVersion: 1 as const,
      capabilityRegistryVersion: 1,
      scriptId: script.id,
      sequence: 1,
      scriptRevision: script.revision,
      profileRevision: channel.revision,
      referenceFingerprint: 'fingerprint',
      verdict: 'ready' as const,
      requiredCapabilities: ['image_to_video' as const],
      estimatedCredits: 10,
      estimateBreakdown: {
        base: 10,
        sceneSeconds: 16,
        sceneSecondsCredits: 32,
        capabilityCount: 1,
        capabilityCredits: 5,
        total: 47,
      },
      blockingReasons: [],
      createdAt: project.createdAt,
    };
    const approval = {
      id: 'approval_ui',
      contractVersion: 1 as const,
      jobId: null,
      scriptId: script.id,
      kind: 'live_google_flow',
      summary: {
        scriptRevision: script.revision,
        profileRevision: channel.revision,
        sceneCount: script.scenes.length,
        referenceCount: 2,
        capabilityCount: 1,
        estimatedCredits: 10,
        preflightVerdict: 'ready',
        preflightReportId: report.id,
      },
      state: 'pending' as const,
      requestedAt: project.createdAt,
      expiresAt: '2026-09-07T01:00:00.000Z',
      decidedAt: null,
      decidedBy: null,
      decisionNote: '',
      liveAuthorizationReleaseCount: 0,
      revision: 1,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    };
    const queuedJob = {
      id: 'job_live_ui',
      contractVersion: 1 as const,
      projectId: project.id,
      workflowId: 'workflow_live_ui',
      state: 'queued' as const,
      executionClass: 'live_google_flow' as const,
      origin: 'studio' as const,
      progress: 0,
      cancelRequested: false,
      retryOfJobId: null,
      inputHash: 'hash',
      estimate: {
        kind: 'provider_credit' as const,
        amount: 10,
        unit: 'credit',
        confidence: 'estimated' as const,
        maximum: { amount: 10, unit: 'credit' },
        estimatedAt: project.createdAt,
        source: 'preflight',
      },
      error: null,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      runIds: [],
      assetIds: [],
    };
    const prepare = vi.fn(async () => approval);
    const issuePresence = vi.fn(async () => ({
      contractVersion: 1 as const,
      proofId: 'proof_ui',
      purpose: 'approval_decision' as const,
      subjectId: approval.id,
      subjectRevision: approval.revision,
      decision: 'approve' as const,
      snapshotDigest: 'digest',
      nonce: 'nonce',
      issuedAt: project.createdAt,
      expiresAt: '2026-09-07T01:00:00.000Z',
      channel: 'terminal',
    }));
    const decide = vi.fn(async () => approval);
    const enqueue = vi.fn(async (input: unknown) => {
      void input;
      return queuedJob;
    });
    const mocked = client({
      systemStatus: vi.fn(async () => ({
        contractVersion: 1 as const,
        status: 'ready' as const,
        milestone: 'M06' as const,
        executionMode: 'live_provider_capable' as const,
        liveProviderSupported: true,
        billableActionsSupported: true,
        networkProvidersEnabled: true,
        billableActionsEnabled: true,
        providerReadiness: [
          {
            providerId: 'google_flow',
            readiness: { state: 'unknown' as const, reason: 'not_checked', checkedAt: null },
          },
        ],
        approvalToolsExposed: false as const,
        databaseMigrations: Array.from({ length: 22 }, (_, index) => index + 1),
      })),
      studioProjectsGet: vi.fn(async () => linkedProject),
      studioProjectsList: vi.fn(async () => [linkedProject]),
      studioContentsList: vi.fn(async () => [liveContent]),
      studioContentsGet: vi.fn(async () => liveContent),
      studioCharactersList: vi.fn(async () => [{ ...studioProject.character, isMain: true }]),
      kocProfilesList: vi.fn(async () => [channel]),
      kocReferencesList: vi.fn(async () => [canonical, outfitReference]),
      studioProjectLibraryList: vi.fn(async () => [outfitLibraryItem]),
      kocScriptsGet: vi.fn(async () => script),
      assetsList: vi.fn(async () => [storyboardAsset]),
      studioGenerationPreflight: vi.fn(async (input: StudioGenerationPreflightInput) => ({
        contractVersion: 1 as const,
        providerId: input.providerId,
        request: input.request,
        quote: {
          state: 'not_requested' as const,
          reason: 'provider_quote_is_read_by_the_guarded_execution_path',
        },
        authorizedBudget: { amount: input.authorizedBudget, unit: 'credit' as const },
        canSubmit: true,
        refusalReason: null,
      })),
      preflightRun: vi.fn(async () => report),
      approvalsPrepare: prepare,
    });
    const decisions = decisionClient({
      presenceChallengeCreate: issuePresence,
      approvalsDecide: decide,
    });
    const live = liveClient({ liveJobsEnqueue: enqueue });
    render(<App client={mocked} decisionClient={decisions} liveClient={live} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    openScene(0);
    // M06-1e §3.1. A second reference, picked by the person: keep this face, change these clothes.
    fireEvent.click(screen.getByRole('button', { name: 'Thêm tư liệu: Sản phẩm / Đạo cụ' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Bộ áo mới' }));
    fireEvent.change(screen.getByLabelText(/Trần chi cho lần tạo này/u), {
      target: { value: '10' },
    });
    await saveDetailBeforeReview(mocked);
    fireEvent.click(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }));
    expect(await screen.findByText(/Chưa yêu cầu báo giá/iu)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Yêu cầu mã xác nhận' }));
    await waitFor(() => expect(issuePresence).toHaveBeenCalled());
    fireEvent.change(screen.getByLabelText('Mã hiện diện từ terminal runtime'), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận và bắt đầu' }));
    await waitFor(() => expect(enqueue).toHaveBeenCalled());
    const input = enqueue.mock.calls[0]![0] as {
      studioTarget: unknown;
      intent: { references: unknown[] };
    };
    expect(input.studioTarget).toEqual({
      kind: 'content_result',
      projectId: project.id,
      contentId: liveContent.id,
      sceneOrder: 1,
    });
    // B's slot request order: start frame, character, then product; the request shape is unchanged.
    expect(input.intent.references).toEqual([
      {
        kind: 'managed_asset',
        assetId: storyboardAsset.id,
        sha256: storyboardAsset.sha256,
        mediaType: 'image',
        role: 'reference',
      },
      {
        kind: 'local_managed_asset',
        referenceId: canonical.id,
        referenceRevision: canonical.revision,
        sha256: canonical.assetSha256,
        mediaType: 'image',
        role: 'reference',
      },
      {
        kind: 'local_managed_asset',
        referenceId: outfitReference.id,
        referenceRevision: outfitReference.revision,
        sha256: outfitReference.assetSha256,
        mediaType: 'image',
        role: 'reference',
      },
    ]);
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        generationIntent: expect.objectContaining({ authorizedCreditBudget: 10 }),
      }),
    );
    expect(decide).toHaveBeenCalledWith(
      expect.objectContaining({ presence: { proofId: 'proof_ui', code: '123456' } }),
    );
  });

  it('flow: no provider configured explains every generation surface without an empty selector', async () => {
    const mocked = client({
      providerCapabilitiesList: vi.fn(async () => []),
      studioContentsList: vi.fn(async () => [content]),
      studioCharactersList: vi.fn(async () => [{ ...studioProject.character, isMain: true }]),
      kocScriptsGet: vi.fn(async () => script),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Storyboard' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở Cảnh 1' }));
    expect(screen.getAllByText('Chưa bật nhà cung cấp trực tiếp').length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Nhà cung cấp cho lần tạo này')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
    openScene(0);
    expect(screen.getByText('Chưa bật nhà cung cấp trực tiếp')).toBeInTheDocument();
    expect(screen.queryByLabelText('Nhà cung cấp cho lần tạo này')).not.toBeInTheDocument();
  });

  it('shows supported-but-disabled provider truth and refuses submission with a reason', async () => {
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    await screen.findAllByLabelText('Mô tả hình ảnh');
    fireEvent.click(screen.getByRole('button', { name: 'Storyboard' }));
    expect(
      screen.getByRole('heading', {
        name: /^Nhảy trước camera · \d+ cảnh · \d+ shot · \d+ giây$/u,
      }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tạo' }));
    openScene(0);
    expect(screen.getByRole('combobox', { name: /Nhà cung cấp cho lần tạo này/u })).toHaveValue(
      'google_flow',
    );
    expect(screen.getByText(/đang tắt theo chính sách runtime/iu)).toBeInTheDocument();
    await saveDetailBeforeReview(mocked);
    fireEvent.click(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }));
    expect(await screen.findByText(/Chưa yêu cầu báo giá/iu)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Yêu cầu mã xác nhận' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /đang tắt theo chính sách runtime/iu,
    );
    expect(mocked.preflightRun).not.toHaveBeenCalled();
  });

  it('counts never lie: no rendered progress numerator exceeds its denominator', async () => {
    const impossible = { ...content, sceneCount: 1, completedSceneCount: 2 };
    const mocked = client({
      studioContentsList: vi.fn(async () => [impossible]),
      kocScriptsGet: vi.fn(async () => script),
      studioContentResults: vi.fn(async () => [
        {
          sceneOrder: 1,
          sceneLabel: 'Cảnh một',
          requestedOutputCount: 1,
          usableOutputCount: 2,
          generations: [],
        },
      ]),
    });
    const rendered = render(
      <App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(screen.getByRole('button', { name: 'Kết quả' }));
    for (const match of rendered.container.textContent?.matchAll(
      /(\d+)\s*(?:\/|trong)\s*(\d+)/gu,
    ) ?? []) {
      expect(Number(match[1])).toBeLessThanOrEqual(Number(match[2]));
    }
  });

  /**
   * M06-1c §2. A generation that failed inside the worker has to be visible.
   *
   * The Product Owner watched a browser close and the Studio say nothing at all: the scene rendered
   * as merely empty, because a failed job produces no candidate. The negative control is the
   * failure sentence appearing; the positive control beside it is the same scene with no failure
   * rendering the ordinary empty state instead.
   */
  it('shows a worker failure with its human sentence, its detail, and the error report', async () => {
    const failed: StudioSceneResultView[] = [
      {
        sceneOrder: 1,
        sceneLabel: 'Cảnh một',
        requestedOutputCount: 1,
        usableOutputCount: 0,
        generations: [
          {
            contractVersion: 1,
            projectId: project.id,
            jobId: 'job_readback_mismatch',
            providerId: 'google_flow',
            providerDisplayName: 'Google Flow',
            createdAt: '2026-09-07T00:00:00.000Z',
            targetKind: null,
            state: 'failed',
            terminal: true,
            failure: {
              code: 'LIVE_SETTINGS_READBACK_MISMATCH',
              detail:
                'Requested "Video · 720p · 10s crop_9_16 x1"; the composer read "🍌 Nano Banana 2crop_9_16x1"',
              retryable: false,
            },
            requestedOutputCount: 1,
            usableOutputCount: 0,
            candidates: [],
            updatedAt: '2026-09-09T10:00:00.000Z',
          },
        ],
      },
    ];
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
      studioContentResults: vi.fn(async () => failed),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kết quả' }));
    expect(screen.getByText(/Cấu hình gửi cho nhà cung cấp không khớp/u)).toBeInTheDocument();
    // The two signatures, verbatim: this is what turns "the surface changed" into a diagnosis.
    expect(screen.getByText(/Nano Banana 2crop_9_16x1/u)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sao chép mã lỗi' })).toBeInTheDocument();
    // No engine word leaks onto the creative screen beside it.
    expect(screen.queryByText('job_readback_mismatch')).not.toBeInTheDocument();
  });

  it('renders the ordinary empty scene when nothing failed', async () => {
    // The positive control for the rule above. Without it, a component that rendered the failure
    // notice unconditionally would still pass.
    const clean: StudioSceneResultView[] = [
      {
        sceneOrder: 1,
        sceneLabel: 'Cảnh một',
        requestedOutputCount: 0,
        usableOutputCount: 0,
        generations: [],
      },
    ];
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
      studioContentResults: vi.fn(async () => clean),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kết quả' }));
    expect(screen.queryByRole('button', { name: 'Sao chép mã lỗi' })).not.toBeInTheDocument();
  });

  /**
   * M06-1c §6. The presence state is visible from anywhere, and Khoá lại is one click.
   */
  it('shows the locked state, and the unlocked state with its remaining time', async () => {
    render(<App client={client()} decisionClient={decisionClient()} liveClient={liveClient()} />);
    expect(await screen.findByText('Đang khoá')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mở khoá' })).toBeInTheDocument();

    const unlocked = decisionClient({
      presenceState: vi.fn(async () => ({
        contractVersion: 1 as const,
        runtimeInstanceId: 'runtime_00000000000000000000000000000000',
        policy: {
          contractVersion: 1 as const,
          presenceRequired: true,
          sessionTtlSeconds: 8 * 60 * 60,
          revision: 1,
          updatedAt: null,
        },
        session: {
          contractVersion: 1 as const,
          id: 'presence_session_1',
          runtimeInstanceId: 'runtime_00000000000000000000000000000000',
          openedAt: '2026-09-09T00:00:00.000Z',
          expiresAt: '2026-09-09T08:00:00.000Z',
          remainingMilliseconds: 7 * 3_600_000 + 12 * 60_000,
        },
      })),
    });
    render(<App client={client()} decisionClient={unlocked} liveClient={liveClient()} />);
    expect(await screen.findByText('Đã mở khoá')).toBeInTheDocument();
    expect(screen.getByText('còn 7g 12p')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Khoá lại' })).toBeInTheDocument();
  });

  it('marks a switched-off presence policy permanently, with no unlock control', async () => {
    const off = decisionClient({
      presenceState: vi.fn(async () => ({
        contractVersion: 1 as const,
        runtimeInstanceId: 'runtime_00000000000000000000000000000000',
        policy: {
          contractVersion: 1 as const,
          presenceRequired: false,
          sessionTtlSeconds: 8 * 60 * 60,
          revision: 2,
          updatedAt: '2026-09-09T00:00:00.000Z',
        },
        session: null,
      })),
    });
    render(<App client={client()} decisionClient={off} liveClient={liveClient()} />);
    expect(await screen.findByText('Đang tắt xác nhận hiện diện')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mở khoá' })).not.toBeInTheDocument();
  });
  /* ----------------------------------------------------------------------------------------------
   * M06-1i Round 1.
   * -------------------------------------------------------------------------------------------- */

  // Each fixture job is created one minute after the previous one, so a list written in the order a
  // test means is also the durable creation order the scene-local ordinal is derived from.
  let generationClock = Date.parse('2026-09-16T08:00:00.000Z');
  function generation(
    jobId: string,
    candidates: Array<{
      disposition: 'completed' | 'provider_failed' | 'rejected_provider' | 'uncertain';
      assetId?: string;
      message?: string;
    }>,
    extra: {
      targetKind?: 'storyboard' | 'content_result';
      state?: string;
      createdAt?: string;
      execution?: StudioGenerationResultView['execution'];
      failureCode?: string;
    } = {},
  ) {
    generationClock += 60_000;
    return {
      contractVersion: 1 as const,
      projectId: project.id,
      jobId,
      providerId: 'google_flow',
      providerDisplayName: 'Google Flow',
      createdAt: extra.createdAt ?? new Date(generationClock).toISOString(),
      execution: extra.execution ?? null,
      targetKind: extra.targetKind ?? ('content_result' as const),
      state: extra.state ?? 'succeeded',
      terminal: !['queued', 'running'].includes(extra.state ?? 'succeeded'),
      failure:
        extra.failureCode !== undefined ||
        (candidates.every((candidate) => candidate.disposition !== 'completed') &&
          candidates.every((candidate) => candidate.disposition !== 'uncertain'))
          ? {
              code: extra.failureCode ?? 'LIVE_BATCH_ALL_CANDIDATES_FAILED',
              detail: 'Every candidate of this batch failed at the provider',
              retryable: false,
            }
          : null,
      requestedOutputCount: candidates.length,
      usableOutputCount: candidates.filter((candidate) => candidate.disposition === 'completed')
        .length,
      candidates: candidates.map((candidate, index) => ({
        ordinal: index + 1,
        disposition: candidate.disposition,
        progress: null,
        providerMessage: candidate.message ?? null,
        providerMessageSource: candidate.message ? 'Google Flow' : null,
        assetId: candidate.assetId ?? null,
        mimeType: candidate.assetId ? 'image/jpeg' : null,
        usable: candidate.disposition === 'completed' && candidate.assetId !== undefined,
      })),
      updatedAt: new Date(
        Date.parse(extra.createdAt ?? new Date(generationClock).toISOString()) + 48_000,
      ).toISOString(),
    };
  }

  function sceneRecord(frameAssetId: string | null) {
    return {
      '1': {
        sceneOrder: 1,
        title: '',
        characterHints: [],
        dialogue: '',
        voiceOver: '',
        onScreenText: '',
        camera: '',
        audioNotes: '',
        storyboardPrompt: '',
        generationNotes: '',
        durationCompatibility: 'unknown' as const,
        referenceRequirements: [],
        storyboardFrame: frameAssetId
          ? {
              assetId: frameAssetId,
              providerId: 'google_flow',
              model: 'Nano Banana 2',
              chosenBy: 'person' as const,
              jobId: 'job_success',
              createdAt: project.updatedAt,
            }
          : null,
      },
    };
  }

  const policyRefusal =
    'This prompt might violate our policies about generating prominent people. Please try a different prompt or send feedback. You have not been charged for this generation.';

  /**
   * §3. A scene has two states. Scene 1 on 2026-09-16 had an old refusal, a later success that is
   * its frame, and a newest run that was refused again — and read as a failed scene.
   */
  it('reads a scene with a chosen result and a refused latest run as usable, not failed', async () => {
    const results = [
      {
        sceneOrder: 1,
        sceneLabel: 'Cảnh một',
        requestedOutputCount: 6,
        usableOutputCount: 1,
        generations: [
          generation('job_old_refusal', [
            { disposition: 'rejected_provider', message: policyRefusal },
          ]),
          generation('job_success', [
            { disposition: 'completed', assetId: 'asset_frame' },
            { disposition: 'uncertain' },
          ]),
          generation('job_new_refusal', [
            { disposition: 'rejected_provider', message: policyRefusal },
          ]),
        ],
      },
    ];
    const withFrame = { ...content, sceneDetails: sceneRecord('asset_frame') };
    const mocked = client({
      studioContentsList: vi.fn(async () => [withFrame]),
      studioContentsGet: vi.fn(async () => withFrame),
      kocScriptsGet: vi.fn(async () => script),
      studioContentResults: vi.fn(async () => results),
      studioManagedAssetUrl: vi.fn((assetId: string) => `/__echoo/ui/assets/${assetId}`),
    });
    const rendered = render(
      <App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kết quả' }));

    const scene = (await screen.findByRole('heading', { name: 'Cảnh một' })).closest('article');
    expect(scene).not.toBeNull();
    const card = within(scene as HTMLElement);
    // Usable, and separately: the newest run was refused. Never "failed".
    expect(card.getByText('✓ Có kết quả đang dùng')).toBeInTheDocument();
    expect((scene as HTMLElement).querySelector('.scene-latest')).toHaveTextContent(
      'Nhà cung cấp từ chối',
    );
    expect(card.queryByText('Chưa có kết quả dùng được')).not.toBeInTheDocument();
    expect(card.queryByText('Không tạo được')).not.toBeInTheDocument();

    // Every run stays in its place, newest first. The newest is open; the older ones are
    // collapsed, not hidden, and the old refusal is marked as answered by the later success.
    const runs = [
      ...(scene as HTMLElement).querySelectorAll<HTMLDetailsElement>('details.result-run'),
    ];
    expect(
      runs.map((run) => run.querySelector('.job-headline')?.textContent?.split(' · ')[0]),
    ).toEqual(['#3', '#2', '#1']);
    expect(runs.map((run) => run.open)).toEqual([true, false, false]);
    expect(within(runs[2]!).getByText('Đã có lần tạo sau dùng được')).toBeInTheDocument();
    expect(rendered.container.querySelector('details.result-history')).toBeNull();
    expect(rendered.container).not.toHaveTextContent('Lần tạo 3');

    // §6: the provider's words, verbatim and attributed, beneath Echoo's own reading.
    const quotes = rendered.container.querySelectorAll('blockquote.provider-verbatim');
    expect(quotes.length).toBe(2);
    for (const quote of quotes) {
      expect(quote.textContent).toContain('Google Flow viết:');
      expect(quote.querySelector('p')?.textContent).toBe(policyRefusal);
    }
    expect(card.getAllByText(/Echoo hiểu: yêu cầu bị chặn/u).length).toBe(2);
    // A refusal is not media: no image, no action on it.
    expect(rendered.container.querySelectorAll('img.candidate-media')).toHaveLength(1);

    // §12: the uncertain candidate's check is shown as unavailable, with the reason, and it claims
    // nothing about credit.
    const uncertain = rendered.container.querySelector('.candidate-uncertain') as HTMLElement;
    expect(within(uncertain).getByRole('button', { name: 'Kiểm tra lại' })).toBeDisabled();
    expect(within(uncertain).getByText(/Chưa kiểm tra lại được từ đây/u)).toBeInTheDocument();
    expect(within(uncertain).queryByText(/Không có credit/u)).not.toBeInTheDocument();
    expect(within(uncertain).queryByRole('button', { name: /Thử lại/u })).not.toBeInTheDocument();
    expect(rendered.container.textContent).not.toContain('not_available');
  });

  it('reads a scene whose only run was refused as having nothing usable, and says so', async () => {
    // Negative control for the test above: the same refusal with nothing usable anywhere.
    const results = [
      {
        sceneOrder: 1,
        sceneLabel: 'Cảnh một',
        requestedOutputCount: 1,
        usableOutputCount: 0,
        generations: [
          generation('job_only_refusal', [
            { disposition: 'rejected_provider', message: policyRefusal },
          ]),
        ],
      },
    ];
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
      studioContentResults: vi.fn(async () => results),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kết quả' }));
    expect(await screen.findByText('Chưa có kết quả dùng được')).toBeInTheDocument();
    expect(document.querySelector('.scene-latest')).toHaveTextContent('Nhà cung cấp từ chối');
    expect(screen.queryByText('✓ Có kết quả đang dùng')).not.toBeInTheDocument();
  });

  /**
   * §3 and §10 of the spec's "one place to try again": a refused scene says so, offers exactly one
   * way back, and that way is a navigation — nothing is generated by pressing it.
   */
  it('offers one way to try a refused scene again, and it only opens the surface', async () => {
    const results = [
      {
        sceneOrder: 1,
        sceneLabel: 'Cảnh một',
        requestedOutputCount: 1,
        usableOutputCount: 0,
        generations: [
          generation('job_refused_retry', [
            { disposition: 'rejected_provider', message: policyRefusal },
          ]),
        ],
      },
    ];
    const ready = approvalReady();
    const mocked = client({
      ...ready.client,
      studioContentsList: vi.fn(async () => [content]),
      studioContentsGet: vi.fn(async () => content),
      kocScriptsGet: vi.fn(async () => script),
      studioContentResults: vi.fn(async () => results),
    });
    const live = liveClient();
    render(<App client={mocked} decisionClient={ready.decisions} liveClient={live} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kết quả' }));
    expect(
      await screen.findByText(/Echoo không tự thử lại một lần bị từ chối/u),
    ).toBeInTheDocument();
    const openConfiguration = screen.getAllByRole('button', { name: 'Mở cấu hình Tạo' });
    expect(openConfiguration).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Thử lại/u })).not.toBeInTheDocument();
    fireEvent.click(openConfiguration[0]!);

    // On Tạo, with scene 1 chosen and nothing sent.
    expect(await screen.findByRole('heading', { name: /^Tạo video ·/u })).toBeInTheDocument();
    expect(sceneRows()[0]).toHaveAttribute('aria-expanded', 'true');
    expect(ready.prepare).not.toHaveBeenCalled();
    expect(live.liveJobsEnqueue).not.toHaveBeenCalled();
  });

  /**
   * §3. Scheduling depends on the request's own prerequisites. A superseded failure — or any failure
   * in the scene's history — never holds the next run back.
   */
  it('never lets a superseded historical failure hold the next run back', async () => {
    const renderWith = async (generations: ReturnType<typeof generation>[]) => {
      const results = [
        {
          sceneOrder: 1,
          sceneLabel: 'Cảnh một',
          requestedOutputCount: generations.length,
          usableOutputCount: 0,
          generations,
        },
      ];
      const mocked = client({
        studioContentsList: vi.fn(async () => [content]),
        studioContentsGet: vi.fn(async () => content),
        kocScriptsGet: vi.fn(async () => script),
        studioContentResults: vi.fn(async () => results),
      });
      const view = render(
        <App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
      openScene(0);
      return view;
    };

    // An old failure, then a success: nothing on the surface refers to the failure, and the next
    // run may be reviewed.
    const superseded = await renderWith([
      generation('job_failed_before', [{ disposition: 'provider_failed' }]),
      generation('job_later_success', [{ disposition: 'completed', assetId: 'asset_later' }]),
    ]);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u })).toBeEnabled(),
    );
    expect(screen.getByLabelText('Mô hình')).toHaveValue('Synthetic Test Video Model');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    superseded.unmount();

    // The newest run failed: it is said, and it still does not block the next run.
    await renderWith([generation('job_failed_latest', [{ disposition: 'provider_failed' }])]);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u })).toBeEnabled(),
    );
  });

  /**
   * §4. The Tạo surface says what its controls do. MULTI-SCENE-LAUNCH-01 added the batch selection
   * this test used to assert was absent: the copy now names both controls, and the row is still the
   * single-scene control it was.
   */
  it('describes the Tạo surface as the per-scene and multi-scene control it is', async () => {
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    expect(screen.getByRole('heading', { name: /^Tạo video ·/u })).toHaveTextContent(content.title);
    // Nothing is ticked, so there is no selection bar and no set review to describe.
    expect(screen.queryByText(/Đã chọn/u)).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Xem lại các cảnh sẽ tạo' })).toBeNull();
    // One row per scene, at most one open — the single-scene control is unchanged.
    expect(sceneRows()).toHaveLength(script.scenes.length);
    expect(sceneRows().filter((row) => row.getAttribute('aria-expanded') === 'true')).toHaveLength(
      0,
    );
    // One checkbox per scene, beside its row; with no saved configuration none can be ticked.
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(script.scenes.length * 2);
    await waitFor(() =>
      expect(boxes.every((box) => !(box as HTMLInputElement).disabled)).toBe(true),
    );
    // The older create tab still reads the original key, and it still makes no batch claim.
    for (const locale of ['vi', 'en'] as const) {
      expect(studioMessages[locale]['create.subtitle']).not.toMatch(/nhiều|one or more|once/iu);
    }
  });

  /**
   * §8. Model, duration, resolution, ratio and batch all come from the chosen capability, and a
   * value the capability does not offer is refused rather than replaced.
   */
  it('derives every video setting from the chosen model and refuses one it does not offer', async () => {
    const twoModels: ProviderCapabilityView = {
      ...flowCapability,
      capabilities: [
        {
          mediaType: 'video',
          aspectRatios: ['9:16', '16:9'],
          durations: ['4s', '6s', '8s', '10s'],
          resolutions: ['360p', '720p'],
          models: ['Synthetic Test Video Model'],
          batchCounts: [1, 2, 3, 4],
          spendsMoney: true,
          referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
          referenceMediaInputs: [
            { mediaType: 'image', role: 'reference', maxCount: 5 },
            { mediaType: 'video', role: 'reference', maxCount: 1 },
          ],
          allowsMixedReferenceMedia: true,
        },
        {
          mediaType: 'video',
          aspectRatios: ['9:16', '16:9'],
          durations: ['4s', '6s', '8s'],
          resolutions: ['720p'],
          models: ['Veo 3.1 - Lite'],
          batchCounts: [1, 2, 3, 4],
          spendsMoney: true,
          referenceInputs: ['local_managed_asset', 'managed_asset', 'provider_asset'],
          referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 3 }],
          allowsMixedReferenceMedia: false,
        },
      ],
    };
    const tenSeconds = {
      ...content,
      defaultFormat: {
        kind: 'video' as const,
        aspect: '9:16',
        duration: '10s',
        resolution: '720p',
      },
    };
    const preflight = vi.fn(async (input: StudioGenerationPreflightInput) => ({
      contractVersion: 1 as const,
      providerId: input.providerId,
      request: input.request,
      quote: { state: 'not_requested' as const, reason: 'quote_at_provider' },
      authorizedBudget: { amount: input.authorizedBudget, unit: 'credit' },
      canSubmit: false,
      refusalReason: 'network_provider_policy_disabled',
    }));
    const mocked = client({
      providerCapabilitiesList: vi.fn(async () => [twoModels]),
      studioContentsList: vi.fn(async () => [tenSeconds]),
      studioContentsGet: vi.fn(async () => tenSeconds),
      kocScriptsGet: vi.fn(async () => script),
      studioGenerationPreflight:
        preflight as unknown as StudioBrowserClient['studioGenerationPreflight'],
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    openScene(0);
    expect(screen.getByRole('button', { name: 'Viết prompt bằng AI' })).toBeVisible();

    const options = (label: string) =>
      within(screen.getByRole('combobox', { name: label }))
        .getAllByRole('option')
        .map((option) => option.textContent);
    // Both models, each saying whether it spends money, before either is chosen.
    expect(options('Mô hình')).toEqual([
      'Synthetic Test Video Model · tốn credit',
      'Veo 3.1 - Lite · tốn credit',
    ]);
    expect(options('Độ phân giải')).toEqual(['360p', '720p']);
    expect(options('Thời lượng')).toEqual(['4s', '6s', '8s', '10s']);
    expect(options('Khung hình')).toEqual(['9:16', '16:9']);
    expect(options('Số phương án')).toEqual(['1', '2', '3', '4']);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u })).toBeEnabled(),
    );

    // Choose 10s explicitly; changing model must retain and refuse it, never coerce it.
    fireEvent.change(screen.getByRole('combobox', { name: 'Thời lượng' }), {
      target: { value: '10s' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Độ phân giải' }), {
      target: { value: '360p' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Mô hình' }), {
      target: { value: 'Veo 3.1 - Lite' },
    });
    expect(screen.getByRole('combobox', { name: 'Độ phân giải' })).toHaveValue('720p');
    expect(options('Thời lượng')).toEqual(['Chọn…', '4s', '6s', '8s']);
    expect(options('Độ phân giải')).toEqual(['720p']);
    expect(
      screen.getByText(/Thời lượng "10s" không có trong lựa chọn của Veo 3.1 - Lite/u),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u })).toBeDisabled();

    fireEvent.change(screen.getByRole('combobox', { name: 'Thời lượng' }), {
      target: { value: '6s' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Khung hình' }), {
      target: { value: '16:9' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Số phương án' }), {
      target: { value: '3' },
    });
    await saveDetailBeforeReview(mocked);
    fireEvent.click(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }));
    await waitFor(() => expect(preflight).toHaveBeenCalled());
    expect(preflight.mock.calls[0]?.[0].request).toEqual({
      mediaType: 'video',
      model: 'Veo 3.1 - Lite',
      aspectRatio: '16:9',
      resolution: '720p',
      duration: '6s',
      videoMode: 'Ingredients',
      batchCount: 3,
    });
  });

  it('preserves a selected video source while a Veo switch blocks Create and an Omni switch restores it', async () => {
    const provider: ProviderCapabilityView = {
      ...flowCapability,
      capabilities: [
        {
          ...flowCapability.capabilities[0]!,
          referenceMediaInputs: [
            { mediaType: 'image', role: 'reference', maxCount: 5 },
            { mediaType: 'video', role: 'reference', maxCount: 1 },
          ],
          allowsMixedReferenceMedia: true,
        },
        {
          ...flowCapability.capabilities[0]!,
          models: ['Veo 3.1 - Lite'],
          spendsMoney: true,
          referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 3 }],
          allowsMixedReferenceMedia: false,
        },
      ],
    };
    const videoItem = {
      ...outfitLibraryItem,
      assetId: 'asset_source_video_ui',
      referenceId: 'koc_reference_source_video_ui',
      sha256: 'd'.repeat(64),
      mimeType: 'video/mp4',
      mediaType: 'video' as const,
      label: 'Video nguồn',
      kind: 'sample_video' as const,
      resourceUri: 'echoo://assets/asset_source_video_ui',
    };
    const videoReference = {
      ...outfitReference,
      id: 'koc_reference_source_video_ui',
      assetId: 'asset_source_video_ui',
      assetSha256: 'd'.repeat(64),
      mimeType: 'video/mp4',
      label: 'Video nguồn',
      kind: 'sample_video',
    };
    const canonicalReference = {
      ...outfitReference,
      id: studioProject.character.canonicalReferenceId,
      label: 'Ảnh chuẩn Tiểu Hoa',
      assetSha256: 'a'.repeat(64),
      kind: 'character',
    };
    const storyboardAsset = {
      id: 'asset_scene_frame_v2v',
      contractVersion: 1 as const,
      projectId: project.id,
      sha256: 'e'.repeat(64),
      mimeType: 'image/jpeg',
      sizeBytes: 2_048,
      origin: 'live_provider' as const,
      jobId: 'job_scene_frame_v2v',
      runId: 'run_scene_frame_v2v',
      nodeRunId: 'node_scene_frame_v2v',
      actionAttemptId: 'attempt_scene_frame_v2v',
      createdAt: project.createdAt,
      resourceUri: 'echoo://assets/asset_scene_frame_v2v',
      metadata: {},
    };
    const contentWithSceneFrame = {
      ...content,
      sceneCharacterIds: { '1': [studioProject.character.id] },
      sceneDetails: {
        '1': {
          sceneOrder: 1,
          title: 'Cảnh một',
          characterHints: [],
          dialogue: '',
          voiceOver: '',
          onScreenText: '',
          camera: '',
          audioNotes: '',
          storyboardPrompt: 'Cảnh một',
          generationNotes: '',
          durationCompatibility: 'compatible' as const,
          referenceRequirements: [],
          storyboardFrame: {
            assetId: storyboardAsset.id,
            providerId: 'google_flow',
            model: 'Nano Banana Pro',
            createdAt: project.createdAt,
            chosenBy: 'person' as const,
            jobId: storyboardAsset.jobId,
          },
        },
      },
    };
    const mocked = client({
      providerCapabilitiesList: vi.fn(async () => [provider]),
      studioContentsList: vi.fn(async () => [contentWithSceneFrame]),
      studioContentsGet: vi.fn(async () => contentWithSceneFrame),
      kocScriptsGet: vi.fn(async () => script),
      studioCharactersList: vi.fn(async () => [studioProject.character]),
      studioProjectLibraryList: vi.fn(async () => [videoItem, outfitLibraryItem]),
      kocReferencesList: vi.fn(async () => [videoReference, canonicalReference, outfitReference]),
      assetsList: vi.fn(async () => [storyboardAsset]),
      studioManagedAssetUrl: vi.fn((assetId: string) => `/__echoo/ui/assets/${assetId}`),
    });
    const rendered = render(
      <App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    openScene(0);

    fireEvent.click(screen.getByRole('button', { name: 'Thêm tư liệu: Video tham chiếu' }));
    const source = screen.getByRole('checkbox', { name: 'Video nguồn' });
    expect(rendered.container.querySelector('video[preload="metadata"]')).toBeInTheDocument();
    expect(rendered.container.querySelector('img[alt="Video nguồn"]')).not.toBeInTheDocument();
    fireEvent.click(source);
    expect(
      within(screen.getByRole('group', { name: 'Video tham chiếu' })).getByText('Video nguồn'),
    ).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Ảnh mở đầu' })).toBeInTheDocument();
    expect(screen.getByText('Ảnh chuẩn Tiểu Hoa')).toBeInTheDocument();
    expect(contentWithSceneFrame.sceneDetails['1'].storyboardFrame.assetId).toBe(
      storyboardAsset.id,
    );
    await saveDetailBeforeReview(mocked);
    expect(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u })).toBeEnabled();

    // Both a durable character anchor and an explicitly selected image count as Omni image
    // Ingredients. Flow accepts them with the one selected video while each media quota holds.
    fireEvent.click(screen.getByRole('button', { name: 'Thêm tư liệu: Sản phẩm / Đạo cụ' }));
    const imageSource = screen.getByRole('checkbox', { name: 'Bộ áo mới' });
    fireEvent.click(imageSource);
    expect(
      within(screen.getByRole('group', { name: 'Sản phẩm / Đạo cụ' })).getByText('Bộ áo mới'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/trộn nguồn hình ảnh và video/u)).not.toBeInTheDocument();
    await saveDetailBeforeReview(mocked);
    expect(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u })).toBeEnabled();

    fireEvent.change(screen.getByRole('combobox', { name: 'Mô hình' }), {
      target: { value: 'Veo 3.1 - Lite' },
    });
    expect(
      screen.getByRole('group', { name: 'Tư liệu không tương thích — bỏ hoặc đổi model' }),
    ).toHaveTextContent('Video nguồn');
    expect(
      screen.getByText(/Model Veo 3\.1 - Lite không hỗ trợ video làm nguồn tham chiếu/u),
    ).toBeInTheDocument();
    expect(screen.queryByText(/trộn nguồn hình ảnh và video/u)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Cấu hình nhà cung cấp này không hỗ trợ các loại tư liệu/u),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u })).toBeDisabled();

    fireEvent.change(screen.getByRole('combobox', { name: 'Mô hình' }), {
      target: { value: 'Synthetic Test Video Model' },
    });
    expect(
      within(screen.getByRole('group', { name: 'Video tham chiếu' })).getByText('Video nguồn'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/không hỗ trợ video làm nguồn tham chiếu/u)).not.toBeInTheDocument();
    await saveDetailBeforeReview(mocked);
    expect(screen.getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u })).toBeEnabled();
  });

  /**
   * §7. A saved look can be taken off its character. What else uses the image is named first, and
   * only the link goes.
   */
  it('removes a saved look only after naming what else uses the image', async () => {
    const withLook = { ...studioProject.character, lookAssetIds: ['asset_look_saved'] };
    const lookItem = {
      ...outfitLibraryItem,
      assetId: 'asset_look_saved',
      referenceId: null,
      source: 'generated' as const,
      provenance: {
        origin: 'generated' as const,
        providerId: 'google_flow',
        model: 'Nano Banana 2',
      },
      label: 'Diện mạo biển',
      kind: 'generated' as const,
      generatedFor: null,
      usages: [
        { kind: 'character_look' as const, characterName: 'Tiểu Hoa' },
        { kind: 'storyboard_frame' as const, contentTitle: 'Debut Tiểu Hoa', sceneOrder: 2 },
      ],
    };
    const remove = vi.fn(async () => ({
      contractVersion: 1 as const,
      characterId: withLook.id,
      projectId: project.id,
      assetId: 'asset_look_saved',
      usageCount: 1,
    }));
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
      studioCharactersList: vi.fn(async () => [withLook]),
      studioProjectLibraryList: vi.fn(async () => [lookItem]),
      studioManagedAssetUrl: vi.fn((assetId: string) => `/__echoo/ui/assets/${assetId}`),
      studioCharacterLookRemove: remove,
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Nhân vật' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Gỡ diện mạo' }));
    expect(remove).not.toHaveBeenCalled();
    const panel = screen.getByRole('group', {
      name: 'Gỡ diện mạo "Diện mạo biển" khỏi nhân vật?',
    });
    // The frame that uses it is named; this character's own look is the link being removed.
    expect(within(panel).getByText('Ảnh của cảnh 2 trong "Debut Tiểu Hoa"')).toBeInTheDocument();
    expect(within(panel).getAllByRole('listitem')).toHaveLength(1);
    expect(within(panel).getByText(/Ảnh vẫn nằm trong thư viện/u)).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: 'Gỡ khỏi nhân vật' }));
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith({
        characterId: withLook.id,
        projectId: project.id,
        assetId: 'asset_look_saved',
      }),
    );
  });

  /**
   * M06-2c1 supersedes §10: the per-shot board is a real storyboard, and the Product Owner names its
   * tab `Storyboard`. Only the surface is renamed — the frame job kind stays *Khung hình cảnh*, and
   * the internal words (the message key, the target kind) are unchanged.
   */
  it('names the storyboard tab Storyboard, and only the surface', async () => {
    const storyboardWords = new Set([
      'tabs.storyboard',
      'results.retryAt.storyboard',
      'production.openStoryboard',
    ]);
    for (const locale of ['vi', 'en'] as const) {
      expect(studioMessages[locale]['tabs.storyboard']).toBe('Storyboard');
      expect(studioMessages[locale]['results.retryAt.storyboard']).toMatch(/\bStoryboard\b/u);
      for (const [key, value] of Object.entries(studioMessages[locale])) {
        if (!storyboardWords.has(key))
          expect(value, `${locale}:${key}`).not.toMatch(/\bStoryboard\b/u);
      }
    }
    expect(studioMessages.vi['jobs.kind.frame']).toBe('Khung hình cảnh');
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
    });
    render(<App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Storyboard' }));
    expect(screen.getByRole('button', { name: 'Storyboard' })).toHaveClass('active');
    expect(screen.queryByRole('button', { name: 'Khung hình cảnh' })).not.toBeInTheDocument();
  });

  /* ----------------------------------------------------------------------------------------------
   * M06-1j2. Scene-first surfaces.
   * -------------------------------------------------------------------------------------------- */

  const videoRun = (model: string, duration: '8s' | '10s', batchCount: number) => ({
    mediaType: 'video' as const,
    model,
    aspectRatio: '9:16',
    resolution: '720p',
    duration,
    batchCount,
  });

  function sceneFirstResults(): StudioSceneResultView[] {
    return [
      {
        sceneOrder: 1,
        sceneLabel: 'Đi chơi Vũng Tàu, dạo biển',
        requestedOutputCount: 6,
        usableOutputCount: 4,
        generations: [
          generation('job_s1_first', [{ disposition: 'completed', assetId: 'asset_s1_first' }], {
            execution: videoRun('Synthetic Test Video Model', '8s', 1),
          }),
          generation(
            'job_s1_refused',
            [{ disposition: 'rejected_provider', message: policyRefusal }],
            { execution: videoRun('Synthetic Test Video Model', '8s', 1) },
          ),
          generation('job_s1_frame', [{ disposition: 'completed', assetId: 'asset_s1_frame' }], {
            targetKind: 'storyboard',
            execution: {
              mediaType: 'image',
              model: 'Nano Banana Pro',
              aspectRatio: '9:16',
              batchCount: 1,
            },
          }),
          generation('job_s1_failed', [], {
            state: 'failed',
            execution: videoRun('Synthetic Test Video Model', '10s', 2),
          }),
          generation(
            'job_s1_latest',
            [
              { disposition: 'completed', assetId: 'asset_s1_latest_a' },
              { disposition: 'completed', assetId: 'asset_s1_latest_b' },
            ],
            { execution: videoRun('Synthetic Test Video Model', '10s', 2) },
          ),
        ],
      },
      {
        sceneOrder: 2,
        sceneLabel: 'Tiểu Hoa mặc trang phục du lịch',
        requestedOutputCount: 1,
        usableOutputCount: 1,
        generations: [
          generation('job_s2_only', [{ disposition: 'completed', assetId: 'asset_s2_only' }], {
            execution: videoRun('Veo 3.1 Lite', '8s', 1),
          }),
        ],
      },
    ];
  }

  const resultScene = (heading: string) => {
    const article = screen.getByRole('heading', { name: heading }).closest('article');
    if (!article) throw new Error(`no scene ${heading}`);
    return article;
  };
  const runsOf = (scene: HTMLElement) => [
    ...scene.querySelectorAll<HTMLDetailsElement>('details.result-run'),
  ];
  const headline = (run: HTMLElement) => run.querySelector('.job-headline')?.textContent ?? '';

  const openResults = async (results: StudioSceneResultView[]) => {
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      studioContentsGet: vi.fn(async () => content),
      kocScriptsGet: vi.fn(async () => script),
      studioContentResults: vi.fn(async () => results),
      studioManagedAssetUrl: vi.fn((assetId: string) => `/__echoo/ui/assets/${assetId}`),
    });
    const rendered = render(
      <App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kết quả' }));
    return { rendered, mocked };
  };

  const interleavedResults = (): StudioSceneResultView[] =>
    [1, 2, 3].map((sceneOrder) => ({
      sceneOrder,
      sceneLabel: `Scene ${sceneOrder}`,
      requestedOutputCount: 2,
      usableOutputCount: 2,
      generations: [sceneOrder, sceneOrder + 3].map((minute, index) =>
        generation(
          `job_latest_s${sceneOrder}_${index + 1}`,
          [{ disposition: 'completed', assetId: `asset_latest_${sceneOrder}_${index}` }],
          {
            // Scene 2 and 3 tie at the newest time; jobId decides their order.
            createdAt: `2026-09-30T08:0${sceneOrder === 3 && index === 1 ? 5 : minute}:00.000Z`,
            targetKind: sceneOrder === 2 ? 'storyboard' : 'content_result',
            execution: sceneOrder === 2 ? null : videoRun('Veo 3.1 Lite', '8s', 1),
          },
        ),
      ),
    }));

  it('keeps scene results as the default view and orders Latest across scenes without renumbering', async () => {
    const { rendered } = await openResults(interleavedResults());
    expect(screen.getByRole('button', { name: 'Theo cảnh' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(rendered.container.querySelectorAll('article.result-scene')).toHaveLength(3);
    const sceneOrdinals = [1, 2, 3].map((sceneOrder) =>
      runsOf(resultScene(`Scene ${sceneOrder}`)).map((run) => /^#\d+/u.exec(headline(run))?.[0]),
    );
    expect(sceneOrdinals).toEqual([
      ['#2', '#1'],
      ['#2', '#1'],
      ['#2', '#1'],
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Mới nhất' }));
    expect(screen.queryByRole('combobox', { name: 'Cảnh' })).not.toBeInTheDocument();
    const cards = [...rendered.container.querySelectorAll<HTMLElement>('article.result-scene')];
    expect(
      cards.map((card) => card.querySelector('.result-latest-heading strong')?.textContent),
    ).toEqual([
      'Cảnh 3 · #2',
      'Cảnh 2 · #2',
      'Cảnh 1 · #2',
      'Cảnh 3 · #1',
      'Cảnh 2 · #1',
      'Cảnh 1 · #1',
    ]);
    expect(cards[0]!.querySelector('.result-latest-heading small')).toHaveTextContent('Scene 3');
    expect(cards.map((card) => headline(runsOf(card)[0]!))).toEqual([
      expect.stringMatching(/^#2 · Video · /u),
      expect.stringMatching(/^#2 · Khung hình cảnh · /u),
      expect.stringMatching(/^#2 · Video · /u),
      expect.stringMatching(/^#1 · Video · /u),
      expect.stringMatching(/^#1 · Khung hình cảnh · /u),
      expect.stringMatching(/^#1 · Video · /u),
    ]);

    fireEvent.click(within(cards[0]!).getByRole('button', { name: 'Xem trong cảnh' }));
    expect(screen.getByRole('button', { name: 'Theo cảnh' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('combobox', { name: 'Cảnh' })).toHaveValue('3');
    expect(runsOf(resultScene('Scene 3')).map(headline)).toEqual([
      expect.stringMatching(/^#2 · Video · /u),
      expect.stringMatching(/^#1 · Video · /u),
    ]);
  });

  it('applies the kind filter in Latest and resets the twenty-run window when it changes', async () => {
    const results = interleavedResults();
    results[0]!.generations.push(
      ...Array.from({ length: 21 }, (_, index) =>
        generation(
          `job_latest_extra_${index}`,
          [{ disposition: 'completed', assetId: `asset_extra_${index}` }],
          {
            createdAt: `2026-09-30T09:${String(index).padStart(2, '0')}:00.000Z`,
            execution: videoRun('Veo 3.1 Lite', '8s', 1),
          },
        ),
      ),
    );
    const { rendered } = await openResults(results);
    fireEvent.click(screen.getByRole('button', { name: 'Mới nhất' }));
    expect(rendered.container.querySelectorAll('article.result-scene')).toHaveLength(20);
    fireEvent.click(screen.getByRole('button', { name: 'Xem thêm' }));
    expect(rendered.container.querySelectorAll('article.result-scene')).toHaveLength(27);
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Lọc theo loại' })).getByRole('button', {
        name: 'Video',
      }),
    );
    expect(rendered.container.querySelectorAll('article.result-scene')).toHaveLength(20);
    expect(screen.queryByText('Cảnh 2 · #2')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Xem thêm' })).toBeInTheDocument();
  });

  it('routes regenerate with edits from Latest through the same script action as the scene view', async () => {
    const { rendered } = await openResults(interleavedResults());
    const firstScene = resultScene('Scene 1');
    fireEvent.click(within(runsOf(firstScene)[0]!).getByRole('button', { name: 'Tạo lại có sửa' }));
    expect(screen.getByRole('button', { name: 'Kịch bản' })).toHaveClass('active');
    fireEvent.click(screen.getByRole('button', { name: 'Kết quả' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mới nhất' }));
    const latestCard = rendered.container.querySelector<HTMLElement>('article.result-scene');
    expect(latestCard).not.toBeNull();
    fireEvent.click(
      within(runsOf(latestCard!)[0]!).getByRole('button', { name: 'Tạo lại có sửa' }),
    );
    expect(screen.getByRole('button', { name: 'Kịch bản' })).toHaveClass('active');
  });

  it('lists every run under its own scene, numbered among all of that scene’s jobs', async () => {
    // A draft that says something different from every run: history must not read from it.
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      studioContentsGet: vi.fn(async () => content),
      kocScriptsGet: vi.fn(async () => script),
      studioContentResults: vi.fn(async () => sceneFirstResults()),
      studioGenerationDraftGet: vi.fn(async (key: StudioDraftKey) => ({
        contractVersion: 1 as const,
        ...key,
        configuration: {
          providerId: 'google_flow',
          model: 'Veo 3 Quality',
          aspect: '16:9',
          resolution: '360p',
          duration: '4s',
          batchCount: 4,
          budget: 100,
          promptOverride: null,
          pickedReferenceKeys: [],
          detachedKeys: [],
        },
        revision: 2,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      })),
      studioManagedAssetUrl: vi.fn((assetId: string) => `/__echoo/ui/assets/${assetId}`),
    });
    const rendered = render(
      <App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    // The current draft is on screen first, on Tạo.
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    openScene(0);
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Mô hình' })).toHaveValue('Veo 3 Quality'),
    );
    expect(document.querySelector('.production-detail')).toHaveTextContent(
      'Veo 3 Quality · 16:9 · 360p · 4s · Ingredients · ×4',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Kết quả' }));

    // Scene-first: two scene groups, never one flat list.
    await screen.findByRole('heading', { name: 'Đi chơi Vũng Tàu, dạo biển' });
    expect(rendered.container.querySelectorAll('article.result-scene')).toHaveLength(2);
    const first = resultScene('Đi chơi Vũng Tàu, dạo biển');
    const second = resultScene('Tiểu Hoa mặc trang phục du lịch');
    // The header answers for the scene, from the same nodes the list shows.
    expect(within(first).getByText('5 lần tạo · 4 phương án dùng được')).toBeInTheDocument();
    expect(within(second).getByText('1 lần tạo · 1 phương án dùng được')).toBeInTheDocument();

    const runs = runsOf(first);
    // Every run, newest first, including the failed one in its own place: no 5, then 3.
    expect(runs.map((run) => headline(run).split(' · ').slice(0, 2).join(' · '))).toEqual([
      '#5 · Video',
      '#4 · Video',
      '#3 · Khung hình cảnh',
      '#2 · Video',
      '#1 · Video',
    ]);
    for (const run of runs) expect(headline(run)).toMatch(/ · \d{2}\/\d{2} \d{2}:\d{2}$/u);
    expect(runs.map((run) => run.open)).toEqual([true, false, false, false, false]);
    // What each run actually sent, from its own record — not the draft above.
    expect(runs[0]!.querySelector('.job-settings')).toHaveTextContent(
      'Synthetic Test Video Model · 9:16 · 720p · 10s · ×2',
    );
    expect(runs[2]!.querySelector('.job-settings')).toHaveTextContent(
      'Nano Banana Pro · 9:16 · ×1',
    );
    expect(first).not.toHaveTextContent('Veo 3 Quality');
    expect(first).not.toHaveTextContent('16:9');
    // The failed run reads honestly and is present though collapsed.
    expect(within(runs[1]!).getByText(/Không thành công/u)).toBeInTheDocument();
    expect(within(runs[1]!).getByText('0 phương án')).toBeInTheDocument();
    expect(within(runs[1]!).getByText('Xem chi tiết')).toBeInTheDocument();
    // Opening a run shows its own candidates and nobody else's.
    fireEvent.click(runs[4]!.querySelector(':scope > summary')!);
    await waitFor(() => expect(runs[4]!.open).toBe(true));
    const sources = (run: HTMLElement) =>
      [...run.querySelectorAll('img.candidate-media')].map((image) => image.getAttribute('src'));
    expect(sources(runs[4]!)).toEqual(['/__echoo/ui/assets/asset_s1_first']);
    expect(sources(runs[0]!)).toEqual([
      '/__echoo/ui/assets/asset_s1_latest_a',
      '/__echoo/ui/assets/asset_s1_latest_b',
    ]);
    expect(runs[0]!.querySelector('.job-identity')).toHaveTextContent(
      /^#5 · job_s1_lates · \d{2}\/\d{2} \d{2}:\d{2}$/u,
    );
    expect(sources(second)).toEqual(['/__echoo/ui/assets/asset_s2_only']);
    expect(rendered.container).not.toHaveTextContent('not_available');

    // Filters select nodes inside the hierarchy and never renumber.
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Lọc theo loại' })).getByRole('button', {
        name: 'Khung hình cảnh',
      }),
    );
    expect(rendered.container.querySelectorAll('article.result-scene')).toHaveLength(1);
    expect(runsOf(resultScene('Đi chơi Vũng Tàu, dạo biển')).map(headline)).toEqual([
      expect.stringMatching(/^#3 · Khung hình cảnh · /u),
    ]);
    expect(screen.getByText('1 lần tạo · 1 phương án dùng được')).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Lọc theo loại' })).getByRole('button', {
        name: 'Tất cả',
      }),
    );
    fireEvent.change(screen.getByRole('combobox', { name: 'Cảnh' }), { target: { value: '2' } });
    expect(rendered.container.querySelectorAll('article.result-scene')).toHaveLength(1);
    expect(runsOf(resultScene('Tiểu Hoa mặc trang phục du lịch')).map(headline)).toEqual([
      expect.stringMatching(/^#1 · Video · /u),
    ]);
  });

  it('omits a setting a run’s record does not carry instead of printing a placeholder', async () => {
    const results: StudioSceneResultView[] = [
      {
        sceneOrder: 1,
        sceneLabel: 'Cảnh một',
        requestedOutputCount: 1,
        usableOutputCount: 1,
        generations: [
          generation('job_without_intent', [{ disposition: 'completed', assetId: 'asset_x' }]),
        ],
      },
    ];
    const mocked = client({
      studioContentsList: vi.fn(async () => [content]),
      kocScriptsGet: vi.fn(async () => script),
      studioContentResults: vi.fn(async () => results),
    });
    const rendered = render(
      <App client={mocked} decisionClient={decisionClient()} liveClient={liveClient()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kết quả' }));
    const [run] = runsOf(resultScene('Cảnh một'));
    expect(headline(run!)).toMatch(/^#1 · \d{2}\/\d{2} \d{2}:\d{2}$/u);
    expect(run!.querySelector('.job-settings')).toBeNull();
    expect(rendered.container).not.toHaveTextContent(/not_available|undefined|null/u);
  });

  it('counts waiting jobs on the Hoạt động tab and deep-links a stale one to its own scene', async () => {
    const waiting = (jobId: string, code: string, targetKind: 'storyboard' | 'content_result') =>
      generation(jobId, [], { state: 'waiting_for_user', failureCode: code, targetKind });
    const results: StudioSceneResultView[] = [
      {
        sceneOrder: 1,
        sceneLabel: 'Cảnh một',
        requestedOutputCount: 1,
        usableOutputCount: 1,
        generations: [
          generation('job_done', [{ disposition: 'completed', assetId: 'asset_done' }]),
        ],
      },
      {
        sceneOrder: 2,
        sceneLabel: 'Cảnh hai',
        requestedOutputCount: 0,
        usableOutputCount: 0,
        generations: [
          waiting('job_stale', 'LIVE_AUTHORIZATION_STALE', 'content_result'),
          waiting('job_capped', 'LIVE_SPEND_CAP_EXCEEDED', 'content_result'),
        ],
      },
    ];
    const ready = approvalReady();
    const live = liveClient();
    const mocked = client({
      ...ready.client,
      studioContentsList: vi.fn(async () => [content]),
      studioContentsGet: vi.fn(async () => content),
      kocScriptsGet: vi.fn(async () => script),
      studioContentResults: vi.fn(async () => results),
    });
    render(<App client={mocked} decisionClient={ready.decisions} liveClient={live} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    await screen.findByRole('button', { name: 'Tạo' });
    await waitFor(() => expect(mocked.studioContentResults).toHaveBeenCalled());
    const tab = await screen.findByRole('button', { name: 'Hoạt động ⚠ 2 cần xử lý' });
    fireEvent.click(tab);
    fireEvent.click(screen.getByRole('button', { name: 'Cần xử lý 2' }));
    expect(screen.getByRole('button', { name: 'Mở cảnh để tạo lần mới' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mở để review lại' }));

    // On Tạo, with scene 2 open, and nothing approved, resumed or sent.
    expect(await screen.findByRole('heading', { name: /^Tạo video ·/u })).toBeInTheDocument();
    expect(sceneRows().map((row) => row.getAttribute('aria-expanded'))).toEqual(['false', 'true']);
    expect(screen.getByLabelText('Nội dung gửi cho nhà cung cấp')).toHaveValue('Cảnh hai');
    expect(screen.queryByRole('button', { name: 'Xác nhận và bắt đầu' })).not.toBeInTheDocument();
    expect(ready.prepare).not.toHaveBeenCalled();
    expect(ready.decisions.approvalsDecide).not.toHaveBeenCalled();
    expect(live.liveJobsEnqueue).not.toHaveBeenCalled();
    expect(mocked.fakeJobsCancel).not.toHaveBeenCalled();
  });

  it('summarises each scene’s saved draft on its row and opens its form beneath it', async () => {
    const saved = (sceneOrder: number) =>
      sceneOrder === 1
        ? {
            contractVersion: 1 as const,
            contentId: content.id,
            sceneOrder: 1,
            targetKind: 'content_result' as const,
            configuration: {
              providerId: 'google_flow',
              model: 'Synthetic Test Video Model',
              aspect: '9:16',
              resolution: '360p',
              duration: '8s',
              batchCount: 1,
              budget: 100,
              promptOverride: null,
              pickedReferenceKeys: [],
              detachedKeys: [],
            },
            revision: 1,
            createdAt: project.createdAt,
            updatedAt: '2026-09-17T15:14:00.000Z',
          }
        : null;
    const ready = approvalReady();
    const save = vi.fn(async (request: StudioGenerationDraftSaveInput) => ({
      contractVersion: 1 as const,
      contentId: request.contentId,
      sceneOrder: request.sceneOrder,
      targetKind: request.targetKind,
      configuration: request.configuration,
      revision: request.expectedRevision + 1,
      createdAt: project.createdAt,
      updatedAt: '2026-09-17T15:22:00.000Z',
    }));
    const mocked = client({
      ...ready.client,
      studioContentsList: vi.fn(async () => [content]),
      studioContentsGet: vi.fn(async () => content),
      kocScriptsGet: vi.fn(async () => script),
      studioGenerationDraftGet: vi.fn(async (key: StudioDraftKey) => saved(key.sceneOrder)),
      studioGenerationDraftSave: save,
    });
    const rendered = render(
      <App client={mocked} decisionClient={ready.decisions} liveClient={liveClient()} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    const section = (order: number) =>
      rendered.container.querySelector<HTMLElement>(
        `.production-detail[data-scene-order="${order}"]`,
      )!;

    // What will be sent, not the script's planned duration.
    await waitFor(() => expect(sceneRows()[0]).toHaveTextContent('Sẵn sàng'));
    expect(sceneRows()[1]).toHaveTextContent('Sẵn sàng');
    expect(sceneRows()[0]).not.toHaveTextContent('Omni');
    expect(sceneRows()[0]).toHaveTextContent('01 · Cảnh một · 8s');
    // Nothing is open until a scene is chosen.
    expect(sceneRows().map((row) => row.getAttribute('aria-expanded'))).toEqual(['false', 'false']);
    expect(screen.queryByLabelText('Nội dung gửi cho nhà cung cấp')).not.toBeInTheDocument();

    openScene(0);
    const prompt = within(section(1)).getByLabelText('Nội dung gửi cho nhà cung cấp');
    // §8: saving sits at the end of the form, beside Review, as a real control.
    const actions = section(1).querySelector('.generation-actions')!;
    const saveButton = within(actions as HTMLElement).getByRole('button', {
      name: /^(Lưu cấu hình cảnh|Lưu)$/u,
    });
    expect(
      within(actions as HTMLElement).getByRole('button', {
        name: /^(Xem xác nhận|Xem lại & tạo)$/u,
      }),
    ).toBeInTheDocument();
    expect(
      prompt.compareDocumentPosition(saveButton) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(section(1).querySelector('.generation-draft')).toBeNull();
    await waitFor(() => expect(actions).toHaveTextContent('✓ Đã lưu'));
    expect(saveButton).toBeDisabled();

    // Review saved values; editing invalidates that approval and blocks unsaved launch (M06-2e).
    fireEvent.click(
      within(section(1)).getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Yêu cầu mã xác nhận' }));
    expect(await screen.findByRole('button', { name: 'Xác nhận và bắt đầu' })).toBeInTheDocument();
    fireEvent.change(prompt, { target: { value: 'Bản sửa chưa lưu cho cảnh một' } });
    expect(actions).toHaveTextContent('● Có thay đổi chưa lưu');
    await waitFor(() => expect(sceneRows()[0]).toHaveTextContent('Có thay đổi chưa lưu'));
    expect(
      within(section(1)).getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }),
    ).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Xác nhận và bắt đầu' })).not.toBeInTheDocument();

    // Another scene: the first closes, the second opens beneath its own row.
    openScene(1);
    expect(sceneRows().map((row) => row.getAttribute('aria-expanded'))).toEqual(['false', 'true']);
    expect(section(1)).toBeNull();
    expect(within(section(2)).getByLabelText('Nội dung gửi cho nhà cung cấp')).toHaveValue(
      'Cảnh hai',
    );
    expect(sceneRows()[0]).toHaveTextContent('Có thay đổi chưa lưu');

    // Back: the edit survived; the approval did not.
    openScene(0);
    expect(within(section(1)).getByLabelText('Nội dung gửi cho nhà cung cấp')).toHaveValue(
      'Bản sửa chưa lưu cho cảnh một',
    );
    expect(screen.queryByRole('button', { name: 'Xác nhận và bắt đầu' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Xác nhận một lần' })).not.toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();

    // Saving updates the row at once.
    await waitFor(() =>
      expect(
        within(section(1)).getByRole('button', { name: /^(Lưu cấu hình cảnh|Lưu)$/u }),
      ).toBeEnabled(),
    );
    fireEvent.click(within(section(1)).getByRole('button', { name: /^(Lưu cấu hình cảnh|Lưu)$/u }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          sceneOrder: 1,
          expectedRevision: 1,
          configuration: expect.objectContaining({
            promptOverride: 'Bản sửa chưa lưu cho cảnh một',
          }),
        }),
      ),
    );
    await waitFor(() => expect(sceneRows()[0]).not.toHaveTextContent('Có thay đổi chưa lưu'));
    expect(screen.getByRole('combobox', { name: 'Mô hình' })).toHaveValue(
      'Synthetic Test Video Model',
    );
    expect(sceneRows()[0]).toHaveTextContent('Sẵn sàng');
    expect(section(1).querySelector('.generation-actions')).toHaveTextContent(
      `✓ Đã lưu ${formatClockTime('2026-09-17T15:22:00.000Z')}`,
    );

    // A scene can be closed with none open, and closing saves nothing.
    openScene(0);
    expect(sceneRows().map((row) => row.getAttribute('aria-expanded'))).toEqual(['false', 'false']);
    expect(screen.queryByLabelText('Nội dung gửi cho nhà cung cấp')).not.toBeInTheDocument();
    expect(save).toHaveBeenCalledOnce();
  });

  /* ----------------------------------------------------------------------------------------------
   * MULTI-SCENE-LAUNCH-01. Several scenes with a saved configuration, one review, one confirmation,
   * one separate job per scene.
   *
   * The parity fixtures come first. Their expected intents were captured from the single-scene
   * `GenerationSurface` **before** `planSceneGeneration` was extracted, so a refactor that changed
   * what one scene sends would fail here rather than in a live run.
   * -------------------------------------------------------------------------------------------- */
  describe('multi-scene launch', () => {
    const launchCanonical = {
      ...outfitReference,
      id: studioProject.character.canonicalReferenceId,
      label: 'Ảnh chuẩn Tiểu Hoa',
      kind: 'character',
      assetSha256: 'a'.repeat(64),
      notes: 'Giữ nguyên khuôn mặt',
    };
    const launchStoryboardAsset = {
      id: 'asset_storyboard_launch',
      contractVersion: 1 as const,
      projectId: project.id,
      sha256: 'b'.repeat(64),
      mimeType: 'image/jpeg',
      sizeBytes: 2048,
      origin: 'live_provider' as const,
      jobId: 'job_storyboard_launch',
      runId: 'run_storyboard_launch',
      nodeRunId: 'node_storyboard_launch',
      actionAttemptId: 'attempt_storyboard_launch',
      createdAt: project.createdAt,
      resourceUri: 'echoo://assets/asset_storyboard_launch',
      metadata: {},
    };
    const launchVideoItem = {
      ...outfitLibraryItem,
      assetId: 'asset_launch_video',
      referenceId: 'koc_reference_launch_video',
      sha256: 'd'.repeat(64),
      mimeType: 'video/mp4',
      mediaType: 'video' as const,
      label: 'Video nguồn',
      kind: 'sample_video' as const,
      resourceUri: 'echoo://assets/asset_launch_video',
    };
    const launchVideoReference = {
      ...outfitReference,
      id: 'koc_reference_launch_video',
      assetId: 'asset_launch_video',
      assetSha256: 'd'.repeat(64),
      mimeType: 'video/mp4',
      label: 'Video nguồn',
      kind: 'sample_video',
    };
    const launchScript = {
      ...script,
      scenes: [
        { order: 1, description: 'Cảnh một', durationSeconds: 8 },
        { order: 2, description: 'Cảnh hai', durationSeconds: 8 },
        { order: 3, description: 'Cảnh ba', durationSeconds: 8 },
      ],
    };
    const sceneDetail = (order: number, withFrame: boolean) => ({
      sceneOrder: order,
      title: `Cảnh ${String(order)}`,
      characterHints: [],
      dialogue: '',
      voiceOver: '',
      onScreenText: '',
      camera: '',
      audioNotes: '',
      storyboardPrompt: '',
      generationNotes: 'Chuyển động tự nhiên',
      durationCompatibility: 'compatible' as const,
      referenceRequirements: [],
      storyboardFrame: withFrame
        ? {
            assetId: launchStoryboardAsset.id,
            providerId: 'google_flow',
            model: 'Nano Banana Pro',
            createdAt: project.createdAt,
            chosenBy: 'person' as const,
            jobId: launchStoryboardAsset.jobId,
          }
        : null,
    });
    const launchContent = {
      ...content,
      sceneCount: 3,
      sceneCharacterIds: {
        '1': [studioProject.character.id],
        '2': [studioProject.character.id],
        '3': [studioProject.character.id],
      },
      sceneDetails: {
        '1': sceneDetail(1, true),
        '2': sceneDetail(2, true),
        '3': sceneDetail(3, false),
      },
    };
    const baseConfiguration = {
      providerId: 'google_flow',
      model: 'Synthetic Test Video Model',
      aspect: '9:16',
      resolution: '360p',
      duration: '8s',
      batchCount: 1,
      budget: 40,
      promptOverride: null as string | null,
      pickedReferenceKeys: [] as string[],
      detachedKeys: [] as string[],
    };
    const savedDraft = (sceneOrder: number, configuration = baseConfiguration) => ({
      contractVersion: 1 as const,
      contentId: launchContent.id,
      sceneOrder,
      targetKind: 'content_result' as const,
      configuration,
      revision: 1,
      createdAt: project.createdAt,
      updatedAt: '2026-10-12T09:00:00.000Z',
    });
    type LaunchConfiguration = typeof baseConfiguration &
      Pick<StudioDraftConfiguration, 'referenceSlots'>;

    /** The four single-scene shapes the parity proof covers. */
    const parityFixtures: Record<string, LaunchConfiguration> = {
      detached_and_picked: {
        ...baseConfiguration,
        pickedReferenceKeys: [outfitReference.id],
        detachedKeys: [launchStoryboardAsset.id],
      },
      prompt_override: {
        ...baseConfiguration,
        promptOverride: '  Bản sửa riêng: Tiểu Hoa xoay người chậm  ',
      },
      storyboard_frame: { ...baseConfiguration, batchCount: 1, budget: 25 },
      v2v_reference: { ...baseConfiguration, pickedReferenceKeys: [launchVideoItem.referenceId] },
    };

    function launchMocks(drafts: Record<number, LaunchConfiguration | null>) {
      const ready = approvalReady();
      const mocked = client({
        ...ready.client,
        studioContentsList: vi.fn(async () => [launchContent]),
        studioContentsGet: vi.fn(async () => launchContent),
        kocScriptsGet: vi.fn(async () => launchScript),
        studioCharactersList: vi.fn(async () => [studioProject.character]),
        studioProjectLibraryList: vi.fn(async () => [outfitLibraryItem, launchVideoItem]),
        kocReferencesList: vi.fn(async () => [
          launchCanonical,
          outfitReference,
          launchVideoReference,
        ]),
        assetsList: vi.fn(async () => [launchStoryboardAsset]),
        studioGenerationDraftGet: vi.fn(async (key: StudioDraftKey) => {
          const configuration = drafts[key.sceneOrder];
          return configuration ? savedDraft(key.sceneOrder, configuration) : null;
        }),
      });
      return { ready, mocked };
    }

    async function openCreate() {
      fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Tạo' }));
    }

    /** The intent the single-scene path hands `approvalsPrepare` for scene 1 under this draft. */
    async function singleSceneIntent(configuration: LaunchConfiguration) {
      const { ready, mocked } = launchMocks({ 1: configuration });
      const rendered = render(
        <App client={mocked} decisionClient={ready.decisions} liveClient={liveClient()} />,
      );
      await openCreate();
      openScene(0);
      const section = rendered.container.querySelector<HTMLElement>(
        '.production-detail[data-scene-order="1"]',
      )!;
      await waitFor(() =>
        expect(section.querySelector('.generation-actions')).toHaveTextContent('✓ Đã lưu'),
      );
      fireEvent.click(
        within(section).getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }),
      );
      fireEvent.click(await within(section).findByRole('button', { name: 'Yêu cầu mã xác nhận' }));
      await waitFor(() => expect(ready.prepare).toHaveBeenCalledOnce());
      const [request] = ready.prepare.mock.calls[0] as unknown as [
        { generationIntent: GenerationIntent },
      ];
      rendered.unmount();
      return request.generationIntent;
    }

    it('single_scene_intent_parity: detached and picked references', async () => {
      const intent = await singleSceneIntent(parityFixtures.detached_and_picked!);
      expect(intent).toMatchInlineSnapshot(`
        {
          "authorizedCreditBudget": 40,
          "outputDelivery": "provider_original",
          "prompt": "Cảnh một
        Chuyển động tự nhiên
        Nhân vật Tiểu Hoa: Tóc đen dài, nụ cười tự nhiên
        Tư liệu Ảnh chuẩn Tiểu Hoa: Giữ nguyên khuôn mặt",
          "references": [
            {
              "kind": "local_managed_asset",
              "mediaType": "image",
              "referenceId": "koc_reference_ui",
              "referenceRevision": 1,
              "role": "reference",
              "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            },
            {
              "kind": "local_managed_asset",
              "mediaType": "image",
              "referenceId": "koc_reference_outfit_ui",
              "referenceRevision": 1,
              "role": "reference",
              "sha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
            },
          ],
          "settings": {
            "aspectRatio": "9:16",
            "batchCount": 1,
            "duration": "8s",
            "mediaType": "video",
            "model": "Synthetic Test Video Model",
            "resolution": "360p",
          },
        }
      `);
    });

    it('single_scene_intent_parity: a prompt override', async () => {
      const intent = await singleSceneIntent(parityFixtures.prompt_override!);
      expect(intent).toMatchInlineSnapshot(`
        {
          "authorizedCreditBudget": 40,
          "outputDelivery": "provider_original",
          "prompt": "Bản sửa riêng: Tiểu Hoa xoay người chậm",
          "references": [
            {
              "kind": "local_managed_asset",
              "mediaType": "image",
              "referenceId": "koc_reference_ui",
              "referenceRevision": 1,
              "role": "reference",
              "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            },
            {
              "assetId": "asset_storyboard_launch",
              "kind": "managed_asset",
              "mediaType": "image",
              "role": "reference",
              "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            },
          ],
          "settings": {
            "aspectRatio": "9:16",
            "batchCount": 1,
            "duration": "8s",
            "mediaType": "video",
            "model": "Synthetic Test Video Model",
            "resolution": "360p",
          },
        }
      `);
    });

    it('single_scene_intent_parity: a storyboard frame', async () => {
      const intent = await singleSceneIntent(parityFixtures.storyboard_frame!);
      expect(intent).toMatchInlineSnapshot(`
        {
          "authorizedCreditBudget": 25,
          "outputDelivery": "provider_original",
          "prompt": "Cảnh một
        Chuyển động tự nhiên
        Nhân vật Tiểu Hoa: Tóc đen dài, nụ cười tự nhiên
        Tư liệu Ảnh chuẩn Tiểu Hoa: Giữ nguyên khuôn mặt",
          "references": [
            {
              "kind": "local_managed_asset",
              "mediaType": "image",
              "referenceId": "koc_reference_ui",
              "referenceRevision": 1,
              "role": "reference",
              "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            },
            {
              "assetId": "asset_storyboard_launch",
              "kind": "managed_asset",
              "mediaType": "image",
              "role": "reference",
              "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            },
          ],
          "settings": {
            "aspectRatio": "9:16",
            "batchCount": 1,
            "duration": "8s",
            "mediaType": "video",
            "model": "Synthetic Test Video Model",
            "resolution": "360p",
          },
        }
      `);
    });

    it('single_scene_intent_parity: a V2V reference', async () => {
      const intent = await singleSceneIntent(parityFixtures.v2v_reference!);
      expect(intent).toMatchInlineSnapshot(`
        {
          "authorizedCreditBudget": 40,
          "outputDelivery": "provider_original",
          "prompt": "Cảnh một
        Chuyển động tự nhiên
        Nhân vật Tiểu Hoa: Tóc đen dài, nụ cười tự nhiên
        Tư liệu Ảnh chuẩn Tiểu Hoa: Giữ nguyên khuôn mặt",
          "references": [
            {
              "kind": "local_managed_asset",
              "mediaType": "image",
              "referenceId": "koc_reference_ui",
              "referenceRevision": 1,
              "role": "reference",
              "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            },
            {
              "assetId": "asset_storyboard_launch",
              "kind": "managed_asset",
              "mediaType": "image",
              "role": "reference",
              "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            },
            {
              "kind": "local_managed_asset",
              "mediaType": "video",
              "referenceId": "koc_reference_launch_video",
              "referenceRevision": 1,
              "role": "reference",
              "sha256": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
            },
          ],
          "settings": {
            "aspectRatio": "9:16",
            "batchCount": 1,
            "duration": "8s",
            "mediaType": "video",
            "model": "Synthetic Test Video Model",
            "resolution": "360p",
          },
        }
      `);
    });

    /** What `planSceneGeneration` builds for scene 1 under this draft, called directly. */
    function plannedIntent(configuration: LaunchConfiguration) {
      const { mocked } = launchMocks({});
      return planSceneGeneration(
        createSceneGenerationInputs({
          client: mocked,
          content: launchContent,
          script: launchScript,
          scene: launchScript.scenes[0]!,
          references: [launchCanonical, outfitReference, launchVideoReference],
          assets: [launchStoryboardAsset],
          libraryItems: [outfitLibraryItem, launchVideoItem],
          characters: [studioProject.character],
          providers: [flowWithImage],
          storyboardFrameLabel: studioMessages.vi['generation.storyboardAttached'],
        }),
        configuration,
      ).intent;
    }

    it('single_scene_intent_parity: planSceneGeneration builds every recorded intent', async () => {
      // Each fixture's single-path intent is the inline snapshot recorded before the extraction;
      // the pure function must build exactly that from the same scene and the same draft.
      for (const configuration of Object.values(parityFixtures)) {
        const single = await singleSceneIntent(configuration);
        expect(plannedIntent(configuration)).toEqual(single);
      }
    });

    describe('SHOT-REFERENCE-SLOTS-01 planning', () => {
      const sourceImages = ['character', 'location', 'product', 'style', 'other'].map(
        (role, index) => ({
          reference: {
            ...outfitReference,
            id: `slot_${role}`,
            label: `${role}.png`,
            notes: `Note ${role}`,
          },
          library: {
            ...outfitLibraryItem,
            assetId: `asset_slot_${role}`,
            referenceId: `slot_${role}`,
            label: `${role}.png`,
            sha256: String(index).repeat(64),
          },
        }),
      );
      function slotInputs() {
        const { mocked } = launchMocks({});
        return createSceneGenerationInputs({
          client: mocked,
          content: launchContent,
          script: launchScript,
          scene: launchScript.scenes[0]!,
          references: [
            launchCanonical,
            launchVideoReference,
            ...sourceImages.map((item) => item.reference),
          ],
          assets: [launchStoryboardAsset],
          libraryItems: [launchVideoItem, ...sourceImages.map((item) => item.library)],
          characters: [studioProject.character],
          providers: [flowWithImage],
          storyboardFrameLabel: 'Ảnh mở đầu',
        });
      }
      it('the request carries slot items in the stable order and the prompt text is unchanged', () => {
        const inputs = slotInputs();
        const referenceSlots: NonNullable<StudioDraftConfiguration['referenceSlots']> = [
          { role: 'video', key: launchVideoReference.id },
          { role: 'other', key: 'slot_other', note: 'Display metadata only' },
          { role: 'style', key: 'slot_style' },
          { role: 'product', key: 'slot_product' },
          { role: 'location', key: 'slot_location' },
          { role: 'character', key: 'slot_character' },
        ];
        // All roles at once demonstrate ordering; this six-image plan is correctly refused by
        // Omni's real five-image limit. The UI's add refusal is covered separately.
        const plan = planSceneGeneration(inputs, { ...baseConfiguration, referenceSlots });
        expect(plan.referenceCompatibility).toEqual({
          available: false,
          reason: 'reference_media_count:image:6',
        });
        expect(plan.confirmationReferences.map((item) => item.key)).toEqual([
          launchStoryboardAsset.id,
          'slot_character',
          'slot_location',
          'slot_product',
          'slot_style',
          'slot_other',
          launchVideoReference.id,
        ]);
        expect(plan.confirmationReferences.map((item) => item.intent)).toEqual(
          plan.intent.references,
        );
        const relabeled = planSceneGeneration(inputs, {
          ...baseConfiguration,
          referenceSlots: referenceSlots.map((slot) =>
            slot.role === 'video' ? slot : { ...slot, role: 'other', note: 'Different metadata' },
          ),
        });
        expect(relabeled.intent.prompt).toBe(plan.intent.prompt);
        expect(plan.intent.prompt).not.toContain('Display metadata only');
        expect(plan.intentDisplay.referenceSlots[5]).toEqual({
          key: 'slot_other',
          role: 'other',
          note: 'Display metadata only',
        });
        expect(plan.intent.references.every((reference) => reference.role === 'reference')).toBe(
          true,
        );
      });
      it('an explicitly emptied slot does not send the scene prefill', () => {
        const inputs = slotInputs();
        expect(defaultSlotConfiguration(inputs, baseConfiguration).referenceSlots).toContainEqual({
          role: 'character',
          key: launchCanonical.id,
        });
        const empty = planSceneGeneration(inputs, {
          ...baseConfiguration,
          referenceSlots: [],
          detachedKeys: [launchStoryboardAsset.id],
        });
        expect(empty.intent.references).toEqual([]);
        expect(empty.confirmationReferences).toEqual([]);
        expect(empty.canReview).toBe(true);
      });
      it('a draft without referenceSlots reads exactly as before', () => {
        const legacy = plannedIntent(baseConfiguration);
        expect(legacy).toEqual({
          prompt:
            'Cảnh một\nChuyển động tự nhiên\nNhân vật Tiểu Hoa: Tóc đen dài, nụ cười tự nhiên\nTư liệu Ảnh chuẩn Tiểu Hoa: Giữ nguyên khuôn mặt',
          settings: {
            mediaType: 'video',
            model: 'Synthetic Test Video Model',
            aspectRatio: '9:16',
            resolution: '360p',
            duration: '8s',
            batchCount: 1,
          },
          references: [
            {
              kind: 'local_managed_asset',
              referenceId: launchCanonical.id,
              referenceRevision: 1,
              sha256: 'a'.repeat(64),
              mediaType: 'image',
              role: 'reference',
            },
            {
              kind: 'managed_asset',
              assetId: launchStoryboardAsset.id,
              sha256: 'b'.repeat(64),
              mediaType: 'image',
              role: 'reference',
            },
          ],
          outputDelivery: 'provider_original',
          authorizedCreditBudget: 40,
        });
        expect(baseConfiguration).not.toHaveProperty('referenceSlots');
      });
      it('a JSON requirement naming a renamed item lands in its slot', () => {
        const inputs = slotInputs();
        const renamed = 'Đạo cụ mới';
        inputs.libraryItems = inputs.libraryItems.map((item) =>
          item.referenceId === 'slot_product' ? { ...item, label: renamed } : item,
        );
        const imported = parseStudioScriptImport(
          JSON.stringify({
            schema_version: 'echoo-script-v1',
            content: { title: 'Renamed reference' },
            scenes: [
              {
                order: 1,
                visual_description: 'Scene',
                duration_sec: 8,
                reference_requirements: [{ type: 'product', label: 'dao cu moi' }],
              },
            ],
          }),
          [],
          [flowWithImage],
          0,
        );
        expect(imported.scenes[0]!.referenceRequirements).toHaveLength(1);
        inputs.requirements = imported.scenes[0]!.referenceRequirements;
        expect(defaultSlotConfiguration(inputs, baseConfiguration).referenceSlots).toContainEqual({
          role: 'product',
          key: 'slot_product',
        });
        inputs.requirements = [
          {
            order: 1,
            type: 'product',
            label: 'Missing name',
            description: '',
            resolvedReferenceId: null,
          },
        ];
        expect(
          defaultSlotConfiguration(inputs, baseConfiguration).referenceSlots,
        ).not.toContainEqual({ role: 'product', key: 'slot_product' });
      });

      it('an ambiguous name stays empty and an old valid frame is resolved by exact ID', async () => {
        const inputs = slotInputs();
        inputs.characterHints = ['location.png'];
        inputs.libraryItems.push({
          ...sourceImages[1]!.library,
          assetId: 'asset_duplicate',
          referenceId: 'duplicate_location',
        });
        inputs.references.push({ ...sourceImages[1]!.reference, id: 'duplicate_location' });
        const config = defaultSlotConfiguration(inputs, baseConfiguration);
        expect(config.referenceSlots?.some((slot) => slot.key === 'slot_location')).toBe(false);
        const plan = planSceneGeneration(inputs, { ...baseConfiguration, referenceSlots: [] });
        vi.mocked(inputs.client.assetsList).mockResolvedValue([]);
        vi.mocked(inputs.client.assetsGet).mockResolvedValue(launchStoryboardAsset);
        expect(await referenceSlotsStale(inputs.client, project.id, plan)).toBe(false);
        expect(inputs.client.assetsGet).toHaveBeenCalledWith(launchStoryboardAsset.id);
      });
    });

    describe('M06-2e model reference capacity', () => {
      const extraImages = Array.from({ length: 4 }, (_, index) => ({
        reference: { ...outfitReference, id: `koc_extra_${index}`, label: `Extra ${index}` },
        library: {
          ...outfitLibraryItem,
          referenceId: `koc_extra_${index}`,
          assetId: `asset_extra_${index}`,
          label: `Extra ${index}`,
        },
      }));
      const capability = {
        ...flowWithImage,
        capabilities: [
          ...flowWithImage.capabilities,
          {
            ...flowCapability.capabilities[0]!,
            model: undefined,
            models: ['Veo 3.1 - Lite'],
            referenceMediaInputs: [
              { mediaType: 'image' as const, role: 'reference' as const, maxCount: 3 },
            ],
            allowsMixedReferenceMedia: false,
          },
        ],
      };
      function capacityPlan(picked: string[], model = 'Synthetic Test Video Model') {
        const { mocked } = launchMocks({});
        return planSceneGeneration(
          createSceneGenerationInputs({
            client: mocked,
            content: launchContent,
            script: launchScript,
            scene: launchScript.scenes[0]!,
            references: [
              launchCanonical,
              launchVideoReference,
              ...extraImages.map((item) => item.reference),
            ],
            assets: [launchStoryboardAsset],
            libraryItems: [launchVideoItem, ...extraImages.map((item) => item.library)],
            characters: [studioProject.character],
            providers: [capability],
            storyboardFrameLabel: 'Ảnh mở đầu',
          }),
          { ...baseConfiguration, model, pickedReferenceKeys: picked },
        );
      }
      it('synthetic route keeps image references when a video reference is added', () => {
        const before = capacityPlan([extraImages[0]!.reference.id]);
        const after = capacityPlan([extraImages[0]!.reference.id, launchVideoReference.id]);
        expect(after.canReview).toBe(true);
        expect(after.intent.references.filter((item) => item.mediaType === 'image')).toEqual(
          before.intent.references,
        );
        expect(after.intent.references).toHaveLength(4);
      });
      it('the start frame counts toward the image limit', () => {
        const five = capacityPlan(extraImages.slice(0, 3).map((item) => item.reference.id));
        expect(five.canReview).toBe(true);
        expect(five.intent.references).toHaveLength(5);
        const six = capacityPlan(extraImages.map((item) => item.reference.id));
        expect(six.referenceCompatibility).toEqual({
          available: false,
          reason: 'reference_media_count:image:6',
        });
      });
      it('switching to a model that cannot hold the references blocks that shot with a reason', () => {
        const keys = [launchVideoReference.id];
        expect(capacityPlan(keys).canReview).toBe(true);
        const veo = capacityPlan(keys, 'Veo 3.1 - Lite');
        expect(veo.canReview).toBe(false);
        expect(veo.referenceCompatibility).toEqual({
          available: false,
          reason: 'reference_media_type:video',
        });
        expect(veo.intent.references).toEqual(capacityPlan(keys).intent.references);
      });
      it('the review and the request carry exactly the shown references', () => {
        const plan = capacityPlan([launchVideoReference.id, extraImages[0]!.reference.id]);
        expect(plan.confirmationReferences.map((item) => item.intent)).toEqual(
          plan.intent.references,
        );
        expect(plan.confirmationReferences.map((item) => item.key)).toEqual([
          launchCanonical.id,
          launchStoryboardAsset.id,
          launchVideoReference.id,
          extraImages[0]!.reference.id,
        ]);
      });
      it('a sixth image is refused with a reason for a synthetic five-image route', async () => {
        const { ready, mocked } = launchMocks({ 1: baseConfiguration });
        Object.assign(mocked, {
          kocReferencesList: vi.fn(async () => [
            launchCanonical,
            ...extraImages.map((item) => item.reference),
          ]),
          studioProjectLibraryList: vi.fn(async () => extraImages.map((item) => item.library)),
        });
        render(<App client={mocked} decisionClient={ready.decisions} liveClient={liveClient()} />);
        await openCreate();
        openScene(0);
        await waitFor(() =>
          expect(document.querySelector('.production-detail')).toHaveTextContent('✓ Đã lưu'),
        );
        document.querySelector<HTMLDetailsElement>('.production-expanded-settings')!.open = true;
        for (const item of extraImages) {
          fireEvent.click(screen.getByRole('button', { name: 'Thêm tư liệu: Bối cảnh' }));
          fireEvent.click(screen.getByRole('checkbox', { name: item.reference.label }));
        }
        expect(screen.getByRole('checkbox', { name: 'Extra 3' })).not.toBeChecked();
        expect(screen.getByRole('alert')).toHaveTextContent('tối đa 5');
        expect(screen.getByRole('group', { name: 'Bối cảnh' })).toHaveTextContent('Extra 2');
        expect(
          screen.getByRole('group', { name: 'Bối cảnh' }).querySelectorAll('.reference-chip'),
        ).toHaveLength(3);
      });
      it('Veo does not offer a video reference', async () => {
        const { ready, mocked } = launchMocks({
          1: { ...baseConfiguration, model: 'Veo 3.1 - Lite' },
        });
        mocked.providerCapabilitiesList = vi.fn(async () => [capability]);
        render(<App client={mocked} decisionClient={ready.decisions} liveClient={liveClient()} />);
        await openCreate();
        openScene(0);
        await waitFor(() =>
          expect(document.querySelector('.production-detail')).toHaveTextContent('✓ Đã lưu'),
        );
        expect(screen.queryByRole('checkbox', { name: 'Video nguồn' })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Thêm tư liệu: Bối cảnh' }));
        expect(
          document.querySelector<HTMLInputElement>('.production-detail input[type="file"]')!.accept,
        ).not.toContain('video/');
      });
    });

    /**
     * M06-2a compatibility (design 2a, D1, D2). Between 2a and 2b an explicit scene is generated as
     * its primary shot. The primary sits at position 2 here, so a build that took "the first shot"
     * instead of the flagged one would send the other shot's words.
     */
    it('an explicit scene is generated as its primary shot by the current Tạo', () => {
      const { mocked } = launchMocks({});
      const shotView = (overrides: Record<string, unknown>) => ({
        shotId: 'studio_shot_other',
        contentId: launchContent.id,
        sceneOrder: 1,
        shotOrder: 1,
        isPrimary: false,
        archived: false,
        archivedAt: null,
        durationSeconds: 8,
        visualDescription: 'Shot khác, không được gửi',
        camera: '',
        dialogue: '',
        voiceOver: '',
        onScreenText: '',
        storyboardPrompt: 'Prompt của shot khác',
        generationNotes: 'Ghi chú của shot khác',
        durationCompatibility: 'compatible' as const,
        revision: 1,
        contentRevision: 1,
        createdAt: project.createdAt,
        updatedAt: project.createdAt,
        ...overrides,
      });
      const explicitDetail = {
        ...launchContent.sceneDetails['1'],
        shots: [
          shotView({}),
          shotView({
            shotId: 'studio_shot_primary',
            shotOrder: 2,
            isPrimary: true,
            visualDescription: 'Tiểu Hoa quay đầu cười',
            generationNotes: 'Giữ khuôn mặt',
            storyboardPrompt: 'Close-up, vertical',
          }),
        ],
      };
      const explicitContent = {
        ...launchContent,
        sceneDetails: { ...launchContent.sceneDetails, '1': explicitDetail },
      };
      const inputsFor = (content: typeof launchContent | typeof explicitContent) =>
        createSceneGenerationInputs({
          client: mocked,
          content,
          script: launchScript,
          scene: launchScript.scenes[0]!,
          references: [launchCanonical, outfitReference, launchVideoReference],
          assets: [launchStoryboardAsset],
          libraryItems: [outfitLibraryItem, launchVideoItem],
          characters: [studioProject.character],
          providers: [flowWithImage],
          storyboardFrameLabel: studioMessages.vi['generation.storyboardAttached'],
        });
      const legacy = inputsFor(launchContent);
      const explicit = inputsFor(explicitContent);
      // D2: the primary shot's own fields, not the scene's description and not the other shot's.
      expect(legacy.prompt).toBe('Cảnh một\nChuyển động tự nhiên');
      expect(explicit.prompt).toBe('Tiểu Hoa quay đầu cười\nGiữ khuôn mặt');
      // D1: characters, references and the frame stay the scene's; the primary's frame is the
      // scene's own frame row.
      expect(explicit.additionalReferenceIds).toEqual(legacy.additionalReferenceIds);
      expect(explicit.managedReferenceAssetId).toBe(launchStoryboardAsset.id);
      expect(explicit.requirements).toEqual(legacy.requirements);
      const intent = planSceneGeneration(explicit, baseConfiguration).intent;
      expect(intent?.prompt).toContain('Tiểu Hoa quay đầu cười');
      expect(intent?.prompt).not.toContain('Cảnh một');
      expect(intent?.prompt).not.toContain('Shot khác');
      expect(intent?.references).toEqual(
        planSceneGeneration(legacy, baseConfiguration).intent?.references,
      );
      // The storyboard prompt follows the same rule: the primary's, else its description.
      expect(storyboardFramePrompt(launchScript.scenes[0]!, explicitDetail)).toBe(
        'Close-up, vertical',
      );
      expect(
        storyboardFramePrompt(launchScript.scenes[0]!, {
          ...explicitDetail,
          shots: explicitDetail.shots.map((item) => ({ ...item, storyboardPrompt: '' })),
        }),
      ).toBe('Tiểu Hoa quay đầu cười');
      expect(storyboardFramePrompt(launchScript.scenes[0]!, launchContent.sceneDetails['1'])).toBe(
        'Cảnh một',
      );
    });

    const unlockedPresence = () =>
      vi.fn(async () => ({
        contractVersion: 1 as const,
        runtimeInstanceId: 'runtime_00000000000000000000000000000000',
        policy: {
          contractVersion: 1 as const,
          presenceRequired: true,
          sessionTtlSeconds: 8 * 60 * 60,
          revision: 1,
          updatedAt: null,
        },
        session: {
          contractVersion: 1 as const,
          id: 'presence_session_launch',
          runtimeInstanceId: 'runtime_00000000000000000000000000000000',
          openedAt: '2026-10-12T08:00:00.000Z',
          expiresAt: '2026-10-12T16:00:00.000Z',
          remainingMilliseconds: 7 * 3_600_000,
        },
      }));

    const queuedJob = (id: string) => ({
      id,
      contractVersion: 1 as const,
      projectId: project.id,
      workflowId: `workflow_${id}`,
      state: 'queued' as const,
      executionClass: 'live_google_flow' as const,
      origin: 'studio' as const,
      progress: 0,
      cancelRequested: false,
      retryOfJobId: null,
      inputHash: 'synthetic',
      estimate: {
        kind: 'provider_credit' as const,
        amount: 0,
        unit: 'credit',
        confidence: 'estimated' as const,
        maximum: { amount: 0, unit: 'credit' },
        estimatedAt: project.createdAt,
        source: 'preflight',
      },
      error: null,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      runIds: [],
      assetIds: [],
    });

    type EnqueueInput = {
      scriptId: string;
      approvalRequestId: string;
      clientRequestId: string;
      intent: GenerationIntent;
      studioTarget: { kind: string; sceneOrder: number; contentId: string; projectId: string };
    };

    /**
     * A launch rig: three saved scenes, an unlocked session by default, one approval per prepare
     * call, and an enqueue that answers each scene with its own job.
     */
    function launchRig(
      options: {
        drafts?: Record<number, LaunchConfiguration | null>;
        presence?: 'session' | 'per_action';
        enqueue?: (input: EnqueueInput) => Promise<ReturnType<typeof queuedJob>>;
      } = {},
    ) {
      const drafts = options.drafts ?? {
        1: parityFixtures.detached_and_picked!,
        2: parityFixtures.prompt_override!,
        3: { ...baseConfiguration, budget: 30 },
      };
      const { ready, mocked } = launchMocks(drafts);
      let prepared = 0;
      const prepare = vi.fn(async (input: unknown) => {
        void input;
        prepared += 1;
        return { ...(await ready.prepare()), id: `approval_launch_${String(prepared)}` };
      });
      const decide = vi.fn(async (input: unknown) => ({
        ...(input as object),
        state: 'approved' as const,
      }));
      const enqueue = vi.fn(
        options.enqueue ??
          (async (input: EnqueueInput) =>
            queuedJob(`job_scene_${String(input.studioTarget.sceneOrder)}`)),
      );
      const challenge = vi.fn(async (input: unknown) => ({
        contractVersion: 1 as const,
        proofId: `proof_${(input as { subjectId: string }).subjectId}`,
        purpose: 'approval_decision' as const,
        subjectId: (input as { subjectId: string }).subjectId,
        subjectRevision: 1,
        decision: 'approve' as const,
        snapshotDigest: 'digest',
        nonce: 'nonce',
        issuedAt: project.createdAt,
        expiresAt: '2026-10-12T09:00:00.000Z',
        channel: 'terminal',
      }));
      const settings = vi.fn(async () => ({
        maxConcurrentJobs: 2,
        maxInFlightCredits: 200,
        liveLaunchStaggerMs: 500,
        providerLibraryReconEnabled: false,
        defaultMediaOutputParent: null,
        revision: 3,
        presence: { required: true, sessionTtlSeconds: 8 * 60 * 60, revision: 1 },
      }));
      const browser = client({
        ...mocked,
        approvalsPrepare: prepare as unknown as StudioBrowserClient['approvalsPrepare'],
        systemSettingsGet: settings,
      });
      const decisions = decisionClient({
        approvalsDecide: decide as unknown as StudioDecisionClient['approvalsDecide'],
        presenceChallengeCreate: challenge,
        ...(options.presence === 'per_action' ? {} : { presenceState: unlockedPresence() }),
      });
      const live = liveClient({
        liveJobsEnqueue: enqueue as unknown as StudioLiveClient['liveJobsEnqueue'],
      });
      return { browser, decisions, live, prepare, decide, enqueue, challenge };
    }

    const checkbox = (order: number) =>
      screen.getByRole<HTMLInputElement>('checkbox', {
        name: `Chọn cảnh ${String(order)} để tạo cùng lúc`,
      });
    const reasonFor = (order: number) => {
      const id = checkbox(order).getAttribute('aria-describedby');
      return id ? (document.getElementById(id)?.textContent ?? '') : '';
    };
    const launchReview = () => screen.getByRole('region', { name: 'Xem lại các cảnh sẽ tạo' });
    const enqueued = (enqueue: { mock: { calls: unknown[][] } }) =>
      enqueue.mock.calls.map(([input]) => input as EnqueueInput);

    async function tickAndReview(orders: number[]) {
      for (const order of orders) {
        await waitFor(() => expect(checkbox(order)).toBeEnabled());
        fireEvent.click(checkbox(order));
      }
      fireEvent.click(
        screen.getByRole('button', {
          name: `Xem lại & tạo ${String(orders.length)} shot`,
        }),
      );
      return screen.findByRole('region', { name: 'Xem lại các cảnh sẽ tạo' });
    }

    it('toggles the whole checkbox target without expanding, and expands without selecting', async () => {
      const rig = launchRig();
      render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
      await openCreate();
      await waitFor(() => expect(checkbox(1)).toBeEnabled());
      const target = checkbox(1).closest('label')!;
      const row = sceneRows()[0]!;
      expect(target).toHaveClass('board-pick-target');
      expect(target.closest('.board-scene')).toBe(row.closest('.board-scene'));
      expect(row.contains(checkbox(1))).toBe(false);
      expect(target.contains(row)).toBe(false);
      const bubbled = vi.fn();
      // React delegates clicks at the root, so observe beyond that root, after its handlers run.
      window.addEventListener('click', bubbled);
      try {
        fireEvent.click(target);
        expect(checkbox(1)).toBeChecked();
        expect(row).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(target);
        expect(checkbox(1)).not.toBeChecked();
        expect(row).toHaveAttribute('aria-expanded', 'false');
        fireEvent.click(row.querySelector('.create-scene-chevron')!);
        expect(row).toHaveAttribute('aria-expanded', 'true');
        expect(checkbox(1)).not.toBeChecked();
        fireEvent.click(target);
        expect(checkbox(1)).toBeChecked();
        expect(row).toHaveAttribute('aria-expanded', 'true');
        fireEvent.click(row.querySelector('.create-scene-title')!);
        expect(row).toHaveAttribute('aria-expanded', 'false');
        expect(checkbox(1)).toBeChecked();
        expect(bubbled).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener('click', bubbled);
      }
      expect(rig.enqueue).not.toHaveBeenCalled();
    });

    it('keeps native keyboard activation and focus separate from expansion', async () => {
      const rig = launchRig();
      render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
      await openCreate();
      await waitFor(() => expect(checkbox(1)).toBeEnabled());
      const pick = checkbox(1);
      const row = sceneRows()[0]!;
      expect(pick.tagName).toBe('INPUT');
      expect(pick.type).toBe('checkbox');
      expect(pick.tabIndex).toBe(0);
      expect(row.tabIndex).toBe(0);
      pick.focus();
      expect(pick).toHaveFocus();
      // jsdom does not implement the browser's Space default action. Dispatch its native click
      // activation after the key events, without adding a custom keyboard handler to the UI.
      fireEvent.keyDown(pick, { key: ' ', code: 'Space' });
      fireEvent.keyUp(pick, { key: ' ', code: 'Space' });
      fireEvent.click(pick);
      expect(pick).toBeChecked();
      expect(row).toHaveAttribute('aria-expanded', 'false');
      row.focus();
      expect(row).toHaveFocus();
      fireEvent.keyDown(row, { key: 'Enter', code: 'Enter' });
      fireEvent.click(row);
      expect(row).toHaveAttribute('aria-expanded', 'true');
      expect(pick).toBeChecked();
    });

    it('defines a 22 px checkbox in a separate 44 px target with a 10 px gap and focus states', () => {
      const css = readFileSync(
        resolve(process.cwd(), 'apps', 'studio-web', 'src', 'styles.css'),
        'utf8',
      );
      const target = /\.create-scene-pick-target\s*\{([^}]+)\}/u.exec(css)?.[1];
      expect(target).toMatch(/width:\s*44px;/u);
      expect(target).toMatch(/min-height:\s*44px;/u);
      expect(target).toMatch(/align-self:\s*center;/u);
      const pick = /\.create-scene-pick\s*\{([^}]+)\}/u.exec(css)?.[1];
      expect(pick).toMatch(/width:\s*22px;/u);
      expect(pick).toMatch(/height:\s*22px;/u);
      const head = /\.create-scene-head\s*\{([^}]+)\}/u.exec(css)?.[1];
      expect(head).toMatch(/grid-template-columns:\s*44px minmax\(0, 1fr\);/u);
      expect(head).toMatch(/column-gap:\s*10px;/u);
      expect(css).toContain('.create-scene-pick-target:has(:focus-visible)');
      expect(css).toContain('.create-scene-head > .create-scene-row:focus-visible');
      expect(css).toContain('.create-scene-pick-target:hover:has(:enabled)');
      expect(css).toContain('.create-scene-pick-target:has(:checked)');
      expect(css).toContain('.create-scene-pick-target:has(:disabled)');
    });

    it('multi_scene_intent_equals_single_scene_intent', async () => {
      const rig = launchRig({ drafts: { 1: parityFixtures.detached_and_picked! } });
      const rendered = render(
        <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
      );
      await openCreate();
      // The single path first: open the scene, review it, and prepare its approval.
      openScene(0);
      const section = rendered.container.querySelector<HTMLElement>(
        '.production-detail[data-scene-order="1"]',
      )!;
      await waitFor(() =>
        expect(section.querySelector('.generation-actions')).toHaveTextContent('✓ Đã lưu'),
      );
      fireEvent.click(
        within(section).getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }),
      );
      fireEvent.click(await within(section).findByRole('button', { name: 'Yêu cầu mã xác nhận' }));
      await waitFor(() => expect(rig.prepare).toHaveBeenCalledTimes(1));
      // Then the same scene through the multi-scene launch, from its saved draft.
      const review = await tickAndReview([1]);
      fireEvent.click(within(review).getByRole('button', { name: 'Xác nhận và tạo 1 shot' }));
      await waitFor(() => expect(rig.enqueue).toHaveBeenCalledTimes(1));
      const [single, multi] = rig.prepare.mock.calls.map(
        ([input]) => (input as { generationIntent: GenerationIntent }).generationIntent,
      );
      expect(multi).toEqual(single);
      expect(enqueued(rig.enqueue)[0]!.intent).toEqual(single);
    });

    it('checkbox_disabled_reasons, with the chevron and the checkbox independent', async () => {
      const fourScenes = {
        ...launchScript,
        scenes: [...launchScript.scenes, { order: 4, description: 'Cảnh bốn', durationSeconds: 8 }],
      };
      const fourContent = {
        ...launchContent,
        sceneCount: 4,
        sceneCharacterIds: {
          ...launchContent.sceneCharacterIds,
          '4': [studioProject.character.id],
        },
        sceneDetails: { ...launchContent.sceneDetails, '4': sceneDetail(4, true) },
      };
      const results = [
        {
          sceneOrder: 3,
          sceneLabel: 'Cảnh ba',
          requestedOutputCount: 2,
          usableOutputCount: 2,
          generations: [
            generation('job_two_frames', [
              { disposition: 'completed', assetId: 'asset_frame_a' },
              { disposition: 'completed', assetId: 'asset_frame_b' },
            ]),
          ],
        },
      ];
      const rig = launchRig({
        drafts: {
          1: { ...baseConfiguration, model: 'Removed model' },
          2: baseConfiguration,
          3: baseConfiguration,
          4: { ...baseConfiguration, duration: '10s' },
        },
      });
      const browser = client({
        ...rig.browser,
        studioContentsList: vi.fn(async () => [fourContent]),
        studioContentsGet: vi.fn(async () => fourContent),
        kocScriptsGet: vi.fn(async () => fourScenes),
        studioContentResults: vi.fn(async () => results),
      });
      render(<App client={browser} decisionClient={rig.decisions} liveClient={rig.live} />);
      await openCreate();
      await waitFor(() => expect(reasonFor(4)).not.toBe(''));
      expect(reasonFor(1)).toBe('Model không còn khả dụng');
      expect(reasonFor(3)).toBe('Cần chọn khung hình');
      expect(reasonFor(4)).toBe('Cấu hình chưa hợp lệ: thời lượng không được hỗ trợ');
      for (const order of [1, 3, 4]) expect(checkbox(order)).toBeDisabled();
      // Scene 2 is saved and valid: it can be ticked, and ticking does not expand it.
      expect(checkbox(2)).toBeEnabled();
      expect(reasonFor(2)).toBe('');
      fireEvent.click(checkbox(2));
      expect(checkbox(2)).toBeChecked();
      expect(sceneRows()[1]).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getByText('Đã chọn 1 shot')).toBeInTheDocument();
      // Expanding does not tick or untick it.
      openScene(1);
      expect(sceneRows()[1]).toHaveAttribute('aria-expanded', 'true');
      expect(checkbox(2)).toBeChecked();
      await waitFor(() =>
        expect(
          document.querySelector('.production-detail[data-scene-order="2"] .generation-actions'),
        ).toHaveTextContent('✓ Đã lưu'),
      );
      // An unsaved edit takes it out of the launch, with the reason, until it is saved.
      fireEvent.change(screen.getByLabelText('Nội dung gửi cho nhà cung cấp'), {
        target: { value: 'Bản sửa chưa lưu cho cảnh hai' },
      });
      await waitFor(() => expect(reasonFor(2)).toBe('Có thay đổi chưa lưu'));
      expect(checkbox(2)).toBeDisabled();
      expect(checkbox(2)).not.toBeChecked();
      fireEvent.click(checkbox(2).closest('label')!);
      expect(checkbox(2)).not.toBeChecked();
      expect(reasonFor(2)).toBe('Có thay đổi chưa lưu');
      expect(screen.queryByText(/Đã chọn/u)).not.toBeInTheDocument();
      expect(sceneRows()[1]).toHaveAttribute('aria-expanded', 'true');
    });

    it('confirm_once_creates_n_jobs, each with its own approval, intent and id, in scene order', async () => {
      const rig = launchRig();
      render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
      await openCreate();
      // Ticked out of order on purpose: the launch is in scene order regardless.
      const review = await tickAndReview([3, 1, 2]);
      // One review for the set: every scene's provider, settings, references, prompt and budget.
      const scenes = within(review).getAllByRole('article');
      expect(scenes.map((scene) => scene.getAttribute('data-scene-order'))).toEqual([
        '1',
        '2',
        '3',
      ]);
      expect(scenes[0]).toHaveTextContent('Cảnh 1 · Cảnh một');
      expect(scenes[0]).toHaveTextContent('Google Flow · Synthetic Test Video Model');
      expect(scenes[0]).toHaveTextContent('Video · 9:16 · Ingredients · 360p · 8s · ×1');
      expect(
        within(scenes[0]!)
          .getAllByRole('img')
          .map((image) => image.getAttribute('alt')),
      ).toEqual(['Ảnh chuẩn Tiểu Hoa', 'Bộ áo mới']);
      expect(scenes[1]).toHaveTextContent('Bản sửa riêng: Tiểu Hoa xoay người chậm');
      expect(scenes[2]).toHaveTextContent('30 credit');
      expect(review).toHaveTextContent('3 việc tạo riêng biệt, mỗi shot một việc.');
      expect(review).toHaveTextContent('Chạy tối đa 2 việc cùng lúc; các việc còn lại sẽ chờ.');
      expect(review).toHaveTextContent('Tổng ngân sách được phép: 110 credit');
      expect(rig.prepare).not.toHaveBeenCalled();

      fireEvent.click(within(review).getByRole('button', { name: 'Xác nhận và tạo 3 shot' }));
      await waitFor(() => expect(rig.enqueue).toHaveBeenCalledTimes(3));
      const intents = rig.prepare.mock.calls.map(
        ([input]) => (input as { generationIntent: GenerationIntent }).generationIntent,
      );
      expect(intents).toHaveLength(3);
      expect(new Set(intents.map((intent) => JSON.stringify(intent))).size).toBe(3);
      expect(intents[1]!.prompt).toBe('Bản sửa riêng: Tiểu Hoa xoay người chậm');
      expect(intents.map((intent) => intent.authorizedCreditBudget)).toEqual([40, 40, 30]);
      // N decisions, every one carrying the session and no code.
      expect(rig.decide).toHaveBeenCalledTimes(3);
      expect(
        rig.decide.mock.calls.map(([input]) => (input as { presence: unknown }).presence),
      ).toEqual([
        { sessionId: 'presence_session_launch' },
        { sessionId: 'presence_session_launch' },
        { sessionId: 'presence_session_launch' },
      ]);
      expect(rig.challenge).not.toHaveBeenCalled();
      // N jobs: their own approval, their own id, their own target, their own intent, in order.
      const jobs = enqueued(rig.enqueue);
      expect(jobs.map((job) => job.studioTarget.sceneOrder)).toEqual([1, 2, 3]);
      expect(jobs.map((job) => job.studioTarget.kind)).toEqual(Array(3).fill('content_result'));
      expect(jobs.map((job) => job.approvalRequestId)).toEqual([
        'approval_launch_1',
        'approval_launch_2',
        'approval_launch_3',
      ]);
      expect(new Set(jobs.map((job) => job.clientRequestId)).size).toBe(3);
      expect(jobs.map((job) => job.intent)).toEqual(intents);
      // Each scene says it is queued, and the enqueued scenes leave the selection.
      for (const order of [1, 2, 3])
        await waitFor(() =>
          expect(
            within(launchReview()).getByRole('article', { name: `Cảnh ${String(order)}` }),
          ).toHaveTextContent(`Đã xếp hàng #job_scene_${String(order)}`),
        );
      for (const order of [1, 2, 3]) expect(checkbox(order)).not.toBeChecked();
      expect(screen.queryByText(/Đã chọn/u)).not.toBeInTheDocument();
    });

    it('one_scene_failure_does_not_stop_others', async () => {
      let attempt = 0;
      const rig = launchRig({
        enqueue: async (input) => {
          attempt += 1;
          if (input.studioTarget.sceneOrder === 2 && attempt === 2)
            throw new BrowserApplicationError(
              'LIVE_APPROVAL_SNAPSHOT_MISMATCH',
              false,
              'Không khớp với yêu cầu đã duyệt',
            );
          return queuedJob(`job_scene_${String(input.studioTarget.sceneOrder)}`);
        },
      });
      render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
      await openCreate();
      const review = await tickAndReview([1, 2, 3]);
      fireEvent.click(within(review).getByRole('button', { name: 'Xác nhận và tạo 3 shot' }));
      await waitFor(() => expect(rig.enqueue).toHaveBeenCalledTimes(3));
      const scene = (order: number) =>
        within(launchReview()).getByRole('article', { name: `Cảnh ${String(order)}` });
      await waitFor(() => expect(scene(3)).toHaveTextContent('Đã xếp hàng #job_scene_3'));
      expect(scene(1)).toHaveTextContent('Đã xếp hàng #job_scene_1');
      expect(within(scene(2)).getByRole('alert')).toHaveTextContent(
        'Lỗi: Không khớp với yêu cầu đã duyệt',
      );
      expect(within(scene(2)).getByText('LIVE_APPROVAL_SNAPSHOT_MISMATCH')).toBeInTheDocument();
      expect(enqueued(rig.enqueue).map((job) => job.studioTarget.sceneOrder)).toEqual([1, 2, 3]);
      // Scene 2 stays selected; 1 and 3 do not.
      await waitFor(() => expect(checkbox(1)).not.toBeChecked());
      expect(checkbox(2)).toBeChecked();
      expect(checkbox(3)).not.toBeChecked();
      // A re-attempt covers only the failed scene, with a new approval and a new id.
      const firstIds = enqueued(rig.enqueue).map((job) => job.clientRequestId);
      fireEvent.click(
        within(launchReview()).getByRole('button', { name: 'Xác nhận và tạo 1 shot' }),
      );
      await waitFor(() => expect(rig.enqueue).toHaveBeenCalledTimes(4));
      const retried = enqueued(rig.enqueue)[3]!;
      expect(retried.studioTarget.sceneOrder).toBe(2);
      expect(retried.approvalRequestId).toBe('approval_launch_4');
      expect(firstIds).not.toContain(retried.clientRequestId);
      expect(rig.prepare).toHaveBeenCalledTimes(4);
      await waitFor(() => expect(scene(2)).toHaveTextContent('Đã xếp hàng #job_scene_2'));
    });

    it('double_click_does_not_double_enqueue', async () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const rig = launchRig({
        drafts: { 1: baseConfiguration, 2: baseConfiguration },
        enqueue: async (input) => {
          await gate;
          return queuedJob(`job_scene_${String(input.studioTarget.sceneOrder)}`);
        },
      });
      render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
      await openCreate();
      const review = await tickAndReview([1, 2]);
      const confirm = within(review).getByRole('button', { name: 'Xác nhận và tạo 2 shot' });
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      await waitFor(() => expect(rig.enqueue).toHaveBeenCalledTimes(1));
      expect(confirm).toBeDisabled();
      fireEvent.click(confirm);
      await act(async () => {
        release();
        await gate;
      });
      await waitFor(() =>
        expect(within(launchReview()).getAllByText(/Đã xếp hàng #/u)).toHaveLength(2),
      );
      expect(rig.prepare).toHaveBeenCalledTimes(2);
      expect(rig.decide).toHaveBeenCalledTimes(2);
      expect(rig.enqueue).toHaveBeenCalledTimes(2);
    });

    it('per_action_presence_blocks_multi_but_not_single', async () => {
      const rig = launchRig({ presence: 'per_action' });
      render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
      await openCreate();
      // Said before the second scene is ticked.
      await waitFor(() => expect(checkbox(1)).toBeEnabled());
      fireEvent.click(checkbox(1));
      expect(
        screen.getByText('Mở khoá phiên xác nhận để tạo nhiều cảnh một lần.'),
      ).toBeInTheDocument();
      fireEvent.click(checkbox(2));
      fireEvent.click(screen.getByRole('button', { name: 'Xem lại & tạo 2 shot' }));
      const review = await screen.findByRole('region', { name: 'Xem lại các cảnh sẽ tạo' });
      // Two scenes would need two codes, so one confirmation would not be real: refused, with the
      // existing unlock control beside the reason.
      expect(within(review).getByRole('button', { name: 'Xác nhận và tạo 2 shot' })).toBeDisabled();
      expect(
        within(review).getByText('Mở khoá phiên xác nhận để tạo nhiều cảnh một lần.'),
      ).toBeInTheDocument();
      expect(within(review).getByRole('button', { name: 'Mở khoá' })).toBeInTheDocument();
      expect(rig.prepare).not.toHaveBeenCalled();

      // One scene works exactly as the single path does: a code is asked for, then confirmed.
      fireEvent.click(checkbox(2));
      fireEvent.click(screen.getByRole('button', { name: 'Xem lại & tạo 1 shot' }));
      const single = await screen.findByRole('region', { name: 'Xem lại các cảnh sẽ tạo' });
      fireEvent.click(within(single).getByRole('button', { name: 'Yêu cầu mã xác nhận' }));
      fireEvent.change(await within(single).findByLabelText('Mã hiện diện từ terminal runtime'), {
        target: { value: '123456' },
      });
      fireEvent.click(within(single).getByRole('button', { name: 'Xác nhận và bắt đầu' }));
      await waitFor(() => expect(rig.enqueue).toHaveBeenCalledTimes(1));
      expect(rig.decide).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'approval_launch_1',
          presence: { proofId: 'proof_approval_launch_1', code: '123456' },
        }),
      );
      expect(enqueued(rig.enqueue)[0]!.studioTarget.sceneOrder).toBe(1);
    });

    it('names every multi-scene launch string in both languages, in plain Vietnamese', () => {
      const keys = (Object.keys(studioMessages.vi) as Array<keyof typeof studioMessages.vi>).filter(
        (key) => key.startsWith('create.launch.') || key === 'create.subtitleLaunch',
      );
      expect(keys.length).toBeGreaterThanOrEqual(30);
      for (const key of keys) {
        expect(studioMessages.en[key], key).toBeTruthy();
        expect(studioMessages.vi[key], key).not.toBe(studioMessages.en[key]);
        // No English jargon in the Vietnamese copy (§2.5).
        expect(studioMessages.vi[key], key).not.toMatch(
          /\b(job|jobs|batch|session|preflight|review|queue|queued|launch|prompt|provider|model|error)\b/iu,
        );
      }
      expect(studioMessages.vi['create.launch.selected']).toBe('Đã chọn {{count}} cảnh');
      expect(studioMessages.vi['create.launch.review']).toBe('Xem lại & tạo {{count}} cảnh');
      expect(studioMessages.vi['create.launch.clear']).toBe('Bỏ chọn');
      expect(studioMessages.vi['create.launch.block.notSaved']).toBe('Chưa lưu cấu hình');
      expect(studioMessages.vi['create.launch.block.dirty']).toBe('Có thay đổi chưa lưu');
      expect(studioMessages.vi['create.launch.block.frameChoice']).toBe('Cần chọn khung hình');
      expect(studioMessages.vi['create.launch.block.invalid']).toBe(
        'Cấu hình chưa hợp lệ: {{reasons}}',
      );
      expect(studioMessages.vi['create.launch.concurrency']).toBe(
        'Chạy tối đa {{count}} việc cùng lúc; các việc còn lại sẽ chờ.',
      );
      expect(studioMessages.vi['create.launch.presenceNeeded']).toBe(
        'Mở khoá phiên xác nhận để tạo nhiều cảnh một lần.',
      );
      expect(studioMessages.en['create.launch.presenceNeeded']).toBe(
        'Unlock a confirmation session to create several scenes at once.',
      );
    });

    /* --------------------------------------------------------------------------------------------
     * M06-2b — scene shots in Kịch bản, Khung hình cảnh and Tạo (design §1.6, §1.8 "M06-2b";
     * Amendment A02 §4 D7). Built on the launch rig so Tạo's eligibility is the real one; a small
     * stateful store behind it makes every shot write change what the next refresh reads.
     * ------------------------------------------------------------------------------------------ */
    describe('M06-2b scene shots', () => {
      const shotView = (
        overrides: Partial<StudioShotView> & { shotId: string },
      ): StudioShotView => ({
        contentId: launchContent.id,
        sceneOrder: 1,
        shotOrder: 1,
        isPrimary: false,
        archived: false,
        archivedAt: null,
        durationSeconds: 8,
        visualDescription: '',
        camera: '',
        dialogue: '',
        voiceOver: '',
        onScreenText: '',
        storyboardPrompt: '',
        generationNotes: '',
        durationCompatibility: 'compatible',
        revision: 1,
        contentRevision: 1,
        createdAt: project.createdAt,
        updatedAt: project.createdAt,
        storyboardFrame: null,
        hasHistory: false,
        ...overrides,
      });
      const frameOn = (assetId: string) => ({
        assetId,
        providerId: 'google_flow',
        model: 'Nano Banana Pro',
        createdAt: project.createdAt,
        chosenBy: 'person' as const,
        jobId: `job_${assetId}`,
      });
      /** Scene 1 as an explicit scene: the primary (with the scene's frame) and a second shot. */
      const twoShots = () => [
        shotView({
          shotId: 'shot_primary',
          shotOrder: 1,
          isPrimary: true,
          visualDescription: 'Toàn cảnh con đường ven biển',
          generationNotes: 'Giữ khuôn mặt',
          storyboardFrame: launchContent.sceneDetails['1'].storyboardFrame,
          hasHistory: true,
        }),
        shotView({
          shotId: 'shot_second',
          shotOrder: 2,
          visualDescription: 'Cận cảnh Tiểu Hoa quay đầu',
        }),
      ];

      /** The launch rig with a stateful content item whose scene 1 shots the shot writers move. */
      function shotRig(
        options: {
          shots?: StudioShotView[];
          shotDrafts?: Record<string, LaunchConfiguration>;
          save?: (input: unknown) => Promise<unknown>;
        } = {},
      ) {
        const rig = launchRig();
        let sceneOneShots = options.shots;
        const contentNow = () => ({
          ...launchContent,
          sceneDetails: {
            ...launchContent.sceneDetails,
            '1': {
              ...launchContent.sceneDetails['1'],
              ...(sceneOneShots ? { shots: sceneOneShots } : {}),
            },
          },
        });
        const active = () =>
          (sceneOneShots ?? [])
            .filter((shot) => !shot.archived)
            .sort((left, right) => (left.shotOrder ?? 0) - (right.shotOrder ?? 0));
        const renumber = (ordered: StudioShotView[], rest: StudioShotView[]) => {
          sceneOneShots = [
            ...ordered.map((shot, index) => ({ ...shot, shotOrder: index + 1 })),
            ...rest,
          ];
        };
        const result = (outcome: string, shotId: string | null) => ({
          contractVersion: 1 as const,
          contentId: launchContent.id,
          sceneOrder: 1,
          outcome,
          shotId,
          shots: sceneOneShots ?? [],
        });
        const save = vi.fn(
          options.save ??
            (async (input: unknown) => {
              const request = input as {
                shotId?: string;
                fields: Partial<StudioShotView>;
              };
              if (!request.shotId) {
                if (!sceneOneShots) {
                  // Materialization: the implicit shot becomes the primary, keeping the scene's frame.
                  const scene = launchScript.scenes[0]!;
                  const detail = launchContent.sceneDetails['1'];
                  sceneOneShots = [
                    shotView({
                      shotId: 'shot_primary',
                      isPrimary: true,
                      visualDescription: scene.description,
                      generationNotes: detail.generationNotes,
                      storyboardFrame: detail.storyboardFrame,
                      hasHistory: detail.storyboardFrame !== null,
                    }),
                  ];
                }
                const created = shotView({
                  shotId: `shot_added_${String(sceneOneShots.length + 1)}`,
                  shotOrder: active().length + 1,
                  ...request.fields,
                });
                sceneOneShots = [...sceneOneShots, created];
                return result('created', created.shotId);
              }
              sceneOneShots = (sceneOneShots ?? []).map((shot) =>
                shot.shotId === request.shotId
                  ? { ...shot, ...request.fields, revision: shot.revision + 1 }
                  : shot,
              );
              return result('updated', request.shotId);
            }),
        );
        const reorder = vi.fn(async (input: unknown) => {
          const ids = (input as { shotIds: string[] }).shotIds;
          renumber(
            ids.map((id) => active().find((shot) => shot.shotId === id)!),
            (sceneOneShots ?? []).filter((shot) => shot.archived),
          );
          return result('reordered', null);
        });
        const remove = vi.fn(async (input: unknown) => {
          const { shotId } = input as { shotId: string };
          const shot = active().find((item) => item.shotId === shotId)!;
          const archives = shot.isPrimary || shot.hasHistory === true;
          renumber(
            active().filter((item) => item.shotId !== shotId),
            [
              ...(sceneOneShots ?? []).filter((item) => item.archived),
              ...(archives
                ? [{ ...shot, archived: true, archivedAt: project.createdAt, shotOrder: null }]
                : []),
            ],
          );
          return result(archives ? 'archived' : 'deleted', shotId);
        });
        const restore = vi.fn(async (input: unknown) => {
          const { shotId } = input as { shotId: string };
          const shot = (sceneOneShots ?? []).find((item) => item.shotId === shotId)!;
          renumber(
            [...active(), { ...shot, archived: false, archivedAt: null }],
            (sceneOneShots ?? []).filter((item) => item.archived && item.shotId !== shotId),
          );
          return result('restored', shotId);
        });
        const implicitSave = vi.fn(async (input: unknown) => ({
          contractVersion: 1 as const,
          contentId: launchContent.id,
          sceneOrder: (input as { sceneOrder: number }).sceneOrder,
          scriptRevision: 2,
        }));
        const sceneDraftGet = rig.browser.studioGenerationDraftGet;
        const draftGet = vi.fn(async (key: StudioDraftKey) => {
          if (key.shotId === undefined) return sceneDraftGet(key);
          const configuration = options.shotDrafts?.[key.shotId];
          return configuration
            ? {
                ...savedDraft(key.sceneOrder, configuration),
                targetKind: key.targetKind,
                shotId: key.shotId,
              }
            : null;
        });
        Object.assign(rig.browser, {
          studioManagedAssetUrl: vi.fn(mockedAssetUrl),
          studioContentsList: vi.fn(async () => [contentNow()]),
          studioContentsGet: vi.fn(async () => contentNow()),
          studioShotSave: save,
          studioShotReorder: reorder,
          studioShotRemove: remove,
          studioShotRestore: restore,
          studioImplicitShotSave: implicitSave,
          studioGenerationDraftGet: draftGet,
        });
        return { ...rig, save, reorder, remove, restore, implicitSave, draftGet };
      }

      async function openScript() {
        fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Mở nội dung' }));
        await screen.findByRole('heading', { name: 'Kịch bản theo từng cảnh' });
      }
      const tab = (name: 'Kịch bản' | 'Storyboard' | 'Tạo' | 'Kết quả') =>
        fireEvent.click(screen.getByRole('button', { name }));
      const shotList = (scene: number) =>
        screen.getByRole('list', { name: `Các shot của cảnh ${String(scene)}` });
      const rowTexts = (scene: number) =>
        within(shotList(scene))
          .getAllByRole('button')
          .map((row) => row.textContent);
      const openRow = (scene: number, shot: number) =>
        fireEvent.click(
          within(shotList(scene)).getByRole('button', {
            name: new RegExp(`^Shot ${String(shot)}`, 'u'),
          }),
        );
      const panel = (scene: number, shot: number) =>
        screen.getByRole('region', { name: `Cảnh ${String(scene)} · Shot ${String(shot)}` });
      const description = (scene: number, shot: number) =>
        within(panel(scene, shot)).getByLabelText<HTMLTextAreaElement>('Mô tả hình ảnh của shot');
      const type = (scene: number, shot: number, value: string) =>
        fireEvent.change(description(scene, shot), { target: { value } });
      const mockedAssetUrl = (assetId: string) => `/__echoo/ui/assets/${assetId}`;
      const D7 = 'Shot có thay đổi chưa lưu ở Kịch bản — lưu hoặc bỏ thay đổi trước khi tạo.';

      // --------------------------------------------------------------------------- Kịch bản

      it('a legacy scene shows no shot row until a shot is added', async () => {
        const rig = shotRig();
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        // Today's look: a visual description and a character per scene, no shot level.
        expect(
          screen
            .getAllByLabelText('Mô tả hình ảnh')
            .map((field) => (field as HTMLTextAreaElement).value),
        ).toEqual(['Cảnh một', 'Cảnh hai', 'Cảnh ba']);
        expect(screen.queryByRole('list', { name: /Các shot của cảnh/u })).not.toBeInTheDocument();
        expect(screen.queryByRole('region', { name: /· Shot/u })).not.toBeInTheDocument();
        // Opening the implicit shot's details does not materialize anything.
        fireEvent.click(screen.getByRole('button', { name: 'Sửa chi tiết cảnh 1' }));
        expect(
          within(panel(1, 1)).getByText('Cảnh một shot — mô tả hình ảnh cũng là mô tả cảnh.'),
        ).toBeInTheDocument();
        expect(description(1, 1)).toHaveValue('Cảnh một');
        expect(screen.queryByRole('list', { name: /Các shot của cảnh/u })).not.toBeInTheDocument();
        // A new shot is a form until it is saved: still no shot row, and nothing written.
        fireEvent.click(screen.getByRole('button', { name: 'Thêm shot cho cảnh 1' }));
        expect(panel(1, 2)).toBeInTheDocument();
        expect(screen.queryByRole('list', { name: /Các shot của cảnh/u })).not.toBeInTheDocument();
        expect(rig.save).not.toHaveBeenCalled();
        expect(rig.implicitSave).not.toHaveBeenCalled();
      });

      it("adding a shot to a legacy scene shows Shot 1 and Shot 2, and Shot 1 keeps the scene's frame and draft", async () => {
        const rig = shotRig({ shotDrafts: {} });
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        fireEvent.click(screen.getByRole('button', { name: 'Thêm shot cho cảnh 1' }));
        type(1, 2, 'Cận cảnh Tiểu Hoa mỉm cười');
        fireEvent.click(within(panel(1, 2)).getByRole('button', { name: 'Lưu shot' }));
        await waitFor(() => expect(rig.save).toHaveBeenCalledOnce());
        // The store's own writer, with no shot id: on a scene with no shot rows it materializes.
        expect(rig.save.mock.calls[0]?.[0]).toEqual({
          contentId: launchContent.id,
          sceneOrder: 1,
          fields: {
            visualDescription: 'Cận cảnh Tiểu Hoa mỉm cười',
            durationSeconds: 8,
            camera: '',
            dialogue: '',
            voiceOver: '',
            onScreenText: '',
            storyboardPrompt: '',
            generationNotes: '',
          },
        });
        await waitFor(() =>
          expect(rowTexts(1)).toEqual([
            'Shot 1Cảnh một8 giâyCó khung hình',
            'Shot 2Cận cảnh Tiểu Hoa mỉm cười8 giâyChưa có khung hình',
          ]),
        );
        // The panel follows the new shot, and Shot 1 is the primary.
        expect(panel(1, 2)).toBeInTheDocument();
        openRow(1, 1);
        expect(within(panel(1, 1)).getByText('Shot gốc')).toBeInTheDocument();
        // Storyboard (M06-2c1 board): Shot 1 owns the scene's old frame; its draft is the scene's
        // draft row.
        rig.draftGet.mockClear();
        tab('Storyboard');
        const shotOne = await screen.findByRole('article', { name: 'Cảnh 1 · Shot 1' });
        expect(within(shotOne).getByRole('img', { name: 'Cảnh 1 · Shot 1' })).toHaveAttribute(
          'src',
          mockedAssetUrl(launchStoryboardAsset.id),
        );
        const shotTwo = screen.getByRole('article', { name: 'Cảnh 1 · Shot 2' });
        expect(within(shotTwo).getByText('Chưa có khung hình')).toBeInTheDocument();
        await waitFor(() =>
          expect(rig.draftGet).toHaveBeenCalledWith({
            contentId: launchContent.id,
            sceneOrder: 1,
            targetKind: 'storyboard',
          }),
        );
        await waitFor(() =>
          expect(rig.draftGet).toHaveBeenCalledWith({
            contentId: launchContent.id,
            sceneOrder: 1,
            targetKind: 'storyboard',
            shotId: 'shot_added_2',
          }),
        );
        // No draft read ever names the primary by id: its draft is the scene row.
        expect(rig.draftGet.mock.calls.some(([key]) => key.shotId === 'shot_primary')).toBe(false);
      });

      it('unsaved shot edits survive switching shot, scene and tab', async () => {
        const rig = shotRig({ shots: twoShots() });
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        openRow(1, 2);
        type(1, 2, 'Cận cảnh, đang sửa');
        expect(within(panel(1, 2)).getByText('● Có thay đổi chưa lưu')).toBeInTheDocument();
        // Another shot: the edit stays on its own row, and nothing is saved or discarded.
        openRow(1, 1);
        expect(description(1, 1)).toHaveValue('Toàn cảnh con đường ven biển');
        expect(rowTexts(1)[1]).toBe('Shot 2Cận cảnh, đang sửa8 giây● Chưa lưu');
        // Another scene.
        fireEvent.click(screen.getByRole('button', { name: 'Sửa chi tiết cảnh 2' }));
        expect(description(2, 1)).toHaveValue('Cảnh hai');
        // Another tab, and back.
        tab('Tạo');
        await screen.findByRole('heading', { name: /^Tạo video ·/u });
        tab('Kịch bản');
        await screen.findByRole('heading', { name: 'Kịch bản theo từng cảnh' });
        // The panel that was open is still open, and the edit is still there.
        expect(description(2, 1)).toHaveValue('Cảnh hai');
        openRow(1, 2);
        expect(description(1, 2)).toHaveValue('Cận cảnh, đang sửa');
        expect(rig.save).not.toHaveBeenCalled();
        expect(rig.implicitSave).not.toHaveBeenCalled();
      });

      it('discard restores only that shot', async () => {
        const rig = shotRig({ shots: twoShots() });
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        openRow(1, 1);
        type(1, 1, 'Shot 1 đang sửa');
        openRow(1, 2);
        type(1, 2, 'Shot 2 đang sửa');
        fireEvent.click(within(panel(1, 2)).getByRole('button', { name: 'Bỏ thay đổi' }));
        expect(description(1, 2)).toHaveValue('Cận cảnh Tiểu Hoa quay đầu');
        expect(within(panel(1, 2)).getByRole('button', { name: 'Bỏ thay đổi' })).toBeDisabled();
        expect(rowTexts(1)).toEqual([
          'Shot 1Shot 1 đang sửa8 giây● Chưa lưu',
          'Shot 2Cận cảnh Tiểu Hoa quay đầu8 giâyChưa có khung hình',
        ]);
        openRow(1, 1);
        expect(description(1, 1)).toHaveValue('Shot 1 đang sửa');
        expect(rig.save).not.toHaveBeenCalled();
      });

      it('leaving the content with unsaved shots asks first', async () => {
        const rig = shotRig({ shots: twoShots() });
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        // Nothing unsaved: the window close is not intercepted.
        const quiet = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(quiet);
        expect(quiet.defaultPrevented).toBe(false);
        openRow(1, 2);
        type(1, 2, 'Chưa lưu');
        // The window close asks through the browser's own prompt.
        const closing = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(closing);
        expect(closing.defaultPrevented).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: /Về danh sách nội dung/u }));
        const ask = screen.getByRole('alertdialog', { name: 'Còn 1 shot chưa lưu.' });
        fireEvent.click(within(ask).getByRole('button', { name: 'Ở lại' }));
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
        expect(description(1, 2)).toHaveValue('Chưa lưu');
        fireEvent.click(screen.getByRole('button', { name: /Về danh sách nội dung/u }));
        fireEvent.click(
          within(screen.getByRole('alertdialog')).getByRole('button', {
            name: 'Bỏ thay đổi và rời',
          }),
        );
        expect(await screen.findByRole('button', { name: 'Mở nội dung' })).toBeInTheDocument();
        expect(
          screen.queryByRole('heading', { name: 'Kịch bản theo từng cảnh' }),
        ).not.toBeInTheDocument();
        expect(rig.save).not.toHaveBeenCalled();
        const after = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(after);
        expect(after.defaultPrevented).toBe(false);
      });

      it('a revision conflict keeps typed values', async () => {
        const rig = shotRig({
          shots: twoShots(),
          save: async () => {
            throw new BrowserApplicationError(
              'STUDIO_SHOT_REVISION_CONFLICT',
              false,
              'Shot đã được thay đổi ở nơi khác. Tải lại bản đã lưu?',
            );
          },
        });
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        openRow(1, 2);
        type(1, 2, 'Bản của tôi');
        fireEvent.change(within(panel(1, 2)).getByLabelText('Góc máy & chuyển động'), {
          target: { value: 'Tracking nhẹ' },
        });
        fireEvent.click(within(panel(1, 2)).getByRole('button', { name: 'Lưu shot' }));
        await waitFor(() => expect(rig.save).toHaveBeenCalledOnce());
        expect(rig.save.mock.calls[0]?.[0]).toMatchObject({
          shotId: 'shot_second',
          expectedRevision: 1,
          fields: { visualDescription: 'Bản của tôi', camera: 'Tracking nhẹ' },
        });
        const conflict = await within(panel(1, 2)).findByRole('alert');
        expect(conflict).toHaveTextContent('Shot đã được thay đổi ở nơi khác. Tải lại bản đã lưu?');
        expect(description(1, 2)).toHaveValue('Bản của tôi');
        expect(within(panel(1, 2)).getByLabelText('Góc máy & chuyển động')).toHaveValue(
          'Tracking nhẹ',
        );
        expect(rowTexts(1)[1]).toContain('● Chưa lưu');
        // Reloading the saved version is the person's choice, and it is that shot only.
        fireEvent.click(within(panel(1, 2)).getByRole('button', { name: 'Tải lại bản đã lưu' }));
        expect(description(1, 2)).toHaveValue('Cận cảnh Tiểu Hoa quay đầu');
      });

      it('the panel names Cảnh N · Shot M and separates scene and shot data', async () => {
        const rig = shotRig({ shots: twoShots() });
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        openRow(1, 2);
        const opened = panel(1, 2);
        expect(
          within(opened).getByRole('heading', { name: 'Cảnh 1 · Shot 2' }),
        ).toBeInTheDocument();
        const sceneData = within(opened).getByRole('region', {
          name: 'Dữ liệu cảnh (dùng chung cho mọi shot)',
        });
        expect(sceneData).toHaveTextContent('Câu chuyện: Cảnh một');
        expect(sceneData).toHaveTextContent('Nhân vật: Tiểu Hoa');
        // Scene data is read-only here: it is edited in the list.
        expect(within(sceneData).queryAllByRole('textbox')).toEqual([]);
        const shotData = within(opened).getByRole('region', {
          name: 'Dữ liệu shot (dùng để tạo ảnh/video)',
        });
        expect(
          within(shotData)
            .getAllByRole('textbox')
            .map((field) => field.closest('label')?.firstChild?.textContent),
        ).toEqual([
          'Mô tả hình ảnh của shot',
          'Góc máy & chuyển động',
          'Lời thoại',
          'Lời dẫn',
          'Chữ trên màn hình',
          'Prompt khung hình',
          'Ghi chú khi tạo',
        ]);
        expect(within(shotData).getByLabelText('Thời lượng (giây)')).toHaveValue(8);
        expect(within(opened).queryByText('Shot gốc')).not.toBeInTheDocument();
        // The story stays visible at scene level in the list.
        expect(screen.getByLabelText('Câu chuyện')).toHaveValue('Cảnh một');
        openRow(1, 1);
        expect(within(panel(1, 1)).getByText('Shot gốc')).toBeInTheDocument();
      });

      it("a reorder in Kịch bản keeps each shot's draft and frame (UI)", async () => {
        const shots = twoShots().map((shot) =>
          shot.shotId === 'shot_second'
            ? { ...shot, storyboardFrame: frameOn('asset_second_frame') }
            : shot,
        );
        const rig = shotRig({
          shots,
          shotDrafts: { shot_second: { ...baseConfiguration, model: 'Nano Banana 2' } },
        });
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        openRow(1, 1);
        fireEvent.click(within(panel(1, 1)).getByRole('button', { name: '↓ Xuống' }));
        await waitFor(() =>
          expect(rig.reorder).toHaveBeenCalledWith({
            contentId: launchContent.id,
            sceneOrder: 1,
            shotIds: ['shot_second', 'shot_primary'],
          }),
        );
        await waitFor(() =>
          expect(rowTexts(1)).toEqual([
            'Shot 1Cận cảnh Tiểu Hoa quay đầu8 giâyCó khung hình',
            'Shot 2Toàn cảnh con đường ven biển8 giâyCó khung hình',
          ]),
        );
        // The panel stays on the shot that moved, under its new label.
        expect(within(panel(1, 2)).getByText('Shot gốc')).toBeInTheDocument();
        tab('Storyboard');
        const first = await screen.findByRole('article', { name: 'Cảnh 1 · Shot 1' });
        const second = screen.getByRole('article', { name: 'Cảnh 1 · Shot 2' });
        const source = (region: HTMLElement, owner: string) =>
          within(region).getByRole('img', { name: owner }).getAttribute('src');
        expect(source(first, 'Cảnh 1 · Shot 1')).toBe(mockedAssetUrl('asset_second_frame'));
        expect(source(second, 'Cảnh 1 · Shot 2')).toBe(mockedAssetUrl(launchStoryboardAsset.id));
        // The draft is read by the shot's id and opens on that shot, wherever it sits.
        fireEvent.click(within(first).getByRole('button', { name: 'Mở Cảnh 1 · Shot 1' }));
        const detail = screen.getByRole('region', { name: 'Cảnh 1 · Shot 1' });
        await waitFor(() =>
          expect(within(detail).getByRole('combobox', { name: 'Mô hình' })).toHaveValue(
            'Nano Banana 2',
          ),
        );
        // The primary, now Shot 2, reads the scene's own draft row — never Shot 1's.
        fireEvent.click(within(second).getByRole('button', { name: 'Mở Cảnh 1 · Shot 2' }));
        expect(screen.queryByRole('region', { name: 'Cảnh 1 · Shot 1' })).not.toBeInTheDocument();
        const other = screen.getByRole('region', { name: 'Cảnh 1 · Shot 2' });
        await waitFor(() =>
          expect(within(other).getByRole('combobox', { name: 'Mô hình' })).toHaveValue(
            baseConfiguration.model,
          ),
        );
        expect(rig.draftGet.mock.calls.some(([key]) => key.shotId === 'shot_primary')).toBe(false);
      });

      it('remove reads Lưu trữ when the shot has history', async () => {
        const shots = [
          ...twoShots().map((shot) =>
            shot.shotId === 'shot_second' ? { ...shot, hasHistory: true } : shot,
          ),
          shotView({ shotId: 'shot_third', shotOrder: 3, visualDescription: 'Đi xa dần' }),
        ];
        const rig = shotRig({ shots });
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        openRow(1, 2);
        const archive = within(panel(1, 2)).getByRole('button', { name: 'Lưu trữ shot' });
        expect(
          within(panel(1, 2)).queryByRole('button', { name: 'Xoá shot' }),
        ).not.toBeInTheDocument();
        expect(archive).toHaveAccessibleDescription(
          'Shot đã có kết quả nên sẽ được lưu trữ, không xoá. Lịch sử vẫn ở Kết quả.',
        );
        openRow(1, 3);
        expect(within(panel(1, 3)).getByRole('button', { name: 'Xoá shot' })).toBeEnabled();
        fireEvent.click(within(panel(1, 2 + 1)).getByRole('button', { name: 'Xoá shot' }));
        await waitFor(() =>
          expect(rig.remove).toHaveBeenCalledWith({
            contentId: launchContent.id,
            sceneOrder: 1,
            shotId: 'shot_third',
            expectedRevision: 1,
          }),
        );
        await waitFor(() => expect(rowTexts(1)).toHaveLength(2));
        openRow(1, 2);
        fireEvent.click(within(panel(1, 2)).getByRole('button', { name: 'Lưu trữ shot' }));
        await waitFor(() => expect(rig.remove).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(rowTexts(1)).toHaveLength(1));
        // Archived, not deleted: it waits in its own group, with its history, until restored.
        expect(screen.getByText('Đã lưu trữ (1)')).toBeInTheDocument();
      });

      it('a primary without history can be archived when another active shot remains', async () => {
        const shots = twoShots().map((shot) =>
          shot.isPrimary ? { ...shot, hasHistory: false, storyboardFrame: null } : shot,
        );
        const rig = shotRig({ shots });
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        openRow(1, 1);
        const archive = within(panel(1, 1)).getByRole('button', { name: 'Lưu trữ shot' });
        expect(archive).toBeEnabled();
        expect(archive).toHaveAccessibleDescription(
          'Shot gốc giữ dữ liệu cũ của cảnh nên chỉ được lưu trữ, không xoá. Khôi phục sẽ đưa lại tất cả.',
        );
        fireEvent.click(archive);
        await waitFor(() =>
          expect(rig.remove).toHaveBeenCalledWith({
            contentId: launchContent.id,
            sceneOrder: 1,
            shotId: 'shot_primary',
            expectedRevision: 1,
          }),
        );
        await waitFor(() =>
          expect(rowTexts(1)).toEqual(['Shot 1Cận cảnh Tiểu Hoa quay đầu8 giâyChưa có khung hình']),
        );
        // The last active shot cannot be removed, and says why.
        openRow(1, 1);
        const last = within(panel(1, 1)).getByRole('button', { name: 'Xoá shot' });
        expect(last).toBeDisabled();
        expect(last).toHaveAccessibleDescription('Cảnh phải còn ít nhất một shot.');
        // Restore brings the primary back to the end of the list.
        fireEvent.click(screen.getByText('Đã lưu trữ (1)'));
        fireEvent.click(screen.getByRole('button', { name: 'Khôi phục' }));
        await waitFor(() => expect(rig.restore).toHaveBeenCalledOnce());
        await waitFor(() =>
          expect(rowTexts(1)).toEqual([
            'Shot 1Cận cảnh Tiểu Hoa quay đầu8 giâyChưa có khung hình',
            'Shot 2Toàn cảnh con đường ven biển8 giâyChưa có khung hình',
          ]),
        );
      });

      // -------------------------------------------------------------------------------- D7

      it('an unsaved primary-shot edit blocks only that scene row in Tạo', async () => {
        const rig = shotRig({ shots: twoShots() });
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        openRow(1, 1);
        type(1, 1, 'Văn bản mới chưa lưu');
        // The person moves on to another shot; the primary's edit still blocks its scene.
        openRow(1, 2);
        tab('Tạo');
        await waitFor(() => expect(checkbox(2)).toBeEnabled());
        expect(
          screen.getByRole<HTMLInputElement>('checkbox', { name: 'Chọn Cảnh 1 · Shot 1 để tạo' }),
        ).toBeDisabled();
        expect(
          document.getElementById(
            screen
              .getByRole('checkbox', { name: 'Chọn Cảnh 1 · Shot 1 để tạo' })
              .getAttribute('aria-describedby') ?? '',
          )?.textContent ?? '',
        ).toBe(D7);
        expect(checkbox(3)).toBeEnabled();
        expect(reasonFor(2)).toBe('');
        // The open form of that scene refuses its review too, with the same reason.
        openScene(0);
        const section = document.querySelector<HTMLElement>(
          '.production-detail[data-scene-order="1"]',
        )!;
        await waitFor(() =>
          expect(
            within(section).getByRole('button', { name: /^(Xem xác nhận|Xem lại & tạo)$/u }),
          ).toBeDisabled(),
        );
        expect(within(section).getAllByText(D7).length).toBeGreaterThan(0);
        expect(rig.prepare).not.toHaveBeenCalled();
        expect(rig.enqueue).not.toHaveBeenCalled();
      });

      it('the multi-scene checkbox skips a scene with unsaved shot edits', async () => {
        const rig = shotRig({ shots: twoShots() });
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        openRow(1, 1);
        type(1, 1, 'Chưa lưu');
        tab('Tạo');
        await waitFor(() => expect(checkbox(2)).toBeEnabled());
        fireEvent.click(
          screen
            .getByRole<HTMLInputElement>('checkbox', { name: 'Chọn Cảnh 1 · Shot 1 để tạo' })
            .closest('label')!,
        );
        expect(
          screen.getByRole<HTMLInputElement>('checkbox', { name: 'Chọn Cảnh 1 · Shot 1 để tạo' }),
        ).not.toBeChecked();
        const review = await tickAndReview([2, 3]);
        expect(
          [...review.querySelectorAll('.create-launch-scene')].map((entry) =>
            entry.getAttribute('data-scene-order'),
          ),
        ).toEqual(['2', '3']);
      });

      it('save or discard re-enables it', async () => {
        const rig = shotRig({ shots: twoShots() });
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        openRow(1, 1);
        type(1, 1, 'Chưa lưu');
        tab('Tạo');
        await waitFor(() =>
          expect(
            document.getElementById(
              screen
                .getByRole('checkbox', { name: 'Chọn Cảnh 1 · Shot 1 để tạo' })
                .getAttribute('aria-describedby') ?? '',
            )?.textContent ?? '',
          ).toBe(D7),
        );
        // Discard.
        tab('Kịch bản');
        await screen.findByRole('heading', { name: 'Kịch bản theo từng cảnh' });
        fireEvent.click(within(panel(1, 1)).getByRole('button', { name: 'Bỏ thay đổi' }));
        tab('Tạo');
        await waitFor(() =>
          expect(
            screen.getByRole<HTMLInputElement>('checkbox', { name: 'Chọn Cảnh 1 · Shot 1 để tạo' }),
          ).toBeEnabled(),
        );
        expect(
          document.getElementById(
            screen
              .getByRole('checkbox', { name: 'Chọn Cảnh 1 · Shot 1 để tạo' })
              .getAttribute('aria-describedby') ?? '',
          )?.textContent ?? '',
        ).toBe('');
        // Edit again, then save.
        tab('Kịch bản');
        await screen.findByRole('heading', { name: 'Kịch bản theo từng cảnh' });
        type(1, 1, 'Đã lưu rồi');
        tab('Tạo');
        await waitFor(() =>
          expect(
            document.getElementById(
              screen
                .getByRole('checkbox', { name: 'Chọn Cảnh 1 · Shot 1 để tạo' })
                .getAttribute('aria-describedby') ?? '',
            )?.textContent ?? '',
          ).toBe(D7),
        );
        tab('Kịch bản');
        await screen.findByRole('heading', { name: 'Kịch bản theo từng cảnh' });
        fireEvent.click(within(panel(1, 1)).getByRole('button', { name: 'Lưu shot' }));
        await waitFor(() => expect(rig.save).toHaveBeenCalledOnce());
        await waitFor(() => expect(rowTexts(1)[0]).toBe('Shot 1Đã lưu rồi8 giâyCó khung hình'));
        tab('Tạo');
        await waitFor(() =>
          expect(
            screen.getByRole<HTMLInputElement>('checkbox', { name: 'Chọn Cảnh 1 · Shot 1 để tạo' }),
          ).toBeEnabled(),
        );
      });

      it('an unsaved implicit-scene edit blocks that scene only', async () => {
        const rig = shotRig();
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        // The scene's own textarea is the implicit shot's visual description.
        fireEvent.change(screen.getAllByLabelText('Mô tả hình ảnh')[1]!, {
          target: { value: 'Cảnh hai, đang sửa' },
        });
        tab('Tạo');
        await waitFor(() =>
          expect(
            screen.getByRole<HTMLInputElement>('checkbox', { name: 'Chọn Cảnh 1 · Shot 1 để tạo' }),
          ).toBeEnabled(),
        );
        expect(checkbox(2)).toBeDisabled();
        expect(reasonFor(2)).toBe(D7);
        expect(checkbox(3)).toBeEnabled();
        // The same value, in the same place, when the person comes back.
        tab('Kịch bản');
        await screen.findByRole('heading', { name: 'Kịch bản theo từng cảnh' });
        expect(screen.getAllByLabelText('Mô tả hình ảnh')[1]).toHaveValue('Cảnh hai, đang sửa');
      });

      it('an unsaved non-primary shot edit does not block the scene row', async () => {
        const rig = shotRig({ shots: twoShots() });
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        openRow(1, 2);
        type(1, 2, 'Shot 2 chưa lưu');
        tab('Tạo');
        await waitFor(() => expect(checkbox(1)).toBeEnabled());
        expect(reasonFor(1)).toBe('');
      });

      // ----------------------------------------------------------------------------- polish

      it('import checkboxes and radios have a 44 × 44 hit area and a visible focus ring', async () => {
        const importCall = vi.fn(async (input: unknown) => ({
          contractVersion: 1 as const,
          committed: (input as { mode: string }).mode === 'commit',
          scriptRevision: null,
          preview: {
            contractVersion: 1 as const,
            schemaVersion: 'echoo-script-v1' as const,
            title: 'Đi biển',
            summary: '',
            mediaType: 'video' as const,
            defaultAspectRatio: '9:16',
            targetDurationSeconds: 8,
            totalDurationSeconds: 8,
            unknownKeyCount: 0,
            existingSceneCount: 3,
            scenes: [
              {
                ...launchContent.sceneDetails['1'],
                durationSeconds: 8,
                visualDescription: 'Một',
                characterSuggestions: [
                  {
                    hint: 'Tiểu Hoa',
                    characterId: studioProject.character.id,
                    characterName: 'Tiểu Hoa',
                    state: 'unique_match' as const,
                  },
                  {
                    hint: 'Người lạ',
                    characterId: null,
                    characterName: null,
                    state: 'unknown' as const,
                  },
                ],
              },
            ],
          },
        }));
        const rig = shotRig();
        rig.browser.studioScriptImport = importCall;
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        fireEvent.click(screen.getByRole('button', { name: 'Nhập JSON kịch bản' }));
        fireEvent.change(screen.getByLabelText('Dán JSON'), { target: { value: '{}' } });
        fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra JSON' }));
        const pick = await screen.findByRole<HTMLInputElement>('checkbox', { name: /Tiểu Hoa/u });
        const replace = screen.getByRole<HTMLInputElement>('radio', {
          name: 'Thay toàn bộ cảnh hiện tại',
        });
        const append = screen.getByRole<HTMLInputElement>('radio', {
          name: 'Thêm vào sau cảnh hiện tại',
        });
        for (const control of [pick, replace, append]) {
          expect(control).toHaveClass('import-choice-control');
          // The whole row is the label, so the hit area is the row, not the 22 px box.
          expect(control.closest('label')).toHaveClass('import-choice');
          expect(control.tabIndex).toBe(0);
        }
        // A hint with nothing to tick keeps its text, aligned, with no control.
        expect(screen.getByText(/Người lạ/u).closest('label')).toHaveClass('import-choice-text');
        // Mouse: a click anywhere on the row toggles; keyboard: focus then the native activation.
        expect(pick).toBeChecked();
        fireEvent.click(pick.closest('label')!);
        expect(pick).not.toBeChecked();
        pick.focus();
        expect(pick).toHaveFocus();
        fireEvent.keyDown(pick, { key: ' ', code: 'Space' });
        fireEvent.keyUp(pick, { key: ' ', code: 'Space' });
        fireEvent.click(pick);
        expect(pick).toBeChecked();
        fireEvent.click(append.closest('label')!);
        expect(append).toBeChecked();
        replace.focus();
        fireEvent.click(replace);
        expect(replace).toBeChecked();
        expect(append).not.toBeChecked();
        const css = readFileSync(
          resolve(process.cwd(), 'apps', 'studio-web', 'src', 'styles.css'),
          'utf8',
        );
        const row = /\.import-choice\s*\{([^}]+)\}/u.exec(css)?.[1];
        expect(row).toMatch(/grid-template-columns:\s*44px minmax\(0, 1fr\);/u);
        expect(row).toMatch(/min-height:\s*44px;/u);
        expect(row).toMatch(/align-items:\s*center;/u);
        expect(row).toMatch(/column-gap:\s*10px;/u);
        const control = /\.import-choice-control\s*\{([^}]+)\}/u.exec(css)?.[1];
        expect(control).toMatch(/width:\s*22px;/u);
        expect(control).toMatch(/height:\s*22px;/u);
        expect(control).toMatch(/justify-self:\s*center;/u);
        const focus = /\.import-choice:has\(:focus-visible\)\s*\{([^}]+)\}/u.exec(css)?.[1];
        expect(focus).toMatch(/outline:\s*2px solid var\(--accent\);/u);
        expect(css).toContain('.import-choice:hover:has(:enabled)');
        expect(css).toContain('.import-choice:has(:checked)');
        // Behavior unchanged: the commit carries the same choice it always did.
        fireEvent.click(screen.getByRole('button', { name: 'Nhập vào kịch bản' }));
        await waitFor(() => expect(importCall).toHaveBeenCalledTimes(2));
        expect(importCall.mock.calls[1]?.[0]).toMatchObject({
          mode: 'commit',
          strategy: 'replace',
          acceptedCharacterIdsBySceneOrder: { '1': [studioProject.character.id] },
        });
      });

      it('copy-prompt text matches the doc (v1 and v2)', async () => {
        const writeText = vi.fn(async (text: string) => {
          void text;
        });
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText },
        });
        const rig = shotRig();
        render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
        await openScript();
        fireEvent.click(screen.getByRole('button', { name: 'Nhập JSON kịch bản' }));
        fireEvent.click(screen.getByRole('button', { name: 'Sao chép prompt' }));
        fireEvent.click(screen.getByRole('button', { name: 'Sao chép prompt v2 (nhiều shot)' }));
        const [v1, v2] = writeText.mock.calls.map(([text]) => text);
        const doc = (name: string) => readFileSync(resolve(process.cwd(), 'docs', name), 'utf8');
        // Each copy is printed verbatim in its own document.
        expect(doc('ECHOO_SCRIPT_V1.md')).toContain(v1);
        expect(doc('ECHOO_SCRIPT_V2.md')).toContain(v2);
        // v2: shots of at most 8–10 seconds, each one generation, with the quality guidance.
        for (const line of [
          'schema_version luôn là echoo-script-v2.',
          'mỗi shot tối đa 8–10 giây (Veo 3.1 tạo tối đa 8 giây',
          'Omni 1.2 tạo 3–15 giây, chế độ Frames tối đa 10 giây',
          'Tổng duration_sec của mọi shot nên gần target_duration_sec.',
          'chủ thể, hành động, bối cảnh, ánh sáng, khung hình',
          'Giữ ngoại hình mỗi nhân vật nhất quán qua mọi shot',
          'character_hints của scene',
          'storyboard_prompt viết bằng tiếng Anh, mô tả MỘT khung hình mở đầu của shot.',
          'Giữ continuity từ shot này sang shot kế tiếp',
          'Không ghi id, URL, tên provider hay model',
        ])
          expect(v2).toContain(line);
        // v1: the same quality guidance for scenes, each scene one generation, and no shots.
        for (const line of [
          'schema_version luôn là echoo-script-v1.',
          'mỗi scene là MỘT lần tạo video độc lập',
          'thường 8–10 giây',
          'Tổng duration_sec của mọi scene nên gần target_duration_sec.',
          'chủ thể, hành động, bối cảnh, ánh sáng, khung hình',
          'Giữ ngoại hình mỗi nhân vật nhất quán qua mọi scene',
          'storyboard_prompt viết bằng tiếng Anh, mô tả MỘT khung hình mở đầu của scene.',
          'Giữ continuity từ scene này sang scene kế tiếp',
          'Không ghi id, URL, tên provider hay model',
        ])
          expect(v1).toContain(line);
        expect(v1).not.toMatch(/shot/iu);
      });

      /* ------------------------------------------------------------------------------------------
       * M06-2c1 — Storyboard: the board, image generation per shot, and the shot batch (prompt §2,
       * §4). On the same stateful rig as 2b, with storyboard drafts kept per shot key and results
       * that carry the shot the store resolved each job to.
       * ---------------------------------------------------------------------------------------- */
      describe('M06-2c2 video per shot', () => {
        const secondAsset = {
          ...launchStoryboardAsset,
          id: 'asset_video_shot2_frame',
          sha256: 'e'.repeat(64),
          resourceUri: 'echoo://assets/asset_video_shot2_frame',
        };
        function videoRig(
          options: { missing?: boolean; removed?: boolean; results?: StudioSceneResultView[] } = {},
        ) {
          const shots = twoShots().map((shot) =>
            shot.isPrimary
              ? shot
              : {
                  ...shot,
                  generationNotes: 'Chuyển động của shot hai',
                  storyboardFrame: frameOn(secondAsset.id),
                },
          );
          const rig = shotRig({ shots });
          const drafts: Record<string, LaunchConfiguration | null> = {
            '1:': baseConfiguration,
            '1:shot_second': options.missing
              ? null
              : { ...baseConfiguration, ...(options.removed ? { model: 'Removed model' } : {}) },
            '2:': baseConfiguration,
            '3:': baseConfiguration,
          };
          const key = (input: StudioDraftKey) =>
            String(input.sceneOrder) + ':' + (input.shotId ?? '');
          const draftGet = vi.fn(async (input: StudioDraftKey) =>
            drafts[key(input)]
              ? {
                  ...savedDraft(input.sceneOrder, drafts[key(input)]!),
                  ...(input.shotId ? { shotId: input.shotId } : {}),
                }
              : null,
          );
          Object.assign(rig.browser, {
            assetsList: vi.fn(async () => [launchStoryboardAsset, secondAsset]),
            studioGenerationDraftGet: draftGet,
            studioContentResults: vi.fn(async () => options.results ?? []),
          });
          rig.enqueue.mockImplementation(async (input: EnqueueInput) =>
            queuedJob(
              'job_video_' + ((input.studioTarget as { shotId?: string }).shotId ?? 'implicit'),
            ),
          );
          return { ...rig, shots, drafts, draftGet };
        }
        const shotCheckbox = (position: number) =>
          screen.getByRole<HTMLInputElement>('checkbox', {
            name: 'Chọn Cảnh 1 · Shot ' + String(position) + ' để tạo',
          });
        const shotRow = (id: string) =>
          document.querySelector<HTMLElement>('.create-scene[data-shot-id="' + id + '"]')!;
        const openVideo = async () => {
          await openScript();
          tab('Tạo');
          await waitFor(() => expect(shotCheckbox(1)).toBeEnabled());
        };
        const reviewVideo = async (count: number) => {
          fireEvent.click(
            screen.getByRole('button', { name: 'Xem lại & tạo ' + String(count) + ' shot' }),
          );
          return await screen.findByRole('region', { name: 'Xem lại các cảnh sẽ tạo' });
        };
        const confirmVideo = (review: HTMLElement, count: number) =>
          fireEvent.click(
            within(review).getByRole('button', {
              name: 'Xác nhận và tạo ' + String(count) + ' shot',
            }),
          );
        const videoDetail = (position = 2) =>
          screen.getByRole('region', {
            name: 'Cảnh 1 · Shot ' + String(position) + ' — Tạo video',
          });
        const openVideoShot = (position = 2) =>
          fireEvent.click(
            within(shotRow(position === 1 ? 'shot_primary' : 'shot_second')).getByRole('button'),
          );
        describe('SHOT-REFERENCE-SLOTS-01 detail', () => {
          const slotsOf = (role: string) =>
            within(videoDetail()).getByRole('group', { name: role });
          const addTo = (role: string) =>
            fireEvent.click(
              within(videoDetail()).getByRole('button', { name: `Thêm tư liệu: ${role}` }),
            );
          async function mountSlots(
            configuration: LaunchConfiguration | null = {
              ...baseConfiguration,
              referenceSlots: [],
            },
            providers?: ProviderCapabilityView[],
            noCharacter = false,
            withRequirement = false,
          ) {
            const rig = videoRig({ missing: configuration === null });
            if (providers) rig.browser.providerCapabilitiesList = vi.fn(async () => providers);
            if (noCharacter || withRequirement) {
              const get = rig.browser.studioContentsGet;
              rig.browser.studioContentsGet = vi.fn(async (id: string) => {
                const value = await get(id);
                return value
                  ? {
                      ...value,
                      ...(noCharacter ? { sceneCharacterIds: { '1': [] } } : {}),
                      sceneDetails: {
                        ...value.sceneDetails,
                        '1': {
                          ...value.sceneDetails!['1']!,
                          ...(withRequirement
                            ? {
                                referenceRequirements: [
                                  {
                                    order: 1,
                                    type: 'product' as const,
                                    label: outfitLibraryItem.label,
                                    description: '',
                                    resolvedReferenceId: null,
                                  },
                                ],
                              }
                            : {}),
                        },
                      },
                    }
                  : value;
              });
            }
            if (noCharacter || withRequirement)
              rig.browser.studioContentsList = vi.fn(async () => [
                (await rig.browser.studioContentsGet(launchContent.id))!,
              ]);
            rig.drafts['1:shot_second'] = configuration;
            const revisions: Record<string, number> = {};
            const keyOf = (input: StudioDraftKey) =>
              `${String(input.sceneOrder)}:${input.shotId ?? ''}`;
            rig.browser.studioGenerationDraftGet = vi.fn(async (input: StudioDraftKey) => {
              const config = rig.drafts[keyOf(input)];
              return config
                ? {
                    ...savedDraft(input.sceneOrder, config),
                    ...(input.shotId ? { shotId: input.shotId } : {}),
                    revision: revisions[keyOf(input)] ?? 1,
                  }
                : null;
            });
            rig.browser.studioGenerationDraftSave = vi.fn(async (raw) => {
              const input = raw as StudioGenerationDraftSaveInput;
              rig.drafts[keyOf(input)] = input.configuration;
              revisions[keyOf(input)] = input.expectedRevision + 1;
              return {
                ...input,
                contractVersion: 1,
                revision: input.expectedRevision + 1,
                createdAt: project.createdAt,
                updatedAt: project.updatedAt,
              };
            });
            const rendered = render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            if (withRequirement) {
              await openScript();
              tab('Tạo');
              await screen.findByRole('checkbox', { name: 'Chọn Cảnh 1 · Shot 2 để tạo' });
            } else await openVideo();
            openVideoShot();
            await waitFor(() => expect(videoDetail()).not.toHaveTextContent('Đang đọc cấu hình'));
            return { ...rig, rendered };
          }
          it('a requirement filled through its slot reads đã có', async () => {
            await mountSlots(
              {
                ...baseConfiguration,
                referenceSlots: [{ role: 'product', key: outfitReference.id }],
              },
              undefined,
              false,
              true,
            );
            expect(videoDetail()).toHaveTextContent(outfitLibraryItem.label + ' · đã có');
            fireEvent.click(
              within(slotsOf('Sản phẩm / Đạo cụ')).getByRole('button', {
                name: 'Bỏ ' + outfitLibraryItem.label + ' khỏi Sản phẩm / Đạo cụ',
              }),
            );
            await waitFor(() =>
              expect(videoDetail()).toHaveTextContent(
                outfitLibraryItem.label + ' · chưa có tư liệu',
              ),
            );
          });
          it('the no-character warning hides when the Nhân vật slot has an item and shows when both are empty', async () => {
            await mountSlots(
              {
                ...baseConfiguration,
                referenceSlots: [{ role: 'character', key: outfitReference.id }],
              },
              undefined,
              true,
            );
            const warning = studioMessages.vi['generation.sceneHasNoCharacters'];
            expect(within(videoDetail()).queryByText(warning)).not.toBeInTheDocument();
            fireEvent.click(
              within(slotsOf('Nhân vật')).getByRole('button', {
                name: 'Bỏ ' + outfitLibraryItem.label + ' khỏi Nhân vật',
              }),
            );
            await waitFor(() =>
              expect(within(videoDetail()).getByText(warning)).toBeInTheDocument(),
            );
          });

          it('each slot shows only its own items and an empty slot sends nothing', async () => {
            const rig = await mountSlots({
              ...baseConfiguration,
              referenceSlots: [
                { role: 'character', key: launchCanonical.id },
                { role: 'product', key: outfitReference.id },
                { role: 'video', key: launchVideoReference.id },
              ],
            });
            expect(slotsOf('Nhân vật')).toHaveTextContent(launchCanonical.label);
            expect(slotsOf('Nhân vật')).not.toHaveTextContent(outfitReference.label);
            expect(slotsOf('Sản phẩm / Đạo cụ')).toHaveTextContent(outfitReference.label);
            expect(slotsOf('Bối cảnh')).toHaveTextContent('Trống');
            for (const name of [
              `Bỏ ${launchCanonical.label} khỏi Nhân vật`,
              `Bỏ ${outfitReference.label} khỏi Sản phẩm / Đạo cụ`,
              `Bỏ ${launchVideoReference.label} khỏi Video tham chiếu`,
              'Bỏ ảnh mở đầu',
            ])
              fireEvent.click(within(videoDetail()).getByRole('button', { name }));
            expect(slotsOf('Nhân vật')).toHaveTextContent('Trống');
            expect(videoDetail()).toHaveTextContent('Ảnh 0/5 · Video 0/1');
            fireEvent.click(within(videoDetail()).getByRole('button', { name: 'Lưu' }));
            await waitFor(() => expect(videoDetail()).toHaveTextContent('✓ Đã lưu'));
            expect(rig.drafts['1:shot_second']?.referenceSlots).toEqual([]);
            fireEvent.click(shotCheckbox(2));
            const review = await reviewVideo(1);
            expect(review.querySelectorAll('.reference-chip')).toHaveLength(0);
            confirmVideo(review, 1);
            await waitFor(() => expect(rig.enqueue).toHaveBeenCalledOnce());
            expect(rig.enqueue.mock.calls[0]![0].intent.references).toEqual([]);
          });
          it("the picker filters by the slot's media type and the item lands in that slot", async () => {
            await mountSlots();
            addTo('Bối cảnh');
            const images = screen.getByRole('region', { name: 'Chọn tư liệu: Bối cảnh' });
            expect(
              within(images).getByRole('checkbox', { name: outfitReference.label }),
            ).toBeInTheDocument();
            expect(
              within(images).queryByRole('checkbox', { name: launchVideoReference.label }),
            ).not.toBeInTheDocument();
            expect(
              images.querySelector<HTMLInputElement>('input[type=file]')?.accept,
            ).not.toContain('video/');
            fireEvent.click(within(images).getByRole('checkbox', { name: outfitReference.label }));
            expect(slotsOf('Bối cảnh')).toHaveTextContent(outfitReference.label);
            expect(slotsOf('Nhân vật')).toHaveTextContent('Trống');
            addTo('Video tham chiếu');
            const videos = screen.getByRole('region', { name: 'Chọn tư liệu: Video tham chiếu' });
            expect(
              within(videos).queryByRole('checkbox', { name: outfitReference.label }),
            ).not.toBeInTheDocument();
            expect(
              videos.querySelector<HTMLInputElement>('input[type=file]')?.accept,
            ).not.toContain('image/');
            fireEvent.click(
              within(videos).getByRole('checkbox', { name: launchVideoReference.label }),
            );
            expect(slotsOf('Video tham chiếu').querySelector('video')).toBeInTheDocument();
            expect(slotsOf('Bối cảnh')).toHaveTextContent(outfitReference.label);
          });
          it('the Video tham chiếu slot appears only for models that accept video', async () => {
            await mountSlots(undefined, [
              {
                ...flowWithImage,
                capabilities: [
                  ...flowWithImage.capabilities,
                  {
                    ...flowWithImage.capabilities.find((cap) => cap.mediaType === 'video')!,
                    models: ['Veo 3.1 - Lite'],
                    referenceMediaInputs: [{ mediaType: 'image', role: 'reference', maxCount: 3 }],
                    allowsMixedReferenceMedia: false,
                  },
                ],
              },
            ]);
            expect(slotsOf('Video tham chiếu')).toBeInTheDocument();
            document.querySelector<HTMLDetailsElement>('.production-expanded-settings')!.open =
              true;
            fireEvent.change(within(videoDetail()).getByRole('combobox', { name: 'Mô hình' }), {
              target: { value: 'Veo 3.1 - Lite' },
            });
            expect(
              within(videoDetail()).queryByRole('group', { name: 'Video tham chiếu' }),
            ).not.toBeInTheDocument();
            expect(videoDetail()).toHaveTextContent('Ảnh 1/3');
            expect(
              within(videoDetail()).queryByRole('button', {
                name: 'Thêm tư liệu: Video tham chiếu',
              }),
            ).not.toBeInTheDocument();
          });
          it('capacity counters follow the injected synthetic route and refuse beyond the limit', async () => {
            const rig = videoRig();
            const extras = Array.from({ length: 5 }, (_, index) => ({
              reference: {
                ...outfitReference,
                id: `slot_extra_${index}`,
                label: `Capacity ${index}`,
              },
              library: {
                ...outfitLibraryItem,
                referenceId: `slot_extra_${index}`,
                assetId: `asset_slot_extra_${index}`,
                label: `Capacity ${index}`,
              },
            }));
            rig.drafts['1:shot_second'] = { ...baseConfiguration, referenceSlots: [] };
            rig.browser.kocReferencesList = vi.fn(async () => [
              launchCanonical,
              ...extras.map((item) => item.reference),
            ]);
            rig.browser.studioProjectLibraryList = vi.fn(async () =>
              extras.map((item) => item.library),
            );
            render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openVideo();
            openVideoShot();
            await waitFor(() => expect(videoDetail()).toHaveTextContent('✓ Đã lưu'));
            for (let index = 0; index < 5; index++) {
              addTo('Bối cảnh');
              const picker = document.querySelector('.slot-picker')!;
              expect(picker).toBeInTheDocument();
              expect(picker.querySelector('.board-size-control')).not.toBeInTheDocument();
              fireEvent.click(screen.getByRole('checkbox', { name: `Capacity ${index}` }));
            }
            expect(videoDetail()).toHaveTextContent('Ảnh 5/5 · Video 0/1');
            expect(screen.getByRole('checkbox', { name: 'Capacity 4' })).not.toBeChecked();
            expect(screen.getByRole('alert')).toHaveTextContent(
              'Model Synthetic Test Video Model chỉ nhận tối đa 5 nguồn hình ảnh',
            );
            expect(slotsOf('Bối cảnh').querySelectorAll('.reference-chip')).toHaveLength(4);
          });
          it('a shot without saved slots is prefilled from its scene and the prefill is removable', async () => {
            await mountSlots(null);
            expect(slotsOf('Nhân vật')).toHaveTextContent(launchCanonical.label);
            fireEvent.click(
              within(slotsOf('Nhân vật')).getByRole('button', {
                name: `Bỏ ${launchCanonical.label} khỏi Nhân vật`,
              }),
            );
            expect(slotsOf('Nhân vật')).toHaveTextContent('Trống');
            tab('Storyboard');
            tab('Tạo');
            openVideoShot();
            expect(slotsOf('Nhân vật')).toHaveTextContent('Trống');
          });
          it('the review shows roles and thumbnails; a removed library item makes that shot stale', async () => {
            const rig = await mountSlots({
              ...baseConfiguration,
              referenceSlots: [{ role: 'product', key: outfitReference.id }],
            });
            fireEvent.click(shotCheckbox(1));
            fireEvent.click(shotCheckbox(2));
            const review = await reviewVideo(2);
            expect(review).toHaveTextContent('Sản phẩm / Đạo cụ');
            expect(review.querySelector(`img[src*="${outfitReference.id}"]`)).toBeInTheDocument();
            rig.browser.studioProjectLibraryList = vi.fn(async () => [launchVideoItem]);
            confirmVideo(review, 2);
            await waitFor(() => expect(rig.enqueue).toHaveBeenCalledOnce());
            expect(rig.enqueue.mock.calls[0]![0].studioTarget).toMatchObject({
              shotId: 'shot_primary',
            });
            expect(review).toHaveTextContent('tư liệu tham chiếu đã thay đổi');
          });
        });
        describe('M06-2e detail lifetime and media view', () => {
          beforeEach(() => window.localStorage.removeItem('echoo.production.mediaView'));
          afterEach(() => window.localStorage.removeItem('echoo.production.mediaView'));
          const editPrompt = async (position: number, text: string) => {
            openVideoShot(position);
            const field = within(videoDetail(position)).getByLabelText(
              'Nội dung gửi cho nhà cung cấp',
            );
            await waitFor(() => expect(videoDetail(position)).toHaveTextContent('✓ Đã lưu'));
            fireEvent.change(field, { target: { value: text } });
          };
          it('unsaved Tạo detail values survive Tạo → Storyboard → Tạo', async () => {
            const rig = videoRig();
            render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openVideo();
            await editPrompt(2, 'Typed video draft');
            tab('Storyboard');
            tab('Tạo');
            openVideoShot(2);
            await waitFor(() =>
              expect(
                within(videoDetail()).getByLabelText('Nội dung gửi cho nhà cung cấp'),
              ).toHaveValue('Typed video draft'),
            );
            expect(shotCheckbox(2)).toBeDisabled();
          });
          it('values are kept per shot', async () => {
            const rig = videoRig();
            render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openVideo();
            await editPrompt(2, 'Second draft');
            await editPrompt(1, 'Primary draft');
            openVideoShot(2);
            expect(
              within(videoDetail()).getByLabelText('Nội dung gửi cho nhà cung cấp'),
            ).toHaveValue('Second draft');
            openVideoShot(1);
            expect(
              within(videoDetail(1)).getByLabelText('Nội dung gửi cho nhà cung cấp'),
            ).toHaveValue('Primary draft');
          });
          it("a dirty detail blocks only that shot's launch", async () => {
            const rig = videoRig();
            render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openVideo();
            await editPrompt(2, 'Unsaved');
            expect(shotCheckbox(2)).toBeDisabled();
            expect(shotCheckbox(1)).toBeEnabled();
            fireEvent.click(shotCheckbox(1));
            const review = await reviewVideo(1);
            expect(review).not.toHaveTextContent('Unsaved');
            expect(rig.enqueue).not.toHaveBeenCalled();
          });
          it('an edit during preflight cannot reopen review with unsaved detail values', async () => {
            const rig = videoRig();
            const original = rig.browser.studioGenerationPreflight;
            let release: () => void = () => {
              throw new Error('Preflight barrier not initialized');
            };
            const barrier = new Promise<void>((resolve) => {
              release = resolve;
            });
            const preflight = vi.fn(async (input: StudioGenerationPreflightInput) => {
              const value = await original(input);
              await barrier;
              return value;
            });
            rig.browser.studioGenerationPreflight = preflight;
            render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openVideo();
            openVideoShot(2);
            const detail = videoDetail();
            await waitFor(() => expect(detail).toHaveTextContent('✓ Đã lưu'));
            fireEvent.click(within(detail).getByRole('button', { name: 'Xem lại & tạo' }));
            await waitFor(() => expect(preflight).toHaveBeenCalledOnce());
            fireEvent.change(within(detail).getByLabelText('Nội dung gửi cho nhà cung cấp'), {
              target: { value: 'New unsaved text' },
            });
            await act(async () => {
              release();
              await barrier;
            });
            expect(
              within(detail).queryByRole('button', { name: 'Yêu cầu mã xác nhận' }),
            ).not.toBeInTheDocument();
            expect(within(detail).getByRole('button', { name: 'Xem lại & tạo' })).toBeDisabled();
            expect(rig.enqueue).not.toHaveBeenCalled();
          });
          it('leaving the content with unsaved detail values asks first', async () => {
            const rig = videoRig();
            render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openVideo();
            await editPrompt(2, 'Keep me');
            const event = new Event('beforeunload', { cancelable: true });
            window.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(true);
            fireEvent.click(screen.getByRole('button', { name: /Về danh sách nội dung/u }));
            expect(await screen.findByRole('alertdialog')).toHaveTextContent('chưa lưu');
          });
          it('switching views changes no selection, detail or unsaved value and calls no backend', async () => {
            const rig = videoRig();
            render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openVideo();
            await editPrompt(2, 'Keep preview draft');
            fireEvent.click(shotCheckbox(1));
            const backendCalls = () =>
              Object.entries(rig.browser)
                .filter(([name, value]) => !name.endsWith('Url') && vi.isMockFunction(value))
                .map(([name, value]) => [
                  name,
                  (value as ReturnType<typeof vi.fn>).mock.calls.length,
                ]);
            const calls = backendCalls();
            const control = screen.getByRole('group', { name: 'Hiển thị tư liệu' });
            for (const name of ['Ảnh', 'Video', 'Ảnh'])
              fireEvent.click(within(control).getByRole('button', { name }));
            fireEvent.click(screen.getByRole('button', { name: 'S' }));
            expect(shotCheckbox(1)).toBeChecked();
            expect(
              within(videoDetail()).getByLabelText('Nội dung gửi cho nhà cung cấp'),
            ).toHaveValue('Keep preview draft');
            expect(backendCalls()).toEqual(calls);
          });
          it('the view preference persists and defaults to Video', async () => {
            const rig = videoRig();
            const rendered = render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openVideo();
            const control = screen.getByRole('group', { name: 'Hiển thị tư liệu' });
            expect(within(control).getByRole('button', { name: 'Video' })).toHaveAttribute(
              'aria-pressed',
              'true',
            );
            fireEvent.click(within(control).getByRole('button', { name: 'Ảnh' }));
            rendered.unmount();
            render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openVideo();
            expect(
              within(screen.getByRole('group', { name: 'Hiển thị tư liệu' })).getByRole('button', {
                name: 'Ảnh',
              }),
            ).toHaveAttribute('aria-pressed', 'true');
          });
          const videoJob = (
            id: string,
            state = 'succeeded',
            disposition: 'completed' | 'uncertain' = 'completed',
          ) => ({
            ...generation(
              id,
              [{ disposition, ...(disposition === 'completed' ? { assetId: 'asset_' + id } : {}) }],
              { state },
            ),
            shotId: 'shot_second',
            shotOrder: 2,
            candidates: generation(
              id,
              [{ disposition, ...(disposition === 'completed' ? { assetId: 'asset_' + id } : {}) }],
              { state },
            ).candidates.map((item) => ({ ...item, mimeType: 'video/mp4' })),
          });
          const resultWith = (jobs: StudioGenerationResultView[]): StudioSceneResultView[] => [
            {
              sceneOrder: 1,
              sceneLabel: 'Cảnh 1',
              requestedOutputCount: jobs.length,
              usableOutputCount: jobs.length,
              generations: jobs,
            },
          ];
          it('Video view shows the latest usable video per shot', async () => {
            const rig = videoRig({ results: resultWith([videoJob('old'), videoJob('new')]) });
            render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openVideo();
            const video = shotRow('shot_second').querySelector<HTMLVideoElement>('video')!;
            expect(video).toHaveAttribute('src', '/__echoo/ui/assets/asset_new');
            expect(video.controls).toBe(true);
            expect(video.muted).toBe(true);
            expect(shotRow('shot_primary').querySelector('video')).toBeNull();
          });
          it('running, uncertain and no-video states render as specified', async () => {
            const rig = videoRig({ results: resultWith([videoJob('running', 'running')]) });
            const rendered = render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openVideo();
            expect(
              shotRow('shot_second').querySelector('.production-running-frame img'),
            ).toBeInTheDocument();
            expect(
              shotRow('shot_second').querySelector('.production-running-frame'),
            ).toHaveTextContent('Đang tạo');
            expect(shotRow('shot_primary')).toHaveTextContent('Chưa có video');
            rendered.unmount();
            const uncertain = videoRig({
              results: resultWith([videoJob('uncertain', 'manual_review', 'uncertain')]),
            });
            render(
              <App
                client={uncertain.browser}
                decisionClient={uncertain.decisions}
                liveClient={uncertain.live}
              />,
            );
            await openVideo();
            expect(shotRow('shot_second')).toHaveTextContent(
              'Chưa xác định · kiểm tra ở Job Center',
            );
            expect(shotRow('shot_second').querySelector('video, img')).toBeNull();
          });
        });
        it('a legacy scene shows one card', async () => {
          const rig = videoRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          expect(
            document.querySelectorAll('.board-scene[data-scene-order="2"] .board-card'),
          ).toHaveLength(1);
          expect(
            document.querySelector('.board-scene[data-scene-order="2"] .board-card'),
          ).toHaveTextContent('01 · Cảnh hai · 8s');
        });
        it("clicking a card opens only that shot's detail; opening another closes it", async () => {
          const rig = videoRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          openVideoShot(2);
          expect(videoDetail(2)).toBeInTheDocument();
          expect(document.querySelectorAll('.production-detail')).toHaveLength(1);
          openVideoShot(1);
          expect(videoDetail(1)).toBeInTheDocument();
          expect(screen.queryByRole('region', { name: 'Cảnh 1 · Shot 2 — Tạo video' })).toBeNull();
          expect(document.querySelectorAll('.production-detail')).toHaveLength(1);
        });
        it('expanded settings are collapsed by default', async () => {
          const rig = videoRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          openVideoShot();
          const detail = videoDetail();
          const expanded = detail.querySelector('details')!;
          expect(expanded).not.toHaveAttribute('open');
          expect(expanded.querySelector('summary')).toHaveTextContent('Cài đặt mở rộng');
          expect(within(detail).getByRole('combobox', { name: 'Mô hình' })).toBeVisible();
          expect(within(detail).getByRole('combobox', { name: 'Thời lượng' })).toBeVisible();
          expect(within(detail).getByLabelText('Khung hình')).not.toBeVisible();
          fireEvent.click(expanded.querySelector('summary')!);
          // Native details has no React state that can accidentally open every card's settings.
          expanded.open = true;
          expect(within(detail).getByLabelText('Khung hình')).toBeVisible();
        });
        it('the S/M/L preference is shared between Storyboard and Tạo', async () => {
          window.localStorage.removeItem('echoo.storyboard.gridSize');
          const rig = videoRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          fireEvent.click(screen.getByRole('button', { name: 'S' }));
          tab('Storyboard');
          expect(document.querySelector('.storyboard-board')).toHaveClass('board-size-S');
          fireEvent.click(screen.getByRole('button', { name: 'L' }));
          tab('Tạo');
          expect(document.querySelector('.production-board')).toHaveClass('board-size-L');
          window.localStorage.removeItem('echoo.storyboard.gridSize');
        });
        it('the default duration follows the shot when offered, otherwise the stated rule, and the adjustment is shown', async () => {
          const offered = {
            ...flowWithImage,
            capabilities: flowWithImage.capabilities.map((item) =>
              item.mediaType === 'video' ? { ...item, durations: ['8s', '4s', '6s'] } : item,
            ),
          };
          const defaultFor = (seconds: number) =>
            StudioSurfaces.videoDefaultConfiguration(launchContent, [offered], seconds);
          expect(defaultFor(8).duration).toBe('8s');
          expect(defaultFor(7).duration).toBe('8s');
          expect(defaultFor(9).duration).toBe('');
          expect(defaultFor(2).duration).toBe('4s');
          expect(defaultFor(20).duration).toBe('');
          const rig = videoRig({ missing: true });
          rig.shots[1]!.durationSeconds = 2;
          Object.assign(rig.browser, { providerCapabilitiesList: vi.fn(async () => [offered]) });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          openVideoShot();
          await waitFor(() =>
            expect(within(videoDetail()).getByRole('combobox', { name: 'Thời lượng' })).toHaveValue(
              '4s',
            ),
          );
          expect(videoDetail()).toHaveTextContent('2s → 4s');
          fireEvent.click(shotCheckbox(2));
          const review = await reviewVideo(1);
          expect(review).toHaveTextContent('2s → 4s');
          expect(review).toHaveTextContent('Cấu hình mặc định');
        });
        it('the review marks default-configured shots and shows every value', async () => {
          const rig = videoRig({ missing: true });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          fireEvent.click(shotCheckbox(2));
          const review = await reviewVideo(1);
          for (const value of [
            'Cấu hình mặc định',
            'Google Flow',
            'Synthetic Test Video Model',
            '9:16',
            '360p',
            '8s',
            '×1',
            'credit',
            'Cận cảnh Tiểu Hoa quay đầu',
            'Chuyển động của shot hai',
          ])
            expect(review).toHaveTextContent(value);
          const row = within(review).getByRole('article', { name: 'Cảnh 1 · Shot 2' });
          expect(
            row.querySelector('img[src="' + mockedAssetUrl(secondAsset.id) + '"]'),
          ).toBeInTheDocument();
          expect(rig.enqueue).not.toHaveBeenCalled();
        });
        it('Lưu is enabled for a shot with no saved draft and saves the shown values', async () => {
          const rig = videoRig({ missing: true });
          const save = vi.fn(async (input: StudioGenerationDraftSaveInput) => ({
            ...savedDraft(input.sceneOrder, input.configuration),
            shotId: input.shotId,
          }));
          Object.assign(rig.browser, { studioGenerationDraftSave: save });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          openVideoShot();
          await waitFor(() =>
            expect(within(videoDetail()).getByRole('button', { name: 'Lưu' })).toBeEnabled(),
          );
          expect(videoDetail()).not.toHaveTextContent('Có thay đổi chưa lưu');
          fireEvent.click(within(videoDetail()).getByRole('button', { name: 'Lưu' }));
          await waitFor(() => expect(save).toHaveBeenCalledOnce());
          expect(save.mock.calls[0]![0]).toMatchObject({
            shotId: 'shot_second',
            expectedRevision: 0,
            configuration: StudioSurfaces.videoDefaultConfiguration(
              launchContent,
              [flowCapability],
              8,
            ),
          });
          expect(rig.enqueue).not.toHaveBeenCalled();
        });
        it('defaults never overwrite a saved draft', async () => {
          const rig = videoRig();
          rig.drafts['1:shot_second'] = {
            ...baseConfiguration,
            budget: 17,
            batchCount: 2,
            resolution: '720p',
            promptOverride: 'Saved motion',
          };
          Object.assign(rig.browser, {
            providerCapabilitiesList: vi.fn(async () => [
              {
                ...flowWithImage,
                capabilities: flowWithImage.capabilities.map((item) =>
                  item.mediaType === 'video'
                    ? { ...item, resolutions: ['360p', '720p'], batchCounts: [1, 2] }
                    : item,
                ),
              },
            ]),
          });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          openVideoShot();
          await waitFor(() =>
            expect(
              within(videoDetail()).getByLabelText('Nội dung gửi cho nhà cung cấp'),
            ).toHaveValue('Saved motion'),
          );
          fireEvent.click(shotCheckbox(2));
          const review = await reviewVideo(1);
          expect(review).not.toHaveTextContent('Cấu hình mặc định');
          for (const value of ['Saved motion', '720p', '×2', '17 credit'])
            expect(review).toHaveTextContent(value);
          confirmVideo(review, 1);
          await waitFor(() => expect(rig.enqueue).toHaveBeenCalledOnce());
          expect(rig.enqueue.mock.calls[0]![0].intent).toMatchObject({
            prompt: 'Saved motion',
            authorizedCreditBudget: 17,
            settings: { resolution: '720p', batchCount: 2 },
          });
        });
        it('the status chip reflects ready, blocked with reason, running, has video, failed and uncertain', () => {
          const scene = (job: StudioGenerationResultView): StudioSceneResultView => ({
            sceneOrder: 1,
            sceneLabel: 'Cảnh 1',
            generations: [job],
            usableOutputCount: 0,
            requestedOutputCount: 1,
          });
          const job = generation('status_test', [], { targetKind: 'content_result' });
          expect(StudioSurfaces.videoProductionStatus(undefined, null).key).toBe(
            'production.ready',
          );
          expect(StudioSurfaces.videoProductionStatus(undefined, 'dirty').key).toBe(
            'production.blocked',
          );
          expect(
            StudioSurfaces.videoProductionStatus(
              scene({ ...job, state: 'running', terminal: false }),
              null,
            ).key,
          ).toBe('production.running');
          expect(
            StudioSurfaces.videoProductionStatus(
              scene({ ...job, state: 'uncertain', terminal: true }),
              null,
            ).key,
          ).toBe('production.uncertain');
          expect(
            StudioSurfaces.videoProductionStatus(
              scene({ ...job, state: 'failed', terminal: true }),
              null,
            ).key,
          ).toBe('production.failed');
          expect(
            StudioSurfaces.videoProductionStatus(
              scene(
                generation('video_ready', [{ disposition: 'completed', assetId: 'video_asset' }], {
                  targetKind: 'content_result',
                }),
              ),
              null,
            ),
          ).toEqual({ key: 'production.hasVideo', count: 1 });
          expect(
            StudioSurfaces.videoProductionStatus(
              scene(
                generation('frame_ready', [{ disposition: 'completed', assetId: 'frame_asset' }], {
                  targetKind: 'storyboard',
                }),
              ),
              null,
            ).key,
          ).toBe('production.ready');
        });
        it("the detail shows only its shot's videos, newest first, and frames keep their own ratio", async () => {
          const resultJob = (
            id: string,
            shotId: string,
            createdAt: string,
            targetKind: 'storyboard' | 'content_result' = 'content_result',
          ) => ({
            ...generation(id, [{ disposition: 'completed', assetId: 'asset_' + id }], {
              targetKind,
            }),
            shotId,
            createdAt,
          });
          const rig = videoRig({
            results: [
              {
                sceneOrder: 1,
                sceneLabel: 'Cảnh 1',
                requestedOutputCount: 4,
                usableOutputCount: 4,
                generations: [
                  resultJob('old_own', 'shot_second', '2026-10-14T00:00:00.000Z'),
                  resultJob('new_own', 'shot_second', '2026-10-15T00:00:00.000Z'),
                  resultJob('foreign', 'shot_primary', '2026-10-15T01:00:00.000Z'),
                  resultJob('still_own', 'shot_second', '2026-10-15T02:00:00.000Z', 'storyboard'),
                ],
              },
            ],
          });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          fireEvent.click(
            within(screen.getByRole('group', { name: 'Hiển thị tư liệu' })).getByRole('button', {
              name: 'Ảnh',
            }),
          );
          openVideoShot();
          expect(
            [...videoDetail().querySelectorAll('.production-videos [data-job-id]')].map((element) =>
              element.getAttribute('data-job-id'),
            ),
          ).toEqual(['new_own', 'old_own']);
          const image = shotRow('shot_second').querySelector('img')!;
          Object.defineProperties(image, {
            naturalWidth: { value: 1920 },
            naturalHeight: { value: 1080 },
          });
          fireEvent.load(image);
          expect(image.closest('.board-frame')).toHaveStyle({ aspectRatio: '1920 / 1080' });
        });
        it('a live job in another content also shows the Flow-tab hint', async () => {
          vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
          const rig = videoRig();
          let running = true;
          Object.assign(rig.browser, {
            studioJobCenter: vi.fn(async () => ({
              contractVersion: 1 as const,
              projects: [],
              contents: [],
              sceneLabels: [],
              truncated: false,
              totalJobCount: 1,
              entries: [
                {
                  projectId: 'other_project',
                  contentId: 'other_content',
                  sceneOrder: 1,
                  generation: {
                    ...generation('other_live_job', [], {
                      targetKind: 'content_result',
                      state: running ? 'running' : 'succeeded',
                    }),
                    providerId: 'google_flow',
                    terminal: !running,
                  },
                },
              ],
            })),
          });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          expect(
            await screen.findByText(studioMessages.vi['production.flowHint']),
          ).toBeInTheDocument();
          running = false;
          await act(async () => {
            await vi.advanceTimersByTimeAsync(STUDIO_JOB_POLL_MILLISECONDS);
          });
          expect(screen.queryByText(studioMessages.vi['production.flowHint'])).toBeNull();
          vi.useRealTimers();
        });
        it('the Flow-tab hint shows only while a live job is running', async () => {
          const job = {
            ...generation('flow_running', [], { targetKind: 'content_result', state: 'running' }),
            terminal: false,
            providerId: 'google_flow',
            shotId: 'shot_second',
          };
          const results = [
            {
              sceneOrder: 1,
              sceneLabel: 'Cảnh 1',
              requestedOutputCount: 1,
              usableOutputCount: 0,
              generations: [job],
            },
          ];
          const rig = videoRig({ results });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          expect(screen.getByText(studioMessages.vi['production.flowHint'])).toBeInTheDocument();
          tab('Storyboard');
          expect(screen.getByText(studioMessages.vi['production.flowHint'])).toBeInTheDocument();
          for (const state of ['succeeded', 'uncertain', 'manual_review', 'queued', 'failed'])
            expect(
              StudioSurfaces.flowTabIsDriven([
                { ...results[0]!, generations: [{ ...job, state, terminal: true }] },
              ]),
            ).toBe(false);
          expect(
            StudioSurfaces.flowTabIsDriven([
              { ...results[0]!, generations: [{ ...job, providerId: 'deterministic_fake' }] },
            ]),
          ).toBe(false);
          expect(StudioSurfaces.flowTabIsDriven([])).toBe(false);
        });
        it('Tạo shows scenes in order with production cards per active shot and no settings on the cards', async () => {
          const rig = videoRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          fireEvent.click(
            within(screen.getByRole('group', { name: 'Hiển thị tư liệu' })).getByRole('button', {
              name: 'Ảnh',
            }),
          );
          expect(
            [...document.querySelectorAll('.create-scene[data-scene-order="1"]')].map((row) =>
              row.getAttribute('data-shot-id'),
            ),
          ).toEqual(['shot_primary', 'shot_second']);
          expect(document.querySelectorAll('.create-scene[data-scene-order="2"]')).toHaveLength(1);
          expect(shotRow('shot_second')).toHaveTextContent('02 · Cận cảnh Tiểu Hoa quay đầu · 8s');
          expect(shotRow('shot_second')).not.toHaveTextContent('Omni');
          expect(shotRow('shot_second').querySelector('select')).toBeNull();
          expect(shotRow('shot_second').querySelector('img')).toHaveAttribute(
            'src',
            mockedAssetUrl(secondAsset.id),
          );
        });
        it('ticking a scene selects only its eligible shots; the button counts shots', async () => {
          const rig = videoRig({ removed: true });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          fireEvent.click(checkbox(1));
          expect(shotCheckbox(1)).toBeChecked();
          expect(shotCheckbox(2)).not.toBeChecked();
          expect(screen.getByRole('button', { name: 'Xem lại & tạo 1 shot' })).toBeInTheDocument();
        });
        it('the scene checkbox selects only eligible shots, with all four states', async () => {
          const rig = videoRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          expect(checkbox(1)).not.toBeChecked();
          expect(checkbox(1).indeterminate).toBe(false);
          fireEvent.click(shotCheckbox(1));
          expect(checkbox(1).indeterminate).toBe(true);
          fireEvent.click(checkbox(1));
          expect(checkbox(1)).toBeChecked();
          expect(checkbox(1).indeterminate).toBe(false);
          fireEvent.click(checkbox(1));
          expect(checkbox(1)).not.toBeChecked();
        });
        it('a blocked shot is never selected', async () => {
          expect(
            toggleEligibleShotSelection(
              [],
              [
                { key: 'ready', eligible: true },
                { key: 'blocked', eligible: false },
              ],
            ),
          ).toEqual(['ready']);
          const rig = videoRig({ removed: true });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          expect(shotCheckbox(2)).toBeDisabled();
          fireEvent.click(checkbox(1));
          expect(shotCheckbox(2)).not.toBeChecked();
          const review = await reviewVideo(1);
          confirmVideo(review, 1);
          await waitFor(() => expect(rig.enqueue).toHaveBeenCalledOnce());
          expect(rig.enqueue.mock.calls[0]?.[0].studioTarget).toMatchObject({
            shotId: 'shot_primary',
          });
        });
        it('selecting never expands', async () => {
          const rig = videoRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          fireEvent.click(checkbox(1));
          fireEvent.click(shotCheckbox(2));
          for (const row of document.querySelectorAll('.create-scene-row'))
            expect(row).toHaveAttribute('aria-expanded', 'false');
        });
        it('checkboxes are native and keyboard operable', async () => {
          const rig = videoRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          const box = shotCheckbox(2);
          expect(box.type).toBe('checkbox');
          box.focus();
          expect(box).toHaveFocus();
          fireEvent.click(box);
          expect(box).toBeChecked();
          expect(box.closest('label')).toHaveClass('create-scene-pick-target');
        });
        it("an unsaved Kịch bản edit blocks only that shot's row (D7)", async () => {
          const rig = videoRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openScript();
          openRow(1, 2);
          type(1, 2, 'Unsaved second shot');
          tab('Tạo');
          await waitFor(() => expect(shotCheckbox(1)).toBeEnabled());
          expect(shotCheckbox(2)).toBeDisabled();
          expect(shotCheckbox(2)).toHaveAccessibleDescription(
            'Shot có thay đổi chưa lưu ở Kịch bản — lưu hoặc bỏ thay đổi trước khi tạo.',
          );
          fireEvent.click(checkbox(1));
          expect(shotCheckbox(1)).toBeChecked();
          expect(shotCheckbox(2)).not.toBeChecked();
          tab('Kịch bản');
          fireEvent.click(within(panel(1, 2)).getByRole('button', { name: 'Bỏ thay đổi' }));
          tab('Tạo');
          await waitFor(() => expect(shotCheckbox(2)).toBeEnabled());
        });
        it('a scene with no eligible shot is disabled', async () => {
          const rig = videoRig({ removed: true });
          rig.drafts['1:'] = { ...baseConfiguration, model: 'Removed primary model' };
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openScript();
          tab('Tạo');
          await waitFor(() => expect(checkbox(2)).toBeEnabled());
          expect(checkbox(1)).toBeDisabled();
          expect(shotCheckbox(1)).toBeDisabled();
          expect(shotCheckbox(2)).toBeDisabled();
        });
        it('a shot imported from JSON with no saved draft is eligible and uses the video default', async () => {
          const rig = videoRig({ missing: true });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          expect(shotCheckbox(2)).toBeEnabled();
          fireEvent.click(shotCheckbox(2));
          const review = await reviewVideo(1);
          expect(review).toHaveTextContent('Cấu hình mặc định');
          expect(review).toHaveTextContent('Cận cảnh Tiểu Hoa quay đầu');
          confirmVideo(review, 1);
          await waitFor(() => expect(rig.enqueue).toHaveBeenCalledOnce());
          const input = rig.enqueue.mock.calls[0]![0];
          expect(input.intent.settings).toMatchObject({
            model: 'Synthetic Test Video Model',
            aspectRatio: '9:16',
            resolution: '360p',
            duration: '8s',
            batchCount: 1,
          });
          expect(input.studioTarget).toMatchObject({
            shotId: 'shot_second',
            expectedShotContentRevision: 1,
          });
          expect(
            input.intent.references.some(
              (reference) =>
                reference.kind === 'managed_asset' && reference.assetId === secondAsset.id,
            ),
          ).toBe(true);
        });
        it('a removed model blocks only that shot', async () => {
          const rig = videoRig({ removed: true });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          expect(shotCheckbox(2)).toBeDisabled();
          expect(shotCheckbox(2)).toHaveAccessibleDescription('Model không còn khả dụng');
          expect(shotCheckbox(1)).toBeEnabled();
        });
        it('frame choice owed blocks only that shot', async () => {
          const result = {
            sceneOrder: 1,
            sceneLabel: 'Cảnh 1',
            requestedOutputCount: 2,
            usableOutputCount: 2,
            generations: [
              {
                ...generation(
                  'job_second_images',
                  [
                    { disposition: 'completed' as const, assetId: 'new1' },
                    { disposition: 'completed' as const, assetId: 'new2' },
                  ],
                  { targetKind: 'storyboard' },
                ),
                shotId: 'shot_second',
                shotOrder: 2,
              },
            ],
          };
          const rig = videoRig({ results: [result] });
          rig.shots[1]!.storyboardFrame = null;
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          expect(shotCheckbox(2)).toBeDisabled();
          expect(shotCheckbox(1)).toBeEnabled();
        });
        it("Shot 2's video prompt is built from Shot 2's fields", async () => {
          const rig = videoRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          fireEvent.click(shotCheckbox(2));
          const review = await reviewVideo(1);
          expect(review.querySelector('.confirm-prompt')?.textContent).toContain(
            'Cận cảnh Tiểu Hoa quay đầu\nChuyển động của shot hai',
          );
          expect(review.querySelector('.confirm-prompt')?.textContent).not.toContain('Cảnh một');
        });
        it("Shot 2's video uses Shot 2's own frame as reference, never Shot 1's", async () => {
          const rig = videoRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          fireEvent.click(shotCheckbox(2));
          const review = await reviewVideo(1);
          confirmVideo(review, 1);
          await waitFor(() => expect(rig.enqueue).toHaveBeenCalledOnce());
          const intent = rig.enqueue.mock.calls[0]![0].intent;
          expect(
            intent.references.map((ref) => (ref.kind === 'managed_asset' ? ref.assetId : null)),
          ).toContain(secondAsset.id);
          expect(
            intent.references.map((ref) => (ref.kind === 'managed_asset' ? ref.assetId : null)),
          ).not.toContain(launchStoryboardAsset.id);
        });
        it("a Shot 2 video job records Shot 2's shot_id and content revision", async () => {
          const rig = videoRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          fireEvent.click(shotCheckbox(2));
          const review = await reviewVideo(1);
          confirmVideo(review, 1);
          await waitFor(() => expect(rig.enqueue).toHaveBeenCalledOnce());
          expect(rig.enqueue.mock.calls[0]![0].studioTarget).toMatchObject({
            kind: 'content_result',
            shotId: 'shot_second',
            expectedShotContentRevision: 1,
          });
        });
        it('two shots of one scene become two jobs with their own approval, intent and clientRequestId', async () => {
          const rig = videoRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          fireEvent.click(checkbox(1));
          const review = await reviewVideo(2);
          confirmVideo(review, 2);
          await waitFor(() => expect(rig.enqueue).toHaveBeenCalledTimes(2));
          const calls = rig.enqueue.mock.calls.map(([input]) => input);
          expect(new Set(calls.map((input) => input.clientRequestId)).size).toBe(2);
          expect(new Set(calls.map((input) => input.approvalRequestId)).size).toBe(2);
          expect(calls.map((input) => (input.studioTarget as { shotId?: string }).shotId)).toEqual([
            'shot_primary',
            'shot_second',
          ]);
          expect(calls[0]!.intent.prompt).not.toBe(calls[1]!.intent.prompt);
          expect(shotCheckbox(1)).not.toBeChecked();
          expect(shotCheckbox(2)).not.toBeChecked();
        });
        it('a shot edited after review is refused as stale; the others run', async () => {
          const rig = videoRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          fireEvent.click(checkbox(1));
          const review = await reviewVideo(2);
          rig.shots[0]!.contentRevision += 1;
          confirmVideo(review, 2);
          await waitFor(() => expect(rig.enqueue).toHaveBeenCalledOnce());
          expect(rig.enqueue.mock.calls[0]![0].studioTarget).toMatchObject({
            shotId: 'shot_second',
          });
          expect(review).toHaveTextContent('Không tạo shot này: shot đã được sửa sau khi xem lại.');
        });
        it('a failed shot does not stop the next; queued shots leave the selection', async () => {
          const rig = videoRig();
          rig.enqueue.mockImplementation(async (input) => {
            if ((input.studioTarget as { shotId?: string }).shotId === 'shot_primary')
              throw new BrowserApplicationError('PREFLIGHT_BLOCKED', false, 'blocked first');
            return queuedJob('job_second');
          });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openVideo();
          fireEvent.click(checkbox(1));
          const review = await reviewVideo(2);
          confirmVideo(review, 2);
          await waitFor(() => expect(rig.enqueue).toHaveBeenCalledTimes(2));
          expect(shotCheckbox(1)).toBeChecked();
          expect(shotCheckbox(2)).not.toBeChecked();
        });
        it('library shows Cảnh N · Shot M', async () => {
          const rig = videoRig();
          rig.browser.studioProjectLibraryList = vi.fn(async () => [
            {
              ...outfitLibraryItem,
              generatedFor: {
                target: 'content_result' as const,
                contentTitle: launchContent.title,
                sceneOrder: 1,
                shotOrder: 2,
                characterName: null,
              },
            },
          ]);
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
          fireEvent.click(await screen.findByRole('button', { name: 'Thư viện' }));
          expect(
            await screen.findByText('Tạo cho ' + launchContent.title + ' · Cảnh 1 · Shot 2'),
          ).toBeInTheDocument();
        });
        it('opening another content item with unsaved shot values asks first', async () => {
          const rig = videoRig();
          const original = StudioSurfaces.ProjectSurface;
          const first = (await rig.browser.studioContentsGet(launchContent.id))!;
          const other = { ...first, id: 'content_other', title: 'Other content' };
          rig.browser.studioContentsList = vi.fn(async () => [first, other]);
          const surface = vi.spyOn(StudioSurfaces, 'ProjectSurface').mockImplementation((props) => (
            <>
              <button type="button" onClick={() => props.onContentOpen(other.id)}>
                Open another content item
              </button>
              <OriginalSurface {...props} />
            </>
          ));
          function OriginalSurface(props: Parameters<typeof original>[0]) {
            return original(props);
          }
          try {
            render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            fireEvent.click(await screen.findByRole('button', { name: 'Mở dự án' }));
            fireEvent.click((await screen.findAllByRole('button', { name: 'Mở nội dung' }))[0]!);
            await screen.findByRole('heading', { name: 'Kịch bản theo từng cảnh' });
            openRow(1, 2);
            type(1, 2, 'Kept until leave');
            fireEvent.click(screen.getByRole('button', { name: 'Open another content item' }));
            expect(screen.getByRole('alertdialog')).toBeInTheDocument();
            fireEvent.click(screen.getByRole('button', { name: 'Ở lại' }));
            expect(description(1, 2)).toHaveValue('Kept until leave');
            fireEvent.click(screen.getByRole('button', { name: 'Open another content item' }));
            fireEvent.click(screen.getByRole('button', { name: 'Bỏ thay đổi và rời' }));
            expect(
              await screen.findByRole('heading', { name: 'Other content' }),
            ).toBeInTheDocument();
            expect(rig.save).not.toHaveBeenCalled();
          } finally {
            surface.mockRestore();
          }
        });

        it('Retry from Kết quả opens Tạo on the original shot', async () => {
          const rig = videoRig({
            results: [
              {
                sceneOrder: 1,
                sceneLabel: 'Cảnh 1',
                requestedOutputCount: 0,
                usableOutputCount: 0,
                generations: [
                  {
                    ...generation('job_second_video', [], {
                      state: 'failed',
                      targetKind: 'content_result',
                    }),
                    shotId: 'shot_second',
                    shotOrder: 2,
                  },
                ],
              },
            ],
          });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openScript();
          tab('Kết quả');
          fireEvent.click(await screen.findByRole('button', { name: 'Mở cấu hình Tạo' }));
          await waitFor(() =>
            expect(shotRow('shot_second').querySelector('.create-scene-row')).toHaveAttribute(
              'aria-expanded',
              'true',
            ),
          );
          expect(shotRow('shot_primary').querySelector('.create-scene-row')).toHaveAttribute(
            'aria-expanded',
            'false',
          );
        });
        it.each([
          ['project', '← Tất cả dự án'],
          ['rail', 'Trung tâm việc'],
        ] as const)(
          'leaving through the %s link with unsaved shot values asks first; Ở lại keeps the values; Bỏ thay đổi và rời discards and navigates',
          async (_route, name) => {
            const rig = videoRig();
            render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openScript();
            openRow(1, 2);
            type(1, 2, 'Unsaved guard words');
            fireEvent.click(screen.getByRole('button', { name }));
            expect(screen.getByRole('alertdialog')).toBeInTheDocument();
            fireEvent.click(screen.getByRole('button', { name: 'Ở lại' }));
            expect(description(1, 2)).toHaveValue('Unsaved guard words');
            fireEvent.click(screen.getByRole('button', { name }));
            fireEvent.click(screen.getByRole('button', { name: 'Bỏ thay đổi và rời' }));
            await waitFor(() =>
              expect(
                screen.queryByRole('heading', { name: 'Kịch bản theo từng cảnh' }),
              ).not.toBeInTheDocument(),
            );
            expect(rig.save).not.toHaveBeenCalled();
          },
        );
      });

      describe('M06-2c1 storyboard', () => {
        const thirdShot = (overrides: Partial<StudioShotView> = {}) =>
          shotView({
            shotId: 'shot_third',
            shotOrder: 3,
            visualDescription: 'Tiểu Hoa đi xa dần',
            storyboardPrompt: 'Wide shot at dusk, walking away',
            ...overrides,
          });
        const threeShots = () => [...twoShots(), thirdShot()];
        const imageConfiguration: LaunchConfiguration = {
          ...baseConfiguration,
          model: 'Nano Banana 2',
          resolution: '',
          duration: '',
        };
        const flowImageModels = (models: string[]): ProviderCapabilityView => ({
          ...flowWithImage,
          capabilities: flowWithImage.capabilities.map((capability) =>
            capability.mediaType === 'image' ? { ...capability, models } : capability,
          ),
        });

        /** The 2b rig, with storyboard drafts per `scene:shotId` key and shot-resolved results. */
        function boardRig(
          options: {
            shots?: StudioShotView[];
            drafts?: Record<string, LaunchConfiguration>;
            results?: StudioSceneResultView[];
            providers?: ProviderCapabilityView[];
          } = {},
        ) {
          const rig = shotRig({ shots: options.shots ?? threeShots() });
          const drafts: Record<string, LaunchConfiguration> = { ...(options.drafts ?? {}) };
          const revisions: Record<string, number> = Object.fromEntries(
            Object.keys(drafts).map((key) => [key, 1]),
          );
          const keyOf = (key: { sceneOrder: number; shotId?: string }) =>
            `${String(key.sceneOrder)}:${key.shotId ?? ''}`;
          const stored = (key: StudioDraftKey) => {
            const configuration = drafts[keyOf(key)];
            return configuration
              ? {
                  ...savedDraft(key.sceneOrder, configuration),
                  targetKind: 'storyboard' as const,
                  ...(key.shotId ? { shotId: key.shotId } : {}),
                  revision: revisions[keyOf(key)] ?? 1,
                }
              : null;
          };
          const draftGet = vi.fn(async (key: StudioDraftKey) =>
            key.targetKind === 'storyboard' ? stored(key) : null,
          );
          const draftSave = vi.fn(async (input: StudioGenerationDraftSaveInput) => {
            drafts[keyOf(input)] = input.configuration;
            revisions[keyOf(input)] = (revisions[keyOf(input)] ?? 0) + 1;
            return stored(input)!;
          });
          Object.assign(rig.browser, {
            studioGenerationDraftGet: draftGet,
            studioGenerationDraftSave: draftSave,
            studioContentResults: vi.fn(async () => options.results ?? []),
            ...(options.providers
              ? { providerCapabilitiesList: vi.fn(async () => options.providers) }
              : {}),
          });
          rig.enqueue.mockImplementation(async (input: EnqueueInput) => {
            const target = input.studioTarget as EnqueueInput['studioTarget'] & { shotId?: string };
            return queuedJob(`job_${target.shotId ?? `scene_${String(target.sceneOrder)}`}`);
          });
          return { ...rig, draftGet, draftSave, drafts, revisions };
        }

        const boardScenes = () => document.querySelector<HTMLElement>('.board-scenes')!;
        const card = (name: string) => within(boardScenes()).getByRole('article', { name });
        const cardsOf = (scene: number) => [
          ...boardScenes().querySelectorAll<HTMLElement>(
            `.board-scene[data-scene-order="${String(scene)}"] .board-card`,
          ),
        ];
        const openCard = (name: string) =>
          fireEvent.click(within(card(name)).getByRole('button', { name: `Mở ${name}` }));
        const detail = (name: string) => screen.getByRole('region', { name });
        const shotBox = (name: string) =>
          screen.getByRole<HTMLInputElement>('checkbox', { name: `Chọn ${name} để tạo` });
        const sceneBox = (scene: number) =>
          screen.getByRole<HTMLInputElement>('checkbox', {
            name: `Chọn mọi shot đủ điều kiện của Cảnh ${String(scene)}`,
          });
        const describedText = (input: HTMLElement) => {
          const id = input.getAttribute('aria-describedby');
          return id ? (document.getElementById(id)?.textContent ?? '') : '';
        };
        const boardReview = () => screen.getByRole('region', { name: 'Xem lại các shot sẽ tạo' });
        const promptOf = (region: HTMLElement) =>
          within(region).getByLabelText<HTMLTextAreaElement>('Nội dung gửi cho nhà cung cấp');

        async function openBoard() {
          await openScript();
          tab('Storyboard');
          await screen.findByRole('heading', { name: /^Nhảy trước camera · 3 cảnh · /u });
        }
        /** Waits until every shot's storyboard draft has been read, so eligibility is settled. */
        async function boardSettled(names: string[]) {
          for (const name of names)
            await waitFor(() =>
              expect(describedText(shotBox(name))).not.toBe('Đang đọc cấu hình khung hình…'),
            );
        }

        it('a JSON-imported requirement matched by filename lands in its role slot; an unmatched one leaves the slot empty with the expected label', async () => {
          const imported = parseStudioScriptImport(
            JSON.stringify({
              schema_version: 'echoo-script-v2',
              content: { title: 'Imported slots' },
              scenes: [
                {
                  order: 1,
                  character_hints: [launchCanonical.label + '.jpg'],
                  reference_requirements: [
                    { type: 'product', label: outfitReference.label + '.png' },
                    { type: 'location', label: 'Bãi biển chưa tải.webp' },
                  ],
                  shots: [{ order: 1, duration_sec: 8, visual_description: 'Imported shot' }],
                },
              ],
            }),
            [studioProject.character],
            [flowWithImage],
            0,
          ).scenes[0]!;
          const rig = boardRig();
          const originalGet = rig.browser.studioContentsGet;
          rig.browser.studioContentsGet = vi.fn(async (id: string) => {
            const current = (await originalGet(id))!;
            return {
              ...current,
              sceneDetails: {
                ...current.sceneDetails,
                '1': {
                  ...current.sceneDetails!['1']!,
                  characterHints: imported.characterHints,
                  referenceRequirements: imported.referenceRequirements,
                },
              },
            };
          });
          rig.browser.studioContentsList = vi.fn(async () => [
            (await rig.browser.studioContentsGet(launchContent.id))!,
          ]);
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          openCard('Cảnh 1 · Shot 2');
          const region = detail('Cảnh 1 · Shot 2');
          await waitFor(() => expect(region).toHaveTextContent(outfitReference.label));
          expect(
            within(region).getByRole('group', { name: 'Sản phẩm / Đạo cụ' }),
          ).toHaveTextContent(outfitReference.label);
          const missing = within(region).getByRole('group', { name: 'Bối cảnh' });
          expect(missing).toHaveTextContent('Chưa có: Bãi biển chưa tải.webp');
          expect(missing).toHaveTextContent('Trống');
          expect(missing.querySelector('img')).not.toBeInTheDocument();
          fireEvent.change(promptOf(region), {
            target: { value: 'Imported shot with matched reference' },
          });
          await waitFor(() =>
            expect(within(region).getByRole('button', { name: 'Lưu' })).toBeEnabled(),
          );
          fireEvent.click(within(region).getByRole('button', { name: 'Lưu' }));
          await waitFor(() => expect(rig.draftSave).toHaveBeenCalledOnce());
          expect(rig.drafts['1:shot_second']?.referenceSlots).toEqual([
            { role: 'character', key: launchCanonical.id },
            { role: 'product', key: outfitReference.id },
          ]);
        });
        it('unsaved Storyboard detail values survive a tab switch', async () => {
          const rig = boardRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          openCard('Cảnh 1 · Shot 2');
          await waitFor(() =>
            expect(detail('Cảnh 1 · Shot 2')).toHaveTextContent('Chưa lưu cấu hình'),
          );
          fireEvent.change(promptOf(detail('Cảnh 1 · Shot 2')), {
            target: { value: 'Storyboard draft stays' },
          });
          tab('Tạo');
          tab('Storyboard');
          openCard('Cảnh 1 · Shot 2');
          await waitFor(() =>
            expect(promptOf(detail('Cảnh 1 · Shot 2'))).toHaveValue('Storyboard draft stays'),
          );
          expect(shotBox('Cảnh 1 · Shot 2')).toBeDisabled();
        });
        it('Bỏ thay đổi discards only that shot and kind', async () => {
          const rig = boardRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          for (const position of [1, 2]) {
            openCard(`Cảnh 1 · Shot ${position}`);
            await waitFor(() =>
              expect(detail(`Cảnh 1 · Shot ${position}`)).toHaveTextContent('Chưa lưu cấu hình'),
            );
            fireEvent.change(promptOf(detail(`Cảnh 1 · Shot ${position}`)), {
              target: { value: `Image draft ${position}` },
            });
          }
          tab('Tạo');
          const card = document.querySelector<HTMLElement>(
            '.create-scene[data-shot-id="shot_second"]',
          )!;
          fireEvent.click(within(card).getByRole('button'));
          const video = screen.getByRole('region', { name: 'Cảnh 1 · Shot 2 — Tạo video' });
          await waitFor(() => expect(video).toHaveTextContent('Chưa lưu cấu hình'));
          fireEvent.change(within(video).getByLabelText('Nội dung gửi cho nhà cung cấp'), {
            target: { value: 'Video draft' },
          });
          tab('Storyboard');
          openCard('Cảnh 1 · Shot 2');
          await waitFor(() =>
            expect(
              within(detail('Cảnh 1 · Shot 2')).getByRole('button', { name: 'Bỏ thay đổi' }),
            ).toBeEnabled(),
          );
          fireEvent.click(
            within(detail('Cảnh 1 · Shot 2')).getByRole('button', { name: 'Bỏ thay đổi' }),
          );
          expect(promptOf(detail('Cảnh 1 · Shot 2'))).not.toHaveValue('Image draft 2');
          openCard('Cảnh 1 · Shot 1');
          expect(promptOf(detail('Cảnh 1 · Shot 1'))).toHaveValue('Image draft 1');
          tab('Tạo');
          fireEvent.click(
            within(
              document.querySelector<HTMLElement>('.create-scene[data-shot-id="shot_second"]')!,
            ).getByRole('button'),
          );
          expect(
            within(
              screen.getByRole('region', { name: 'Cảnh 1 · Shot 2 — Tạo video' }),
            ).getByLabelText('Nội dung gửi cho nhà cung cấp'),
          ).toHaveValue('Video draft');
        });

        describe('storyboard grid size', () => {
          beforeEach(() => window.localStorage.removeItem('echoo.storyboard.gridSize'));
          afterEach(() => window.localStorage.removeItem('echoo.storyboard.gridSize'));
          const size = (value: string) => screen.getByRole('button', { name: value });
          it('S/M/L change density without changing grouping, order, selection or open unsaved detail', async () => {
            const rig = boardRig();
            render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openBoard();
            await boardSettled(['Cảnh 1 · Shot 1', 'Cảnh 1 · Shot 2', 'Cảnh 1 · Shot 3']);
            expect(size('M')).toHaveAttribute('aria-pressed', 'true');
            fireEvent.click(shotBox('Cảnh 1 · Shot 1'));
            openCard('Cảnh 1 · Shot 2');
            const opened = detail('Cảnh 1 · Shot 2');
            await waitFor(() => expect(promptOf(opened).value).toContain('Cận cảnh'));
            fireEvent.change(promptOf(opened), { target: { value: 'Unsaved frame words' } });
            const order = [...boardScenes().querySelectorAll('.board-card')].map((el) =>
              el.getAttribute('aria-label'),
            );
            const calls = rig.draftGet.mock.calls.length;
            for (const value of ['S', 'L', 'M']) {
              fireEvent.click(size(value));
              expect(document.querySelector('.storyboard-board')).toHaveClass(
                'board-size-' + value,
              );
              expect(size(value)).toHaveAttribute('aria-pressed', 'true');
              expect(shotBox('Cảnh 1 · Shot 1')).toBeChecked();
              expect(detail('Cảnh 1 · Shot 2')).toBe(opened);
              expect(promptOf(opened)).toHaveValue('Unsaved frame words');
              expect(
                [...boardScenes().querySelectorAll('.board-card')].map((el) =>
                  el.getAttribute('aria-label'),
                ),
              ).toEqual(order);
              expect(cardsOf(2)).toHaveLength(1);
            }
            expect(rig.draftGet).toHaveBeenCalledTimes(calls);
            expect(rig.draftSave).not.toHaveBeenCalled();
            expect(rig.enqueue).not.toHaveBeenCalled();
          });
          it('the grid preference is restored after a remount', async () => {
            const rig = boardRig();
            const mounted = render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openBoard();
            fireEvent.click(size('S'));
            mounted.unmount();
            render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openBoard();
            expect(size('S')).toHaveAttribute('aria-pressed', 'true');
          });
          it('a storage failure falls back to M and size changes remain usable', async () => {
            const rig = boardRig();
            const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
              throw Error('blocked');
            });
            const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
              throw Error('blocked');
            });
            try {
              render(
                <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
              );
              await openBoard();
              expect(size('M')).toHaveAttribute('aria-pressed', 'true');
              fireEvent.click(size('L'));
              expect(size('L')).toHaveAttribute('aria-pressed', 'true');
            } finally {
              get.mockRestore();
              set.mockRestore();
            }
          });
          it('portrait and landscape frames retain their aspect', async () => {
            const rig = boardRig({
              drafts: {
                '1:': imageConfiguration,
                '2:': { ...imageConfiguration, aspect: '16:9' },
              },
            });
            render(
              <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
            );
            await openBoard();
            await waitFor(() =>
              expect(
                cardsOf(2)[0]!.querySelector<HTMLElement>('.board-frame')!.style.aspectRatio,
              ).toBe('16 / 9'),
            );
            expect(
              cardsOf(1)[0]!.querySelector<HTMLElement>('.board-frame')!.style.aspectRatio,
            ).toBe('9 / 16');
            fireEvent.click(size('S'));
            expect(
              cardsOf(2)[0]!.querySelector<HTMLElement>('.board-frame')!.style.aspectRatio,
            ).toBe('16 / 9');
          });
        });

        // ---------------------------------------------------------------------------- board

        it('the storyboard shows scenes in order with their active shots as frame cards, and no settings', async () => {
          const rig = boardRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          expect(
            screen.getByRole('heading', {
              name: 'Nhảy trước camera · 3 cảnh · 5 shot · 40 giây',
            }),
          ).toBeInTheDocument();
          expect(screen.getByText('Khung hình 9:16')).toBeInTheDocument();
          // Scenes stay separate, in story order, each under its own light header.
          expect(
            [...boardScenes().querySelectorAll('.board-scene')].map((scene) =>
              scene.getAttribute('data-scene-order'),
            ),
          ).toEqual(['1', '2', '3']);
          expect(
            screen.getByRole('heading', { name: 'Cảnh 1 — Cảnh 1 · 3 shot · 24 giây' }),
          ).toBeInTheDocument();
          // Scene 1's active shots, in shot order, one line each.
          expect(cardsOf(1).map((item) => item.getAttribute('aria-label'))).toEqual([
            'Cảnh 1 · Shot 1',
            'Cảnh 1 · Shot 2',
            'Cảnh 1 · Shot 3',
          ]);
          expect(
            cardsOf(1).map((item) => item.querySelector('.board-card-line')?.textContent),
          ).toEqual([
            '01 · Toàn cảnh con đường ven biển · 8s',
            '02 · Cận cảnh Tiểu Hoa quay đầu · 8s',
            '03 · Tiểu Hoa đi xa dần · 8s',
          ]);
          // The frame is drawn at the request's shape.
          expect(cardsOf(1)[0]!.querySelector<HTMLElement>('.board-frame')?.style.aspectRatio).toBe(
            '9 / 16',
          );
          // Nothing else: no provider, model, ratio, budget or setting on the board.
          expect(within(boardScenes()).queryAllByRole('combobox')).toEqual([]);
          expect(within(boardScenes()).queryAllByRole('textbox')).toEqual([]);
          expect(boardScenes().textContent).not.toMatch(/Nano Banana|Google Flow|credit|×1|9:16/u);
          expect(document.querySelector('.generation-surface')).toBeNull();
          // Keyboard reachable: each card opens from a native button, each pick is a native box.
          expect(
            within(card('Cảnh 1 · Shot 1')).getByRole('button', { name: 'Mở Cảnh 1 · Shot 1' }),
          ).toBeEnabled();
          expect(shotBox('Cảnh 1 · Shot 1').type).toBe('checkbox');
        });

        it('a legacy scene shows one card', async () => {
          const rig = boardRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          expect(cardsOf(2).map((item) => item.getAttribute('aria-label'))).toEqual(['Cảnh 2']);
          expect(cardsOf(2)[0]!.querySelector('.board-card-line')?.textContent).toBe(
            '01 · Cảnh hai · 8s',
          );
          expect(
            screen.getByRole('heading', { name: 'Cảnh 2 — Cảnh 2 · 1 shot · 8 giây' }),
          ).toBeInTheDocument();
          // Its frame is the scene's frame, exactly as before shots existed.
          expect(within(card('Cảnh 2')).getByRole('img', { name: 'Cảnh 2' })).toHaveAttribute(
            'src',
            mockedAssetUrl(launchStoryboardAsset.id),
          );
        });

        it("clicking a card opens only that shot's settings, and opening another closes it", async () => {
          const rig = boardRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          openCard('Cảnh 1 · Shot 2');
          const opened = detail('Cảnh 1 · Shot 2');
          // One detail area, under its row: the next element after its card.
          expect(card('Cảnh 1 · Shot 2').nextElementSibling).toBe(opened);
          expect(document.querySelectorAll('.board-detail')).toHaveLength(1);
          expect(
            within(opened).getByRole('heading', { name: 'Cảnh 1 · Shot 2' }),
          ).toBeInTheDocument();
          expect(within(opened).getByText('Cận cảnh Tiểu Hoa quay đầu')).toBeInTheDocument();
          expect(
            within(opened).getByRole('button', { name: 'Sửa ở Kịch bản' }),
          ).toBeInTheDocument();
          // Image settings only: model, ratio, options, references, budget — never a video setting.
          await waitFor(() =>
            expect(within(opened).getByRole('combobox', { name: 'Mô hình' })).toHaveValue(
              'Nano Banana 2',
            ),
          );
          expect(within(opened).getByRole('combobox', { name: 'Khung hình' })).toHaveValue('9:16');
          expect(within(opened).getByRole('combobox', { name: 'Số phương án' })).toHaveValue('1');
          expect(
            within(opened).getByRole('spinbutton', { name: /Trần chi cho lần tạo này/u }),
          ).toBeInTheDocument();
          expect(
            within(opened).queryByRole('combobox', { name: /Độ phân giải|Thời lượng/u }),
          ).not.toBeInTheDocument();
          for (const action of ['Lưu', 'Bỏ thay đổi', 'Xem lại & tạo'])
            expect(within(opened).getByRole('button', { name: action })).toBeInTheDocument();
          expect(card('Cảnh 1 · Shot 2').querySelector('[aria-expanded]')).toHaveAttribute(
            'aria-expanded',
            'true',
          );
          // Opening another card closes the first.
          openCard('Cảnh 1 · Shot 3');
          expect(screen.queryByRole('region', { name: 'Cảnh 1 · Shot 2' })).not.toBeInTheDocument();
          expect(detail('Cảnh 1 · Shot 3')).toBeInTheDocument();
          expect(document.querySelectorAll('.generation-surface')).toHaveLength(1);
          // And `Sửa ở Kịch bản` opens that very shot in Kịch bản.
          fireEvent.click(
            within(detail('Cảnh 1 · Shot 3')).getByRole('button', { name: 'Sửa ở Kịch bản' }),
          );
          expect(
            await screen.findByRole('heading', { name: 'Kịch bản theo từng cảnh' }),
          ).toBeInTheDocument();
          expect(description(1, 3)).toHaveValue('Tiểu Hoa đi xa dần');
        });

        it("the image prompt is stored in that shot's draft and never in its Kịch bản fields", async () => {
          const rig = boardRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          // The default prompt is the shot's storyboard prompt, else its visual description.
          openCard('Cảnh 1 · Shot 2');
          await waitFor(() =>
            expect(promptOf(detail('Cảnh 1 · Shot 2')).value).toMatch(
              /^Cận cảnh Tiểu Hoa quay đầu\n/u,
            ),
          );
          openCard('Cảnh 1 · Shot 3');
          const third = detail('Cảnh 1 · Shot 3');
          await waitFor(() =>
            expect(promptOf(third).value).toMatch(/^Wide shot at dusk, walking away\n/u),
          );
          fireEvent.change(promptOf(third), { target: { value: 'Close-up, golden light' } });
          fireEvent.click(within(third).getByRole('button', { name: 'Lưu' }));
          await waitFor(() => expect(rig.draftSave).toHaveBeenCalledOnce());
          expect(rig.draftSave.mock.calls[0]?.[0]).toMatchObject({
            contentId: launchContent.id,
            sceneOrder: 1,
            targetKind: 'storyboard',
            shotId: 'shot_third',
            expectedRevision: 0,
            configuration: { promptOverride: 'Close-up, golden light', model: 'Nano Banana 2' },
          });
          // `Bỏ thay đổi` puts the saved prompt back and writes nothing.
          fireEvent.change(promptOf(third), { target: { value: 'Something else' } });
          fireEvent.click(within(third).getByRole('button', { name: 'Bỏ thay đổi' }));
          expect(promptOf(third)).toHaveValue('Close-up, golden light');
          // The primary's draft is the scene row: saved by the scene key, with no shot id.
          openCard('Cảnh 1 · Shot 1');
          const first = detail('Cảnh 1 · Shot 1');
          await waitFor(() =>
            expect(promptOf(first).value).toMatch(/^Toàn cảnh con đường ven biển\n/u),
          );
          fireEvent.change(promptOf(first), { target: { value: 'Opening frame' } });
          fireEvent.click(within(first).getByRole('button', { name: 'Lưu' }));
          await waitFor(() => expect(rig.draftSave).toHaveBeenCalledTimes(2));
          expect(rig.draftSave.mock.calls[1]?.[0]).not.toHaveProperty('shotId');
          expect(rig.draftSave.mock.calls[1]?.[0]).toMatchObject({
            sceneOrder: 1,
            targetKind: 'storyboard',
            configuration: { promptOverride: 'Opening frame' },
          });
          // Never the shot's Kịch bản fields.
          expect(rig.save).not.toHaveBeenCalled();
          expect(rig.implicitSave).not.toHaveBeenCalled();
        });

        it('a card with no frame shows Tạo khung hình', async () => {
          const rig = boardRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          expect(
            within(card('Cảnh 1 · Shot 1')).queryByRole('button', { name: 'Tạo khung hình' }),
          ).not.toBeInTheDocument();
          expect(
            within(card('Cảnh 1 · Shot 2')).getByText('Chưa có khung hình'),
          ).toBeInTheDocument();
          expect(
            within(card('Cảnh 3')).getByRole('button', { name: 'Tạo khung hình' }),
          ).toBeInTheDocument();
          fireEvent.click(
            within(card('Cảnh 1 · Shot 2')).getByRole('button', { name: 'Tạo khung hình' }),
          );
          expect(detail('Cảnh 1 · Shot 2')).toBeInTheDocument();
        });

        it('archived shots do not appear', async () => {
          const rig = boardRig({
            shots: [
              ...twoShots(),
              thirdShot({ archived: true, archivedAt: project.createdAt, shotOrder: null }),
            ],
          });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openScript();
          tab('Storyboard');
          expect(
            await screen.findByRole('heading', {
              name: 'Nhảy trước camera · 3 cảnh · 4 shot · 32 giây',
            }),
          ).toBeInTheDocument();
          expect(cardsOf(1).map((item) => item.getAttribute('aria-label'))).toEqual([
            'Cảnh 1 · Shot 1',
            'Cảnh 1 · Shot 2',
          ]);
          expect(boardScenes().textContent).not.toContain('Tiểu Hoa đi xa dần');
        });

        it("a reorder in Kịch bản reorders the board and keeps each shot's frame and draft", async () => {
          const rig = boardRig({
            shots: twoShots().map((shot) =>
              shot.shotId === 'shot_second'
                ? { ...shot, storyboardFrame: frameOn('asset_second_frame') }
                : shot,
            ),
            drafts: {
              '1:shot_second': { ...imageConfiguration, promptOverride: 'Bản riêng của shot hai' },
            },
          });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          const frameOf = (name: string) =>
            within(card(name)).getByRole('img', { name }).getAttribute('src');
          expect(frameOf('Cảnh 1 · Shot 1')).toBe(mockedAssetUrl(launchStoryboardAsset.id));
          expect(frameOf('Cảnh 1 · Shot 2')).toBe(mockedAssetUrl('asset_second_frame'));
          tab('Kịch bản');
          openRow(1, 1);
          fireEvent.click(within(panel(1, 1)).getByRole('button', { name: '↓ Xuống' }));
          await waitFor(() => expect(rig.reorder).toHaveBeenCalledOnce());
          await waitFor(() => expect(rowTexts(1)[0]).toMatch(/^Shot 1Cận cảnh/u));
          tab('Storyboard');
          await screen.findByRole('heading', { name: /^Nhảy trước camera · /u });
          // The board follows the new order; each frame stays with its shot.
          expect(
            cardsOf(1).map((item) => item.querySelector('.board-card-line')?.textContent),
          ).toEqual([
            '01 · Cận cảnh Tiểu Hoa quay đầu · 8s',
            '02 · Toàn cảnh con đường ven biển · 8s',
          ]);
          expect(frameOf('Cảnh 1 · Shot 1')).toBe(mockedAssetUrl('asset_second_frame'));
          expect(frameOf('Cảnh 1 · Shot 2')).toBe(mockedAssetUrl(launchStoryboardAsset.id));
          // And each draft: the moved shot still opens on its own saved prompt.
          openCard('Cảnh 1 · Shot 1');
          await waitFor(() =>
            expect(promptOf(detail('Cảnh 1 · Shot 1'))).toHaveValue('Bản riêng của shot hai'),
          );
          openCard('Cảnh 1 · Shot 2');
          await waitFor(() =>
            expect(promptOf(detail('Cảnh 1 · Shot 2')).value).toMatch(
              /^Toàn cảnh con đường ven biển\n/u,
            ),
          );
        });

        // --------------------------------------------------------------------------- results

        /** Scene 1 explicit: two jobs before conversion, then one per shot; scene 2 legacy. */
        function shotResults(): StudioSceneResultView[] {
          const at = (minute: number) => new Date(Date.UTC(2026, 9, 14, 9, minute)).toISOString();
          const run = (
            jobId: string,
            minute: number,
            shotId: string | null,
            shotOrder: number | null,
            assets: string[],
          ) => ({
            ...generation(
              jobId,
              assets.map((assetId) => ({ disposition: 'completed' as const, assetId })),
              { targetKind: 'storyboard', createdAt: at(minute) },
            ),
            ...(shotId === null ? {} : { shotId, shotOrder }),
          });
          const sceneOne = [
            run('job_legacy_one', 1, 'shot_primary', 1, ['asset_legacy_one']),
            run('job_legacy_two', 2, 'shot_primary', 1, ['asset_legacy_two']),
            run('job_second_one', 3, 'shot_second', 2, ['asset_second_a', 'asset_second_b']),
            run('job_primary_three', 4, 'shot_primary', 1, ['asset_primary_three']),
          ];
          const sceneTwo = [
            run('job_scene_two_one', 5, null, null, ['asset_scene_two_one']),
            run('job_scene_two_two', 6, null, null, ['asset_scene_two_two']),
          ];
          const scene = (sceneOrder: number, sceneLabel: string, generations: typeof sceneOne) => ({
            sceneOrder,
            sceneLabel,
            requestedOutputCount: generations.length,
            usableOutputCount: generations.length,
            generations,
          });
          return [
            scene(1, 'Cảnh một', sceneOne),
            scene(2, 'Cảnh hai', sceneTwo),
            scene(3, 'Cảnh ba', []),
          ];
        }

        it('#k is local to the shot; pre-conversion jobs keep their numbers', async () => {
          const rig = boardRig({ shots: twoShots(), results: shotResults() });
          const rendered = render(
            <App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />,
          );
          await openScript();
          tab('Kết quả');
          await screen.findByRole('heading', { name: 'Cảnh một' });
          const shots = [
            ...rendered.container.querySelectorAll<HTMLElement>('details.result-shot'),
          ];
          const identities = (group: HTMLElement) =>
            [...group.querySelectorAll('.job-identity')].map(
              (line) => /^#\d+ · \S+/u.exec(line.textContent ?? '')?.[0],
            );
          // Kết quả groups Scene → Shot → Job, newest first inside each shot.
          expect(
            shots.map((group) => group.querySelector('.result-shot-summary strong')?.textContent),
          ).toEqual([
            'Shot 1 · Toàn cảnh con đường ven biển',
            'Shot 2 · Cận cảnh Tiểu Hoa quay đầu',
          ]);
          expect(identities(shots[0]!)).toEqual([
            '#3 · job_primary_',
            '#2 · job_legacy_t',
            '#1 · job_legacy_o',
          ]);
          expect(identities(shots[1]!)).toEqual(['#1 · job_second_o']);
          // Shot 2's two images owe a choice of Shot 2's frame, named for Shot 2.
          expect(
            within(shots[1]!).getByText(
              'Cảnh này có nhiều kết quả dùng được và chưa chọn ảnh nào. Hãy chọn một trước khi sang bước sau.',
            ),
          ).toBeInTheDocument();
          expect(within(shots[0]!).queryByText(/chưa chọn ảnh nào/u)).not.toBeInTheDocument();
          expect(
            within(shots[1]!).getAllByRole('button', { name: 'Dùng làm khung hình cho Shot 2' }),
          ).toHaveLength(2);
        });

        it('Latest reads Cảnh N · Shot M · #k, and a legacy scene keeps Cảnh N · #k', async () => {
          const rig = boardRig({ shots: twoShots(), results: shotResults() });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openScript();
          tab('Kết quả');
          await screen.findByRole('heading', { name: 'Cảnh một' });
          fireEvent.click(screen.getByRole('button', { name: 'Mới nhất' }));
          const headings = [...document.querySelectorAll('.result-latest-heading > strong')].map(
            (item) => item.textContent,
          );
          expect(headings).toEqual([
            'Cảnh 2 · #2',
            'Cảnh 2 · #1',
            'Cảnh 1 · Shot 1 · #3',
            'Cảnh 1 · Shot 2 · #1',
            'Cảnh 1 · Shot 1 · #2',
            'Cảnh 1 · Shot 1 · #1',
          ]);
          // Hoạt động reads the same projection: the shot is named before its local `#k`, and a
          // legacy scene's line is unchanged.
          fireEvent.click(screen.getByRole('button', { name: 'Hoạt động' }));
          const lines = await waitFor(() => {
            const found = [...document.querySelectorAll('.content-activity .job-headline')].map(
              (item) => /^(?:Shot \d+ · )?#\d+/u.exec(item.textContent ?? '')?.[0],
            );
            expect(found.length).toBeGreaterThan(0);
            return found;
          });
          expect(new Set(lines)).toEqual(
            new Set(['Shot 1 · #1', 'Shot 1 · #2', 'Shot 2 · #1', 'Shot 1 · #3', '#1', '#2']),
          );
        });

        // ----------------------------------------------------------------------------- batch

        it('ticking a scene selects only its eligible shots; the button counts shots', async () => {
          // Shot 3's saved draft names a model the provider no longer offers, so it is blocked.
          const rig = boardRig({
            drafts: { '1:shot_third': { ...imageConfiguration, model: 'Nano Banana Retired' } },
          });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          await boardSettled(['Cảnh 1 · Shot 1', 'Cảnh 1 · Shot 2', 'Cảnh 1 · Shot 3']);
          expect(shotBox('Cảnh 1 · Shot 3')).toBeDisabled();
          fireEvent.click(sceneBox(1));
          expect(shotBox('Cảnh 1 · Shot 1')).toBeChecked();
          expect(shotBox('Cảnh 1 · Shot 2')).toBeChecked();
          expect(shotBox('Cảnh 1 · Shot 3')).not.toBeChecked();
          expect(describedText(shotBox('Cảnh 1 · Shot 3'))).toBe('Model không còn khả dụng');
          // The selection never spills into another scene.
          expect(shotBox('Cảnh 2')).not.toBeChecked();
          const bar = screen.getByRole('group', {
            name: 'Các shot đã chọn để tạo khung hình cùng lúc',
          });
          expect(within(bar).getByText('Đã chọn 2 shot')).toBeInTheDocument();
          expect(within(bar).getByRole('button', { name: 'Xem lại & tạo 2 shot' })).toBeEnabled();
          // Selecting never opens a card.
          expect(document.querySelector('.board-detail')).toBeNull();
        });

        it('the scene checkbox has four states', async () => {
          const rig = boardRig({
            drafts: { '3:': { ...imageConfiguration, model: 'Nano Banana Retired' } },
          });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          await boardSettled(['Cảnh 1 · Shot 1', 'Cảnh 1 · Shot 2', 'Cảnh 1 · Shot 3', 'Cảnh 3']);
          const state = (box: HTMLInputElement) =>
            box.disabled
              ? 'disabled'
              : box.indeterminate
                ? 'indeterminate'
                : box.checked
                  ? 'checked'
                  : 'unchecked';
          expect(state(sceneBox(1))).toBe('unchecked');
          fireEvent.click(shotBox('Cảnh 1 · Shot 2'));
          expect(state(sceneBox(1))).toBe('indeterminate');
          // From indeterminate, the scene box selects every eligible shot.
          fireEvent.click(sceneBox(1));
          expect(state(sceneBox(1))).toBe('checked');
          // From checked, it deselects them all.
          fireEvent.click(sceneBox(1));
          expect(state(sceneBox(1))).toBe('unchecked');
          // A scene with no eligible shot is disabled, with its reason.
          expect(state(sceneBox(3))).toBe('disabled');
          expect(describedText(sceneBox(3))).toBe('Không có shot đủ điều kiện');
          // Native and in its own 44 × 44 target, outside the card's button.
          expect(sceneBox(1).closest('label')).toHaveClass('board-pick-target');
          expect(shotBox('Cảnh 1 · Shot 1').closest('label')).toHaveClass('board-pick-target');
          expect(shotBox('Cảnh 1 · Shot 1').closest('button')).toBeNull();
          const css = readFileSync(
            resolve(process.cwd(), 'apps', 'studio-web', 'src', 'styles.css'),
            'utf8',
          );
          const target = /\.board-pick-target\s*\{([^}]+)\}/u.exec(css)?.[1];
          expect(target).toMatch(/width:\s*44px;/u);
          expect(target).toMatch(/height:\s*44px;/u);
          const box = /\.board-pick\s*\{([^}]+)\}/u.exec(css)?.[1];
          expect(box).toMatch(/width:\s*22px;/u);
          // Responsive columns: one under 600 px, at least three on a desktop window.
          expect(css).toMatch(/\.board-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\);/u);
          expect(css).toMatch(
            /@media \(min-width: 900px\)\s*\{\s*\.board-grid,\s*\.project-library \.library-grid\s*\{\s*grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\);/u,
          );
        });

        it('a blocked shot is never selected', async () => {
          const rig = boardRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openScript();
          // An unsaved Kịch bản edit (D7) blocks that shot alone.
          openRow(1, 3);
          type(1, 3, 'Đi xa dần, bản nháp');
          tab('Storyboard');
          await screen.findByRole('heading', { name: /^Nhảy trước camera · /u });
          await boardSettled(['Cảnh 1 · Shot 1', 'Cảnh 1 · Shot 2']);
          expect(shotBox('Cảnh 1 · Shot 3')).toBeDisabled();
          expect(describedText(shotBox('Cảnh 1 · Shot 3'))).toBe(D7);
          expect(within(card('Cảnh 1 · Shot 3')).getByText('Chưa lưu')).toBeInTheDocument();
          fireEvent.click(sceneBox(1));
          expect(shotBox('Cảnh 1 · Shot 3')).not.toBeChecked();
          expect(screen.getByRole('button', { name: 'Xem lại & tạo 2 shot' })).toBeEnabled();
          // An unsaved change in Shot 2's detail area blocks it; it leaves the batch at once.
          openCard('Cảnh 1 · Shot 2');
          const opened = detail('Cảnh 1 · Shot 2');
          await waitFor(() => expect(promptOf(opened).value).not.toBe(''));
          fireEvent.change(promptOf(opened), { target: { value: 'Đang sửa' } });
          await waitFor(() => expect(shotBox('Cảnh 1 · Shot 2')).toBeDisabled());
          expect(shotBox('Cảnh 1 · Shot 2')).not.toBeChecked();
          expect(describedText(shotBox('Cảnh 1 · Shot 2'))).toBe(
            'Có thay đổi chưa lưu ở khung hình — lưu hoặc bỏ thay đổi trước.',
          );
          expect(screen.getByRole('button', { name: 'Xem lại & tạo 1 shot' })).toBeEnabled();

          // The scene box selects what is still eligible, and never a blocked shot.
          fireEvent.click(sceneBox(1));
          fireEvent.click(sceneBox(1));
          expect(shotBox('Cảnh 1 · Shot 1')).toBeChecked();
          expect(shotBox('Cảnh 1 · Shot 2')).not.toBeChecked();
          expect(shotBox('Cảnh 1 · Shot 3')).not.toBeChecked();
          expect(screen.getByRole('button', { name: 'Xem lại & tạo 1 shot' })).toBeEnabled();
          // Not merely hidden: once Shot 2 is eligible again it is still not selected, because
          // the scene box never selected it while it was blocked.
          fireEvent.click(within(opened).getByRole('button', { name: 'Bỏ thay đổi' }));
          await waitFor(() => expect(shotBox('Cảnh 1 · Shot 2')).toBeEnabled());
          expect(shotBox('Cảnh 1 · Shot 2')).not.toBeChecked();
          expect(screen.getByRole('button', { name: 'Xem lại & tạo 1 shot' })).toBeEnabled();
          expect(sceneBox(1).indeterminate).toBe(true);
        });

        async function reviewShots(names: string[]) {
          for (const name of names) {
            await waitFor(() => expect(shotBox(name)).toBeEnabled());
            fireEvent.click(shotBox(name));
          }
          fireEvent.click(
            screen.getByRole('button', { name: `Xem lại & tạo ${String(names.length)} shot` }),
          );
          return screen.findByRole('region', { name: 'Xem lại các shot sẽ tạo' });
        }
        const reviewEntry = (name: string) => within(boardReview()).getByRole('article', { name });

        it('one confirmation creates one job per shot with its own approval, intent and clientRequestId', async () => {
          const rig = boardRig({ drafts: { '1:shot_third': imageConfiguration } });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          const review = await reviewShots(['Cảnh 1 · Shot 3', 'Cảnh 1 · Shot 2', 'Cảnh 2']);
          // In scene order, then shot order — whatever order they were ticked in.
          expect(
            [...review.querySelectorAll('article')].map((item) => item.getAttribute('aria-label')),
          ).toEqual(['Cảnh 1 · Shot 2', 'Cảnh 1 · Shot 3', 'Cảnh 2']);
          expect(
            within(review).getByText('3 việc tạo riêng biệt, mỗi shot một việc.'),
          ).toBeInTheDocument();
          // The review names the concurrency limit the backend applies.
          expect(
            within(review).getByText('Chạy tối đa 2 việc cùng lúc; các việc còn lại sẽ chờ.'),
          ).toBeInTheDocument();
          fireEvent.click(within(review).getByRole('button', { name: 'Xác nhận và tạo 3 shot' }));
          await waitFor(() => expect(rig.enqueue).toHaveBeenCalledTimes(3));
          expect(rig.prepare).toHaveBeenCalledTimes(3);
          expect(rig.decide).toHaveBeenCalledTimes(3);
          const calls = enqueued(rig.enqueue) as Array<
            EnqueueInput & { studioTarget: Record<string, unknown> }
          >;
          expect(calls.map((call) => call.studioTarget)).toEqual([
            {
              kind: 'storyboard',
              projectId: project.id,
              contentId: launchContent.id,
              sceneOrder: 1,
              shotId: 'shot_second',
              expectedShotContentRevision: 1,
            },
            {
              kind: 'storyboard',
              projectId: project.id,
              contentId: launchContent.id,
              sceneOrder: 1,
              shotId: 'shot_third',
              expectedShotContentRevision: 1,
            },
            // A legacy implicit scene names no shot, exactly as before.
            {
              kind: 'storyboard',
              projectId: project.id,
              contentId: launchContent.id,
              sceneOrder: 2,
            },
          ]);
          // One approval per shot, each bound to that shot's own intent.
          expect(new Set(calls.map((call) => call.approvalRequestId)).size).toBe(3);
          expect(new Set(calls.map((call) => call.clientRequestId)).size).toBe(3);
          expect(
            rig.prepare.mock.calls.map(
              ([input]) => (input as { generationIntent: GenerationIntent }).generationIntent,
            ),
          ).toEqual(calls.map((call) => call.intent));
          expect(calls.map((call) => call.intent.prompt.split('\n')[0])).toEqual([
            'Cận cảnh Tiểu Hoa quay đầu',
            'Wide shot at dusk, walking away',
            'Cảnh hai',
          ]);
          for (const name of ['Cảnh 1 · Shot 2', 'Cảnh 1 · Shot 3', 'Cảnh 2'])
            expect(within(reviewEntry(name)).getByRole('status')).toHaveTextContent(
              'Đã xếp hàng #job_',
            );
          // Queued shots leave the selection.
          await waitFor(() => expect(shotBox('Cảnh 1 · Shot 2')).not.toBeChecked());
        });

        it('a failed shot does not stop the next', async () => {
          const rig = boardRig();
          rig.enqueue.mockImplementation(async (input: EnqueueInput) => {
            const target = input.studioTarget as EnqueueInput['studioTarget'] & { shotId?: string };
            if (target.shotId === 'shot_primary')
              throw new BrowserApplicationError(
                'STUDIO_SHOT_TARGET_CONFLICT',
                false,
                'Shot đã được sửa sau khi xem lại; mở lại phần xem lại để tạo theo nội dung mới.',
              );
            return queuedJob(`job_${target.shotId ?? 'scene'}`);
          });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          const review = await reviewShots(['Cảnh 1 · Shot 1', 'Cảnh 1 · Shot 2']);
          fireEvent.click(within(review).getByRole('button', { name: 'Xác nhận và tạo 2 shot' }));
          await waitFor(() => expect(rig.enqueue).toHaveBeenCalledTimes(2));
          expect(
            await within(reviewEntry('Cảnh 1 · Shot 1')).findByRole('alert'),
          ).toHaveTextContent('STUDIO_SHOT_TARGET_CONFLICT');
          expect(within(reviewEntry('Cảnh 1 · Shot 2')).getByRole('status')).toHaveTextContent(
            'Đã xếp hàng #job_shot_second',
          );
          // Nothing was resubmitted, and the failed shot stays selected for a new review.
          expect(rig.enqueue).toHaveBeenCalledTimes(2);
          await waitFor(() => expect(shotBox('Cảnh 1 · Shot 2')).not.toBeChecked());
          expect(shotBox('Cảnh 1 · Shot 1')).toBeChecked();
        });

        it('each result attaches to its own shot', async () => {
          const results = shotResults();
          const rig = boardRig({ shots: [...twoShots(), thirdShot()], results });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          // Shot 2's two images owe Shot 2 a choice; Shot 1 and Shot 3 owe nothing.
          await waitFor(() =>
            expect(
              within(card('Cảnh 1 · Shot 2')).getByText('Cần chọn khung hình'),
            ).toBeInTheDocument(),
          );
          expect(within(card('Cảnh 1 · Shot 3')).queryByText('Cần chọn khung hình')).toBeNull();
          openCard('Cảnh 1 · Shot 2');
          const sources = (region: HTMLElement) =>
            [...region.querySelectorAll('.board-candidates img')].map((image) =>
              image.getAttribute('src'),
            );
          expect(sources(detail('Cảnh 1 · Shot 2'))).toEqual([
            mockedAssetUrl('asset_second_a'),
            mockedAssetUrl('asset_second_b'),
          ]);
          openCard('Cảnh 1 · Shot 3');
          expect(sources(detail('Cảnh 1 · Shot 3'))).toEqual([]);
          expect(
            within(detail('Cảnh 1 · Shot 3')).getByText('Shot này chưa có ảnh nào.'),
          ).toBeInTheDocument();
          // Shot 1's frame says how it came to be the one, and that its own later results are
          // unreviewed (M06-1g §1) — in the detail area, never on the board.
          openCard('Cảnh 1 · Shot 1');
          const first = detail('Cảnh 1 · Shot 1');
          expect(within(first).getByText('Ảnh này do anh chọn cho cảnh.')).toBeInTheDocument();
          expect(within(first).getByText(/^Có kết quả mới hơn cho cảnh này/u)).toBeInTheDocument();
          expect(sources(first)).toEqual([
            mockedAssetUrl('asset_legacy_one'),
            mockedAssetUrl('asset_legacy_two'),
            mockedAssetUrl('asset_primary_three'),
          ]);
          expect(
            cardsOf(1)
              .map((item) => item.textContent)
              .join(''),
          ).not.toMatch(/Có kết quả mới hơn/u);
          // Choosing names the shot: Shot 2's image becomes Shot 2's frame, by its id.
          const choose = vi.fn(async () => launchContent);
          rig.browser.studioSceneFrameChoose = choose;
          openCard('Cảnh 1 · Shot 2');
          fireEvent.click(
            within(detail('Cảnh 1 · Shot 2')).getAllByRole('button', {
              name: 'Dùng làm khung hình',
            })[1]!,
          );
          await waitFor(() =>
            expect(choose).toHaveBeenCalledWith({
              contentId: launchContent.id,
              sceneOrder: 1,
              assetId: 'asset_second_b',
              shotId: 'shot_second',
            }),
          );
        });

        it('a shot with no saved draft uses the storyboard default, shown in the review', async () => {
          const rig = boardRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          await reviewShots(['Cảnh 1 · Shot 2']);
          const entry = reviewEntry('Cảnh 1 · Shot 2');
          expect(
            within(entry).getByText('Cấu hình mặc định — shot này chưa lưu cấu hình riêng.'),
          ).toBeInTheDocument();
          expect(within(entry).getByText('Google Flow · Nano Banana 2')).toBeInTheDocument();
          expect(within(entry).getByText(/Ảnh · 9:16 · ×1/u)).toBeInTheDocument();
          expect(within(entry).getByText('100 credit')).toBeInTheDocument();
          // The prompt exactly as sent: the shot's own description, composed with its character.
          expect(entry.querySelector('.confirm-prompt')?.textContent).toMatch(
            /^Cận cảnh Tiểu Hoa quay đầu\nNhân vật Tiểu Hoa/u,
          );
          expect(within(entry).getAllByRole('img').length).toBeGreaterThan(0);
        });

        it('a shot edited after review is refused as stale; the others run (revalidated per shot)', async () => {
          const rig = boardRig();
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          const review = await reviewShots(['Cảnh 1 · Shot 2', 'Cảnh 1 · Shot 3']);
          // Another window edits Shot 2 after the review was frozen; this one has not refreshed.
          const current = await rig.browser.studioContentsGet(launchContent.id);
          const edited = {
            ...current!,
            sceneDetails: {
              ...current!.sceneDetails,
              '1': {
                ...current!.sceneDetails!['1']!,
                shots: current!.sceneDetails!['1']!.shots!.map((shot) =>
                  shot.shotId === 'shot_second' ? { ...shot, contentRevision: 2 } : shot,
                ),
              },
            },
          };
          rig.browser.studioContentsGet = vi.fn(async () => edited);
          fireEvent.click(within(review).getByRole('button', { name: 'Xác nhận và tạo 2 shot' }));
          await waitFor(() => expect(rig.enqueue).toHaveBeenCalledOnce());
          expect(
            (enqueued(rig.enqueue)[0]!.studioTarget as unknown as { shotId: string }).shotId,
          ).toBe('shot_third');
          expect(
            await within(reviewEntry('Cảnh 1 · Shot 2')).findByRole('alert'),
          ).toHaveTextContent('Không tạo shot này: shot đã được sửa sau khi xem lại.');
          // No approval was even asked for the stale shot: the request is never altered.
          expect(rig.prepare).toHaveBeenCalledOnce();
        });

        it('a model that became unavailable after review refuses that shot only; nothing is remapped', async () => {
          const rig = boardRig({
            providers: [flowImageModels(['Nano Banana 2.1', 'Nano Banana Pro'])],
            drafts: {
              '1:shot_second': { ...imageConfiguration, model: 'Nano Banana Pro' },
              '1:shot_third': { ...imageConfiguration, model: 'Nano Banana 2.1' },
            },
          });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          const review = await reviewShots(['Cảnh 1 · Shot 2', 'Cảnh 1 · Shot 3']);
          // The capability stops offering Nano Banana Pro after the review was frozen.
          rig.browser.providerCapabilitiesList = vi.fn(async () => [
            flowImageModels(['Nano Banana 2.1']),
          ]);
          fireEvent.click(within(review).getByRole('button', { name: 'Xác nhận và tạo 2 shot' }));
          await waitFor(() => expect(rig.enqueue).toHaveBeenCalledOnce());
          expect(
            await within(reviewEntry('Cảnh 1 · Shot 2')).findByRole('alert'),
          ).toHaveTextContent('Không tạo shot này: mô hình không còn được cung cấp.');
          // Shot 2's request is not altered to another model; Shot 3 runs exactly as reviewed.
          expect(
            enqueued(rig.enqueue).map((call) => [
              (call.studioTarget as unknown as { shotId: string }).shotId,
              call.intent.settings.model,
            ]),
          ).toEqual([['shot_third', 'Nano Banana 2.1']]);
          expect(rig.prepare).toHaveBeenCalledOnce();
          // A stale shot needs a new review: the confirmation offers nothing more to send.
          expect(
            within(boardReview()).queryByRole('button', { name: /^Xác nhận và tạo/u }),
          ).not.toBeInTheDocument();
        });

        // ----------------------------------------------------------------------------- model

        it('a new storyboard detail defaults to the first offered image model', async () => {
          const rig = boardRig({
            providers: [
              flowImageModels(['Nano Banana 2.1', 'Nano Banana Pro', 'Nano Banana 2 Lite']),
            ],
          });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          openCard('Cảnh 1 · Shot 2');
          await waitFor(() =>
            expect(
              within(detail('Cảnh 1 · Shot 2')).getByRole('combobox', { name: 'Mô hình' }),
            ).toHaveValue('Nano Banana 2.1'),
          );
          expect(
            within(detail('Cảnh 1 · Shot 2')).getByText('Chưa lưu cấu hình'),
          ).toBeInTheDocument();
        });

        it('a draft with a removed model blocks that shot', async () => {
          const rig = boardRig({
            providers: [flowImageModels(['Nano Banana 2.1', 'Nano Banana Pro'])],
            drafts: { '1:shot_second': { ...imageConfiguration, model: 'Nano Banana 2' } },
          });
          render(<App client={rig.browser} decisionClient={rig.decisions} liveClient={rig.live} />);
          await openBoard();
          await boardSettled(['Cảnh 1 · Shot 2']);
          expect(shotBox('Cảnh 1 · Shot 2')).toBeDisabled();
          expect(describedText(shotBox('Cảnh 1 · Shot 2'))).toBe('Model không còn khả dụng');
          // The saved model is shown as it is and never remapped to its successor.
          openCard('Cảnh 1 · Shot 2');
          await waitFor(() =>
            expect(
              within(detail('Cảnh 1 · Shot 2')).getByRole('combobox', { name: 'Mô hình' }),
            ).toHaveValue('Nano Banana 2'),
          );
          expect(shotBox('Cảnh 1 · Shot 1')).toBeEnabled();
        });
      });
    });
  });
});
