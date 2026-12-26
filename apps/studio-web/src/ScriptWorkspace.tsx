import { useCallback, useEffect, useRef, useState } from 'react';
import { newClientRequestId } from '../../../packages/loopback-transport/src/contracts/client-request';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import {
  capabilityDefinition,
  referenceFingerprint,
} from '../../../packages/loopback-transport/src/contracts/preflight';
import type {
  CapabilityId,
  PreflightBlockingReason,
  PreflightReportView,
  ReferenceFingerprintEntry,
} from '../../../packages/loopback-transport/src/contracts/preflight';
import type {
  KocChannelProfileView,
  KocReferenceView,
  KocScriptView,
} from '../../../packages/loopback-transport/src/contracts/index';
import {
  KOC_SCRIPT_REVISION_CONFLICT,
  REVISION_CONFLICT_MESSAGE,
} from '../../../packages/loopback-transport/src/contracts/revisions';
import { errorCode } from './error-code';

type SceneDraft = { description: string; durationSeconds: number };

const MAX_SCENES = 20;
const MAX_SCENE_SECONDS = 10;

function safeMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The local request could not be completed.';
}

/**
 * Scene order is assigned from array position, so it is contiguous from 1 by construction and the
 * contract's ordering rule can never be violated from this screen.
 */
function toScenes(drafts: SceneDraft[]) {
  return drafts.map((draft, index) => ({
    order: index + 1,
    description: draft.description.trim(),
    durationSeconds: draft.durationSeconds,
  }));
}

function capabilityLabel(id: CapabilityId): string {
  return capabilityDefinition(id)?.label ?? id;
}

function blockingReasonText(reason: PreflightBlockingReason): string {
  return reason.subjectIds.length > 0
    ? `${reason.code}: ${reason.subjectIds.join(', ')}`
    : reason.code;
}

/**
 * A report is only usable while it still describes the saved script, the profile revision it was
 * taken against, and the same attached references at the same revisions. This is the same
 * comparison the control plane makes before it will enqueue, using the same function, so the
 * button state and the server's answer cannot disagree.
 */
function reportMatches(
  report: PreflightReportView,
  script: KocScriptView,
  profile: KocChannelProfileView | undefined,
  references: KocReferenceView[],
): boolean {
  const attached: ReferenceFingerprintEntry[] = script.referenceIds.map((id) => ({
    id,
    revision: references.find((reference) => reference.id === id)?.revision ?? null,
  }));
  return (
    report.scriptId === script.id &&
    report.scriptRevision === script.revision &&
    report.profileRevision === profile?.revision &&
    report.referenceFingerprint === referenceFingerprint(attached)
  );
}

export function ScriptWorkspace({
  client,
  projectId,
  disconnected,
  onEnqueued,
}: {
  client: StudioBrowserClient;
  projectId: string;
  disconnected: boolean;
  onEnqueued: () => void | Promise<void>;
}) {
  const [profiles, setProfiles] = useState<KocChannelProfileView[]>([]);
  const [scripts, setScripts] = useState<KocScriptView[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [scriptId, setScriptId] = useState('');
  /**
   * The revision this draft was loaded from, sent as the update precondition. A save that would
   * overwrite an edit made in another tab is refused rather than winning silently.
   */
  const [loadedRevision, setLoadedRevision] = useState(0);
  /** Set only by a `KOC_SCRIPT_REVISION_CONFLICT`; every draft field is left exactly as typed. */
  const [conflict, setConflict] = useState(false);
  const [profileId, setProfileId] = useState('');
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [scenes, setScenes] = useState<SceneDraft[]>([]);
  const [references, setReferences] = useState<KocReferenceView[]>([]);
  const [referenceIds, setReferenceIds] = useState<string[]>([]);
  const [burnSubtitles, setBurnSubtitles] = useState(false);
  const [report, setReport] = useState<PreflightReportView>();
  /**
   * The identity of the enqueue the person is about to ask for (KI-107).
   *
   * A ref rather than state: it must be readable and writable synchronously between two clicks that
   * happen before React has re-rendered, which is exactly the double-click this guards.
   */
  const enqueueIntent = useRef<string | undefined>(undefined);
  /** Set by every edit. A report describes saved state, so an unsaved edit invalidates it. */
  const [editedSincePreflight, setEditedSincePreflight] = useState(false);

  const invalidatePreflight = useCallback(() => {
    setEditedSincePreflight(true);
  }, []);

  const refresh = useCallback(async () => {
    if (!projectId || disconnected) {
      setProfiles([]);
      setScripts([]);
      return;
    }
    setLoading(true);
    try {
      const [nextProfiles, nextScripts, nextReferences] = await Promise.all([
        client.kocProfilesList({ projectId, limit: 50 }),
        client.kocScriptsList({ projectId, limit: 50 }),
        client.kocReferencesList({ projectId, limit: 50 }),
      ]);
      setProfiles(nextProfiles);
      setScripts(nextScripts);
      setReferences(nextReferences);
      setError('');
    } catch (caught) {
      setError(safeMessage(caught));
    } finally {
      setLoading(false);
    }
  }, [client, disconnected, projectId]);

  useEffect(() => {
    setScriptId('');
    setLoadedRevision(0);
    setConflict(false);
    setProfileId('');
    setTitle('');
    setBrief('');
    setScenes([]);
    setReferenceIds([]);
    setBurnSubtitles(false);
    setReport(undefined);
    setEditedSincePreflight(false);
    setNotice('');
    void refresh();
  }, [refresh]);

  const addScene = () => {
    invalidatePreflight();
    setScenes((current) =>
      current.length >= MAX_SCENES
        ? current
        : [...current, { description: '', durationSeconds: 5 }],
    );
  };

  const removeScene = (index: number) => {
    invalidatePreflight();
    setScenes((current) => current.filter((_, position) => position !== index));
  };

  const moveScene = (index: number, delta: number) => {
    invalidatePreflight();
    setScenes((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      const moved = next[index];
      const displaced = next[target];
      if (!moved || !displaced) return current;
      next[index] = displaced;
      next[target] = moved;
      return next;
    });
  };

  const setScene = (index: number, patch: Partial<SceneDraft>) => {
    invalidatePreflight();
    setScenes((current) =>
      current.map((scene, position) => (position === index ? { ...scene, ...patch } : scene)),
    );
  };

  const save = useCallback(async (): Promise<KocScriptView | null> => {
    const fields = {
      profileId,
      title: title.trim(),
      brief: brief.trim(),
      burnSubtitles,
      scenes: toScenes(scenes),
      referenceIds,
    };
    const saved = scriptId
      ? await client.kocScriptsUpdate({ scriptId, expectedRevision: loadedRevision, ...fields })
      : await client.kocScriptsCreate({ projectId, ...fields });
    if (saved) {
      setScriptId(saved.id);
      setLoadedRevision(saved.revision);
      setNotice(`Saved "${saved.title}" as revision ${String(saved.revision)}.`);
    }
    await refresh();
    return saved;
  }, [
    brief,
    burnSubtitles,
    client,
    loadedRevision,
    profileId,
    projectId,
    referenceIds,
    refresh,
    scenes,
    scriptId,
    title,
  ]);

  /**
   * A lost-update refusal keeps the draft, clears no field, and retries nothing. Reloading the
   * server copy is an explicit user action, because only the user knows which version should
   * survive; comparing or merging the two is not something this screen does.
   */
  const handleSaveFailure = useCallback((caught: unknown) => {
    if (errorCode(caught) === KOC_SCRIPT_REVISION_CONFLICT) {
      setConflict(true);
      setNotice('');
    } else {
      setError(safeMessage(caught));
    }
  }, []);

  const onSave = useCallback(async () => {
    setBusy(true);
    setError('');
    setConflict(false);
    try {
      await save();
    } catch (caught) {
      handleSaveFailure(caught);
    } finally {
      setBusy(false);
    }
  }, [handleSaveFailure, save]);

  /**
   * Preflight describes saved state, so the draft is saved first and the report is taken against
   * the revision that was written. Running it against an unsaved draft would produce a report the
   * control plane immediately rejects as stale.
   */
  const onRunPreflight = useCallback(async () => {
    setBusy(true);
    setError('');
    setConflict(false);
    try {
      const saved = await save();
      if (!saved) return;
      const next = await client.preflightRun(saved.id);
      setReport(next);
      // A fresh report is the moment an enqueue intention exists (KI-107). Minting here is what
      // makes "run preflight again and enqueue again" a second job while a double-click on one
      // report stays one job.
      enqueueIntent.current = newClientRequestId();
      setEditedSincePreflight(false);
      setNotice(
        next.verdict === 'ready'
          ? `Preflight ready: ${String(next.estimatedCredits)} credits estimated.`
          : 'Preflight blocked this script.',
      );
    } catch (caught) {
      setReport(undefined);
      handleSaveFailure(caught);
    } finally {
      setBusy(false);
    }
  }, [client, handleSaveFailure, save]);

  /**
   * Enqueue deliberately does not save first: saving would bump the script revision and make the
   * report that enabled this button stale before the request reached the control plane.
   */
  const onEnqueue = useCallback(async () => {
    if (!scriptId) return;
    setBusy(true);
    setError('');
    // Read before the first `await` and written back immediately, so a second click that arrives
    // while the first request is still in flight resends this identity rather than minting one.
    const clientRequestId = enqueueIntent.current ?? newClientRequestId();
    enqueueIntent.current = clientRequestId;
    try {
      const job = await client.kocScriptsEnqueue(scriptId, { clientRequestId });
      // Answered, so this intention is spent. A failure deliberately leaves it in place: a retry of
      // a request whose outcome is unknown is the same intention, which is the case this layer
      // exists for.
      enqueueIntent.current = undefined;
      setNotice(`Enqueued job ${job.id}.`);
      await onEnqueued();
      await refresh();
    } catch (caught) {
      setError(safeMessage(caught));
    } finally {
      setBusy(false);
    }
  }, [client, onEnqueued, refresh, scriptId]);

  const load = useCallback(
    async (id: string) => {
      setBusy(true);
      try {
        const script = await client.kocScriptsGet(id);
        setReport(undefined);
        setEditedSincePreflight(false);
        if (script) {
          setScriptId(script.id);
          setLoadedRevision(script.revision);
          setConflict(false);
          setProfileId(script.profileId);
          setTitle(script.title);
          setBrief(script.brief);
          setScenes(
            script.scenes
              .slice()
              .sort((left, right) => left.order - right.order)
              .map((scene) => ({
                description: scene.description,
                durationSeconds: scene.durationSeconds,
              })),
          );
          setReferenceIds(script.referenceIds);
          setBurnSubtitles(script.burnSubtitles);
          setNotice(`Editing revision ${String(script.revision)}.`);
          const latest = await client.preflightLatest(script.id);
          const profile = profiles.find((item) => item.id === script.profileId);
          if (latest && reportMatches(latest, script, profile, references)) setReport(latest);
        }
        setError('');
      } catch (caught) {
        setError(safeMessage(caught));
      } finally {
        setBusy(false);
      }
    },
    [client, profiles, references],
  );

  const formReady =
    Boolean(profileId) &&
    title.trim().length > 0 &&
    scenes.length > 0 &&
    scenes.every((scene) => scene.description.trim().length > 0) &&
    !busy;

  const enqueueBlockedReason = !report
    ? 'Run preflight before this script can be enqueued.'
    : editedSincePreflight
      ? 'The script changed since the last preflight. Run preflight again before enqueueing.'
      : report.verdict === 'blocked'
        ? 'Preflight blocked this script. Fix the reasons above, then run preflight again.'
        : '';
  const canEnqueue = enqueueBlockedReason === '' && !busy;

  return (
    <section className="panel" aria-labelledby="scripts-heading">
      <h2 id="scripts-heading">Script Workspace</h2>

      {disconnected && (
        <p className="empty-state">Studio is disconnected. Reconnect to build a script.</p>
      )}
      {!disconnected && !projectId && (
        <p className="empty-state">Select a project to build a script.</p>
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
              <button type="button" onClick={() => void load(scriptId)} disabled={busy}>
                Load the latest version
              </button>
            </div>
          )}
          {notice && !error && !conflict && <p className="notice">{notice}</p>}

          {loading ? (
            <p className="empty-state">Loading scripts…</p>
          ) : profiles.length === 0 ? (
            <p className="empty-state">
              No channel profiles yet. Create one below before writing a script.
            </p>
          ) : (
            <>
              {scripts.length === 0 ? (
                <p className="empty-state">No scripts yet. Fill in the form to create the first.</p>
              ) : (
                <ul className="profile-list">
                  {scripts.map((script) => (
                    <li key={script.id}>
                      <button type="button" onClick={() => void load(script.id)}>
                        {script.title}
                      </button>
                      <span className="profile-meta">
                        {script.scenes.length} scenes · revision {script.revision}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              <form
                className="profile-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void onSave();
                }}
              >
                <label>
                  Channel profile
                  <select
                    value={profileId}
                    onChange={(event) => {
                      invalidatePreflight();
                      setProfileId(event.target.value);
                    }}
                  >
                    <option value="">Select a profile…</option>
                    {profiles.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.profileName}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Script title
                  <input
                    value={title}
                    onChange={(event) => {
                      invalidatePreflight();
                      setTitle(event.target.value);
                    }}
                  />
                </label>
                <label>
                  Brief
                  <textarea
                    rows={3}
                    value={brief}
                    onChange={(event) => {
                      invalidatePreflight();
                      setBrief(event.target.value);
                    }}
                  />
                </label>

                <label>
                  <input
                    type="checkbox"
                    checked={burnSubtitles}
                    onChange={(event) => {
                      invalidatePreflight();
                      setBurnSubtitles(event.target.checked);
                    }}
                  />
                  Burn subtitles into the video
                </label>

                <fieldset className="scene-list">
                  <legend>Attached references</legend>
                  {references.filter((item) => item.profileId === profileId).length === 0 ? (
                    <p className="empty-state">
                      No references for this profile yet. Add them in the Reference Library.
                    </p>
                  ) : (
                    references
                      .filter((item) => item.profileId === profileId)
                      .map((reference) => (
                        <label key={reference.id}>
                          <input
                            type="checkbox"
                            checked={referenceIds.includes(reference.id)}
                            onChange={(event) => {
                              invalidatePreflight();
                              setReferenceIds((current) =>
                                event.target.checked
                                  ? [...current, reference.id]
                                  : current.filter((item) => item !== reference.id),
                              );
                            }}
                          />
                          {`Attach ${reference.label}`}
                        </label>
                      ))
                  )}
                </fieldset>

                <fieldset className="scene-list">
                  <legend>Scenes</legend>
                  {scenes.length === 0 && (
                    <p className="empty-state">No scenes yet. Add the first one.</p>
                  )}
                  {scenes.map((scene, index) => (
                    <div className="scene-row" key={index}>
                      <label>
                        {`Scene ${String(index + 1)} description`}
                        <input
                          value={scene.description}
                          onChange={(event) => setScene(index, { description: event.target.value })}
                        />
                      </label>
                      <label>
                        {`Scene ${String(index + 1)} seconds`}
                        <input
                          type="number"
                          min={1}
                          max={MAX_SCENE_SECONDS}
                          value={scene.durationSeconds}
                          onChange={(event) =>
                            setScene(index, { durationSeconds: Number(event.target.value) })
                          }
                        />
                      </label>
                      <div className="scene-actions">
                        <button
                          type="button"
                          onClick={() => moveScene(index, -1)}
                          disabled={index === 0}
                          aria-label={`Move scene ${String(index + 1)} up`}
                        >
                          Up
                        </button>
                        <button
                          type="button"
                          onClick={() => moveScene(index, 1)}
                          disabled={index === scenes.length - 1}
                          aria-label={`Move scene ${String(index + 1)} down`}
                        >
                          Down
                        </button>
                        <button
                          type="button"
                          onClick={() => removeScene(index)}
                          aria-label={`Remove scene ${String(index + 1)}`}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                  <button type="button" onClick={addScene} disabled={scenes.length >= MAX_SCENES}>
                    Add scene
                  </button>
                </fieldset>

                <section className="scene-list" aria-labelledby="preflight-heading">
                  <h3 id="preflight-heading">Capability and credit preflight</h3>
                  {report ? (
                    <div className="preflight-report">
                      <p>
                        Verdict: <strong>{report.verdict}</strong>
                      </p>
                      <p>
                        Estimated credits: <strong>{report.estimatedCredits}</strong>
                      </p>
                      <p className="profile-meta">
                        {`${String(report.estimateBreakdown.sceneSeconds)}s of scenes · ${String(report.estimateBreakdown.capabilityCount)} capabilities`}
                      </p>
                      <ul className="profile-list">
                        {report.requiredCapabilities.map((capability) => (
                          <li key={capability}>{capabilityLabel(capability)}</li>
                        ))}
                      </ul>
                      {report.blockingReasons.length > 0 && (
                        <ul className="profile-list">
                          {report.blockingReasons.map((reason) => (
                            <li key={reason.code}>{blockingReasonText(reason)}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ) : (
                    <p className="empty-state">
                      No current preflight report. Run preflight to see capabilities and cost.
                    </p>
                  )}
                  {enqueueBlockedReason && <p className="empty-state">{enqueueBlockedReason}</p>}
                </section>

                <div className="profile-actions">
                  <button type="submit" disabled={!formReady}>
                    {scriptId ? 'Save script' : 'Create script'}
                  </button>
                  <button type="button" onClick={() => void onRunPreflight()} disabled={!formReady}>
                    Run preflight
                  </button>
                  <button type="button" onClick={() => void onEnqueue()} disabled={!canEnqueue}>
                    Enqueue this script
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
