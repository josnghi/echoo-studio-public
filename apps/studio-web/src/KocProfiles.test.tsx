import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { KocChannelProfileView } from '../../../packages/loopback-transport/src/contracts/index';
import { KOC_PROFILE_REVISION_CONFLICT } from '../../../packages/loopback-transport/src/contracts/revisions';
import { KocProfiles } from './KocProfiles';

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

function profile(overrides: Partial<KocChannelProfileView> = {}): KocChannelProfileView {
  return {
    id: 'koc_profile_11111111111111111111111111111111',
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
    callToAction: 'Follow for more',
    brandRules: ['No medical claims'],
    prohibitedClaims: ['Cures acne'],
    revision: 1,
    createdAt: '2026-08-22T00:00:00.000Z',
    updatedAt: '2026-08-22T00:00:00.000Z',
    ...overrides,
  };
}

function client(overrides: Partial<StudioBrowserClient> = {}): StudioBrowserClient {
  return {
    kocProfilesList: vi.fn(async () => []),
    kocProfilesGet: vi.fn(async () => null),
    kocProfilesCreate: vi.fn(async () => profile()),
    kocProfilesUpdate: vi.fn(async () => profile({ revision: 2 })),
    ...overrides,
  } as unknown as StudioBrowserClient;
}

describe('KOC channel profile screen', () => {
  it('asks for a project before it will manage profiles', () => {
    render(<KocProfiles client={client()} projectId="" disconnected={false} />);
    expect(screen.getByText(/select a project/iu)).toBeInTheDocument();
  });

  it('shows the disconnected state instead of querying', () => {
    const list = vi.fn(async () => []);
    render(
      <KocProfiles client={client({ kocProfilesList: list })} projectId={projectId} disconnected />,
    );
    expect(screen.getByText(/studio is disconnected/iu)).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it('shows the empty state when a project has no profiles', async () => {
    render(<KocProfiles client={client()} projectId={projectId} disconnected={false} />);
    expect(await screen.findByText(/no channel profiles yet/iu)).toBeInTheDocument();
  });

  it('lists existing profiles with their platform, language, and revision', async () => {
    const listed = profile({ revision: 3 });
    render(
      <KocProfiles
        client={client({ kocProfilesList: vi.fn(async () => [listed]) })}
        projectId={projectId}
        disconnected={false}
      />,
    );
    expect(await screen.findByRole('button', { name: 'Beauty channel' })).toBeInTheDocument();
    expect(screen.getByText(/TikTok · vi · 9:16 · revision 3/u)).toBeInTheDocument();
  });

  it('creates a profile and reports the stored revision', async () => {
    const create = vi.fn(async () => profile());
    const list = vi
      .fn<StudioBrowserClient['kocProfilesList']>()
      .mockResolvedValueOnce([])
      .mockResolvedValue([profile()]);
    render(
      <KocProfiles
        client={client({ kocProfilesCreate: create, kocProfilesList: list })}
        projectId={projectId}
        disconnected={false}
      />,
    );
    await screen.findByText(/no channel profiles yet/iu);

    fireEvent.change(screen.getByLabelText(/profile name/iu), {
      target: { value: 'Beauty channel' },
    });
    fireEvent.change(screen.getByLabelText(/channel topics/iu), {
      target: { value: 'skincare\n  skincare  \nhaircare' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create profile/iu }));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId,
        profileName: 'Beauty channel',
        // Trimmed and de-duplicated before it ever reaches the transport.
        channelTopics: ['skincare', 'haircare'],
        platform: 'TikTok',
        language: 'vi',
        aspectRatio: '9:16',
      }),
    );
    // CR-M02B01-008: the duplicate line the user typed was dropped, so the UI must say so rather
    // than quietly discarding it.
    expect(await screen.findByText(/saved as revision 1\./iu)).toHaveTextContent(
      /1 duplicate line was removed/iu,
    );
  });

  it('does not mention duplicates when the user typed none', async () => {
    const create = vi.fn(async () => profile());
    render(
      <KocProfiles
        client={client({ kocProfilesCreate: create })}
        projectId={projectId}
        disconnected={false}
      />,
    );
    await screen.findByText(/no channel profiles yet/iu);
    fireEvent.change(screen.getByLabelText(/profile name/iu), { target: { value: 'Unique' } });
    fireEvent.change(screen.getByLabelText(/channel topics/iu), {
      target: { value: 'skincare\nhaircare' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create profile/iu }));

    const notice = await screen.findByText(/saved as revision 1\./iu);
    expect(notice).not.toHaveTextContent(/duplicate/iu);
  });

  /**
   * M03A, AC 6. A save that lost the race must warn, keep every character of the draft, and never
   * retry on its own — the retry is the write that would destroy the other tab's edit.
   */
  it('warns on a revision conflict, keeps the draft, and does not retry', async () => {
    const existing = profile({ revision: 5 });
    const update = vi.fn(async () => {
      throw new CodedError(KOC_PROFILE_REVISION_CONFLICT, 'Someone else changed this record');
    });
    render(
      <KocProfiles
        client={client({
          kocProfilesList: vi.fn(async () => [existing]),
          kocProfilesGet: vi.fn(async () => existing),
          kocProfilesUpdate: update,
        })}
        projectId={projectId}
        disconnected={false}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Beauty channel' }));
    expect(await screen.findByText(/editing revision 5/iu)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^tone/iu), { target: { value: 'My unsaved edit' } });
    fireEvent.click(screen.getByRole('button', { name: /save profile/iu }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /someone else changed this record/iu,
    );
    expect(
      screen.getByLabelText(/^tone/iu),
      'the draft must survive the refusal exactly as typed',
    ).toHaveValue('My unsaved edit');
    expect(screen.queryByText(/saved as revision/iu)).not.toBeInTheDocument();
    // The distinguishing behaviour: a conflict, unlike any other error, offers the reload the user
    // needs. Without this assertion an ordinary error banner would satisfy the test.
    expect(screen.getByRole('button', { name: /load the latest version/iu })).toBeEnabled();

    // The precondition it sent was the revision it was shown, and it was sent exactly once.
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 5 }));

    // Nothing retries by itself: waiting changes neither the call count nor the draft.
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText(/^tone/iu)).toHaveValue('My unsaved edit');
  });

  /** AC 6, the converse: a successful save must not show the conflict warning. */
  it('shows no conflict warning when the save succeeds', async () => {
    const existing = profile({ revision: 5 });
    render(
      <KocProfiles
        client={client({
          kocProfilesList: vi.fn(async () => [existing]),
          kocProfilesGet: vi.fn(async () => existing),
          kocProfilesUpdate: vi.fn(async () => profile({ revision: 6, tone: 'My edit' })),
        })}
        projectId={projectId}
        disconnected={false}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Beauty channel' }));
    await screen.findByText(/editing revision 5/iu);
    fireEvent.change(screen.getByLabelText(/^tone/iu), { target: { value: 'My edit' } });
    fireEvent.click(screen.getByRole('button', { name: /save profile/iu }));

    expect(await screen.findByText(/saved as revision 6/iu)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /load the latest version/iu }),
    ).not.toBeInTheDocument();
  });

  /** AC 6. Reloading is the user's decision, and it loads what the server actually holds. */
  it('replaces the conflicting draft with the server copy only when the user asks', async () => {
    const stale = profile({ revision: 5, tone: 'Old tone' });
    const server = profile({ revision: 6, tone: 'What the other tab wrote' });
    const get = vi
      .fn<StudioBrowserClient['kocProfilesGet']>()
      .mockResolvedValueOnce(stale)
      .mockResolvedValue(server);
    render(
      <KocProfiles
        client={client({
          kocProfilesList: vi.fn(async () => [stale]),
          kocProfilesGet: get,
          kocProfilesUpdate: vi.fn(async () => {
            throw new CodedError(KOC_PROFILE_REVISION_CONFLICT, 'Someone else changed this record');
          }),
        })}
        projectId={projectId}
        disconnected={false}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Beauty channel' }));
    await screen.findByText(/editing revision 5/iu);
    fireEvent.change(screen.getByLabelText(/^tone/iu), { target: { value: 'My unsaved edit' } });
    fireEvent.click(screen.getByRole('button', { name: /save profile/iu }));
    await screen.findByRole('alert');

    // Still the user's text until they choose otherwise.
    expect(screen.getByLabelText(/^tone/iu)).toHaveValue('My unsaved edit');

    fireEvent.click(screen.getByRole('button', { name: /load the latest version/iu }));

    expect(await screen.findByText(/editing revision 6/iu)).toBeInTheDocument();
    expect(screen.getByLabelText(/^tone/iu)).toHaveValue('What the other tab wrote');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('loads a profile for editing and updates it by id', async () => {
    const existing = profile();
    const get = vi.fn(async () => existing);
    const update = vi.fn(async () => profile({ revision: 2, tone: 'Playful' }));
    render(
      <KocProfiles
        client={client({
          kocProfilesList: vi.fn(async () => [existing]),
          kocProfilesGet: get,
          kocProfilesUpdate: update,
        })}
        projectId={projectId}
        disconnected={false}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Beauty channel' }));
    await waitFor(() => expect(get).toHaveBeenCalledWith(existing.id));
    expect(await screen.findByText(/editing revision 1/iu)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^tone/iu), { target: { value: 'Playful' } });
    fireEvent.click(screen.getByRole('button', { name: /save profile/iu }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        profileId: existing.id,
        expectedRevision: existing.revision,
        tone: 'Playful',
      }),
    );
    expect(await screen.findByText(/saved as revision 2/iu)).toBeInTheDocument();
  });

  it('surfaces a safe error and does not clear the draft', async () => {
    const create = vi.fn(async () => {
      throw new Error('A channel profile with that name already exists in the project');
    });
    render(
      <KocProfiles
        client={client({ kocProfilesCreate: create })}
        projectId={projectId}
        disconnected={false}
      />,
    );
    await screen.findByText(/no channel profiles yet/iu);

    fireEvent.change(screen.getByLabelText(/profile name/iu), {
      target: { value: 'Duplicate name' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create profile/iu }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/already exists/iu);
    expect(screen.getByLabelText(/profile name/iu)).toHaveValue('Duplicate name');
  });

  it('refuses to submit without a profile name', async () => {
    const create = vi.fn(async () => profile());
    render(
      <KocProfiles
        client={client({ kocProfilesCreate: create })}
        projectId={projectId}
        disconnected={false}
      />,
    );
    await screen.findByText(/no channel profiles yet/iu);
    expect(screen.getByRole('button', { name: /create profile/iu })).toBeDisabled();
    expect(create).not.toHaveBeenCalled();
  });
});
