import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type {
  StudioBrowserClient,
  StudioDecisionClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  AssetView,
  ApprovalRequestDetailView,
  JobView,
  KocChannelProfileView,
  KocReferenceView,
  KocScriptView,
  ProjectView,
} from '../../../packages/loopback-transport/src/contracts/index';
import type {
  HumanPresenceChallengeView,
  PresenceStateView,
  ReconciliationOutcome,
  UncertainRequestDetailView,
} from '../../../packages/loopback-transport/src/contracts/presence';
import type { KocScriptScene } from '../../../packages/loopback-transport/src/contracts/index';
import type {
  ExternalManagedAssetView,
  GenerationCapabilityRequest,
  GenerationPreflightView,
  ProviderCapabilityView,
  StudioGenerationResultView,
  StudioProjectView,
} from '../../../packages/loopback-transport/src/contracts/studio';
import type { ProjectTab } from './App';
import { providerMessage, useI18n, type Locale, type MessageKey } from './i18n';
import {
  ErrorReportButton,
  GenerationConfirmation,
  HumanState,
  ProviderChoices,
} from './StudioPrimitives';
import { useStudioErrors } from './StudioErrors';

function dateLabel(value: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === 'vi' ? 'vi-VN' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('FILE_READ_FAILED'));
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('FILE_READ_FAILED'));
        return;
      }
      resolve(reader.result.split(',', 2)[1] ?? '');
    };
    reader.readAsDataURL(file);
  });
}

function requestFromCapabilities(
  providers: ProviderCapabilityView[],
  mediaType: 'image' | 'video',
): GenerationCapabilityRequest {
  const capability = providers
    .flatMap((provider) => provider.capabilities)
    .find((entry) => entry.mediaType === mediaType);
  return capability
    ? {
        mediaType,
        aspectRatio: capability.aspectRatios[0] ?? '9:16',
        duration: capability.durations[0] ?? '0s',
        resolution: capability.resolutions[0] ?? '720p',
        model: capability.models[0] ?? mediaType,
        batchCount: capability.batchCounts[0] ?? 1,
      }
    : {
        mediaType,
        aspectRatio: '9:16',
        duration: '0s',
        resolution: '720p',
        model: mediaType,
        batchCount: 1,
      };
}

function unreadablePreflight(
  providerId: string,
  request: GenerationCapabilityRequest,
  authorizedBudget = 0,
): GenerationPreflightView {
  return {
    contractVersion: 1,
    providerId,
    request,
    quote: { state: 'unreadable', reason: 'not_supplied' },
    authorizedBudget: { amount: authorizedBudget, unit: 'credit' },
    canSubmit: false,
    refusalReason: 'quote_unreadable',
  };
}

export function PageHeading({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle: string;
  action?: ReactNode;
}) {
  return (
    <header className="page-heading">
      <div>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      {action}
    </header>
  );
}

export function ProjectsHome({
  client,
  projects,
  locale,
  onCreated,
  onOpen,
}: {
  client: StudioBrowserClient;
  projects: ProjectView[];
  locale: Locale;
  onCreated: (project: ProjectView) => void;
  onOpen: (id: string) => void;
}) {
  const { t } = useI18n();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  return (
    <>
      <PageHeading
        title={t('projects.title')}
        subtitle={t('projects.subtitle')}
        action={
          <button className="button-primary" type="button" onClick={() => setCreating(true)}>
            {t('projects.new')}
          </button>
        }
      />
      {creating && (
        <form
          className="inline-create"
          onSubmit={(event) => {
            event.preventDefault();
            void client.projectsCreate(name).then(onCreated);
          }}
        >
          <label>
            {t('projects.name')}
            <input autoFocus value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <button className="button-primary" disabled={!name.trim()} type="submit">
            {t('projects.create')}
          </button>
        </form>
      )}
      {projects.length === 0 ? (
        <p className="empty-product-state">{t('projects.empty')}</p>
      ) : (
        <section className="project-grid">
          {projects.map((project, index) => (
            <article className="project-card" key={project.id}>
              <div className={`project-cover cover-${String((index % 4) + 1)}`}>
                <span>{project.name.slice(0, 1).toUpperCase()}</span>
              </div>
              <div className="project-card-body">
                <h2>{project.name}</h2>
                <p>{t('projects.touched', { time: dateLabel(project.updatedAt, locale) })}</p>
                <button type="button" onClick={() => onOpen(project.id)}>
                  {t('projects.open')}
                  <span aria-hidden="true">→</span>
                </button>
              </div>
            </article>
          ))}
        </section>
      )}
    </>
  );
}

export function ProjectWorkspace({
  client,
  decisionClient,
  disconnected,
  project,
  profile,
  script,
  references,
  capabilities,
  studioProject,
  results,
  jobs,
  tab,
  usableCount,
  runningProgress,
  onTab,
  onRefresh,
}: {
  client: StudioBrowserClient;
  decisionClient: StudioDecisionClient;
  disconnected: boolean;
  project: ProjectView;
  profile: KocChannelProfileView | undefined;
  script: KocScriptView | undefined;
  references: KocReferenceView[];
  capabilities: ProviderCapabilityView[];
  studioProject: StudioProjectView | undefined;
  results: StudioGenerationResultView[];
  jobs: JobView[];
  tab: ProjectTab;
  usableCount: number;
  runningProgress: number | undefined;
  onTab: (tab: ProjectTab) => void;
  onRefresh: () => Promise<void>;
}) {
  const { t } = useI18n();
  const character = references.find((reference) => reference.kind.includes('character'));
  const requestedOutputCount = results.reduce(
    (sum, result) => sum + result.requestedOutputCount,
    0,
  );
  return (
    <>
      <header className="project-header">
        <div>
          <p className="eyebrow">{t('nav.projects')}</p>
          <h1>{project.name}</h1>
        </div>
        <dl>
          <div>
            <dt>{t('project.channel')}</dt>
            <dd>{profile?.profileName ?? t('project.none')}</dd>
          </div>
          <div>
            <dt>{t('project.character')}</dt>
            <dd>{character?.label ?? t('project.none')}</dd>
          </div>
          <div>
            <dt>{t('project.format')}</dt>
            <dd>{profile?.aspectRatio ?? t('project.none')}</dd>
          </div>
        </dl>
      </header>
      <div className="project-status-strip">
        <strong>
          {runningProgress === undefined
            ? t('project.status.idle')
            : t('project.status.progress', { progress: runningProgress })}
        </strong>
        <span>
          {t('results.usable', {
            usable: Math.min(usableCount, requestedOutputCount),
            requested: requestedOutputCount,
          })}
        </span>
      </div>
      <nav className="project-tabs">
        {(['script', 'storyboard', 'create', 'results'] as const).map((value) => (
          <button
            className={tab === value ? 'active' : ''}
            type="button"
            key={value}
            onClick={() => onTab(value)}
          >
            {t(`tabs.${value}` as MessageKey)}
          </button>
        ))}
      </nav>
      {tab === 'script' && (
        <ScriptTab
          client={client}
          project={project}
          profile={profile}
          script={script}
          references={references}
          onRefresh={onRefresh}
        />
      )}
      {tab === 'storyboard' && <StoryboardTab script={script} providers={capabilities} />}
      {tab === 'create' && (
        <CreateTab
          client={client}
          decisionClient={decisionClient}
          disconnected={disconnected}
          script={script}
          providers={capabilities}
          jobs={jobs}
        />
      )}
      {tab === 'results' && (
        <ResultsTab
          client={client}
          decisionClient={decisionClient}
          disconnected={disconnected}
          profile={profile}
          results={results}
          onEdit={() => onTab('create')}
          onRefresh={onRefresh}
          project={project}
        />
      )}
      <ProviderLinkCard
        client={client}
        project={project}
        detail={studioProject}
        providers={capabilities}
        onRefresh={onRefresh}
      />
    </>
  );
}

function ScriptTab({
  client,
  project,
  profile,
  script,
  references,
  onRefresh,
}: {
  client: StudioBrowserClient;
  project: ProjectView;
  profile: KocChannelProfileView | undefined;
  script: KocScriptView | undefined;
  references: KocReferenceView[];
  onRefresh: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(script);
  const [expanded, setExpanded] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newBrief, setNewBrief] = useState('');
  const [newScenes, setNewScenes] = useState(() => Array.from({ length: 8 }, () => ''));
  useEffect(() => setDraft(script), [script]);
  if (!draft)
    return (
      <section className="workspace-section">
        <h2>{t('script.title')}</h2>
        <p className="empty-product-state">
          {t(profile ? 'script.empty' : 'script.profileRequired')}
        </p>
        {profile && (
          <form
            className="script-create"
            onSubmit={(event) => {
              event.preventDefault();
              if (!newTitle.trim() || newScenes.some((scene) => !scene.trim())) return;
              void client
                .kocScriptsCreate({
                  projectId: project.id,
                  profileId: profile.id,
                  title: newTitle,
                  brief: newBrief,
                  burnSubtitles: false,
                  scenes: newScenes.map((description, index) => ({
                    order: index + 1,
                    description,
                    durationSeconds: 5,
                  })),
                  referenceIds: [],
                })
                .then(onRefresh);
            }}
          >
            <h3>{t('script.createTitle')}</h3>
            <label>
              {t('script.name')}
              <input value={newTitle} onChange={(event) => setNewTitle(event.target.value)} />
            </label>
            <label>
              {t('script.brief')}
              <textarea value={newBrief} onChange={(event) => setNewBrief(event.target.value)} />
            </label>
            {newScenes.map((description, index) => (
              <label key={index}>
                {t('script.scene', { number: index + 1 })}
                <textarea
                  value={description}
                  onChange={(event) =>
                    setNewScenes((current) =>
                      current.map((value, sceneIndex) =>
                        sceneIndex === index ? event.target.value : value,
                      ),
                    )
                  }
                />
              </label>
            ))}
            <button
              className="button-primary"
              type="submit"
              disabled={!newTitle.trim() || newScenes.some((scene) => !scene.trim())}
            >
              {t('script.create')}
            </button>
          </form>
        )}
      </section>
    );
  const save = async () => {
    setSaving(true);
    await client.kocScriptsUpdate({
      scriptId: draft.id,
      expectedRevision: draft.revision,
      profileId: draft.profileId,
      title: draft.title,
      brief: draft.brief,
      burnSubtitles: draft.burnSubtitles,
      scenes: draft.scenes,
      referenceIds: draft.referenceIds,
    });
    await onRefresh();
    setSaving(false);
  };
  const updateScene = (order: number, fields: Partial<KocScriptScene>) =>
    setDraft((current) =>
      current
        ? {
            ...current,
            scenes: current.scenes.map((scene) =>
              scene.order === order ? { ...scene, ...fields } : scene,
            ),
          }
        : current,
    );
  return (
    <section className="workspace-section">
      <div className="section-title-row">
        <h2>{t('script.title')}</h2>
        <span className="autosave-indicator">{t(saving ? 'script.saving' : 'script.saved')}</span>
      </div>
      <div className="scene-accordion">
        {draft.scenes.map((scene, index) => {
          const hasCharacter = references.some((reference) => reference.kind.includes('character'));
          const completeness: MessageKey = !scene.description.trim()
            ? 'script.missingDescription'
            : !hasCharacter
              ? 'script.missingCharacter'
              : 'script.complete';
          const sceneKey = String(scene.order);
          const open = expanded === sceneKey;
          return (
            <article className={open ? 'scene-row expanded' : 'scene-row'} key={sceneKey}>
              <button
                type="button"
                className="scene-summary"
                onClick={() => setExpanded(open ? undefined : sceneKey)}
              >
                <span className="scene-number">{String(index + 1).padStart(2, '0')}</span>
                <span>
                  <strong>{scene.description || t('script.scene', { number: index + 1 })}</strong>
                  <small>{t('script.duration', { seconds: scene.durationSeconds })}</small>
                </span>
                <span
                  className={`completeness ${completeness === 'script.complete' ? 'complete' : ''}`}
                >
                  {t(completeness)}
                </span>
                <span aria-hidden="true">⌄</span>
              </button>
              {open && (
                <div className="scene-editor">
                  <label>
                    {t('script.visual')}
                    <textarea
                      value={scene.description}
                      onChange={(event) =>
                        updateScene(scene.order, { description: event.target.value })
                      }
                      onBlur={() => void save()}
                    />
                  </label>
                  <label>
                    {t('script.voice')}
                    <textarea value={draft.brief} readOnly />
                  </label>
                  <label>
                    {t('script.notes')}
                    <textarea value="" readOnly />
                  </label>
                  <div className="reference-pills">
                    <strong>{t('script.references')}</strong>
                    {references
                      .filter((reference) => draft.referenceIds.includes(reference.id))
                      .map((reference) => (
                        <span key={reference.id}>{reference.label}</span>
                      ))}
                    {/* Not wired on this legacy tab, so not offered as if it were (M06-1i §12). */}
                    <button type="button" disabled>
                      {t('script.addReference')}
                    </button>
                  </div>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}

function StoryboardTab({
  script,
  providers,
}: {
  script: KocScriptView | undefined;
  providers: ProviderCapabilityView[];
}) {
  const { t } = useI18n();
  const scenes = script?.scenes ?? [];
  const [selectedProvider, setSelectedProvider] = useState('');
  const [confirming, setConfirming] = useState(false);
  const request = requestFromCapabilities(providers, 'image');
  const preflight = unreadablePreflight(selectedProvider, request);
  const total = scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0);
  return (
    <section className="workspace-section">
      <PageHeading title={t('storyboard.title')} subtitle={t('storyboard.subtitle')} />
      <div className="storyboard-grid">
        {scenes.map((scene, index) => (
          <article className="storyboard-frame" key={scene.order}>
            <div>
              <span>{String(index + 1).padStart(2, '0')}</span>
              <p>{t('storyboard.missing')}</p>
            </div>
            <strong>{scene.description}</strong>
            <small>{t('script.duration', { seconds: scene.durationSeconds })}</small>
          </article>
        ))}
      </div>
      <div className="storyboard-footer">
        <strong>{t('storyboard.runningTotal', { seconds: total })}</strong>
        <button
          type="button"
          className="button-primary"
          disabled={!selectedProvider || scenes.length === 0}
          onClick={() => setConfirming(true)}
        >
          {t('storyboard.generateMissing', { count: scenes.length })}
        </button>
      </div>
      <ProviderChoices
        providers={providers}
        request={request}
        selectedId={selectedProvider}
        onSelect={setSelectedProvider}
      />
      <GenerationConfirmation
        open={confirming}
        preflight={preflight}
        description={t('storyboard.generateMissing', { count: scenes.length })}
        onClose={() => setConfirming(false)}
        onConfirm={() => setConfirming(false)}
      />
    </section>
  );
}

function CreateTab({
  client,
  decisionClient,
  disconnected,
  script,
  providers,
  jobs,
}: {
  client: StudioBrowserClient;
  decisionClient: StudioDecisionClient;
  disconnected: boolean;
  script: KocScriptView | undefined;
  providers: ProviderCapabilityView[];
  jobs: JobView[];
}) {
  const { t } = useI18n();
  const scenes = script?.scenes ?? [];
  const [selected, setSelected] = useState<string[]>([]);
  const [providerId, setProviderId] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [preflight, setPreflight] = useState<GenerationPreflightView>();
  const request = requestFromCapabilities(providers, 'video');
  const provider = providers.find((entry) => entry.id === providerId);
  const maximumDuration = Math.max(
    0,
    ...(provider?.capabilities
      .filter((entry) => entry.mediaType === 'video')
      .flatMap((entry) => entry.durations)
      .map((duration) => Number.parseInt(duration, 10))
      .filter(Number.isFinite) ?? []),
  );
  const totalDuration = scenes
    .filter((scene) => selected.includes(String(scene.order)))
    .reduce((sum, scene) => sum + scene.durationSeconds, 0);
  return (
    <section className="workspace-section">
      <PageHeading title={t('create.title')} subtitle={t('create.subtitle')} />
      <button
        className="text-action"
        type="button"
        onClick={() =>
          setSelected(
            selected.length === scenes.length ? [] : scenes.map((scene) => String(scene.order)),
          )
        }
      >
        {t('create.selectAll')}
      </button>
      <div className="generation-scenes">
        {scenes.map((scene, index) => {
          const sceneKey = String(scene.order);
          return (
            <label key={sceneKey}>
              <input
                type="checkbox"
                checked={selected.includes(sceneKey)}
                onChange={(event) =>
                  setSelected((current) =>
                    event.target.checked
                      ? [...current, sceneKey]
                      : current.filter((id) => id !== sceneKey),
                  )
                }
              />
              <span>
                {t('script.scene', { number: index + 1 })}
                <small>{scene.description}</small>
              </span>
              <em>{t('script.duration', { seconds: scene.durationSeconds })}</em>
            </label>
          );
        })}
      </div>
      {maximumDuration > 0 && totalDuration <= maximumDuration && selected.length > 1 && (
        <label className="merge-option">
          <input type="checkbox" />
          {t('create.merge')}
          <small>{t('create.mergeWarning')}</small>
        </label>
      )}
      <ProviderChoices
        providers={providers}
        request={request}
        selectedId={providerId}
        onSelect={setProviderId}
      />
      <button
        className="button-primary"
        type="button"
        disabled={selected.length === 0 || !providerId || !script}
        onClick={() => {
          if (!script) return;
          void client.preflightLatest(script.id).then((report) => {
            setPreflight(unreadablePreflight(providerId, request, report?.estimatedCredits ?? 0));
            setConfirming(true);
          });
        }}
      >
        {t('create.review')}
      </button>
      {selected.length === 0 && <p className="field-hint">{t('create.noScenes')}</p>}
      {preflight && (
        <GenerationConfirmation
          open={confirming}
          preflight={preflight}
          description={script?.title ?? ''}
          onClose={() => setConfirming(false)}
          onConfirm={() => setConfirming(false)}
        />
      )}
      {jobs.some((job) => job.state === 'running') && (
        <ol className="human-timeline">
          {(['approved', 'browser', 'sent', 'generating', 'done', 'saved'] as const).map((step) => (
            <li key={step}>{t(`timeline.${step}` as MessageKey)}</li>
          ))}
        </ol>
      )}
      <InlineApprovals client={decisionClient} disconnected={disconnected} />
    </section>
  );
}

function InlineApprovals({
  client,
  disconnected,
}: {
  client: StudioDecisionClient;
  disconnected: boolean;
}) {
  const { t } = useI18n();
  const [requests, setRequests] = useState<ApprovalRequestDetailView['request'][]>([]);
  const [detail, setDetail] = useState<ApprovalRequestDetailView>();
  const [challenge, setChallenge] = useState<HumanPresenceChallengeView>();
  const [code, setCode] = useState('');
  const [note, setNote] = useState('');
  const [notice, setNotice] = useState('');
  const refresh = useCallback(async () => {
    if (disconnected) {
      setRequests([]);
      return;
    }
    setRequests(await client.approvalsList({ state: 'pending', limit: 50 }));
  }, [client, disconnected]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const begin = async (decision: 'approve' | 'reject') => {
    if (!detail) return;
    setChallenge(
      await client.presenceChallengeCreate({
        purpose: 'approval_decision',
        subjectId: detail.request.id,
        subjectRevision: detail.request.revision,
        decision,
      }),
    );
    setCode('');
  };
  const confirm = async () => {
    if (!detail || !challenge) return;
    await client.approvalsDecide({
      requestId: detail.request.id,
      expectedRevision: detail.request.revision,
      decision: challenge.decision,
      note: note.trim(),
      presence: { proofId: challenge.proofId, code: code.trim() },
    });
    setDetail(undefined);
    setChallenge(undefined);
    setCode('');
    setNote('');
    setNotice(t('decision.saved'));
    await refresh();
  };
  if (requests.length === 0 && !detail && !notice) return null;
  return (
    <section className="inline-decisions">
      <h2>{t('decision.title')}</h2>
      {notice && <p className="success-note">{notice}</p>}
      {!detail &&
        requests.map((request) => (
          <button
            type="button"
            key={request.id}
            onClick={() =>
              void client.approvalsGet(request.id).then((value) => setDetail(value ?? undefined))
            }
          >
            {t('decision.review', {
              scenes: request.summary.sceneCount,
              outputs: request.summary.requestedBatchCount ?? 1,
            })}
          </button>
        ))}
      {detail && (
        <div className="decision-detail">
          <p>
            {t('decision.summary', {
              scenes: detail.request.summary.sceneCount,
              model: detail.request.summary.requestedModel ?? t('common.unknown'),
              duration: detail.request.summary.requestedDuration ?? t('common.unknown'),
              outputs: detail.request.summary.requestedBatchCount ?? 1,
              credits:
                detail.request.summary.authorizedCreditBudget ??
                detail.request.summary.estimatedCredits,
            })}
          </p>
          <label>
            {t('decision.note')}
            <textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} />
          </label>
          {challenge ? (
            <div className="presence-inline">
              <p>{t('decision.codeHelp', { channel: challenge.channel })}</p>
              <label>
                {t('decision.code')}
                <input
                  autoComplete="off"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                />
              </label>
              <button type="button" disabled={!code.trim()} onClick={() => void confirm()}>
                {t('decision.confirm')}
              </button>
              <button type="button" onClick={() => setChallenge(undefined)}>
                {t('common.cancel')}
              </button>
            </div>
          ) : (
            <div className="decision-actions">
              <button type="button" onClick={() => void begin('approve')}>
                {t('decision.approve')}
              </button>
              <button type="button" onClick={() => void begin('reject')}>
                {t('decision.reject')}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function ResultsTab({
  client,
  decisionClient,
  disconnected,
  profile,
  results,
  onEdit,
  onRefresh,
  project,
}: {
  client: StudioBrowserClient;
  decisionClient: StudioDecisionClient;
  disconnected: boolean;
  profile: KocChannelProfileView | undefined;
  results: StudioGenerationResultView[];
  onEdit: () => void;
  onRefresh: () => Promise<void>;
  project: ProjectView;
}) {
  const { locale, t } = useI18n();
  const [notice, setNotice] = useState('');
  return (
    <section className="workspace-section">
      <PageHeading
        title={t('results.title')}
        subtitle={t('results.usable', {
          usable: Math.min(
            results.reduce((sum, item) => sum + item.usableOutputCount, 0),
            results.reduce((sum, item) => sum + item.requestedOutputCount, 0),
          ),
          requested: results.reduce((sum, item) => sum + item.requestedOutputCount, 0),
        })}
      />
      {results.length === 0 ? (
        <p className="empty-product-state">{t('results.empty')}</p>
      ) : (
        <div className="result-groups">
          {notice && <p className="success-note">{notice}</p>}
          {results.map((result) => (
            <article className="result-group" key={result.jobId}>
              <header>
                <HumanState state={result.state} />
                <strong>
                  {t('results.usable', {
                    usable: result.usableOutputCount,
                    requested: result.requestedOutputCount,
                  })}
                </strong>
              </header>
              <div className="candidate-grid">
                {result.candidates.map((candidate) => (
                  <section
                    className={
                      candidate.usable ? 'candidate-card' : 'candidate-card candidate-unusable'
                    }
                    key={candidate.ordinal}
                  >
                    <div className="candidate-preview">
                      <span>
                        {candidate.progress === null ? '—' : `${String(candidate.progress)}%`}
                      </span>
                    </div>
                    <h3>{t('results.candidate', { number: candidate.ordinal })}</h3>
                    {candidate.providerMessage && (
                      <p>{providerMessage(locale, candidate.providerMessage)}</p>
                    )}
                    {candidate.disposition === 'uncertain' ? (
                      <InlineUncertainState
                        client={decisionClient}
                        disconnected={disconnected}
                        jobId={result.jobId}
                      />
                    ) : candidate.usable ? (
                      <div className="candidate-actions">
                        <button type="button" disabled title={t('results.actionUnavailable')}>
                          {t('results.use')}
                        </button>
                        <button type="button" onClick={onEdit}>
                          {t('results.regenerate')}
                        </button>
                        <button type="button" disabled title={t('results.actionUnavailable')}>
                          {t('results.download')}
                        </button>
                        <button
                          type="button"
                          disabled={
                            !profile ||
                            !candidate.assetId ||
                            candidate.mimeType?.startsWith('image/') !== true
                          }
                          title={
                            candidate.mimeType?.startsWith('image/') === true
                              ? undefined
                              : t('results.imageOnly')
                          }
                          onClick={() => {
                            if (!profile || !candidate.assetId) return;
                            void client
                              .kocReferencesCreate({
                                projectId: project.id,
                                profileId: profile.id,
                                assetId: candidate.assetId,
                                label: t('results.referenceLabel', {
                                  number: candidate.ordinal,
                                  time: dateLabel(result.updatedAt, locale),
                                }),
                                kind: 'character',
                                notes: '',
                                orchestratorVisibility: 'private',
                              })
                              .then(onRefresh)
                              .then(() => setNotice(t('results.savedCharacter')));
                          }}
                        >
                          {t('results.saveCharacter')}
                        </button>
                      </div>
                    ) : (
                      <p className="unusable-label">{t('results.unusable')}</p>
                    )}
                    {!candidate.usable && candidate.disposition !== 'uncertain' && (
                      <ErrorReportButton
                        fields={{
                          time: result.updatedAt,
                          project: project.name,
                          scene: String(candidate.ordinal),
                          errorCode: candidate.disposition,
                          correlationId: 'not_available',
                          jobId: result.jobId,
                          provider: result.providerDisplayName ?? 'not_available',
                          locatorVersion: 'not_available',
                          appVersion: '0.1.0',
                        }}
                      />
                    )}
                  </section>
                ))}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function InlineUncertainState({
  client,
  disconnected,
  jobId,
}: {
  client: StudioDecisionClient;
  disconnected: boolean;
  jobId: string;
}) {
  const { t } = useI18n();
  const [detail, setDetail] = useState<UncertainRequestDetailView>();
  const [challenge, setChallenge] = useState<HumanPresenceChallengeView>();
  const [note, setNote] = useState('');
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState('');
  const open = async () => {
    if (disconnected) return;
    const requests = await client.reconciliationsList({ limit: 50 });
    const request = requests.find((entry) => entry.jobId === jobId && entry.state === 'uncertain');
    if (!request) {
      setNotice(t('reconcile.notFound'));
      return;
    }
    setDetail((await client.reconciliationsGet(request.idempotencyKey)) ?? undefined);
  };
  const begin = async (outcome: ReconciliationOutcome) => {
    if (!detail) return;
    setChallenge(
      await client.presenceChallengeCreate({
        purpose: 'ledger_reconciliation',
        subjectId: detail.request.idempotencyKey,
        subjectRevision: detail.request.revision,
        decision: outcome,
      }),
    );
    setCode('');
  };
  const confirm = async () => {
    if (!detail || !challenge) return;
    const updated = await client.reconciliationsRecord({
      idempotencyKey: detail.request.idempotencyKey,
      expectedRevision: detail.request.revision,
      outcome: challenge.decision as ReconciliationOutcome,
      note: note.trim(),
      presence: { proofId: challenge.proofId, code: code.trim() },
    });
    setDetail(updated);
    setChallenge(undefined);
    setCode('');
    setNotice(t('reconcile.saved'));
  };
  return (
    <div className="inline-reconciliation">
      <HumanState state="uncertain" onAction={() => void open()} />
      {notice && <p className="success-note">{notice}</p>}
      {detail && (
        <div className="decision-detail">
          <p>{t('reconcile.prompt')}</p>
          <label>
            {t('reconcile.note')}
            <textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} />
          </label>
          {challenge ? (
            <div className="presence-inline">
              <p>{t('decision.codeHelp', { channel: challenge.channel })}</p>
              <label>
                {t('decision.code')}
                <input
                  autoComplete="off"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                />
              </label>
              <button type="button" disabled={!code.trim()} onClick={() => void confirm()}>
                {t('decision.confirm')}
              </button>
              <button type="button" onClick={() => setChallenge(undefined)}>
                {t('common.cancel')}
              </button>
            </div>
          ) : (
            <div className="decision-actions">
              <button type="button" onClick={() => void begin('effect_occurred')}>
                {t('reconcile.occurred')}
              </button>
              <button type="button" onClick={() => void begin('effect_did_not_occur')}>
                {t('reconcile.notOccurred')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ProviderLinkCard({
  client,
  project,
  detail,
  providers,
  onRefresh,
}: {
  client: StudioBrowserClient;
  project: ProjectView;
  detail: StudioProjectView | undefined;
  providers: ProviderCapabilityView[];
  onRefresh: () => Promise<void>;
}) {
  const { locale, t } = useI18n();
  const link = detail?.providerLink;
  const [providerId, setProviderId] = useState('');
  const [providerProjectId, setProviderProjectId] = useState('');
  const [providerProjectName, setProviderProjectName] = useState('');
  const [providerProjectUrl, setProviderProjectUrl] = useState('');
  useEffect(() => {
    setProviderId(link?.providerId ?? providers[0]?.id ?? '');
    setProviderProjectId(link?.providerProjectId ?? '');
    setProviderProjectName(link?.providerProjectName ?? '');
    setProviderProjectUrl(link?.providerProjectUrl ?? '');
  }, [link, providers]);
  return (
    <section className="provider-link-card">
      <div>
        <h2>{t('link.title')}</h2>
        <p>{t('link.subtitle')}</p>
      </div>
      <div className="link-form">
        <label>
          {t('provider.title')}
          <select value={providerId} onChange={(event) => setProviderId(event.target.value)}>
            {providers.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.displayName}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('link.projectId')}
          <input
            value={providerProjectId}
            onChange={(event) => setProviderProjectId(event.target.value)}
          />
        </label>
        <label>
          {t('link.projectName')}
          <input
            value={providerProjectName}
            onChange={(event) => setProviderProjectName(event.target.value)}
          />
        </label>
        <label>
          {t('link.projectUrl')}
          <input
            value={providerProjectUrl}
            onChange={(event) => setProviderProjectUrl(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="button-primary"
          disabled={
            !providerId || !providerProjectId || !providerProjectName || !providerProjectUrl
          }
          onClick={() =>
            void client
              .studioProjectProviderLinkSet({
                projectId: project.id,
                providerId,
                providerProjectId,
                providerProjectName,
                providerProjectUrl,
                expectedRevision: link?.revision ?? null,
              })
              .then(onRefresh)
          }
        >
          {t('link.save')}
        </button>
      </div>
      {link && (
        <div className="mirror-summary">
          <strong>{t('link.items', { count: link.mirror.items.length })}</strong>
          <span>
            {link.mirror.lastSyncedAt
              ? t('link.synced', { time: dateLabel(link.mirror.lastSyncedAt, locale) })
              : t('link.never')}
          </span>
          <button
            type="button"
            disabled={!link.mirror.sync.available}
            title={link.mirror.sync.reason ?? undefined}
          >
            {t('link.sync')}
          </button>
          {!link.mirror.sync.available && <small>{t('link.syncUnavailable')}</small>}
          <div className="mirror-grid">
            {link.mirror.items.map((item) => (
              <span key={item.providerAssetId}>{item.label}</span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export function CharactersView({
  profiles,
  references,
  capabilities,
}: {
  profiles: KocChannelProfileView[];
  references: KocReferenceView[];
  capabilities: ProviderCapabilityView[];
}) {
  const { t } = useI18n();
  const [providerId, setProviderId] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [prompt, setPrompt] = useState('');
  const request = requestFromCapabilities(capabilities, 'image');
  const preflight = unreadablePreflight(providerId, request);
  return (
    <>
      <PageHeading title={t('characters.title')} subtitle={t('characters.subtitle')} />
      {profiles.length === 0 ? (
        <p className="empty-product-state">{t('characters.empty')}</p>
      ) : (
        <section className="character-profile">
          <div className="character-portrait">
            <span>{profiles[0]?.profileName.slice(0, 1)}</span>
            <small>{t('characters.canonical')}</small>
          </div>
          <div>
            <h2>{profiles[0]?.profileName}</h2>
            <p>{profiles[0]?.tone}</p>
            <div className="reference-gallery">
              {references
                .filter((reference) => reference.kind.includes('character'))
                .map((reference) => (
                  <span key={reference.id}>{reference.label}</span>
                ))}
            </div>
            <label>
              {t('characters.prompt')}
              <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} />
            </label>
            <ProviderChoices
              providers={capabilities}
              request={request}
              selectedId={providerId}
              onSelect={setProviderId}
            />
            <button
              type="button"
              className="button-primary"
              disabled={!providerId || !prompt.trim()}
              onClick={() => setConfirming(true)}
            >
              {t('characters.generate')}
            </button>
            <GenerationConfirmation
              open={confirming}
              preflight={preflight}
              description={prompt}
              onClose={() => setConfirming(false)}
              onConfirm={() => setConfirming(false)}
            />
          </div>
        </section>
      )}
    </>
  );
}

export function LibraryView({
  client,
  projects,
  profiles,
  references,
  assets,
  externalAssets,
  onRefresh,
}: {
  client: StudioBrowserClient;
  projects: ProjectView[];
  profiles: KocChannelProfileView[];
  references: KocReferenceView[];
  assets: AssetView[];
  externalAssets: ExternalManagedAssetView[];
  onRefresh: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [type, setType] = useState('all');
  const [source, setSource] = useState('all');
  const [file, setFile] = useState<File>();
  const [label, setLabel] = useState('');
  const [sourceName, setSourceName] = useState('ChatGPT');
  const [profileId, setProfileId] = useState(profiles[0]?.id ?? '');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!profileId && profiles[0]) setProfileId(profiles[0].id);
  }, [profileId, profiles]);
  const projectId =
    profiles.find((entry) => entry.id === profileId)?.projectId ?? projects[0]?.id ?? '';
  const cards = [
    ...references.map((reference) => ({
      id: reference.id,
      projectId: reference.projectId,
      label: reference.label,
      kind: reference.kind,
      source: 'uploaded',
      meta: reference.mimeType,
      promotable: false,
    })),
    ...assets.map((asset, index) => ({
      id: asset.id,
      projectId: asset.projectId,
      label: t('library.generatedLabel', { number: index + 1 }),
      kind: 'generated',
      source: 'echoo',
      meta: asset.createdAt,
      promotable: asset.mimeType.startsWith('image/'),
    })),
    ...externalAssets.map((asset) => ({
      id: asset.id,
      label: asset.label,
      kind: 'character',
      source: 'uploaded',
      meta: t('library.external', { source: asset.sourceName }),
      projectId: asset.projectId,
      promotable: false,
    })),
  ].filter(
    (item) =>
      (type === 'all' || item.kind.includes(type)) && (source === 'all' || item.source === source),
  );
  return (
    <>
      <PageHeading title={t('library.title')} subtitle={t('library.subtitle')} />
      <section className="library-toolbar">
        <label>
          {t('library.type')}
          <select value={type} onChange={(event) => setType(event.target.value)}>
            <option value="all">{t('library.all')}</option>
            <option value="character">{t('library.character')}</option>
            <option value="product">{t('library.product')}</option>
            <option value="environment">{t('library.background')}</option>
            <option value="video">{t('library.sampleVideo')}</option>
            <option value="generated">{t('library.generated')}</option>
          </select>
        </label>
        <label>
          {t('library.source')}
          <select value={source} onChange={(event) => setSource(event.target.value)}>
            <option value="all">{t('library.all')}</option>
            <option value="uploaded">{t('library.uploaded')}</option>
            <option value="echoo">{t('library.echoo')}</option>
          </select>
        </label>
      </section>
      <section className="import-card">
        <h2>{t('library.import')}</h2>
        <label>
          {t('library.file')}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(event) => setFile(event.target.files?.[0])}
          />
        </label>
        <label>
          {t('library.label')}
          <input value={label} onChange={(event) => setLabel(event.target.value)} />
        </label>
        <label>
          {t('library.sourceName')}
          <input value={sourceName} onChange={(event) => setSourceName(event.target.value)} />
        </label>
        <label>
          {t('library.profile')}
          <select value={profileId} onChange={(event) => setProfileId(event.target.value)}>
            {profiles.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.profileName}
              </option>
            ))}
          </select>
        </label>
        <button
          className="button-primary"
          type="button"
          disabled={!file || !label || !sourceName || !profileId || !projectId}
          onClick={() => {
            if (!file) return;
            void readFileBase64(file)
              .then((bytesBase64) =>
                client.externalManagedAssetsImport({
                  projectId,
                  profileId,
                  label,
                  kind: 'character',
                  sourceName,
                  notes: '',
                  mimeType: file.type,
                  bytesBase64,
                }),
              )
              .then(onRefresh)
              .then(() => setNotice(t('library.imported')));
          }}
        >
          {t('library.importAction')}
        </button>
        {notice && <p className="success-note">{notice}</p>}
      </section>
      {cards.length === 0 ? (
        <p className="empty-product-state">{t('library.empty')}</p>
      ) : (
        <section className="library-grid">
          {cards.map((item, index) => (
            <article key={`${item.id}-${String(index)}`}>
              <div className="media-placeholder">
                <span>{item.label.slice(0, 1).toUpperCase()}</span>
              </div>
              <h3>{item.label}</h3>
              <p>{item.meta}</p>
              {item.source === 'echoo' && item.promotable && (
                <button
                  type="button"
                  disabled={!profileId}
                  onClick={() =>
                    void client
                      .kocReferencesCreate({
                        projectId: item.projectId,
                        profileId,
                        assetId: item.id,
                        label: item.label,
                        kind: type === 'character' || type === 'environment' ? type : 'product',
                        notes: '',
                        orchestratorVisibility: 'private',
                      })
                      .then(onRefresh)
                      .then(() => setNotice(t('library.promoted')))
                  }
                >
                  {t('library.promote')}
                </button>
              )}
            </article>
          ))}
        </section>
      )}
    </>
  );
}

export function ChannelsView({
  client,
  projectId,
  profiles,
  onRefresh,
}: {
  client: StudioBrowserClient;
  projectId: string;
  profiles: KocChannelProfileView[];
  onRefresh: () => Promise<void>;
}) {
  const { t } = useI18n();
  const blank = {
    profileName: '',
    platform: '',
    language: '',
    aspectRatio: '9:16',
    speakingVoice: '',
    targetAudience: '',
    channelTopics: '',
    tone: '',
    callToAction: '',
    brandRules: '',
    prohibitedClaims: '',
  };
  const [selectedId, setSelectedId] = useState(profiles[0]?.id ?? '');
  const [draft, setDraft] = useState(blank);
  const selected = profiles.find((profile) => profile.id === selectedId);
  useEffect(() => {
    if (selectedId === '__new__') return;
    const profile = profiles.find((entry) => entry.id === selectedId) ?? profiles[0];
    if (!profile) return;
    setSelectedId(profile.id);
    setDraft({
      profileName: profile.profileName,
      platform: profile.platform,
      language: profile.language,
      aspectRatio: profile.aspectRatio,
      speakingVoice: profile.speakingVoice,
      targetAudience: profile.targetAudience,
      channelTopics: profile.channelTopics.join(', '),
      tone: profile.tone,
      callToAction: profile.callToAction,
      brandRules: profile.brandRules.join(', '),
      prohibitedClaims: profile.prohibitedClaims.join(', '),
    });
  }, [profiles, selectedId]);
  const set = (field: keyof typeof blank, value: string) =>
    setDraft((current) => ({ ...current, [field]: value }));
  const save = async () => {
    const fields = {
      ...draft,
      channelTopics: draft.channelTopics
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
      brandRules: draft.brandRules
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
      prohibitedClaims: draft.prohibitedClaims
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
    };
    if (selected)
      await client.kocProfilesUpdate({
        profileId: selected.id,
        expectedRevision: selected.revision,
        ...fields,
      });
    else if (projectId) await client.kocProfilesCreate({ projectId, ...fields });
    await onRefresh();
  };
  const controls: Array<[MessageKey, keyof typeof blank]> = [
    ['channels.name', 'profileName'],
    ['channels.platform', 'platform'],
    ['channels.language', 'language'],
    ['channels.aspect', 'aspectRatio'],
    ['channels.voice', 'speakingVoice'],
    ['channels.audience', 'targetAudience'],
    ['channels.topics', 'channelTopics'],
    ['channels.tone', 'tone'],
    ['channels.cta', 'callToAction'],
    ['channels.rules', 'brandRules'],
    ['channels.prohibited', 'prohibitedClaims'],
  ];
  return (
    <>
      <PageHeading
        title={t('channels.title')}
        subtitle={t('channels.subtitle')}
        action={
          <button
            type="button"
            onClick={() => {
              setSelectedId('__new__');
              setDraft(blank);
            }}
          >
            {t('channels.new')}
          </button>
        }
      />
      {!projectId && profiles.length === 0 ? (
        <p className="empty-product-state">{t('channels.empty')}</p>
      ) : (
        <section className="channel-form">
          <div className="channel-profile-tabs">
            {profiles.map((profile) => (
              <button
                type="button"
                key={profile.id}
                className={profile.id === selectedId ? 'active' : ''}
                onClick={() => setSelectedId(profile.id)}
              >
                {profile.profileName}
              </button>
            ))}
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            {controls.map(([label, field]) => (
              <label key={field}>
                {t(label)}
                <textarea
                  rows={field === 'brandRules' || field === 'prohibitedClaims' ? 2 : 1}
                  value={draft[field]}
                  onChange={(event) => set(field, event.target.value)}
                />
              </label>
            ))}
            <button
              className="button-primary"
              type="submit"
              disabled={!projectId || Object.values(draft).some((value) => !value.trim())}
            >
              {t('channels.save')}
            </button>
          </form>
        </section>
      )}
    </>
  );
}

/**
 * The presence on/off switch (M06-1c §6.2; D-122).
 *
 * In Hệ thống rather than in a project, because it is a runtime setting and not a property of any
 * one workspace. A fresh database is ON, which is what the core reports when nobody has ever set
 * it. Turning it OFF is refused unless a session is unlocked — approved by the Product Owner, and
 * enforced by the application layer; the disabled control here is presentation only.
 */
export function PresenceSetting({
  decisionClient,
  presence,
  onChanged,
}: {
  decisionClient: StudioDecisionClient;
  presence: PresenceStateView | undefined;
  onChanged: () => Promise<void>;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [busy, setBusy] = useState(false);
  const [required, setRequired] = useState<boolean | null>(null);
  if (!presence) return null;
  const session = presence.session;
  const value = required ?? presence.policy.presenceRequired;
  const save = async () => {
    if (!session) return;
    setBusy(true);
    const next = await errors.capture(() =>
      decisionClient.presencePolicySet({
        presenceRequired: value,
        expectedRevision: presence.policy.revision,
        sessionId: session.id,
      }),
    );
    if (next) {
      setRequired(null);
      await errors.capture(onChanged);
    }
    setBusy(false);
  };
  return (
    <article className="presence-setting">
      <h2>{t('presence.settingTitle')}</h2>
      <p>{t('presence.settingHelp')}</p>
      <label>
        <input
          type="radio"
          name="presence-required"
          checked={value}
          onChange={() => setRequired(true)}
        />
        {t('presence.settingOn')}
      </label>
      <label>
        <input
          type="radio"
          name="presence-required"
          checked={!value}
          onChange={() => setRequired(false)}
        />
        {t('presence.settingOff')}
      </label>
      {!session && <p className="provider-notice">{t('presence.settingNeedsSession')}</p>}
      <button
        className="button button-primary"
        type="button"
        disabled={busy || !session || value === presence.policy.presenceRequired}
        onClick={() => void save()}
      >
        {t('presence.settingSave')}
      </button>
    </article>
  );
}
