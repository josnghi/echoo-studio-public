import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  JobView,
  KocChannelProfileView,
  KocReferenceView,
  KocScriptView,
} from '../../../packages/loopback-transport/src/contracts/index';
import type { PreflightReportView } from '../../../packages/loopback-transport/src/contracts/preflight';
import { KOC_SCRIPT_REVISION_CONFLICT } from '../../../packages/loopback-transport/src/contracts/revisions';
import { CLIENT_REQUEST_ID_PATTERN } from '../../../packages/loopback-transport/src/contracts/client-request';
import { ScriptWorkspace } from './ScriptWorkspace';

/** The shape a control-plane refusal reaches the browser in: a message plus a stable `code`. */
class CodedError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const projectId = 'project_11111111111111111111111111111111';
const profileId = 'koc_profile_11111111111111111111111111111111';
const scriptId = 'koc_script_11111111111111111111111111111111';
const referenceId = 'koc_reference_11111111111111111111111111111111';

function profile(): KocChannelProfileView {
  return {
    id: profileId,
    contractVersion: 1,
    projectId,
    profileName: 'Beauty channel',
    platform: 'TikTok',
    language: 'vi',
    aspectRatio: '9:16',
    speakingVoice: 'Warm',
    targetAudience: 'Women 20-30',
    channelTopics: ['skincare'],
    tone: 'Friendly',
    callToAction: 'Follow',
    brandRules: [],
    prohibitedClaims: [],
    revision: 1,
    createdAt: '2026-08-22T00:00:00.000Z',
    updatedAt: '2026-08-22T00:00:00.000Z',
  };
}

function script(overrides: Partial<KocScriptView> = {}): KocScriptView {
  return {
    id: scriptId,
    contractVersion: 1,
    projectId,
    profileId,
    title: 'Launch script',
    brief: 'Show the bottle',
    burnSubtitles: false,
    scenes: [
      { order: 1, description: 'Hook', durationSeconds: 5 },
      { order: 2, description: 'Demo', durationSeconds: 6 },
    ],
    referenceIds: [],
    revision: 1,
    createdAt: '2026-08-22T00:00:00.000Z',
    updatedAt: '2026-08-22T00:00:00.000Z',
    ...overrides,
  };
}

function reference(revision: number): KocReferenceView {
  return {
    id: referenceId,
    contractVersion: 1,
    projectId,
    profileId,
    label: 'Front of bottle',
    kind: 'product',
    assetSha256: 'a'.repeat(64),
    mimeType: 'image/png',
    sizeBytes: 8,
    orchestratorVisibility: 'private',
    notes: '',
    revision,
    createdAt: '2026-08-22T00:00:00.000Z',
    updatedAt: '2026-08-22T00:00:00.000Z',
  };
}

function report(overrides: Partial<PreflightReportView> = {}): PreflightReportView {
  return {
    id: 'preflight_11111111111111111111111111111111',
    contractVersion: 1,
    capabilityRegistryVersion: 1,
    scriptId,
    sequence: 1,
    scriptRevision: 1,
    profileRevision: 1,
    referenceFingerprint: 'refs:v1:none',
    verdict: 'ready',
    requiredCapabilities: ['text_to_video'],
    estimatedCredits: 37,
    estimateBreakdown: {
      base: 10,
      sceneSeconds: 11,
      sceneSecondsCredits: 22,
      capabilityCount: 1,
      capabilityCredits: 5,
      total: 37,
    },
    blockingReasons: [],
    createdAt: '2026-08-22T00:00:00.000Z',
    ...overrides,
  };
}

function job(): JobView {
  return {
    id: 'job_11111111111111111111111111111111',
    contractVersion: 1,
    projectId,
    workflowId: 'workflow_koc_script_1',
    state: 'queued',
    executionClass: 'deterministic_fake',
    origin: 'studio',
    progress: 0,
    cancelRequested: false,
    retryOfJobId: null,
    inputHash: 'hash',
    estimate: {
      kind: 'free',
      confidence: 'exact',
      estimatedAt: '2026-08-22T00:00:00.000Z',
      source: 'fake',
    },
    error: null,
    createdAt: '2026-08-22T00:00:00.000Z',
    updatedAt: '2026-08-22T00:00:00.000Z',
    runIds: [],
    assetIds: [],
  };
}

function client(overrides: Partial<StudioBrowserClient> = {}): StudioBrowserClient {
  return {
    kocProfilesList: vi.fn(async () => [profile()]),
    kocReferencesList: vi.fn(async () => []),
    kocScriptsList: vi.fn(async () => []),
    kocScriptsGet: vi.fn(async () => null),
    kocScriptsCreate: vi.fn(async () => script()),
    kocScriptsUpdate: vi.fn(async () => script({ revision: 2 })),
    kocScriptsEnqueue: vi.fn(async () => job()),
    preflightRun: vi.fn(async () => report()),
    preflightLatest: vi.fn(async () => null),
    ...overrides,
  } as unknown as StudioBrowserClient;
}

const render_ = (overrides: Partial<StudioBrowserClient> = {}, props = {}) =>
  render(
    <ScriptWorkspace
      client={client(overrides)}
      projectId={projectId}
      disconnected={false}
      onEnqueued={vi.fn()}
      {...props}
    />,
  );

describe('Script Workspace', () => {
  it('shows the disconnected state without querying', () => {
    const list = vi.fn(async () => []);
    render_({ kocScriptsList: list }, { disconnected: true });
    expect(screen.getByText(/studio is disconnected/iu)).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it('asks for a project first', () => {
    render_({}, { projectId: '' });
    expect(screen.getByText(/select a project/iu)).toBeInTheDocument();
  });

  it('tells the user to create a profile before a script can be written', async () => {
    render_({ kocProfilesList: vi.fn(async () => []) });
    expect(await screen.findByText(/no channel profiles yet/iu)).toBeInTheDocument();
  });

  it('shows the empty state when a project has profiles but no scripts', async () => {
    render_();
    expect(await screen.findByText(/no scripts yet/iu)).toBeInTheDocument();
  });

  /**
   * AC 12: profile → title → brief → two scenes → Run preflight → Enqueue, with no JSON typed
   * anywhere. Enqueue is unreachable until a preflight report exists.
   */
  it('runs preflight, shows the verdict and estimate, and only then enqueues', async () => {
    const create = vi.fn(async () => script());
    const enqueue = vi.fn(async () => job());
    const preflight = vi.fn(async () => report());
    const onEnqueued = vi.fn();
    render_(
      { kocScriptsCreate: create, kocScriptsEnqueue: enqueue, preflightRun: preflight },
      { onEnqueued },
    );

    await screen.findByText(/no scripts yet/iu);

    fireEvent.change(screen.getByLabelText(/channel profile/iu), { target: { value: profileId } });
    fireEvent.change(screen.getByLabelText(/script title/iu), {
      target: { value: 'Launch script' },
    });
    fireEvent.change(screen.getByLabelText(/^brief/iu), { target: { value: 'Show the bottle' } });

    fireEvent.click(screen.getByRole('button', { name: /add scene/iu }));
    fireEvent.change(screen.getByLabelText(/scene 1 description/iu), { target: { value: 'Hook' } });
    fireEvent.click(screen.getByRole('button', { name: /add scene/iu }));
    fireEvent.change(screen.getByLabelText(/scene 2 description/iu), { target: { value: 'Demo' } });
    fireEvent.change(screen.getByLabelText(/scene 2 seconds/iu), { target: { value: '6' } });

    // Negative control: before any preflight the button is disabled and says why.
    const enqueueButton = () => screen.getByRole('button', { name: /enqueue this script/iu });
    expect(enqueueButton()).toBeDisabled();
    expect(screen.getByText(/run preflight before this script can be enqueued/iu)).toBeVisible();
    fireEvent.click(enqueueButton());
    expect(enqueue).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /run preflight/iu }));
    await waitFor(() => expect(preflight).toHaveBeenCalledWith(scriptId));

    expect(create).toHaveBeenCalledWith({
      projectId,
      profileId,
      title: 'Launch script',
      brief: 'Show the bottle',
      burnSubtitles: false,
      // Order is assigned from position, so it is contiguous from 1 by construction.
      scenes: [
        { order: 1, description: 'Hook', durationSeconds: 5 },
        { order: 2, description: 'Demo', durationSeconds: 6 },
      ],
      referenceIds: [],
    });
    expect(await screen.findByText('ready')).toBeVisible();
    expect(screen.getByText('37')).toBeVisible();
    expect(screen.getByText('Text to video')).toBeVisible();

    await waitFor(() => expect(enqueueButton()).toBeEnabled());
    fireEvent.click(enqueueButton());
    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1));
    expect(enqueue).toHaveBeenCalledWith(scriptId, {
      clientRequestId: expect.stringMatching(CLIENT_REQUEST_ID_PATTERN),
    });
    expect(onEnqueued).toHaveBeenCalled();
    expect(await screen.findByText(/enqueued job job_/iu)).toBeInTheDocument();
  });

  /**
   * M03G (KI-107). The script path is the one that will carry real money first, so the resend case
   * is pinned here as well as on the raw-workflow path: a request whose outcome was never reported
   * is the same intention, and clicking again must not become a second job.
   */
  it('resends one identity after an enqueue that never reported an outcome', async () => {
    const identities: Array<string | undefined> = [];
    let attempt = 0;
    const enqueue = vi.fn(async (_scriptId: string, context?: { clientRequestId?: string }) => {
      attempt += 1;
      identities.push(context?.clientRequestId);
      if (attempt === 1) throw new Error('The local request could not be completed.');
      return job();
    });
    render_({ kocScriptsEnqueue: enqueue });
    await screen.findByText(/no scripts yet/iu);

    fireEvent.change(screen.getByLabelText(/channel profile/iu), { target: { value: profileId } });
    fireEvent.change(screen.getByLabelText(/script title/iu), { target: { value: 'Resend' } });
    fireEvent.click(screen.getByRole('button', { name: /add scene/iu }));
    fireEvent.change(screen.getByLabelText(/scene 1 description/iu), { target: { value: 'Hook' } });
    fireEvent.click(screen.getByRole('button', { name: /run preflight/iu }));

    const enqueueButton = () => screen.getByRole('button', { name: /enqueue this script/iu });
    await waitFor(() => expect(enqueueButton()).toBeEnabled());
    fireEvent.click(enqueueButton());
    await screen.findByText('The local request could not be completed.');
    await waitFor(() => expect(enqueueButton()).toBeEnabled());
    fireEvent.click(enqueueButton());
    await screen.findByText(/enqueued job job_/iu);

    expect(identities).toHaveLength(2);
    expect(identities[0]).toMatch(CLIENT_REQUEST_ID_PATTERN);
    expect(identities[0], 'a resend is the same intention').toBe(identities[1]);
  });

  /** AC 12: editing the script after a ready preflight disables Enqueue again, with a reason. */
  it('disables enqueue again as soon as the script is edited after preflight', async () => {
    const enqueue = vi.fn(async () => job());
    render_({ kocScriptsEnqueue: enqueue });
    await screen.findByText(/no scripts yet/iu);

    fireEvent.change(screen.getByLabelText(/channel profile/iu), { target: { value: profileId } });
    fireEvent.change(screen.getByLabelText(/script title/iu), { target: { value: 'Launch' } });
    fireEvent.click(screen.getByRole('button', { name: /add scene/iu }));
    fireEvent.change(screen.getByLabelText(/scene 1 description/iu), { target: { value: 'Hook' } });

    fireEvent.click(screen.getByRole('button', { name: /run preflight/iu }));
    const enqueueButton = () => screen.getByRole('button', { name: /enqueue this script/iu });
    await waitFor(() => expect(enqueueButton()).toBeEnabled());

    fireEvent.change(screen.getByLabelText(/^brief/iu), { target: { value: 'Edited after' } });

    expect(enqueueButton()).toBeDisabled();
    expect(screen.getByText(/changed since the last preflight/iu)).toBeVisible();
    fireEvent.click(enqueueButton());
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('keeps enqueue disabled and shows the stable reason codes when preflight blocks', async () => {
    const enqueue = vi.fn(async () => job());
    render_({
      kocScriptsEnqueue: enqueue,
      preflightRun: vi.fn(async () =>
        report({
          verdict: 'blocked',
          blockingReasons: [
            { code: 'PREFLIGHT_REFERENCE_MISSING', subjectIds: ['koc_reference_gone'] },
          ],
        }),
      ),
    });
    await screen.findByText(/no scripts yet/iu);

    fireEvent.change(screen.getByLabelText(/channel profile/iu), { target: { value: profileId } });
    fireEvent.change(screen.getByLabelText(/script title/iu), { target: { value: 'Blocked' } });
    fireEvent.click(screen.getByRole('button', { name: /add scene/iu }));
    fireEvent.change(screen.getByLabelText(/scene 1 description/iu), { target: { value: 'Hook' } });

    fireEvent.click(screen.getByRole('button', { name: /run preflight/iu }));

    expect(await screen.findByText('blocked')).toBeVisible();
    expect(
      screen.getByText(/PREFLIGHT_REFERENCE_MISSING: koc_reference_gone/u),
      'the reason is a stable code, not prose',
    ).toBeVisible();
    expect(screen.getByRole('button', { name: /enqueue this script/iu })).toBeDisabled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('adopts a stored preflight report only while it still matches the loaded script', async () => {
    const existing = script();
    for (const [label, latest, expectedEnabled] of [
      ['matching report', report(), true],
      ['report taken against an older script revision', report({ scriptRevision: 0 }), false],
      ['report taken against an older profile revision', report({ profileRevision: 0 }), false],
      [
        'report taken against a different reference list',
        report({ referenceFingerprint: 'refs:v1:koc_reference_other' }),
        false,
      ],
    ] as const) {
      const view = render_({
        kocScriptsList: vi.fn(async () => [existing]),
        kocScriptsGet: vi.fn(async () => existing),
        preflightLatest: vi.fn(async () => latest),
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Launch script' }));
      const enqueueButton = () => screen.getByRole('button', { name: /enqueue this script/iu });
      if (expectedEnabled) {
        await waitFor(() => expect(enqueueButton(), label).toBeEnabled());
      } else {
        await screen.findByText(/editing revision 1/iu);
        await waitFor(() => expect(enqueueButton(), label).toBeDisabled());
      }
      view.unmount();
    }
  });

  /**
   * The client-side match uses the same fingerprint function the control plane uses, so a
   * reference that was replaced under an unchanged id must disable Enqueue here too rather than
   * letting the user press a button the control plane will refuse.
   */
  it('rejects a stored report whose attached reference has since changed revision', async () => {
    const attached = script({ referenceIds: [referenceId] });
    const taken = report({ referenceFingerprint: `refs:v1:${referenceId}:1` });
    for (const [label, current, expectedEnabled] of [
      ['unchanged reference', reference(1), true],
      ['reference replaced under the same id', reference(2), false],
    ] as const) {
      const view = render_({
        kocScriptsList: vi.fn(async () => [attached]),
        kocScriptsGet: vi.fn(async () => attached),
        kocReferencesList: vi.fn(async () => [current]),
        preflightLatest: vi.fn(async () => taken),
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Launch script' }));
      await screen.findByText(/editing revision 1/iu);
      const enqueueButton = () => screen.getByRole('button', { name: /enqueue this script/iu });
      await waitFor(() =>
        expectedEnabled
          ? expect(enqueueButton(), label).toBeEnabled()
          : expect(enqueueButton(), label).toBeDisabled(),
      );
      view.unmount();
    }
  });

  it('reorders and removes scenes, renumbering from position', async () => {
    const create = vi.fn(async () => script());
    render_({ kocScriptsCreate: create });
    await screen.findByText(/no scripts yet/iu);

    fireEvent.change(screen.getByLabelText(/channel profile/iu), { target: { value: profileId } });
    fireEvent.change(screen.getByLabelText(/script title/iu), { target: { value: 'Ordering' } });
    for (const [index, text] of ['A', 'B', 'C'].entries()) {
      fireEvent.click(screen.getByRole('button', { name: /add scene/iu }));
      fireEvent.change(
        screen.getByLabelText(new RegExp(`scene ${String(index + 1)} description`, 'iu')),
        {
          target: { value: text },
        },
      );
    }

    fireEvent.click(screen.getByRole('button', { name: /move scene 3 up/iu }));
    fireEvent.click(screen.getByRole('button', { name: /remove scene 1/iu }));
    fireEvent.click(screen.getByRole('button', { name: /create script/iu }));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        scenes: [
          { order: 1, description: 'C', durationSeconds: 5 },
          { order: 2, description: 'B', durationSeconds: 5 },
        ],
      }),
    );
  });

  it('refuses to submit until a profile, a title, and a described scene all exist', async () => {
    const create = vi.fn(async () => script());
    render_({ kocScriptsCreate: create });
    await screen.findByText(/no scripts yet/iu);

    const submit = () => screen.getByRole('button', { name: /create script/iu });
    expect(submit()).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/channel profile/iu), { target: { value: profileId } });
    expect(submit()).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/script title/iu), { target: { value: 'Titled' } });
    expect(submit(), 'a script with no scenes must not be submittable').toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /add scene/iu }));
    expect(submit(), 'a scene with no description must not be submittable').toBeDisabled();

    fireEvent.change(screen.getByLabelText(/scene 1 description/iu), { target: { value: 'Hook' } });
    expect(submit()).toBeEnabled();
    expect(create).not.toHaveBeenCalled();
  });

  /**
   * M03A, AC 6. Same invariant as the channel profile screen: warn, keep the draft, never retry.
   */
  it('warns on a script revision conflict, keeps the draft, and does not retry', async () => {
    const existing = script({ revision: 5 });
    const update = vi.fn(async () => {
      throw new CodedError(KOC_SCRIPT_REVISION_CONFLICT, 'Someone else changed this record');
    });
    render_({
      kocScriptsList: vi.fn(async () => [existing]),
      kocScriptsGet: vi.fn(async () => existing),
      kocScriptsUpdate: update,
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Launch script' }));
    expect(await screen.findByText(/editing revision 5/iu)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/brief/iu), { target: { value: 'My unsaved brief' } });
    fireEvent.click(screen.getByRole('button', { name: /save script/iu }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /someone else changed this record/iu,
    );
    expect(screen.getByLabelText(/brief/iu), 'the draft must survive the refusal').toHaveValue(
      'My unsaved brief',
    );
    expect(screen.queryByText(/saved "/iu)).not.toBeInTheDocument();
    // The distinguishing behaviour: a conflict, unlike any other error, offers the reload the user
    // needs. Without this assertion an ordinary error banner would satisfy the test.
    expect(screen.getByRole('button', { name: /load the latest version/iu })).toBeEnabled();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 5 }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText(/brief/iu)).toHaveValue('My unsaved brief');
  });

  /** AC 6, the converse: a save that succeeds shows the saved notice and no conflict warning. */
  it('shows no conflict warning when the script save succeeds', async () => {
    const existing = script({ revision: 5 });
    render_({
      kocScriptsList: vi.fn(async () => [existing]),
      kocScriptsGet: vi.fn(async () => existing),
      kocScriptsUpdate: vi.fn(async () => script({ revision: 6 })),
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Launch script' }));
    await screen.findByText(/editing revision 5/iu);
    fireEvent.click(screen.getByRole('button', { name: /save script/iu }));

    expect(await screen.findByText(/as revision 6/iu)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /load the latest version/iu }),
    ).not.toBeInTheDocument();
  });

  /** AC 6. Reloading is explicit, and it brings back what the server actually holds. */
  it('replaces the conflicting script draft with the server copy only when the user asks', async () => {
    const stale = script({ revision: 5, brief: 'Old brief' });
    const server = script({ revision: 6, brief: 'What the other tab wrote' });
    const get = vi
      .fn<StudioBrowserClient['kocScriptsGet']>()
      .mockResolvedValueOnce(stale)
      .mockResolvedValue(server);
    render_({
      kocScriptsList: vi.fn(async () => [stale]),
      kocScriptsGet: get,
      kocScriptsUpdate: vi.fn(async () => {
        throw new CodedError(KOC_SCRIPT_REVISION_CONFLICT, 'Someone else changed this record');
      }),
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Launch script' }));
    await screen.findByText(/editing revision 5/iu);
    fireEvent.change(screen.getByLabelText(/brief/iu), { target: { value: 'My unsaved brief' } });
    fireEvent.click(screen.getByRole('button', { name: /save script/iu }));
    await screen.findByRole('alert');
    expect(screen.getByLabelText(/brief/iu)).toHaveValue('My unsaved brief');

    fireEvent.click(screen.getByRole('button', { name: /load the latest version/iu }));

    expect(await screen.findByText(/editing revision 6/iu)).toBeInTheDocument();
    expect(screen.getByLabelText(/brief/iu)).toHaveValue('What the other tab wrote');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('loads an existing script for editing and updates it by id', async () => {
    const existing = script();
    const get = vi.fn(async () => existing);
    const update = vi.fn(async () => script({ revision: 2 }));
    render_({
      kocScriptsList: vi.fn(async () => [existing]),
      kocScriptsGet: get,
      kocScriptsUpdate: update,
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Launch script' }));
    await waitFor(() => expect(get).toHaveBeenCalledWith(existing.id));
    expect(await screen.findByText(/editing revision 1/iu)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /save script/iu }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        scriptId: existing.id,
        expectedRevision: existing.revision,
        profileId,
      }),
    );
  });

  it('surfaces a safe error and keeps the draft', async () => {
    const create = vi.fn(async () => {
      throw new Error('A script with that title already exists in the project');
    });
    render_({ kocScriptsCreate: create });
    await screen.findByText(/no scripts yet/iu);

    fireEvent.change(screen.getByLabelText(/channel profile/iu), { target: { value: profileId } });
    fireEvent.change(screen.getByLabelText(/script title/iu), { target: { value: 'Duplicate' } });
    fireEvent.click(screen.getByRole('button', { name: /add scene/iu }));
    fireEvent.change(screen.getByLabelText(/scene 1 description/iu), { target: { value: 'Hook' } });
    fireEvent.click(screen.getByRole('button', { name: /create script/iu }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/already exists/iu);
    expect(screen.getByLabelText(/script title/iu)).toHaveValue('Duplicate');
  });

  /**
   * Asking for burned-in subtitles is the input that reaches a capability the deterministic fake
   * runtime cannot perform, so it must invalidate an existing report like any other edit.
   */
  it('sends the burn-subtitles choice and invalidates the report when it changes', async () => {
    const create = vi.fn(async () => script({ burnSubtitles: true }));
    render_({ kocScriptsCreate: create });
    await screen.findByText(/no scripts yet/iu);

    fireEvent.change(screen.getByLabelText(/channel profile/iu), { target: { value: profileId } });
    fireEvent.change(screen.getByLabelText(/script title/iu), { target: { value: 'Captioned' } });
    fireEvent.click(screen.getByRole('button', { name: /add scene/iu }));
    fireEvent.change(screen.getByLabelText(/scene 1 description/iu), { target: { value: 'Hook' } });

    fireEvent.click(screen.getByRole('button', { name: /run preflight/iu }));
    const enqueueButton = () => screen.getByRole('button', { name: /enqueue this script/iu });
    await waitFor(() => expect(enqueueButton()).toBeEnabled());
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ burnSubtitles: false }));

    fireEvent.click(screen.getByLabelText(/burn subtitles into the video/iu));
    expect(enqueueButton(), 'toggling it is an edit like any other').toBeDisabled();
    expect(screen.getByText(/changed since the last preflight/iu)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: /save script/iu }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  });
});
