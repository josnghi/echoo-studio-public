import { useCallback, useEffect, useState } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  KocChannelProfileView,
  KocReferenceView,
} from '../../../packages/loopback-transport/src/contracts/index';

const KINDS = ['face', 'product', 'style', 'location'];

function safeMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The local request could not be completed.';
}

/** Reads a picked file into base64 without ever exposing its filesystem path. */
export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('The selected file could not be read.'));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

export function ReferenceLibrary({
  client,
  projectId,
  disconnected,
}: {
  client: StudioBrowserClient;
  projectId: string;
  disconnected: boolean;
}) {
  const [profiles, setProfiles] = useState<KocChannelProfileView[]>([]);
  const [references, setReferences] = useState<KocReferenceView[]>([]);
  const [profileId, setProfileId] = useState('');
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState('product');
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState<File>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const refresh = useCallback(async () => {
    if (!projectId || disconnected) {
      setProfiles([]);
      setReferences([]);
      return;
    }
    setLoading(true);
    try {
      const [nextProfiles, nextReferences] = await Promise.all([
        client.kocProfilesList({ projectId, limit: 50 }),
        client.kocReferencesList({ projectId, limit: 50 }),
      ]);
      setProfiles(nextProfiles);
      setReferences(nextReferences);
      setError('');
    } catch (caught) {
      setError(safeMessage(caught));
    } finally {
      setLoading(false);
    }
  }, [client, disconnected, projectId]);

  useEffect(() => {
    setProfileId('');
    setLabel('');
    setNotes('');
    setFile(undefined);
    setNotice('');
    void refresh();
  }, [refresh]);

  const add = useCallback(async () => {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const created = await client.kocReferencesUpload(
        {
          projectId,
          profileId,
          label: label.trim(),
          kind,
          notes: notes.trim(),
          orchestratorVisibility: 'private',
          mimeType: file.type,
        },
        file,
      );
      setNotice(`Added "${created.label}" (${String(created.sizeBytes)} bytes).`);
      setLabel('');
      setNotes('');
      setFile(undefined);
      await refresh();
    } catch (caught) {
      setError(safeMessage(caught));
    } finally {
      setBusy(false);
    }
  }, [client, file, kind, label, notes, profileId, projectId, refresh]);

  const remove = useCallback(
    async (referenceId: string) => {
      setBusy(true);
      setError('');
      try {
        await client.kocReferencesDelete(referenceId);
        setNotice('Reference removed.');
        await refresh();
      } catch (caught) {
        setError(safeMessage(caught));
      } finally {
        setBusy(false);
      }
    },
    [client, refresh],
  );

  const archive = useCallback(
    async (reference: KocReferenceView) => {
      setBusy(true);
      setError('');
      try {
        await client.kocReferencesArchive({
          referenceId: reference.id,
          expectedRevision: reference.revision,
          archived: true,
        });
        setNotice('Reference archived. Existing job provenance is unchanged.');
        await refresh();
      } catch (caught) {
        setError(safeMessage(caught));
      } finally {
        setBusy(false);
      }
    },
    [client, refresh],
  );

  const ready = Boolean(profileId) && label.trim().length > 0 && Boolean(file) && !busy;
  const visible = profileId
    ? references.filter((reference) => reference.profileId === profileId)
    : references;

  return (
    <section className="panel" aria-labelledby="references-heading">
      <h2 id="references-heading">Reference Library</h2>

      {disconnected && (
        <p className="empty-state">Studio is disconnected. Reconnect to manage references.</p>
      )}
      {!disconnected && !projectId && (
        <p className="empty-state">Select a project to manage its references.</p>
      )}

      {!disconnected && projectId && (
        <>
          {error && (
            <p className="banner error-banner" role="alert">
              {error}
            </p>
          )}
          {notice && !error && <p className="notice">{notice}</p>}

          {loading ? (
            <p className="empty-state">Loading references…</p>
          ) : profiles.length === 0 ? (
            <p className="empty-state">
              No channel profiles yet. Create one before adding a reference.
            </p>
          ) : (
            <>
              {visible.length === 0 ? (
                <p className="empty-state">No references yet. Add the first one below.</p>
              ) : (
                <ul className="profile-list">
                  {visible.map((reference) => (
                    <li key={reference.id}>
                      <span>{reference.label}</span>
                      <span className="profile-meta">
                        {reference.kind} · {reference.mimeType} · {reference.sizeBytes} bytes ·
                        visibility {reference.orchestratorVisibility}
                      </span>
                      <button
                        type="button"
                        onClick={() => void archive(reference)}
                        disabled={busy}
                        aria-label={`Archive reference ${reference.label}`}
                      >
                        Archive
                      </button>
                      <button
                        type="button"
                        onClick={() => void remove(reference.id)}
                        disabled={busy}
                        aria-label={`Remove reference ${reference.label}`}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <form
                className="profile-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void add();
                }}
              >
                <label>
                  Reference profile
                  <select value={profileId} onChange={(event) => setProfileId(event.target.value)}>
                    <option value="">Select a profile…</option>
                    {profiles.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.profileName}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Reference label
                  <input value={label} onChange={(event) => setLabel(event.target.value)} />
                </label>
                <label>
                  Reference kind
                  <select value={kind} onChange={(event) => setKind(event.target.value)}>
                    {KINDS.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Reference notes
                  <textarea
                    rows={2}
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                  />
                </label>
                <label>
                  Reference image
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(event) => setFile(event.target.files?.[0])}
                  />
                </label>
                <p className="profile-meta">
                  References stay private to this machine. They are never sent to an external
                  orchestrator.
                </p>
                <div className="profile-actions">
                  <button type="submit" disabled={!ready}>
                    Add reference
                  </button>
                </div>
              </form>
            </>
          )}
        </>
      )}
    </section>
  );
}
