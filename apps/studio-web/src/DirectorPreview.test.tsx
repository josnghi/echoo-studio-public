import { render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type {
  DirectorPreviewTarget,
  DirectorPreviewView,
} from '../../../packages/loopback-transport/src/contracts/index';
import type { ProviderCapabilityView } from '../../../packages/loopback-transport/src/contracts/studio';
import {
  DirectorPreview,
  defaultDirectorPreviewTarget,
  directorPreviewRoutes,
  type DirectorPreviewClient,
} from './DirectorPreview';
import { I18nProvider } from './i18n';

/* WS-M09-I1 — the read-only Director preview panel (task acceptance 10, b, c). */

const FLOW: ProviderCapabilityView = {
  contractVersion: 1,
  id: 'google_flow',
  displayName: 'Google Flow',
  kind: 'browser_rpa',
  supported: true,
  capabilities: [
    {
      mediaType: 'image',
      aspectRatios: ['9:16', '1:1'],
      durations: [],
      resolutions: [],
      models: ['Nano Banana 2.1'],
      batchCounts: [1],
      spendsMoney: false,
    },
    {
      mediaType: 'video',
      aspectRatios: ['9:16', '16:9'],
      durations: ['4s', '8s'],
      resolutions: ['720p'],
      models: ['Omni 1.2 Flash'],
      batchCounts: [1],
      spendsMoney: true,
    },
  ],
  costModel: { kind: 'subscription_credit', unit: 'credit', billable: true },
  readiness: { state: 'unknown', reason: 'not_checked', checkedAt: null },
};

const VIEW: DirectorPreviewView = {
  contractVersion: 1,
  previewKind: 'director_preview',
  executionBoundary: 'm09_preview_only',
  preview: {} as DirectorPreviewView['preview'],
  director: {
    state: 'ready',
    sourceDigest: 'a'.repeat(64),
    sourceSchemaVersion: 'echoo-script-v2',
    blueprintDigest: 'b'.repeat(64),
    shots: [
      {
        shotSpecId: 'shs_1',
        sceneOrder: 1,
        shotOrder: 1,
        implicit: false,
        durationSeconds: 7,
        usable: true,
        camera: { shotSize: 'wide', movement: 'static', angle: null },
      },
    ],
    findings: [
      {
        code: 'CAMERA_UNPARSEABLE',
        severity: 'UNCERTAIN',
        originalSeverity: 'UNCERTAIN',
        downgradedByFlag: null,
        sceneOrder: 1,
        shotOrder: 1,
        shotSpecId: 'shs_1',
        facts: {},
      },
    ],
  },
  material: {
    state: 'ready',
    libraryComplete: true,
    libraryCap: 2000,
    libraryRowsRead: 3,
    referenceRowsRead: 3,
    catalogDigest: 'c'.repeat(64),
    planDigest: 'd'.repeat(64),
    requirements: [
      {
        requirementId: 'mrq_1',
        shotSpecId: 'shs_1',
        sceneOrder: 1,
        shotOrder: 1,
        kind: 'identity',
        subjectLabel: 'Minh An',
        necessity: 'required',
        matchState: 'missing',
        evidence: 'none',
        selectedLabel: null,
        selectedEligibility: null,
        candidateCount: 0,
      },
    ],
    items: [
      {
        planItemId: 'mpi_free',
        action: 'person_upload',
        requirementIds: ['mrq_1'],
        shotSpecIds: ['shs_1'],
        proposedAssetRole: 'character_canonical',
        dependsOn: [],
        alternativeTo: null,
        paid: false,
        approval: 'none',
        capabilityKnown: true,
        executionBoundary: 'm09b_plan_only',
      },
      {
        planItemId: 'mpi_paid',
        action: 'generate_master',
        requirementIds: ['mrq_1'],
        shotSpecIds: ['shs_1'],
        proposedAssetRole: 'character_canonical',
        dependsOn: [],
        alternativeTo: 'mpi_free',
        paid: true,
        approval: 'rule12_individual',
        capabilityKnown: true,
        executionBoundary: 'm09b_plan_only',
      },
    ],
    findings: [],
  },
  prompt: {
    state: 'ready',
    target: {
      providerId: 'google_flow',
      model: 'Omni 1.2 Flash',
      aspectRatio: '9:16',
      targetKind: 'shot_video',
    },
    packages: [
      {
        shotSpecId: 'shs_2',
        sceneOrder: 1,
        shotOrder: 2,
        renderedText: 'Cận cảnh Tiểu Hoa mỉm cười.',
        usedChars: 27,
        maxChars: 4000,
        duration: '8s',
        droppedSections: [],
        findings: [],
        packageDigest: 'e'.repeat(64),
      },
    ],
    refusals: [
      {
        shotSpecId: 'shs_1',
        sceneOrder: 1,
        shotOrder: 1,
        reasons: [{ reason: 'DURATION_UNSUPPORTED', ids: ['7s'] }],
      },
    ],
  },
};

function client(view: DirectorPreviewView = VIEW) {
  const studioDirectorPreview = vi.fn(async (input: unknown) => {
    void input;
    return structuredClone(view);
  });
  const providerCapabilitiesList = vi.fn(async () => [FLOW]);
  return {
    client: { studioDirectorPreview, providerCapabilitiesList } satisfies DirectorPreviewClient,
    studioDirectorPreview,
  };
}

function Harness(props: {
  client: DirectorPreviewClient;
  defaultAspect: string | null;
  contentKind?: 'image' | 'video';
  onTarget?: (target: DirectorPreviewTarget | null) => void;
}) {
  const [target, setTarget] = useState<DirectorPreviewTarget | null>();
  return (
    <I18nProvider locale="vi">
      <DirectorPreview
        client={props.client}
        contentId="studio_content_1"
        contentKind={props.contentKind ?? 'video'}
        defaultAspect={props.defaultAspect}
        sourceText="{}"
        target={target}
        onTarget={(next) => {
          props.onTarget?.(next);
          setTarget(next);
        }}
      />
    </I18nProvider>
  );
}

describe('WS-M09-I1 Director preview panel', () => {
  it('b — initializes the target from the content default route and asks for that preview', async () => {
    const { client: c, studioDirectorPreview } = client();
    const onTarget = vi.fn();
    render(<Harness client={c} defaultAspect="9:16" onTarget={onTarget} />);
    const expected = {
      providerId: 'google_flow',
      model: 'Omni 1.2 Flash',
      aspectRatio: '9:16',
      targetKind: 'shot_video',
    };
    await waitFor(() => expect(onTarget).toHaveBeenCalledWith(expected));
    await waitFor(() =>
      expect(studioDirectorPreview).toHaveBeenCalledWith({
        contentId: 'studio_content_1',
        sourceText: '{}',
        target: expected,
      }),
    );
    expect(await screen.findByText('Cận cảnh Tiểu Hoa mỉm cười.')).toBeInTheDocument();
  });

  it('b — without a content default the prompt section shows the named no-target state', async () => {
    const { client: c, studioDirectorPreview } = client({
      ...VIEW,
      prompt: { state: 'no_target' },
    });
    const onTarget = vi.fn();
    const { container } = render(<Harness client={c} defaultAspect={null} onTarget={onTarget} />);
    await waitFor(() => expect(onTarget).toHaveBeenCalledWith(null));
    await waitFor(() =>
      expect(studioDirectorPreview).toHaveBeenCalledWith(expect.objectContaining({ target: null })),
    );
    await waitFor(() =>
      expect(container.querySelector('[data-prompt-state="no_target"]')).not.toBeNull(),
    );
    expect(container).toHaveTextContent('Chưa chọn tuyến tạo');
  });

  it('b — the default route never invents an aspect the route does not list', () => {
    expect(defaultDirectorPreviewTarget([FLOW], 'video', '4:5')).toBeNull();
    expect(defaultDirectorPreviewTarget([FLOW], 'image', '1:1')).toEqual({
      providerId: 'google_flow',
      model: 'Nano Banana 2.1',
      aspectRatio: '1:1',
      targetKind: 'storyboard_frame',
    });
    expect(defaultDirectorPreviewTarget([], 'video', '9:16')).toBeNull();
    expect(directorPreviewRoutes([FLOW]).map((r) => r.targetKind)).toEqual([
      'storyboard_frame',
      'shot_video',
    ]);
  });

  it('c and 10 — names states and refusals; a paid item says "Cần duyệt riêng" and has no control', async () => {
    const { client: c } = client();
    const { container } = render(<Harness client={c} defaultAspect="9:16" />);
    await screen.findByText('Cận cảnh Tiểu Hoa mỉm cười.');
    expect(container).toHaveTextContent('UNCERTAIN · CAMERA_UNPARSEABLE');
    expect(container).toHaveTextContent('missing');
    expect(container).toHaveTextContent('DURATION_UNSUPPORTED · 7s');
    const paid = container.querySelector('[data-plan-action="generate_master"]');
    expect(paid).not.toBeNull();
    expect(paid).toHaveTextContent('Cần duyệt riêng');
    expect(within(paid as HTMLElement).queryAllByRole('button')).toEqual([]);
    // The whole panel has no button: nothing in it saves, approves, generates or sends.
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(container).toHaveTextContent('Chỉ để xem: không lưu, không tạo, không gửi đi');
  });

  it('10 — a refused director section is shown by name, and the panel stays read-only', async () => {
    const refused: DirectorPreviewView = {
      ...VIEW,
      director: { state: 'refused', reasons: [{ reason: 'SIDECAR_TOO_LARGE', ids: [] }] },
      material: { state: 'blocked', reason: 'DIRECTOR_UNAVAILABLE' },
      prompt: { state: 'blocked', reason: 'DIRECTOR_UNAVAILABLE' },
    };
    const { client: c } = client(refused);
    const { container } = render(<Harness client={c} defaultAspect="9:16" />);
    await screen.findByText('SIDECAR_TOO_LARGE');
    expect(container).toHaveTextContent('DIRECTOR_UNAVAILABLE');
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('10 — a failed call and an absent operation are named, never silent', async () => {
    const failing: DirectorPreviewClient = {
      providerCapabilitiesList: async () => [FLOW],
      studioDirectorPreview: async () => {
        throw Object.assign(new Error('x'), { code: 'STUDIO_SCRIPT_IMPORT_INVALID' });
      },
    };
    const first = render(<Harness client={failing} defaultAspect="9:16" />);
    expect(await first.findByText('STUDIO_SCRIPT_IMPORT_INVALID')).toBeInTheDocument();
    first.unmount();
    render(
      <Harness client={{ providerCapabilitiesList: async () => [FLOW] }} defaultAspect={null} />,
    );
    expect(await screen.findByText('STUDIO_DIRECTOR_PREVIEW_UNSUPPORTED')).toBeInTheDocument();
  });
});
