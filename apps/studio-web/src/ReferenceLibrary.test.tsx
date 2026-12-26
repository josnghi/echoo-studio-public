import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  KocChannelProfileView,
  KocReferenceView,
} from '../../../packages/loopback-transport/src/contracts/index';
import { ReferenceLibrary } from './ReferenceLibrary';

const projectId = 'project_11111111111111111111111111111111';
const profileId = 'koc_profile_11111111111111111111111111111111';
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
    speakingVoice: '',
    targetAudience: '',
    channelTopics: [],
    tone: '',
    callToAction: '',
    brandRules: [],
    prohibitedClaims: [],
    revision: 1,
    createdAt: '2026-08-22T00:00:00.000Z',
    updatedAt: '2026-08-22T00:00:00.000Z',
  };
}

function reference(overrides: Partial<KocReferenceView> = {}): KocReferenceView {
  return {
    id: referenceId,
    contractVersion: 1,
    projectId,
    profileId,
    label: 'Bottle front',
    kind: 'product',
    assetSha256: 'a'.repeat(64),
    mimeType: 'image/png',
    sizeBytes: 8,
    orchestratorVisibility: 'private',
    notes: 'Front of the bottle',
    revision: 1,
    createdAt: '2026-08-22T00:00:00.000Z',
    updatedAt: '2026-08-22T00:00:00.000Z',
    ...overrides,
  };
}

function client(overrides: Partial<StudioBrowserClient> = {}): StudioBrowserClient {
  return {
    kocProfilesList: vi.fn(async () => [profile()]),
    kocReferencesList: vi.fn(async () => []),
    kocReferencesCreate: vi.fn(async () => reference()),
    kocReferencesUpload: vi.fn(async () => reference()),
    kocReferencesArchive: vi.fn(async () => reference({ archived: true, revision: 2 })),
    kocReferencesDelete: vi.fn(async () => true),
    ...overrides,
  } as unknown as StudioBrowserClient;
}

const render_ = (overrides: Partial<StudioBrowserClient> = {}, props = {}) =>
  render(
    <ReferenceLibrary
      client={client(overrides)}
      projectId={projectId}
      disconnected={false}
      {...props}
    />,
  );

function pngFile(): File {
  return new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'bottle.png', {
    type: 'image/png',
  });
}

describe('Reference Library', () => {
  it('shows the disconnected state without querying', () => {
    const list = vi.fn(async () => []);
    render_({ kocReferencesList: list }, { disconnected: true });
    expect(screen.getByText(/studio is disconnected/iu)).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it('asks for a project first', () => {
    render_({}, { projectId: '' });
    expect(screen.getByText(/select a project/iu)).toBeInTheDocument();
  });

  it('tells the user to create a profile before adding a reference', async () => {
    render_({ kocProfilesList: vi.fn(async () => []) });
    expect(await screen.findByText(/no channel profiles yet/iu)).toBeInTheDocument();
  });

  it('shows the empty state when a project has no references', async () => {
    render_();
    expect(await screen.findByText(/no references yet/iu)).toBeInTheDocument();
  });

  it('lists a reference with its metadata and never a filesystem path', async () => {
    render_({ kocReferencesList: vi.fn(async () => [reference()]) });
    expect(await screen.findByText('Bottle front')).toBeInTheDocument();
    expect(
      screen.getByText(/product · image\/png · 8 bytes · visibility private/u),
    ).toBeInTheDocument();
    // The screen must not surface anything that looks like a location on disk.
    expect(document.body.textContent ?? '').not.toMatch(/[A-Z]:\\|\/tmp\/|assets\//u);
  });

  /** AC 9: pick a profile, add a reference by choosing a file, and see it listed. */
  it('adds a reference from a chosen file', async () => {
    const upload = vi
      .fn<StudioBrowserClient['kocReferencesUpload']>()
      .mockResolvedValue(reference());
    const list = vi
      .fn<StudioBrowserClient['kocReferencesList']>()
      .mockResolvedValueOnce([])
      .mockResolvedValue([reference()]);
    render_({ kocReferencesUpload: upload, kocReferencesList: list });
    await screen.findByText(/no references yet/iu);

    fireEvent.change(screen.getByLabelText(/reference profile/iu), {
      target: { value: profileId },
    });
    fireEvent.change(screen.getByLabelText(/reference label/iu), {
      target: { value: 'Bottle front' },
    });
    fireEvent.change(screen.getByLabelText(/reference kind/iu), { target: { value: 'face' } });
    fireEvent.change(screen.getByLabelText(/reference notes/iu), {
      target: { value: 'Front of the bottle' },
    });
    fireEvent.change(screen.getByLabelText(/reference image/iu), {
      target: { files: [pngFile()] },
    });

    fireEvent.click(screen.getByRole('button', { name: /add reference/iu }));

    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(upload).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId,
        profileId,
        label: 'Bottle front',
        kind: 'face',
        notes: 'Front of the bottle',
        mimeType: 'image/png',
      }),
      expect.any(File),
    );
    // Raw bytes travel on the UI-only route; no base64 copy or local path is placed in JSON.
    expect(upload.mock.lastCall?.[0]).not.toHaveProperty('bytesBase64');
    expect(await screen.findByText(/added "bottle front"/iu)).toBeInTheDocument();
  });

  it('refuses to submit until a profile, a label, and a file are all chosen', async () => {
    const upload = vi
      .fn<StudioBrowserClient['kocReferencesUpload']>()
      .mockResolvedValue(reference());
    render_({ kocReferencesUpload: upload });
    await screen.findByText(/no references yet/iu);

    const submit = () => screen.getByRole('button', { name: /add reference/iu });
    expect(submit()).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/reference profile/iu), {
      target: { value: profileId },
    });
    expect(submit()).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/reference label/iu), { target: { value: 'Labelled' } });
    expect(submit(), 'a reference with no file must not be submittable').toBeDisabled();

    fireEvent.change(screen.getByLabelText(/reference image/iu), {
      target: { files: [pngFile()] },
    });
    expect(submit()).toBeEnabled();
    expect(upload).not.toHaveBeenCalled();
  });

  it('removes a reference', async () => {
    const remove = vi.fn(async () => true);
    render_({ kocReferencesList: vi.fn(async () => [reference()]), kocReferencesDelete: remove });
    fireEvent.click(await screen.findByRole('button', { name: /remove reference bottle front/iu }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith(referenceId));
  });

  it('surfaces a refusal to delete a reference a job already used', async () => {
    const refusing = vi.fn(async () => {
      throw new Error('This reference was used by a job and cannot be deleted');
    });
    render_({ kocReferencesList: vi.fn(async () => [reference()]), kocReferencesDelete: refusing });
    fireEvent.click(await screen.findByRole('button', { name: /remove reference bottle front/iu }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/used by a job/iu);
  });

  it('tells the user references stay on this machine', async () => {
    render_();
    await screen.findByText(/no references yet/iu);
    expect(screen.getByText(/never sent to an external orchestrator/iu)).toBeInTheDocument();
  });
});
