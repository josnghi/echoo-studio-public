import { useCallback, useEffect, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { KocChannelProfileView } from '../../../packages/loopback-transport/src/contracts/index';
import {
  KOC_PROFILE_REVISION_CONFLICT,
  REVISION_CONFLICT_MESSAGE,
} from '../../../packages/loopback-transport/src/contracts/revisions';
import { errorCode } from './error-code';

type ProfileDraft = {
  profileName: string;
  platform: string;
  language: string;
  aspectRatio: string;
  speakingVoice: string;
  targetAudience: string;
  channelTopics: string;
  tone: string;
  callToAction: string;
  brandRules: string;
  prohibitedClaims: string;
};

/**
 * The defaults mirror the literals pinned in `kocWorkflowSchema`. They are intentionally editable
 * free text rather than a closed dropdown: closing the set is a capability-registry decision, not
 * a Studio-shell one.
 */
const emptyDraft: ProfileDraft = {
  profileName: '',
  platform: 'TikTok',
  language: 'vi',
  aspectRatio: '9:16',
  speakingVoice: '',
  targetAudience: '',
  channelTopics: '',
  tone: '',
  callToAction: '',
  brandRules: '',
  prohibitedClaims: '',
};

function toList(value: string): string[] {
  const seen = new Set<string>();
  for (const entry of value.split('\n')) {
    const trimmed = entry.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen];
}

/**
 * The contract rejects duplicate list entries, but `toList` de-duplicates before the request is
 * built, so that rule never fires from the UI. Silently dropping a line the user typed is worse
 * than either alternative, so count the drops and say so.
 */
function droppedDuplicates(value: string): number {
  const nonEmpty = value.split('\n').filter((entry) => entry.trim().length > 0).length;
  return nonEmpty - toList(value).length;
}

function draftFrom(profile: KocChannelProfileView): ProfileDraft {
  return {
    profileName: profile.profileName,
    platform: profile.platform,
    language: profile.language,
    aspectRatio: profile.aspectRatio,
    speakingVoice: profile.speakingVoice,
    targetAudience: profile.targetAudience,
    channelTopics: profile.channelTopics.join('\n'),
    tone: profile.tone,
    callToAction: profile.callToAction,
    brandRules: profile.brandRules.join('\n'),
    prohibitedClaims: profile.prohibitedClaims.join('\n'),
  };
}

function fieldsFrom(draft: ProfileDraft) {
  return {
    profileName: draft.profileName.trim(),
    platform: draft.platform.trim(),
    language: draft.language.trim(),
    aspectRatio: draft.aspectRatio.trim(),
    speakingVoice: draft.speakingVoice.trim(),
    targetAudience: draft.targetAudience.trim(),
    channelTopics: toList(draft.channelTopics),
    tone: draft.tone.trim(),
    callToAction: draft.callToAction.trim(),
    brandRules: toList(draft.brandRules),
    prohibitedClaims: toList(draft.prohibitedClaims),
  };
}

function safeMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The local request could not be completed.';
}

export function KocProfiles({
  client,
  projectId,
  disconnected,
}: {
  client: StudioBrowserClient;
  projectId: string;
  disconnected: boolean;
}) {
  const [profiles, setProfiles] = useState<KocChannelProfileView[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [draft, setDraft] = useState<ProfileDraft>(emptyDraft);
  /**
   * The revision this draft was loaded from. It is sent as the update precondition, so a save that
   * would overwrite someone else's edit is refused by the control plane instead of winning.
   */
  const [loadedRevision, setLoadedRevision] = useState(0);
  /** Set only by a `KOC_PROFILE_REVISION_CONFLICT`; the draft is deliberately left as it is. */
  const [conflict, setConflict] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const refresh = useCallback(async () => {
    // No project selected, or the control plane is down: there is nothing to ask for, and asking
    // anyway would surface a transport error the user cannot act on.
    if (!projectId || disconnected) {
      setProfiles([]);
      return;
    }
    setLoading(true);
    try {
      setProfiles(await client.kocProfilesList({ projectId, limit: 50 }));
      setError('');
    } catch (caught) {
      setError(safeMessage(caught));
    } finally {
      setLoading(false);
    }
  }, [client, disconnected, projectId]);

  useEffect(() => {
    setSelectedId('');
    setDraft(emptyDraft);
    setLoadedRevision(0);
    setConflict(false);
    setNotice('');
    void refresh();
  }, [refresh]);

  const select = useCallback(
    async (profileId: string) => {
      setBusy(true);
      try {
        const profile = await client.kocProfilesGet(profileId);
        if (profile) {
          setSelectedId(profile.id);
          setDraft(draftFrom(profile));
          setLoadedRevision(profile.revision);
          setConflict(false);
          setNotice(`Editing revision ${String(profile.revision)}.`);
        }
        setError('');
      } catch (caught) {
        setError(safeMessage(caught));
      } finally {
        setBusy(false);
      }
    },
    [client],
  );

  const submit = useCallback(async () => {
    setBusy(true);
    setError('');
    setConflict(false);
    try {
      const fields = fieldsFrom(draft);
      const dropped =
        droppedDuplicates(draft.channelTopics) +
        droppedDuplicates(draft.brandRules) +
        droppedDuplicates(draft.prohibitedClaims);
      const saved = selectedId
        ? await client.kocProfilesUpdate({
            profileId: selectedId,
            expectedRevision: loadedRevision,
            ...fields,
          })
        : await client.kocProfilesCreate({ projectId, ...fields });
      if (saved) {
        setSelectedId(saved.id);
        setDraft(draftFrom(saved));
        setLoadedRevision(saved.revision);
        const duplicateNote =
          dropped > 0
            ? ` ${String(dropped)} duplicate ${dropped === 1 ? 'line was' : 'lines were'} removed.`
            : '';
        setNotice(`Saved as revision ${String(saved.revision)}.${duplicateNote}`);
      }
      await refresh();
    } catch (caught) {
      // A lost-update refusal is not an ordinary error. The draft stays exactly as typed, nothing
      // is retried, and nothing is merged: reloading the server copy is the user's decision, taken
      // with the button below, because only they know which version should survive.
      if (errorCode(caught) === KOC_PROFILE_REVISION_CONFLICT) {
        setConflict(true);
        setNotice('');
        await refresh();
      } else {
        setError(safeMessage(caught));
      }
    } finally {
      setBusy(false);
    }
  }, [client, draft, loadedRevision, projectId, refresh, selectedId]);

  const set = (key: keyof ProfileDraft) => (value: string) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const selected = profiles.find((profile) => profile.id === selectedId);
  const canSubmit = Boolean(projectId) && draft.profileName.trim().length > 0 && !busy;

  return (
    <section className="panel" aria-labelledby="profiles-heading">
      <h2 id="profiles-heading">KOC channel profiles</h2>

      {disconnected && (
        <p className="empty-state">Studio is disconnected. Reconnect to manage profiles.</p>
      )}

      {!disconnected && !projectId && (
        <p className="empty-state">Select a project to manage its channel profiles.</p>
      )}

      {!disconnected && projectId && (
        <>
          {error && (
            <p className="banner error-banner" role="alert">
              {error}
            </p>
          )}
          {conflict && !error && (
            <div className="banner error-banner" role="alert">
              <span>{REVISION_CONFLICT_MESSAGE}</span>
              <button type="button" onClick={() => void select(selectedId)} disabled={busy}>
                Load the latest version
              </button>
            </div>
          )}
          {notice && !error && !conflict && <p className="notice">{notice}</p>}

          {loading ? (
            <p className="empty-state">Loading channel profiles…</p>
          ) : profiles.length === 0 ? (
            <p className="empty-state">No channel profiles yet. Create the first one below.</p>
          ) : (
            <ul className="profile-list">
              {profiles.map((profile) => (
                <li key={profile.id}>
                  <button
                    type="button"
                    onClick={() => void select(profile.id)}
                    aria-pressed={profile.id === selectedId}
                  >
                    {profile.profileName}
                  </button>
                  <span className="profile-meta">
                    {profile.platform} · {profile.language} · {profile.aspectRatio} · revision{' '}
                    {profile.revision}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <form
            className="profile-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label>
              Profile name
              <input
                value={draft.profileName}
                onChange={(event) => set('profileName')(event.target.value)}
              />
            </label>
            <label>
              Platform
              <input
                value={draft.platform}
                onChange={(event) => set('platform')(event.target.value)}
              />
            </label>
            <label>
              Language
              <input
                value={draft.language}
                onChange={(event) => set('language')(event.target.value)}
              />
            </label>
            <label>
              Aspect ratio
              <input
                value={draft.aspectRatio}
                onChange={(event) => set('aspectRatio')(event.target.value)}
              />
            </label>
            <label>
              Speaking voice
              <input
                value={draft.speakingVoice}
                onChange={(event) => set('speakingVoice')(event.target.value)}
              />
            </label>
            <label>
              Target audience
              <input
                value={draft.targetAudience}
                onChange={(event) => set('targetAudience')(event.target.value)}
              />
            </label>
            <label>
              Tone
              <input value={draft.tone} onChange={(event) => set('tone')(event.target.value)} />
            </label>
            <label>
              Call to action
              <input
                value={draft.callToAction}
                onChange={(event) => set('callToAction')(event.target.value)}
              />
            </label>
            <label>
              Channel topics (one per line)
              <textarea
                rows={3}
                value={draft.channelTopics}
                onChange={(event) => set('channelTopics')(event.target.value)}
              />
            </label>
            <label>
              Brand rules (one per line)
              <textarea
                rows={3}
                value={draft.brandRules}
                onChange={(event) => set('brandRules')(event.target.value)}
              />
            </label>
            <label>
              Prohibited claims (one per line)
              <textarea
                rows={3}
                value={draft.prohibitedClaims}
                onChange={(event) => set('prohibitedClaims')(event.target.value)}
              />
            </label>

            <div className="profile-actions">
              <button type="submit" disabled={!canSubmit}>
                {selectedId ? 'Save profile' : 'Create profile'}
              </button>
              {selectedId && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedId('');
                    setDraft(emptyDraft);
                    setLoadedRevision(0);
                    setConflict(false);
                    setNotice('');
                  }}
                  disabled={busy}
                >
                  New profile
                </button>
              )}
            </div>
          </form>

          {selected && (
            <dl className="profile-detail">
              <dt>Revision</dt>
              <dd>{selected.revision}</dd>
              <dt>Created</dt>
              <dd>{new Date(selected.createdAt).toLocaleString()}</dd>
              <dt>Updated</dt>
              <dd>{new Date(selected.updatedAt).toLocaleString()}</dd>
            </dl>
          )}
        </>
      )}
    </section>
  );
}
