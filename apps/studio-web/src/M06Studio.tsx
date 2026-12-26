import { AiQcCard } from './AiQcCard';
import { ProductionBoard } from './production/ProductionBoard';
import { subscribeShotPromptDraft } from './shot-prompt-draft';
import type { PromptSource } from '../../../packages/loopback-transport/src/contracts/studio-production';
// The pure saved-plan/input composition is shared with the server's Prepare resolver
// (WS-B1-GEN E2). The Studio keeps its full browser client type on the inputs it builds.
import {
  REQUIREMENT_SLOT_ROLE,
  pickableProjectReferences,
  generationCompatibleProviders,
  providerMediaCapabilities,
  planSceneGeneration,
  createSceneGenerationInputs,
  type AttachedReference,
  type PickableReference,
  type ReferenceSlot,
  type SceneRequirement,
  type SceneGenerationInputs as SharedSceneGenerationInputs,
  type SceneGenerationRefusal,
  type SceneGenerationPlan,
} from '../../../packages/loopback-transport/src/contracts/generation';
export {
  pickableProjectReferences,
  generationCompatibleProviders,
  providerMediaCapabilities,
  planSceneGeneration,
  createSceneGenerationInputs,
  type AttachedReference,
  type PickableReference,
  type SceneGenerationRefusal,
  type SceneGenerationPlan,
} from '../../../packages/loopback-transport/src/contracts/generation';
export type SceneGenerationInputs = Omit<SharedSceneGenerationInputs, 'client'> & {
  client: StudioBrowserClient;
};
import { directorPromptOverride } from './studio-rules';
import { PromptBatchPanel } from './PromptBatchPanel';
import { PromptAssistPanel } from './PromptAssistPanel';
import { DirectorShotPanel } from './DirectorShotPanel';
import { Button, Menu } from './ui';
import { normalizeLibraryName } from '../../../packages/loopback-transport/src/contracts/library-naming';
import {
  readStoryboardGridSize,
  storeStoryboardGridSize,
  readLibraryGridSize,
  storeLibraryGridSize,
  readProductionMediaView,
  storeProductionMediaView,
} from './storyboard-preference';
import { STUDIO_JOB_POLL_MILLISECONDS } from './StudioJobWatch';
import { DirectorPreview } from './DirectorPreview';
import {
  ContentActivity,
  Disclosure,
  FilterBar,
  JobHeadline,
  JobStatus,
  executionSummary,
  formatClockTime,
  formatJobTime,
  shortJobId,
  studioJobKind,
  type StudioJobKind,
} from './GenerationLifecycle';
import {
  filterSceneJobs,
  projectSceneJobs,
  projectStudioJob,
  studioJobLabels,
  type StudioDraftConfiguration,
  type StudioGenerationDraft,
} from '../../../packages/loopback-transport/src/contracts/studio';
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import type {
  ProjectMediaExportView,
  ProjectStorageView,
  StudioBrowserClient,
  StudioDecisionClient,
  StudioLiveClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import {
  BrowserApplicationError,
  MAX_STUDIO_UPLOAD_BYTES,
} from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  AssetView,
  ApprovalRequestView,
  HumanPresenceChallengeView,
  PresenceStateView,
  GenerationIntent,
  GenerationReferenceIntent,
  JobEventView,
  JobView,
  KocChannelProfileView,
  KocReferenceView,
  KocScriptView,
  SystemStatus,
} from '../../../packages/loopback-transport/src/contracts/index';
import {
  ECHOO_PLAN_V1_TEMPLATE,
  ECHOO_SCRIPT_V1_TEMPLATE,
  ECHOO_SCRIPT_V2_PROMPT_VI,
  ECHOO_SCRIPT_V2_TEMPLATE,
  MAX_PROJECT_LIBRARY_IMAGE_IMPORT_BYTES,
  MAX_PROJECT_LIBRARY_VIDEO_IMPORT_BYTES,
  MAX_SCRIPT_IMPORT_TEXT_BYTES,
  projectLibraryImportLimitBytes,
  providerDurationValues,
  generationDurations,
  providerReferenceCapabilityMatch,
  primaryStudioShot,
  STUDIO_SHOT_REVISION_CONFLICT,
} from '../../../packages/loopback-transport/src/contracts/studio';
import { KOC_SCRIPT_REVISION_CONFLICT } from '../../../packages/loopback-transport/src/contracts/revisions';
import { newClientRequestId } from '../../../packages/loopback-transport/src/contracts/client-request';
import { canonicalGenerationIntent } from '../../../packages/loopback-transport/src/contracts/generation';
import type {
  PreparationBinding,
  PreparationRequest,
} from '../../../packages/loopback-transport/src/contracts/generation';
import { GenerationPreparationPanel, type PreparedReview } from './GenerationPreparationPanel';
import { studioSceneFrameRefusal } from '../../../packages/loopback-transport/src/contracts/studio';
import type {
  ExternalManagedAssetView,
  GenerationPreflightView,
  ProviderCapabilityView,
  StudioCharacterView,
  StudioContentView,
  StudioProjectLibraryAssetView,
  StudioCandidateView,
  StudioGenerationResultView,
  StudioLibraryKind,
  StudioReferenceRequirementType,
  StudioGeneratedFor,
  StudioLibraryItemUsage,
  StudioPlanImportPreview,
  StudioProjectView,
  StudioSceneResultView,
  StudioSceneCreativeDetailView,
  StudioScriptImportPreview,
  StudioShotView,
} from '../../../packages/loopback-transport/src/contracts/studio';
import type { DirectorPreviewTarget } from '../../../packages/loopback-transport/src/contracts/index';
import {
  sceneCharacterAttachments,
  referenceAttachWait,
  type ReferenceAttachWait,
  generationOutcome,
  generationSuperseded,
  sceneFrameChoiceOwed,
  sceneHasUnreviewedResults,
  sceneLatestRunOutcome,
  sceneUsability,
  shotSceneResult,
  supportedAspectRatios,
} from './studio-rules';
import {
  optionalMessageKey,
  studioMessages,
  useI18n,
  type Locale,
  type MessageKey,
  type Translate,
} from './i18n';
import {
  CreditCeilingNotice,
  ErrorReportButton,
  GenerationAttention,
  GenerationFailureNotice,
  JobResolution,
} from './StudioPrimitives';
import { useStudioErrors } from './StudioErrors';
import { isStudioSessionFailure } from './session-recovery';
import { errorCode } from './error-code';
import { ProjectExportStatus, projectMediaExportForCandidate } from './ProjectExportStatus';
import { MediaSourceInfoAction } from './MediaSource';
import { EditorStage } from './EditorStage';
import { providerGenerationRefusalCopy } from './provider-generation-refusal';
import {
  activeShots,
  dirtyShotKeys,
  EMPTY_SHOT_FIELDS,
  implicitShotKey,
  newShotKey,
  savedShotFields,
  ShotDetailPanel,
  shotEditDirty,
  shotRowStatus,
  type ShotEdit,
  type ShotEdits,
  type ShotTarget,
} from './ScriptShots';

/**
 * The spend ceiling a generation starts with, in provider credits (M06-1c §4).
 *
 * A ceiling the person sets is legitimate; a ceiling that defaults to zero is not. Every
 * confirmation the Product Owner saw read "Ngân sách còn được phép: 0 credit" next to a quote
 * nobody had asked for, which taught whoever read that screen that the numbers on it are
 * decorative — on the one screen where they must not be.
 *
 * A hundred credits is above the most expensive combination M04 measured on this account (24 for
 * 360p/8s/x4) and far below anything that could be spent by accident. It is a starting value the
 * person can raise or lower, not a policy: the application layer refuses on the provider's real
 * quote regardless of what this field says, and an image generation still quotes zero.
 */
export const DEFAULT_GENERATION_SPEND_CEILING_CREDITS = 100;

/**
 * Hands a text document to the person as a file (M06-1c §8.1).
 *
 * The template is carried in the bundle rather than fetched, so this works with the control plane
 * unreachable — the one moment a person most needs the document is when they are about to go and
 * ask a model for one. The object URL is revoked immediately: the anchor click is synchronous, and
 * a URL left alive is a reference to a blob nothing will ever free.
 */
export function downloadTextDocument(fileName: string, text: string, mimeType: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export type ProjectSection = 'content' | 'character' | 'library' | 'settings';
export type ContentStage =
  'script' | 'storyboard' | 'create' | 'results' | 'editor' | 'activity' | 'production';

export const M06_1_PLACEHOLDER_REGISTRY = [
  { id: 'channel', titleKey: 'placeholder.channel.title', bodyKey: 'placeholder.channel.body' },
  {
    id: 'result-library',
    titleKey: 'placeholder.results.title',
    bodyKey: 'placeholder.results.body',
  },
  { id: 'sets', titleKey: 'placeholder.sets.title', bodyKey: 'placeholder.sets.body' },
  { id: 'calendar', titleKey: 'placeholder.calendar.title', bodyKey: 'placeholder.calendar.body' },
] as const satisfies ReadonlyArray<{ id: string; titleKey: MessageKey; bodyKey: MessageKey }>;

export function ProductPlaceholder({
  titleKey,
  bodyKey,
  linkKey,
  onLink,
}: {
  titleKey: MessageKey;
  bodyKey: MessageKey;
  linkKey?: MessageKey;
  onLink?: () => void;
}) {
  const { t } = useI18n();
  return (
    <section className="product-placeholder" data-placeholder={titleKey}>
      <span className="dev-badge">{t('placeholder.badge')}</span>
      <h2>{t(titleKey)}</h2>
      <p>{t(bodyKey)}</p>
      {linkKey && onLink && (
        <button className="text-link" type="button" onClick={onLink}>
          {t(linkKey)} →
        </button>
      )}
    </section>
  );
}

/** How long remains on a session, as a person reads a clock: `còn 7g 12p`. */
export function presenceRemainingLabel(milliseconds: number): { hours: number; minutes: number } {
  const total = Math.max(0, Math.floor(milliseconds / 60_000));
  return { hours: Math.floor(total / 60), minutes: total % 60 };
}

/**
 * The presence state, always visible, wherever the person is (M06-1c §6).
 *
 * Three things in one strip, because they are one fact: whether the Studio is locked, how long the
 * unlock has left, and whether the switch has been turned off entirely. An unlock you cannot see is
 * worse than a prompt you can, and a lowered gate that is invisible is a lowered gate you forget
 * about — so the off state is permanently marked in the `signal` colour rather than mentioned once.
 *
 * It never decides anything. Every refusal is the application layer's, and this only renders what
 * the core last reported.
 */
export function PresenceBar({
  decisionClient,
  presence,
  onChanged,
}: {
  decisionClient: StudioDecisionClient;
  presence?: PresenceStateView;
  onChanged: () => Promise<void>;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [challenge, setChallenge] = useState<HumanPresenceChallengeView>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  if (!presence) return null;
  const session = presence.session;
  const remaining = session ? presenceRemainingLabel(session.remainingMilliseconds) : null;

  const requestCode = async () => {
    setBusy(true);
    const next = await errors.capture(() =>
      decisionClient.presenceChallengeCreate({
        purpose: 'presence_session',
        subjectId: presence.runtimeInstanceId,
        subjectRevision: presence.policy.revision,
        decision: 'unlock',
      }),
    );
    if (next) setChallenge(next);
    setBusy(false);
  };

  const unlock = async () => {
    if (!challenge) return;
    setBusy(true);
    const opened = await errors.capture(() =>
      decisionClient.presenceSessionOpen({ proofId: challenge.proofId, code: code.trim() }),
    );
    // The code is cleared whatever happened. It is never stored, never logged, and has no reason to
    // outlive the one submit it was typed for.
    setCode('');
    if (opened) {
      setChallenge(undefined);
      await errors.capture(onChanged);
    }
    setBusy(false);
  };

  const lock = async () => {
    if (!session) return;
    setBusy(true);
    await errors.capture(() => decisionClient.presenceSessionEnd({ sessionId: session.id }));
    await errors.capture(onChanged);
    setBusy(false);
  };

  if (!presence.policy.presenceRequired) {
    return (
      <div className="presence-bar presence-off" role="status">
        <strong>{t('presence.offIndicator')}</strong>
        <small>{t('presence.offHelp')}</small>
      </div>
    );
  }
  return (
    <div className={`presence-bar ${session ? 'presence-unlocked' : 'presence-locked'}`}>
      <div role="status">
        <strong>{session ? t('presence.unlocked') : t('presence.locked')}</strong>
        {remaining && (
          <small>
            {t('presence.remaining', { hours: remaining.hours, minutes: remaining.minutes })}
          </small>
        )}
      </div>
      {session ? (
        <button type="button" disabled={busy} onClick={() => void lock()}>
          {t('presence.lockAgain')}
        </button>
      ) : challenge ? (
        <div className="presence-unlock">
          <label>
            {t('generation.presenceCode')}
            <input value={code} onChange={(event) => setCode(event.target.value)} />
          </label>
          <button type="button" disabled={busy || !code.trim()} onClick={() => void unlock()}>
            {t('presence.unlockAction')}
          </button>
        </div>
      ) : (
        <button type="button" disabled={busy} onClick={() => void requestCode()}>
          {t('presence.requestUnlock')}
        </button>
      )}
    </div>
  );
}

export function ProjectGallery({
  client,
  projects,
  capabilities,
  onCreated,
  onOpen,
}: {
  client: StudioBrowserClient;
  projects: StudioProjectView[];
  capabilities: ProviderCapabilityView[];
  onCreated: (project: StudioProjectView) => void;
  onOpen: (projectId: string) => void;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [providerLink, setProviderLink] = useState('');
  const clear = () => {
    setName('');
    setDescription('');
    setProviderLink('');
  };
  const cancel = () => {
    clear();
    setOpen(false);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const provider = capabilities[0];
    setSubmitting(true);
    const created = await errors.capture(() =>
      client.studioWorkspacesCreate({
        name,
        description,
        providerLink:
          providerLink.trim() && provider
            ? { providerId: provider.id, value: providerLink.trim() }
            : null,
      }),
    );
    setSubmitting(false);
    if (!created) return;
    clear();
    setOpen(false);
    onCreated(created);
  };
  const linkValid = !providerLink.trim() || capabilities.length > 0;
  return (
    <section className="gallery-page">
      <header className="page-heading split-heading">
        <div>
          <p className="eyebrow">{t('app.name')}</p>
          <h1>{t('projects.title')}</h1>
          <p>{t('projects.subtitle')}</p>
        </div>
        <button className="button button-primary" type="button" onClick={() => setOpen(true)}>
          {t('projects.new')}
        </button>
      </header>
      {open && (
        <form
          aria-label={t('projects.new')}
          className="project-wizard"
          onSubmit={(event) => void submit(event)}
        >
          <label>
            {t('projects.name')}
            <input value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="wide-field">
            {t('projects.description')}
            <textarea
              rows={3}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <label className="wide-field">
            {t('projects.providerLink')}
            <input
              value={providerLink}
              onChange={(event) => setProviderLink(event.target.value)}
              placeholder={t('projects.providerLinkHint')}
            />
          </label>
          {!linkValid && <p className="field-note wide-field">{t('projects.providerLinkOff')}</p>}
          <div className="form-actions wide-field">
            <button className="button button-secondary" type="button" onClick={cancel}>
              {t('common.cancel')}
            </button>
            <button
              className="button button-primary"
              disabled={!name.trim() || !linkValid || submitting}
              type="submit"
            >
              {t('projects.create')}
            </button>
          </div>
        </form>
      )}
      <div className="project-grid">
        {projects.map((project) => (
          <article
            className="project-card"
            key={project.projectId}
            onClick={() => onOpen(project.projectId)}
          >
            {project.character ? (
              <img
                src={client.studioReferenceImageUrl(project.character.canonicalReferenceId)}
                alt={project.character.name}
              />
            ) : (
              <div className="project-cover-empty" aria-label={t('projects.noCover')} />
            )}
            <div>
              <h2>{project.projectName}</h2>
              <p>
                {project.description?.trim() ? project.description : t('projects.noDescription')}
              </p>
              <p className="project-count">
                <span>{t('projects.contentCount', { count: project.contentCount })}</span>
                <span>
                  {t('projects.completedCount', { count: project.completedContentCount })}
                </span>
              </p>
              <button
                className="button button-secondary"
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onOpen(project.projectId);
                }}
              >
                {t('projects.open')}
              </button>
            </div>
          </article>
        ))}
      </div>
      {projects.length === 0 && !open && <p className="empty-state">{t('projects.empty')}</p>}
    </section>
  );
}

export function ProjectSurface(props: {
  client: StudioBrowserClient;
  decisionClient: StudioDecisionClient;
  liveClient: StudioLiveClient;
  locale: Locale;
  project: StudioProjectView;
  contents: StudioContentView[];
  selectedContent?: StudioContentView;
  script?: KocScriptView;
  sceneResults: StudioSceneResultView[];
  projectStorage: ProjectStorageView | null;
  projectExports: ProjectMediaExportView[];
  /** Events of the jobs still moving, so a surface can say what a run is waiting for (§3). */
  jobEvents: JobEventView[];
  profiles: KocChannelProfileView[];
  references: KocReferenceView[];
  assets: AssetView[];
  externalAssets: ExternalManagedAssetView[];
  characters: StudioCharacterView[];
  projectLibrary: StudioProjectLibraryAssetView[];
  capabilities: ProviderCapabilityView[];
  status?: SystemStatus;
  presence?: PresenceStateView;
  jobs: JobView[];
  section: ProjectSection;
  stage: ContentStage;
  /**
   * A scene the person asked to be taken to from outside this project (M06-1k §6).
   *
   * The Job Center's Edit is a deep link, and the surface it links to is the one that already
   * configures a generation for that target — which loads its own saved draft. This only says which
   * scene to focus; it never carries configuration, which would be a second source for it.
   */
  focusScene?: number;
  focusShot?: string;
  onContentLeaveGuard?: (guard: { count: number; discard: () => void } | null) => void;
  onSection: (section: ProjectSection) => void;
  onStage: (stage: ContentStage) => void;
  onBack: () => void;
  onContentOpen: (contentId: string) => void;
  onContentClose: () => void;
  onRefresh: () => Promise<void>;
  /** M07 2b-i: Dựng phim's honest FFmpeg state links to Hệ thống → FFmpeg. */
  onOpenSystem?: () => void;
  /** Re-reads the presence state, for an unlock control shown inside a project surface. */
  onPresenceChanged?: () => Promise<void>;
}) {
  const { t } = useI18n();
  const { project, selectedContent } = props;
  const activeJobs = props.jobs.filter((job) => projectStudioJob(job).moving);
  return (
    <section className="project-surface">
      <button className="back-link" type="button" onClick={props.onBack}>
        ← {t('project.back')}
      </button>
      <div className="breadcrumb">
        {selectedContent
          ? t('content.breadcrumb', {
              project: project.projectName,
              date: selectedContent.contentDate.split('-').reverse().join('/'),
              title: selectedContent.title,
            })
          : t('project.breadcrumb', { project: project.projectName })}
      </div>
      <header className="project-header">
        {project.character ? (
          <img
            src={props.client.studioReferenceImageUrl(project.character.canonicalReferenceId)}
            alt={project.character.name}
          />
        ) : (
          <div className="project-avatar-empty" aria-label={t('projects.noCover')} />
        )}
        <div>
          <p className="eyebrow">{t('project.workspace')}</p>
          <h1>{project.projectName}</h1>
          <p>{project.description?.trim() ? project.description : t('projects.noDescription')}</p>
        </div>
        <button
          className="button button-secondary"
          type="button"
          onClick={() => props.onSection('settings')}
        >
          {t('project.settings')}
        </button>
      </header>
      <div className="project-status-strip" role="status">
        <span>
          {activeJobs.length
            ? t('project.status.active', { count: activeJobs.length })
            : t('project.status.idle')}
        </span>
        <span>
          {project.providerLink
            ? t('project.providerLinked', { provider: project.providerLink.providerProjectName })
            : t('project.providerUnlinked')}
        </span>
      </div>
      {!selectedContent && props.section !== 'settings' && (
        <nav className="project-tabs">
          {(['content', 'character', 'library'] as const).map((item) => (
            <Tab key={item} active={props.section === item} onClick={() => props.onSection(item)}>
              {t(`project.tabs.${item}`)}
            </Tab>
          ))}
        </nav>
      )}
      {selectedContent ? (
        // One content item's unsaved shot values belong to that item: opening another starts empty.
        <ContentWorkspace key={selectedContent.id} {...props} />
      ) : props.section === 'content' ? (
        <ContentList
          client={props.client}
          project={project}
          contents={props.contents}
          providers={props.capabilities}
          onCreated={props.onRefresh}
          onOpen={props.onContentOpen}
        />
      ) : props.section === 'character' ? (
        <CharacterPanel
          libraryItems={props.projectLibrary}
          client={props.client}
          decisionClient={props.decisionClient}
          liveClient={props.liveClient}
          project={project}
          contents={props.contents}
          characters={props.characters}
          references={props.references}
          assets={props.assets}
          providers={props.capabilities}
          {...(props.status ? { status: props.status } : {})}
          {...(props.presence ? { presence: props.presence } : {})}
          onRefresh={props.onRefresh}
        />
      ) : props.section === 'library' ? (
        <ProjectLibrary
          client={props.client}
          decisionClient={props.decisionClient}
          liveClient={props.liveClient}
          project={project}
          contents={props.contents}
          characters={props.characters}
          items={props.projectLibrary}
          availableAssets={props.externalAssets}
          references={props.references}
          assets={props.assets}
          providers={props.capabilities}
          {...(props.status ? { status: props.status } : {})}
          {...(props.presence ? { presence: props.presence } : {})}
          onRefresh={props.onRefresh}
        />
      ) : (
        <ProjectSettings
          client={props.client}
          project={project}
          storage={props.projectStorage}
          providers={props.capabilities}
          {...(props.status ? { status: props.status } : {})}
          {...(props.presence ? { presence: props.presence } : {})}
          onRefresh={props.onRefresh}
          onClose={() => props.onSection('content')}
        />
      )}
    </section>
  );
}

function Tab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button className={active ? 'active' : ''} type="button" onClick={onClick}>
      {children}
    </button>
  );
}

/**
 * Importing a whole campaign at the project level (M06-1c §8.2).
 *
 * Preview writes nothing. What it shows is the **size** of the write — day count, content count,
 * total scenes, and a per-day list — because importing thirty days creates thirty days' worth of
 * content items and a person is entitled to see that before confirming. The Replace/Append question
 * appears only when the project already has content, and it states both counts.
 */
function PlanImportDialog({
  client,
  project,
  existingContentCount,
  onImported,
  onClose,
}: {
  client: StudioBrowserClient;
  project: StudioProjectView;
  existingContentCount: number;
  onImported: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [source, setSource] = useState('');
  const [preview, setPreview] = useState<StudioPlanImportPreview>();
  const [strategy, setStrategy] = useState<'replace' | 'append'>('append');
  const [busy, setBusy] = useState(false);
  const projectId = project.projectId;

  const validate = async () => {
    setBusy(true);
    const result = await errors.capture(
      () => client.studioPlanImport({ mode: 'preview', projectId, sourceText: source }),
      { project: projectId },
    );
    if (result) setPreview(result.preview);
    setBusy(false);
  };

  const commit = async () => {
    if (!preview) return;
    setBusy(true);
    const result = await errors.capture(
      () =>
        client.studioPlanImport({
          mode: 'commit',
          projectId,
          sourceText: source,
          strategy,
          // Nothing is pre-accepted. A hint becomes a binding only when a person says so, and the
          // plan dialog does not yet offer that choice per scene, so it binds nothing.
          acceptedCharacterIdsByContentKey: {},
        }),
      { project: projectId },
    );
    setBusy(false);
    if (!result?.committed) return;
    await errors.capture(onImported, { project: projectId });
    onClose();
  };

  return (
    <div className="dialog-backdrop" role="presentation">
      <section
        className="script-import-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="plan-import-title"
      >
        <header className="split-heading">
          <div>
            <p className="eyebrow">echoo-plan-v1</p>
            <h2 id="plan-import-title">{t('planImport.title')}</h2>
          </div>
          <button className="button button-secondary" type="button" onClick={onClose}>
            {t('common.close')}
          </button>
        </header>
        <div className="script-import-source">
          <label>
            {t('scriptImport.paste')}
            <textarea
              rows={10}
              value={source}
              onChange={(event) => {
                setSource(event.target.value);
                setPreview(undefined);
              }}
            />
          </label>
          <label>
            {t('scriptImport.file')}
            <input
              type="file"
              accept="application/json,.json"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                if (file.size > MAX_SCRIPT_IMPORT_TEXT_BYTES) {
                  errors.report(
                    new BrowserApplicationError(
                      'STUDIO_PLAN_IMPORT_TOO_LARGE',
                      false,
                      t('scriptImport.tooLarge', {
                        size: (file.size / 1024).toFixed(0),
                        limit: MAX_SCRIPT_IMPORT_TEXT_BYTES / 1024,
                      }),
                    ),
                    { project: projectId },
                  );
                  return;
                }
                void file.text().then((value) => {
                  setSource(value);
                  setPreview(undefined);
                });
              }}
            />
          </label>
          <div className="script-prompt-box">
            <p>{t('scriptImport.templateHelp')}</p>
            <button
              className="button button-secondary"
              type="button"
              onClick={() =>
                downloadTextDocument(
                  'echoo-plan-v1.template.json',
                  ECHOO_PLAN_V1_TEMPLATE,
                  'application/json',
                )
              }
            >
              {t('planImport.downloadTemplate')}
            </button>
          </div>
          <button
            className="button button-primary"
            type="button"
            disabled={!source.trim() || busy}
            onClick={() => void validate()}
          >
            {t('scriptImport.validate')}
          </button>
        </div>
        {preview && (
          <section className="script-import-preview">
            <header>
              <h3>{preview.title}</h3>
              <p>
                {t('planImport.summary', {
                  days: preview.dayCount,
                  contents: preview.contentCount,
                  scenes: preview.sceneCount,
                })}
              </p>
            </header>
            {preview.declaredDayCount !== null && preview.declaredDayCount !== preview.dayCount && (
              <p className="field-note">
                {t('planImport.dayCountMismatch', {
                  declared: preview.declaredDayCount,
                  actual: preview.dayCount,
                })}
              </p>
            )}
            {preview.unknownKeyCount > 0 && (
              <p>{t('scriptImport.unknownKeys', { count: preview.unknownKeyCount })}</p>
            )}
            <ol className="plan-day-list">
              {preview.days.map((day) => (
                <li key={day.day}>
                  {t('planImport.day', {
                    day: day.day,
                    date: day.date ? ` · ${day.date}` : '',
                    contents: day.contents.length,
                  })}
                  <ul>
                    {day.contents.map((content) => (
                      <li key={content.title}>
                        {content.title} · {content.scenes.length}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
            {existingContentCount > 0 && (
              <fieldset className="import-strategy">
                <legend>
                  {t('planImport.existing', {
                    existing: existingContentCount,
                    incoming: preview.contentCount,
                  })}
                </legend>
                <label>
                  <input
                    type="radio"
                    name="plan-strategy"
                    checked={strategy === 'replace'}
                    onChange={() => setStrategy('replace')}
                  />
                  {t('planImport.replace')}
                </label>
                <label>
                  <input
                    type="radio"
                    name="plan-strategy"
                    checked={strategy === 'append'}
                    onChange={() => setStrategy('append')}
                  />
                  {t('planImport.append')}
                </label>
              </fieldset>
            )}
            <button
              className="button button-primary"
              type="button"
              disabled={busy}
              onClick={() => void commit()}
            >
              {t('planImport.commit')}
            </button>
          </section>
        )}
      </section>
    </div>
  );
}

function ContentList({
  client,
  project,
  contents,
  providers,
  onCreated,
  onOpen,
}: {
  client: StudioBrowserClient;
  project: StudioProjectView;
  contents: StudioContentView[];
  providers: ProviderCapabilityView[];
  onCreated: () => Promise<void>;
  onOpen: (id: string) => void;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<'image' | 'video'>('video');
  // Offered by the providers for the chosen media type, not by this component (M06-1f §7).
  // Memoised because it is an effect dependency: a fresh array every render would re-run the
  // reconciliation below on every render.
  const aspectOptions = useMemo(() => supportedAspectRatios(providers, kind), [providers, kind]);
  const [aspect, setAspect] = useState('');
  const [duration, setDuration] = useState('8s');
  const [resolution, setResolution] = useState('720p');
  const [calendar, setCalendar] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const clear = () => {
    setTitle('');
    setKind('video');
    setAspect('');
    setDuration('8s');
    setResolution('720p');
  };
  // Switching Ảnh to Video narrows the list, so a ratio the previous media type allowed can stop
  // being one this one does. Falling back to the first offered keeps the form from carrying a value
  // the provider would refuse; an empty list leaves it empty, and the form says why.
  useEffect(() => {
    if (!aspectOptions.includes(aspect)) setAspect(aspectOptions[0] ?? '');
  }, [aspectOptions, aspect]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    const created = await errors.capture(
      () =>
        client.studioWorkspaceContentsCreate({
          projectId: project.projectId,
          contentDate: new Date().toISOString().slice(0, 10),
          title,
          format: {
            kind,
            aspect,
            duration: kind === 'video' ? duration : null,
            resolution: kind === 'video' ? resolution : null,
          },
        }),
      { project: project.projectId },
    );
    setSubmitting(false);
    if (!created) return;
    clear();
    setOpen(false);
    await onCreated();
    onOpen(created.id);
  };
  return (
    <section className="content-list">
      <header className="page-heading split-heading">
        <div>
          <h2>{t('content.title')}</h2>
          <p>{t('content.subtitle')}</p>
        </div>
        <div className="heading-actions">
          <button
            className="button button-quiet"
            type="button"
            onClick={() => {
              setOpen(false);
              setCalendar(true);
            }}
          >
            {t('content.calendar')}
            <span className="dev-badge">{t('placeholder.badge')}</span>
          </button>
          <button
            className="button button-secondary"
            type="button"
            onClick={() => setPlanOpen(true)}
          >
            {t('planImport.open')}
          </button>
          <button className="button button-primary" type="button" onClick={() => setOpen(true)}>
            {t('content.new')}
          </button>
        </div>
      </header>
      {planOpen && (
        <PlanImportDialog
          client={client}
          project={project}
          existingContentCount={contents.length}
          onImported={onCreated}
          onClose={() => setPlanOpen(false)}
        />
      )}
      {calendar && (
        <ProductPlaceholder
          titleKey="placeholder.calendar.title"
          bodyKey="placeholder.calendar.body"
          linkKey="placeholder.calendar.link"
          onLink={() => setCalendar(false)}
        />
      )}
      {open && (
        <form className="content-form" onSubmit={(event) => void submit(event)}>
          <label>
            {t('content.name')}
            <input value={title} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <label>
            {t('content.kind')}
            <select
              value={kind}
              onChange={(event) => setKind(event.target.value as 'image' | 'video')}
            >
              <option value="image">{t('content.kind.image')}</option>
              <option value="video">{t('content.kind.video')}</option>
            </select>
          </label>
          <label>
            {t('content.aspect')}
            <select
              value={aspect}
              disabled={aspectOptions.length === 0}
              onChange={(event) => setAspect(event.target.value)}
            >
              {aspectOptions.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>
          {aspectOptions.length === 0 && (
            <p className="provider-notice">{t('content.aspectUnknown')}</p>
          )}
          {kind === 'video' && (
            <>
              <label>
                {t('content.duration')}
                <select value={duration} onChange={(event) => setDuration(event.target.value)}>
                  <option value="8s">8s</option>
                  <option value="10s">10s</option>
                </select>
              </label>
              <label>
                {t('content.resolution')}
                <select value={resolution} onChange={(event) => setResolution(event.target.value)}>
                  <option value="360p">360p</option>
                  <option value="720p">720p</option>
                </select>
              </label>
            </>
          )}
          <div className="form-actions wide-field">
            <button
              className="button button-secondary"
              type="button"
              onClick={() => {
                clear();
                setOpen(false);
              }}
            >
              {t('common.cancel')}
            </button>
            <button
              className="button button-primary"
              disabled={!title.trim() || !aspect || submitting}
              type="submit"
            >
              {t('content.create')}
            </button>
          </div>
        </form>
      )}
      <div className="content-rows">
        {contents.map((content) => (
          <article key={content.id}>
            <time className="mono">{content.contentDate.split('-').reverse().join('/')}</time>
            <div>
              <h3>{content.title}</h3>
              <p>
                {t(`content.kind.${content.kind}` as MessageKey)} ·{' '}
                <span className="mono">{content.defaultFormat?.aspect}</span> ·{' '}
                {t('content.sceneProgress', {
                  done: Math.min(content.completedSceneCount, content.sceneCount),
                  total: content.sceneCount,
                })}
              </p>
            </div>
            <button
              className="button button-secondary"
              type="button"
              onClick={() => onOpen(content.id)}
            >
              {t('content.open')}
            </button>
          </article>
        ))}
      </div>
      {contents.length === 0 && <p className="empty-state">{t('content.empty')}</p>}
    </section>
  );
}

type DetailValues = Record<string, { configuration: StudioDraftConfiguration; dirty: boolean }>;
type DetailValuesProps = {
  unsaved: DetailValues;
  onUnsaved: (update: (current: DetailValues) => DetailValues) => void;
};

function retainDetailValue(
  current: DetailValues,
  key: string,
  configuration: StudioDraftConfiguration,
  dirty: boolean,
): DetailValues {
  if (dirty) return { ...current, [key]: { configuration, dirty } };
  if (!(key in current)) return current;
  return Object.fromEntries(Object.entries(current).filter(([entryKey]) => entryKey !== key));
}

function ContentWorkspace(props: Parameters<typeof ProjectSurface>[0]) {
  const [gridSize, setGridSize] = useState(readStoryboardGridSize);
  const { t } = useI18n();
  // The scene a person asked to try again from Kết quả, carried to the surface it goes to (M06-1i §3).
  const [retryScene, setRetryScene] = useState<number | undefined>(props.focusScene);
  // A deep link that arrives while this workspace is already mounted still lands on its scene.
  const focusScene = props.focusScene;
  useEffect(() => {
    if (focusScene !== undefined) setRetryScene(focusScene);
  }, [focusScene]);
  // M06-2b. Unsaved shot values, per shot key, owned here rather than by Kịch bản: the editor
  // unmounts on a tab switch, and these must survive switching shot, scene and tab. Switching never
  // saves or discards them. The open panel survives a tab switch for the same reason.
  const [shotEdits, setShotEdits] = useState<ShotEdits>({});
  const [storyboardEdits, setStoryboardEdits] = useState<DetailValues>({});
  const [videoEdits, setVideoEdits] = useState<DetailValues>({});
  const [openShot, setOpenShot] = useState<ShotTarget>();
  const [retryShot, setRetryShot] = useState<string | undefined>(props.focusShot);
  const content = props.selectedContent;
  const [productionFilm, setProductionFilm] = useState<{
    contentId: string;
    assemblyId: string;
  } | null>(null);
  const productionClient = useMemo(() => {
    const action = props.client.productionAction;
    return action ? { productionAction: action.bind(props.client) } : null;
  }, [props.client]);
  const stages: ContentStage[] = [
    'script',
    'storyboard',
    'create',
    'results',
    'editor',
    'activity',
  ];
  if (productionClient) stages.push('production');
  const stageLabel = (stage: ContentStage) =>
    stage === 'production' ? 'Sản xuất' : t(`tabs.${stage}`);
  const script = props.script;
  const unsavedShotKeys = content ? dirtyShotKeys(shotEdits, script, content) : [];
  const unsavedShotCount =
    unsavedShotKeys.length +
    Object.values(storyboardEdits).filter((item) => item.dirty).length +
    Object.values(videoEdits).filter((item) => item.dirty).length;
  // An edit that matches what is saved holds nothing; once the saved data moves (a save, a refresh)
  // it is dropped, so a stale copy can never later read as a change.
  useEffect(() => {
    if (!content) return;
    setShotEdits((current) => {
      // A new shot's form stays open until it is saved or discarded, typed into or not.
      const kept = Object.values(current).filter(
        (edit) =>
          edit.kind === 'new' || shotEditDirty(edit, savedShotFields(edit, script, content)),
      );
      return kept.length === Object.keys(current).length
        ? current
        : Object.fromEntries(kept.map((edit) => [edit.key, edit]));
    });
  }, [content, script]);
  // The window close is covered by the browser's own prompt; nothing is saved implicitly.
  useEffect(() => {
    if (unsavedShotCount === 0) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsavedShotCount]);
  useEffect(() => {
    props.onContentLeaveGuard?.({
      count: unsavedShotCount,
      discard: () => {
        setShotEdits({});
        setStoryboardEdits({});
        setVideoEdits({});
      },
    });
    return () => props.onContentLeaveGuard?.(null);
  }, [unsavedShotCount, props.onContentLeaveGuard]);
  if (!content) return null;
  // D7 (Amendment A02 §4): Tạo uses saved content only, so a scene whose generated shot has unsaved
  // Kịch bản values is blocked there — that scene only.
  // Read from the same projection Hoạt động renders, so the tab and the filter agree (M06-1j2 §4).
  const attentionCount = projectSceneJobs(props.sceneResults).reduce(
    (total, scene) => total + scene.counts.attention,
    0,
  );
  const openGenerationSurface = (
    target: StudioGenerationResultView['targetKind'],
    sceneOrder: number,
    shotId?: string | null,
  ) => {
    setRetryScene(sceneOrder);
    setRetryShot(shotId ?? undefined);
    props.onStage(target === 'storyboard' ? 'storyboard' : 'create');
  };
  return (
    <section className="content-workspace">
      {props.stage !== 'editor' && (
        <>
          <button className="back-link" type="button" onClick={props.onContentClose}>
            ← {t('content.back')}
          </button>
          <header className="content-title">
            <div>
              <p className="eyebrow mono">{content.contentDate}</p>
              <h2>{content.title}</h2>
            </div>
            <strong className="mono">
              {t('content.sceneProgress', {
                done: Math.min(content.completedSceneCount, content.sceneCount),
                total: content.sceneCount,
              })}
            </strong>
          </header>
          <nav className="stage-tabs">
            {stages.map((stage) => (
              <Tab key={stage} active={props.stage === stage} onClick={() => props.onStage(stage)}>
                {stageLabel(stage)}
                {stage === 'activity' && attentionCount > 0 && (
                  <>
                    {' '}
                    <span className="tab-attention">
                      {t('tabs.activityAttention', { count: attentionCount })}
                    </span>
                  </>
                )}
              </Tab>
            ))}
          </nav>
        </>
      )}
      {props.stage === 'production' && productionClient && (
        <ProductionBoard
          key={content.id}
          client={productionClient}
          previewClient={props.client}
          contentId={content.id}
          title={content.title}
          onScriptSaved={props.onRefresh}
          {...(script
            ? {
                planning: {
                  defaults: (entry) =>
                    videoDefaultConfiguration(content, props.capabilities, entry.durationSeconds),
                  getDraft: (key) => props.client.studioGenerationDraftGet(key),
                  plan: (entry, configuration) => {
                    const scene = script.scenes.find(({ order }) => order === entry.sceneOrder);
                    if (!scene) return undefined;
                    const shot = content.sceneDetails?.[String(scene.order)]?.shots?.find(
                      ({ shotId }) => shotId === entry.shotId,
                    );
                    return planSceneGeneration(
                      createSceneGenerationInputs({
                        client: props.client,
                        content,
                        script,
                        scene,
                        ...(shot ? { shot } : {}),
                        references: props.references,
                        assets: props.assets,
                        libraryItems: props.projectLibrary,
                        characters: props.characters,
                        providers: props.capabilities,
                        storyboardFrameLabel: t('generation.storyboardAttached'),
                      }),
                      configuration,
                    );
                  },
                  preflight: async () =>
                    (await props.client.preflightRun(script.id)).verdict === 'ready',
                  models:
                    props.capabilities
                      .find(({ id }) => id === 'google_flow')
                      ?.capabilities.filter(({ mediaType }) => mediaType === 'video')
                      .flatMap(({ models }) => models) ?? [],
                  ...(props.presence
                    ? {
                        presence: props.presence,
                        unlock: (
                          <PresenceBar
                            decisionClient={props.decisionClient}
                            presence={props.presence}
                            onChanged={props.onPresenceChanged ?? props.onRefresh}
                          />
                        ),
                      }
                    : {}),
                },
              }
            : {})}
          onFilm={(assemblyId) => {
            setProductionFilm(assemblyId ? { contentId: content.id, assemblyId } : null);
            props.onStage('editor');
          }}
        />
      )}
      {props.stage === 'script' && props.script && (
        <ScriptEditor
          client={props.client}
          content={content}
          script={props.script}
          characters={props.characters}
          sceneResults={props.sceneResults}
          shotEdits={shotEdits}
          onShotEdits={setShotEdits}
          openShot={openShot}
          onOpenShot={setOpenShot}
          onSaved={props.onRefresh}
        />
      )}
      {props.stage === 'storyboard' && (
        <StoryboardBoard
          unsaved={storyboardEdits}
          onUnsaved={setStoryboardEdits}
          gridSize={gridSize}
          onGridSize={setGridSize}
          {...props}
          {...(retryScene === undefined ? {} : { focusScene: retryScene })}
          {...(retryShot === undefined ? {} : { focusShot: retryShot })}
          content={content}
          {...(props.script ? { script: props.script } : {})}
          unsavedShotKeys={unsavedShotKeys}
          onEditShot={(target) => {
            setOpenShot(target);
            props.onStage('script');
          }}
        />
      )}
      {props.stage === 'create' && (
        <CreateSurface
          unsaved={videoEdits}
          onUnsaved={setVideoEdits}
          gridSize={gridSize}
          onGridSize={setGridSize}
          onOpenStoryboard={(scene, shotId) => openGenerationSurface('storyboard', scene, shotId)}
          key={`${String(retryScene ?? 'none')}:${retryShot ?? ''}`}
          {...(retryScene === undefined ? {} : { initialScene: retryScene })}
          {...(retryShot === undefined ? {} : { initialShot: retryShot })}
          libraryItems={props.projectLibrary}
          client={props.client}
          decisionClient={props.decisionClient}
          liveClient={props.liveClient}
          project={props.project}
          content={content}
          references={props.references}
          assets={props.assets}
          characters={props.characters}
          providers={props.capabilities}
          results={props.sceneResults}
          jobEvents={props.jobEvents}
          unsavedShotKeys={unsavedShotKeys}
          onRefresh={props.onRefresh}
          {...(props.onPresenceChanged ? { onPresenceChanged: props.onPresenceChanged } : {})}
          {...(props.script ? { script: props.script } : {})}
          {...(props.status ? { status: props.status } : {})}
          {...(props.presence ? { presence: props.presence } : {})}
        />
      )}
      {props.stage === 'activity' && (
        <ContentActivity
          results={props.sceneResults}
          events={props.jobEvents}
          client={props.client}
          onRefresh={props.onRefresh}
          onOpen={(generation, sceneOrder) =>
            openGenerationSurface(generation.targetKind, sceneOrder, generation.shotId)
          }
        />
      )}
      {props.stage === 'editor' && (
        <EditorStage
          client={props.client}
          initialProductionFilm={
            productionFilm?.contentId === content.id ? productionFilm.assemblyId : undefined
          }
          content={content}
          sceneResults={props.sceneResults}
          onOpenStorage={() => {
            props.onContentClose();
            props.onSection('settings');
          }}
          navigation={
            <div className="editor-breadcrumb">
              <Button onClick={props.onContentClose}>← Nội dung</Button>
              <span title={props.project.projectName}>{props.project.projectName} ›</span>
              <Menu
                actions={stages.map((stage) => ({
                  label: stageLabel(stage),
                  run: () => props.onStage(stage),
                }))}
              >
                <Button aria-label="Chuyển bước nội dung" title={content.title}>
                  {content.title}
                </Button>
              </Menu>
            </div>
          }
          {...(props.onOpenSystem ? { onOpenSystem: props.onOpenSystem } : {})}
        />
      )}
      {props.stage === 'results' && (
        <SceneResults
          client={props.client}
          projectId={props.project.projectId}
          storage={props.projectStorage}
          exports={props.projectExports}
          {...(props.selectedContent ? { content: props.selectedContent } : {})}
          results={props.sceneResults}
          onEdit={() => props.onStage('script')}
          onRetry={openGenerationSurface}
          onRefresh={props.onRefresh}
        />
      )}
    </section>
  );
}

function ScriptEditor({
  client,
  content,
  script,
  characters,
  sceneResults,
  shotEdits,
  onShotEdits,
  openShot,
  onOpenShot,
  onSaved,
}: {
  client: StudioBrowserClient;
  content: StudioContentView;
  script: KocScriptView;
  characters: StudioCharacterView[];
  sceneResults: StudioSceneResultView[];
  /** Unsaved shot values, owned by `ContentWorkspace` so a tab switch cannot lose them (M06-2b). */
  shotEdits: ShotEdits;
  onShotEdits: (update: (current: ShotEdits) => ShotEdits) => void;
  /** The shot whose detail panel is open, also owned by `ContentWorkspace`. */
  openShot: ShotTarget | undefined;
  onOpenShot: (target: ShotTarget | undefined) => void;
  onSaved: () => Promise<void>;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [brief, setBrief] = useState(script.brief);
  const [scenes, setScenes] = useState(script.scenes.map((scene) => ({ ...scene })));
  const [sceneCharacters, setSceneCharacters] = useState<Record<string, string[]>>(
    content.sceneCharacterIds ?? {},
  );
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importSource, setImportSource] = useState('');
  const [importPreview, setImportPreview] = useState<StudioScriptImportPreview>();
  // WS-M09-I1: the route the Director preview compiles prompts for; kept across re-checks.
  const [directorTarget, setDirectorTarget] = useState<DirectorPreviewTarget | null>();
  const [importStrategy, setImportStrategy] = useState<'replace' | 'append' | ''>('');
  const [acceptedCharacters, setAcceptedCharacters] = useState<Record<string, string[]>>({});
  const [importing, setImporting] = useState(false);
  // M06-2b. Scenes folded away in the list, a shot write in flight, and the shot whose save met a
  // newer revision (its typed values are kept).
  const [collapsedScenes, setCollapsedScenes] = useState<number[]>([]);
  const [shotBusy, setShotBusy] = useState(false);
  const [conflictKey, setConflictKey] = useState<string>();
  // Saving an implicit shot moves the script's revision. That save is not a reason to throw away what
  // the person typed elsewhere in this editor, so the next reload keeps every local value that
  // differs from what was loaded before it and takes the rest from the store.
  const rebaseNextReload = useRef(false);
  const lastLoaded = useRef({
    brief: script.brief,
    scenes: script.scenes,
    characters: content.sceneCharacterIds ?? {},
  });
  useEffect(() => {
    const previous = lastLoaded.current;
    const loadedCharacters = content.sceneCharacterIds ?? {};
    lastLoaded.current = {
      brief: script.brief,
      scenes: script.scenes,
      characters: loadedCharacters,
    };
    if (rebaseNextReload.current) {
      rebaseNextReload.current = false;
      setBrief((current) => (current === previous.brief ? script.brief : current));
      setScenes((current) => [
        ...script.scenes.map((scene) => {
          const local = current.find((item) => item.order === scene.order);
          const before = previous.scenes.find((item) => item.order === scene.order);
          return local && before && local.description !== before.description
            ? { ...scene, description: local.description }
            : { ...scene };
        }),
        ...current.filter((local) => !script.scenes.some((scene) => scene.order === local.order)),
      ]);
      setSceneCharacters((current) =>
        Object.fromEntries(
          [...new Set([...Object.keys(current), ...Object.keys(loadedCharacters)])].map((key) => [
            key,
            JSON.stringify(current[key] ?? []) !== JSON.stringify(previous.characters[key] ?? [])
              ? (current[key] ?? [])
              : (loadedCharacters[key] ?? []),
          ]),
        ),
      );
      return;
    }
    setBrief(script.brief);
    setScenes(script.scenes.map((scene) => ({ ...scene })));
    setSceneCharacters(loadedCharacters);
  }, [content.id, content.revision, script.id, script.revision]);

  /* ---------------------------------------------------------------------------------------------
   * Shots (M06-2b). Every write goes through the store's shot writers; which shot is a scene's
   * primary, which frame and draft belong to which shot, and whether a shot has history are all read
   * from the content the store resolved.
   * ------------------------------------------------------------------------------------------- */
  const savedSceneOrders = new Set(script.scenes.map((scene) => scene.order));
  const detailOf = (sceneOrder: number) => content.sceneDetails?.[String(sceneOrder)];
  const isExplicit = (sceneOrder: number) => (detailOf(sceneOrder)?.shots?.length ?? 0) > 0;
  const implicitTarget = (sceneOrder: number): ShotTarget => ({
    key: implicitShotKey(sceneOrder),
    kind: 'implicit',
    sceneOrder,
    shotId: null,
  });
  const shotTarget = (sceneOrder: number, shotId: string): ShotTarget => ({
    key: shotId,
    kind: 'shot',
    sceneOrder,
    shotId,
  });
  const editDirty = (edit: ShotEdit | undefined) =>
    edit ? shotEditDirty(edit, savedShotFields(edit, script, content)) : false;
  const editShot = (target: ShotTarget, patch: Partial<ShotEdit['fields']>) => {
    const shot = detailOf(target.sceneOrder)?.shots?.find((item) => item.shotId === target.shotId);
    const saved = savedShotFields(target, script, content);
    onShotEdits((current) => {
      const existing = current[target.key];
      return {
        ...current,
        [target.key]: {
          ...target,
          baseRevision: existing?.baseRevision ?? shot?.revision ?? null,
          fields: { ...(existing?.fields ?? saved ?? EMPTY_SHOT_FIELDS), ...patch },
        },
      };
    });
  };
  const dropEdit = (key: string) =>
    onShotEdits((current) => {
      if (!(key in current)) return current;
      return Object.fromEntries(Object.entries(current).filter(([item]) => item !== key));
    });
  const addShot = (sceneOrder: number) => {
    const key = newShotKey(sceneOrder);
    const target: ShotTarget = { key, kind: 'new', sceneOrder, shotId: null };
    onShotEdits((current) =>
      key in current
        ? current
        : { ...current, [key]: { ...target, baseRevision: null, fields: EMPTY_SHOT_FIELDS } },
    );
    onOpenShot(target);
  };
  const failureContext = (sceneOrder: number) => ({
    project: content.projectId,
    scene: String(sceneOrder),
  });
  /** `Lưu shot`: the one shot, with its expected revision; a conflict keeps every typed value. */
  const saveShot = async (target: ShotTarget) => {
    const edit = shotEdits[target.key];
    if (!edit || shotBusy) return;
    setShotBusy(true);
    setConflictKey(undefined);
    try {
      let opened: ShotTarget | undefined = target;
      if (target.kind === 'new') {
        // On a scene with no shot rows this is materialization, done by the store's own writer.
        const result = await client.studioShotSave({
          contentId: content.id,
          sceneOrder: target.sceneOrder,
          fields: edit.fields,
        });
        opened = result.shotId ? shotTarget(target.sceneOrder, result.shotId) : undefined;
      } else if (target.kind === 'shot' && target.shotId) {
        const shot = detailOf(target.sceneOrder)?.shots?.find(
          (item) => item.shotId === target.shotId,
        );
        await client.studioShotSave({
          contentId: content.id,
          sceneOrder: target.sceneOrder,
          shotId: target.shotId,
          expectedRevision: edit.baseRevision ?? shot?.revision ?? 0,
          fields: edit.fields,
        });
      } else {
        rebaseNextReload.current = true;
        await client.studioImplicitShotSave({
          contentId: content.id,
          sceneOrder: target.sceneOrder,
          expectedScriptRevision: script.revision,
          fields: edit.fields,
        });
      }
      dropEdit(target.key);
      onOpenShot(opened);
      await errors.capture(onSaved, failureContext(target.sceneOrder));
    } catch (error) {
      rebaseNextReload.current = false;
      const code = errorCode(error);
      if (code === STUDIO_SHOT_REVISION_CONFLICT || code === KOC_SCRIPT_REVISION_CONFLICT)
        setConflictKey(target.key);
      else errors.report(error, failureContext(target.sceneOrder));
    } finally {
      setShotBusy(false);
    }
  };
  /** `Bỏ thay đổi`: that shot's saved values come back; nothing else changes. */
  const discardShot = (target: ShotTarget) => {
    dropEdit(target.key);
    if (conflictKey === target.key) setConflictKey(undefined);
    if (target.kind === 'new') onOpenShot(undefined);
  };
  const shotWrite = async (sceneOrder: number, write: () => Promise<unknown>) => {
    if (shotBusy) return false;
    setShotBusy(true);
    const done = await errors.capture(write, failureContext(sceneOrder));
    if (done !== undefined) await errors.capture(onSaved, failureContext(sceneOrder));
    setShotBusy(false);
    return done !== undefined;
  };
  /** `↑ Lên` / `↓ Xuống`: display positions only, through the reorder writer. */
  const moveShot = (sceneOrder: number, shotId: string, direction: -1 | 1) => {
    const order = activeShots(detailOf(sceneOrder)).map((shot) => shot.shotId);
    const index = order.indexOf(shotId);
    const swap = index + direction;
    if (index < 0 || swap < 0 || swap >= order.length) return;
    [order[index], order[swap]] = [order[swap] as string, order[index] as string];
    void shotWrite(sceneOrder, () =>
      client.studioShotReorder({ contentId: content.id, sceneOrder, shotIds: order }),
    );
  };
  /** `Xoá shot` / `Lưu trữ shot`: the store deletes a shot without history and archives the rest. */
  const removeShot = async (sceneOrder: number, shotId: string, revision: number) => {
    const removed = await shotWrite(sceneOrder, () =>
      client.studioShotRemove({
        contentId: content.id,
        sceneOrder,
        shotId,
        expectedRevision: revision,
      }),
    );
    if (removed) {
      dropEdit(shotId);
      onOpenShot(undefined);
    }
  };
  const restoreShot = (sceneOrder: number, shotId: string, revision: number) =>
    void shotWrite(sceneOrder, () =>
      client.studioShotRestore({
        contentId: content.id,
        sceneOrder,
        shotId,
        expectedRevision: revision,
      }),
    );
  // Lưu kịch bản writes an implicit scene's description from the same values the scene card and
  // the shot panel show, because for a one-shot scene they are one field.
  const effectiveScenes = scenes.map((scene) => {
    const edit = shotEdits[implicitShotKey(scene.order)];
    return edit && savedSceneOrders.has(scene.order) && !isExplicit(scene.order)
      ? {
          ...scene,
          description: edit.fields.visualDescription,
          // A duration being retyped in the panel is not a duration yet; the panel refuses to save
          // it, and the script save keeps the saved one.
          durationSeconds:
            Number.isInteger(edit.fields.durationSeconds) && edit.fields.durationSeconds >= 1
              ? edit.fields.durationSeconds
              : scene.durationSeconds,
        }
      : scene;
  });
  const scriptDirty =
    brief !== script.brief ||
    JSON.stringify(effectiveScenes) !== JSON.stringify(script.scenes) ||
    script.scenes.some(
      (scene) =>
        JSON.stringify(sceneCharacters[String(scene.order)] ?? []) !==
        JSON.stringify(content.sceneCharacterIds?.[String(scene.order)] ?? []),
    );
  const save = async () => {
    setSaving(true);
    const updated = await errors.capture(
      async () => {
        await client.kocScriptsUpdate({
          scriptId: script.id,
          expectedRevision: script.revision,
          profileId: script.profileId,
          title: script.title,
          brief,
          burnSubtitles: script.burnSubtitles,
          scenes: effectiveScenes,
          referenceIds: script.referenceIds,
        });
        await client.studioSceneCharactersSet({
          contentId: content.id,
          scenes: effectiveScenes.map((scene) => ({
            sceneOrder: scene.order,
            characterIds: sceneCharacters[String(scene.order)] ?? [],
          })),
        });
        await onSaved();
        return true;
      },
      { project: content.projectId },
    );
    setSaving(false);
    if (!updated) return;
    setSaved(true);
  };
  // The one detail panel (UI-02), on the shot the person selected — wherever that shot now sits.
  const shotPanel = (() => {
    if (!openShot || !savedSceneOrders.has(openShot.sceneOrder)) return null;
    const sceneOrder = openShot.sceneOrder;
    const detail = detailOf(sceneOrder);
    const explicit = isExplicit(sceneOrder);
    const active = activeShots(detail);
    const edit = shotEdits[openShot.key];
    const shot =
      openShot.kind === 'shot' ? active.find((item) => item.shotId === openShot.shotId) : undefined;
    if (openShot.kind === 'shot' && !shot) return null;
    if (openShot.kind === 'implicit' && explicit) return null;
    if (openShot.kind === 'new' && !edit) return null;
    const saved = savedShotFields(openShot, script, content);
    const fields = edit?.fields ?? saved ?? EMPTY_SHOT_FIELDS;
    const position = shot
      ? active.indexOf(shot)
      : openShot.kind === 'new'
        ? explicit
          ? active.length
          : 1
        : 0;
    const implicitEdit = shotEdits[implicitShotKey(sceneOrder)];
    const addBlocked =
      openShot.kind === 'new' && !explicit && editDirty(implicitEdit)
        ? t('shotPanel.addBlocked')
        : '';
    const lastActive = active.length <= 1;
    const archives = shot ? shot.isPrimary || shot.hasHistory === true : false;
    const savedScene = script.scenes.find((item) => item.order === sceneOrder);
    return (
      <ShotDetailPanel
        key={openShot.key}
        sceneOrder={sceneOrder}
        shotNumber={shot ? (shot.shotOrder ?? position + 1) : position + 1}
        kind={openShot.kind}
        isPrimary={shot?.isPrimary ?? false}
        dirty={editDirty(edit)}
        fields={fields}
        {...(openShot.kind === 'implicit' ? {} : { narrative: savedScene?.description ?? '' })}
        characterNames={(content.sceneCharacterIds?.[String(sceneOrder)] ?? []).map(
          (id) => characters.find((character) => character.id === id)?.name ?? id,
        )}
        needs={(detail?.referenceRequirements ?? []).map((requirement) => requirement.label)}
        canMoveUp={position > 0}
        canMoveDown={position >= 0 && position < active.length - 1}
        removal={
          shot
            ? {
                action: archives ? 'archive' : 'delete',
                note: lastActive
                  ? 'shotPanel.lastActive'
                  : shot.hasHistory === true
                    ? 'shotPanel.archiveNote'
                    : shot.isPrimary
                      ? 'shotPanel.primaryArchiveNote'
                      : null,
                blocked: lastActive,
              }
            : null
        }
        conflict={conflictKey === openShot.key}
        saveBlockedReason={addBlocked}
        maxDescriptionLength={openShot.kind === 'implicit' ? 500 : 4000}
        busy={shotBusy}
        onChange={(patch) => editShot(openShot, patch)}
        onSave={() => void saveShot(openShot)}
        onDiscard={() => discardShot(openShot)}
        onMove={(direction) => shot && moveShot(sceneOrder, shot.shotId, direction)}
        onRemove={() => shot && void removeShot(sceneOrder, shot.shotId, shot.revision)}
        onReload={() => discardShot(openShot)}
        onClose={() => onOpenShot(undefined)}
      />
    );
  })();
  const validateImport = async () => {
    setImporting(true);
    const result = await errors.capture(
      () =>
        client.studioScriptImport({
          mode: 'preview',
          contentId: content.id,
          sourceText: importSource,
        }),
      { project: content.projectId },
    );
    setImporting(false);
    if (!result) return;
    setImportPreview(result.preview);
    setImportStrategy(result.preview.existingSceneCount > 0 ? '' : 'replace');
    setAcceptedCharacters(
      Object.fromEntries(
        result.preview.scenes.map((scene) => [
          String(scene.sceneOrder),
          scene.characterSuggestions.flatMap((suggestion) =>
            suggestion.state === 'unique_match' && suggestion.characterId
              ? [suggestion.characterId]
              : [],
          ),
        ]),
      ),
    );
  };
  const commitImport = async () => {
    if (!importStrategy) return;
    setImporting(true);
    const result = await errors.capture(
      () =>
        client.studioScriptImport({
          mode: 'commit',
          contentId: content.id,
          sourceText: importSource,
          strategy: importStrategy,
          expectedScriptRevision: script.revision,
          acceptedCharacterIdsBySceneOrder: acceptedCharacters,
        }),
      { project: content.projectId },
    );
    if (result?.committed) {
      await errors.capture(onSaved, { project: content.projectId });
      setImportOpen(false);
      setImportSource('');
      setImportPreview(undefined);
      setImportStrategy('');
    }
    setImporting(false);
  };
  return (
    <section className="script-editor">
      <header className="page-heading">
        <h2>{t('script.title')}</h2>
        <p>{t('script.subtitle')}</p>
      </header>
      <label>
        {t('script.brief')}
        <textarea
          rows={3}
          value={brief}
          onChange={(event) => {
            setBrief(event.target.value);
            setSaved(false);
          }}
        />
      </label>
      <div
        className={shotPanel ? 'script-shot-layout script-shot-layout-open' : 'script-shot-layout'}
      >
        <div className="scene-editor-list">
          {scenes.map((scene, index) => {
            const selected = sceneCharacters[String(scene.order)]?.[0] ?? '';
            const setSceneDescription = (description: string) => {
              setSaved(false);
              setScenes((current) =>
                current.map((item) =>
                  item.order === scene.order ? { ...item, description } : item,
                ),
              );
            };
            const characterField = (
              <label>
                {t('script.character')}
                <select
                  value={selected}
                  onChange={(event) => {
                    setSaved(false);
                    setSceneCharacters((current) => ({
                      ...current,
                      [String(scene.order)]: event.target.value ? [event.target.value] : [],
                    }));
                  }}
                >
                  <option value="">{t('script.noCharacter')}</option>
                  {characters.map((character) => (
                    <option key={character.id} value={character.id}>
                      {character.name}
                      {character.isMain ? ` · ${t('characters.main')}` : ''}
                    </option>
                  ))}
                </select>
              </label>
            );
            const saved = savedSceneOrders.has(scene.order);
            const detail = detailOf(scene.order);
            if (!saved || !isExplicit(scene.order)) {
              // A scene with no shot rows keeps today's look (UI-01). Its one shot's visual
              // description is this textarea; once the scene is saved, the value lives with the
              // other shot values so it survives a tab switch and the panel shows the same text.
              const implicit = saved ? implicitTarget(scene.order) : undefined;
              const edit = implicit ? shotEdits[implicit.key] : undefined;
              return (
                <article className="scene-editor" key={scene.order}>
                  <header>
                    <strong>{t('script.scene', { number: index + 1 })}</strong>
                    <span className="mono">
                      {t('script.duration', {
                        seconds: edit?.fields.durationSeconds ?? scene.durationSeconds,
                      })}
                    </span>
                  </header>
                  <label>
                    {t('script.visual')}
                    <textarea
                      rows={3}
                      value={edit?.fields.visualDescription ?? scene.description}
                      onChange={(event) => {
                        if (!implicit) {
                          setSceneDescription(event.target.value);
                          return;
                        }
                        setSaved(false);
                        editShot(implicit, { visualDescription: event.target.value });
                      }}
                    />
                  </label>
                  {characterField}
                  {implicit && (
                    <div className="scene-shot-actions">
                      <button
                        className="button button-quiet"
                        type="button"
                        aria-label={t('script.shot.editDetailFor', { number: scene.order })}
                        onClick={() => onOpenShot(implicit)}
                      >
                        {t('script.shot.editDetail')}
                      </button>
                      <button
                        className="button button-quiet"
                        type="button"
                        aria-label={t('script.shot.addFor', { number: scene.order })}
                        onClick={() => addShot(scene.order)}
                      >
                        {t('script.shot.add')}
                      </button>
                    </div>
                  )}
                </article>
              );
            }
            // An explicit scene (UI-01): its story at scene level, then one line per shot in
            // `shot_order`. A row holds no inputs; selecting it opens the one detail panel.
            const active = activeShots(detail);
            const archived = (detail?.shots ?? []).filter((shot) => shot.archived);
            const collapsed = collapsedScenes.includes(scene.order);
            const sceneResult = sceneResults.find((item) => item.sceneOrder === scene.order);
            const pending = shotEdits[newShotKey(scene.order)];
            const sceneTitle = detail?.title ? ` · ${detail.title}` : '';
            return (
              <article className="scene-editor scene-editor-explicit" key={scene.order}>
                <header>
                  <button
                    className="scene-toggle"
                    type="button"
                    aria-expanded={!collapsed}
                    onClick={() =>
                      setCollapsedScenes((current) =>
                        collapsed
                          ? current.filter((order) => order !== scene.order)
                          : [...current, scene.order],
                      )
                    }
                  >
                    <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>{' '}
                    <strong>{t('script.scene', { number: index + 1 })}</strong>
                    {sceneTitle}
                  </button>
                  <span className="mono">
                    {t('script.shots.summary', {
                      count: active.length,
                      seconds: active.reduce((total, shot) => total + shot.durationSeconds, 0),
                    })}
                  </span>
                </header>
                {!collapsed && (
                  <>
                    <label>
                      {t('script.narrative')}
                      <textarea
                        rows={2}
                        value={scene.description}
                        onChange={(event) => setSceneDescription(event.target.value)}
                      />
                    </label>
                    {characterField}
                    <ol
                      className="shot-rows"
                      aria-label={t('script.shot.list', { number: scene.order })}
                    >
                      {active.map((shot) => {
                        const edit = shotEdits[shot.shotId];
                        const dirty = editDirty(edit);
                        const open = openShot?.key === shot.shotId;
                        const fields = edit?.fields ?? shot;
                        return (
                          <li key={shot.shotId}>
                            <button
                              className={open ? 'shot-row shot-row-open' : 'shot-row'}
                              type="button"
                              onClick={() => onOpenShot(shotTarget(scene.order, shot.shotId))}
                              {...(open ? { 'aria-current': 'true' as const } : {})}
                            >
                              <span className="shot-row-position">
                                {t('script.shot', { number: shot.shotOrder ?? 0 })}
                              </span>
                              <span className="shot-row-description">
                                {fields.visualDescription}
                              </span>
                              <span className="shot-row-duration mono">
                                {t('script.duration', { seconds: fields.durationSeconds })}
                              </span>
                              <span
                                className={
                                  dirty ? 'shot-row-status scene-dirty' : 'shot-row-status'
                                }
                              >
                                {t(shotRowStatus(shot, sceneResult, dirty))}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                      {pending && (
                        <li>
                          <button
                            className={
                              openShot?.key === pending.key ? 'shot-row shot-row-open' : 'shot-row'
                            }
                            type="button"
                            onClick={() => onOpenShot(pending)}
                          >
                            <span className="shot-row-position">{t('script.shot.new')}</span>
                            <span className="shot-row-description">
                              {pending.fields.visualDescription}
                            </span>
                            <span className="shot-row-duration mono">
                              {t('script.duration', { seconds: pending.fields.durationSeconds })}
                            </span>
                            <span className="shot-row-status scene-dirty">
                              {t('script.shot.status.unsaved')}
                            </span>
                          </button>
                        </li>
                      )}
                    </ol>
                    <div className="scene-shot-actions">
                      <button
                        className="button button-quiet"
                        type="button"
                        aria-label={t('script.shot.addFor', { number: scene.order })}
                        onClick={() => addShot(scene.order)}
                      >
                        {t('script.shot.add')}
                      </button>
                    </div>
                    {archived.length > 0 && (
                      <details className="shot-archived">
                        <summary>
                          {t('script.shot.archivedGroup', { count: archived.length })}
                        </summary>
                        <ul>
                          {archived.map((shot) => (
                            <li key={shot.shotId}>
                              <span className="shot-row-description">{shot.visualDescription}</span>
                              <button
                                className="button button-quiet"
                                type="button"
                                onClick={() => restoreShot(scene.order, shot.shotId, shot.revision)}
                                disabled={shotBusy}
                              >
                                {t('script.shot.restore')}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </>
                )}
              </article>
            );
          })}
        </div>
        {shotPanel}
      </div>
      <div className="form-actions">
        <button
          className="button button-secondary"
          type="button"
          onClick={() => {
            setSaved(false);
            setScenes((current) => [
              ...current,
              { order: current.length + 1, description: '', durationSeconds: 8 },
            ]);
          }}
        >
          {t('content.addScene')}
        </button>
        <button
          className="button button-secondary"
          type="button"
          onClick={() => setImportOpen(true)}
        >
          {t('scriptImport.open')}
        </button>
        <button
          className="button button-primary"
          disabled={
            saving ||
            effectiveScenes.length === 0 ||
            effectiveScenes.some((scene) => !scene.description.trim())
          }
          type="button"
          onClick={() => void save()}
        >
          {t('content.saveScript')}
        </button>
      </div>
      <p className={!scriptDirty ? 'save-status saved' : 'save-status'}>
        {scriptDirty ? t('content.unsaved') : saved ? t('content.saved') : ''}
      </p>
      {importOpen && (
        <div className="dialog-backdrop" role="presentation">
          <section
            className="script-import-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="script-import-title"
          >
            <header className="split-heading">
              <div>
                <p className="eyebrow">
                  {importPreview?.schemaVersion ?? 'echoo-script-v1 · echoo-script-v2'}
                </p>
                <h2 id="script-import-title">{t('scriptImport.title')}</h2>
              </div>
              <button
                className="button button-secondary"
                type="button"
                onClick={() => {
                  setImportOpen(false);
                  setImportPreview(undefined);
                }}
              >
                {t('common.close')}
              </button>
            </header>
            <div className="script-import-source">
              <label>
                {t('scriptImport.paste')}
                <textarea
                  rows={12}
                  value={importSource}
                  onChange={(event) => {
                    setImportSource(event.target.value);
                    setImportPreview(undefined);
                  }}
                />
              </label>
              <label>
                {t('scriptImport.file')}
                <input
                  type="file"
                  accept="application/json,.json"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    if (file.size > MAX_SCRIPT_IMPORT_TEXT_BYTES) {
                      errors.report(
                        new BrowserApplicationError(
                          'STUDIO_SCRIPT_IMPORT_TOO_LARGE',
                          false,
                          t('scriptImport.tooLarge', {
                            size: (file.size / 1024).toFixed(0),
                            limit: MAX_SCRIPT_IMPORT_TEXT_BYTES / 1024,
                          }),
                        ),
                        { project: content.projectId },
                      );
                      return;
                    }
                    void file.text().then((value) => {
                      setImportSource(value);
                      setImportPreview(undefined);
                    });
                  }}
                />
              </label>
              <div className="script-prompt-box">
                <p>{t('scriptImport.promptHelp')}</p>
                {/* What to actually do with the two documents, said once, where they are handed
                    over (M06-1c §8.1). A template nobody knows how to use is a file, not help. */}
                <p>{t('scriptImport.templateHelp')}</p>
                <div className="form-actions">
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => void navigator.clipboard.writeText(t('scriptImport.prompt'))}
                  >
                    {t('scriptImport.copyPrompt')}
                  </button>
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() =>
                      downloadTextDocument(
                        'echoo-script-v1.template.json',
                        ECHOO_SCRIPT_V1_TEMPLATE,
                        'application/json',
                      )
                    }
                  >
                    {t('scriptImport.downloadTemplate')}
                  </button>
                </div>
                {/* M06-2a: the shot version of the same two hand-overs. v1 stays importable. */}
                <p>{t('scriptImport.v2Help')}</p>
                <div className="form-actions">
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => void navigator.clipboard.writeText(ECHOO_SCRIPT_V2_PROMPT_VI)}
                  >
                    {t('scriptImport.copyPromptV2')}
                  </button>
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() =>
                      downloadTextDocument(
                        'echoo-script-v2.template.json',
                        ECHOO_SCRIPT_V2_TEMPLATE,
                        'application/json',
                      )
                    }
                  >
                    {t('scriptImport.downloadTemplateV2')}
                  </button>
                </div>
              </div>
              <button
                className="button button-primary"
                type="button"
                disabled={!importSource.trim() || importing}
                onClick={() => void validateImport()}
              >
                {t('scriptImport.validate')}
              </button>
            </div>
            {importPreview && (
              <section className="script-import-preview">
                <header>
                  <h3>{importPreview.title}</h3>
                  <p>
                    {t('scriptImport.summary', {
                      scenes: importPreview.scenes.length,
                      seconds: importPreview.totalDurationSeconds,
                      media: importPreview.mediaType ?? t('common.unknown'),
                    })}
                  </p>
                  {importPreview.unknownKeyCount > 0 && (
                    <p>{t('scriptImport.unknownKeys', { count: importPreview.unknownKeyCount })}</p>
                  )}
                </header>
                <div className="script-import-scenes">
                  {importPreview.scenes.map((scene) => (
                    <article key={scene.sceneOrder}>
                      <strong>
                        {t('script.scene', { number: scene.sceneOrder })} ·{' '}
                        {scene.title || t('results.untitledScene')}
                      </strong>
                      <span className="mono">
                        {scene.shots
                          ? t('scriptImport.sceneShots', {
                              shots: scene.shots.length,
                              seconds: scene.durationSeconds,
                            })
                          : t('script.duration', { seconds: scene.durationSeconds })}
                      </span>
                      {scene.durationCompatibility === 'unsupported' && (
                        <p className="compatibility-warning">
                          {t('scriptImport.durationUnsupported')}
                        </p>
                      )}
                      {scene.shots && (
                        // M06-2a: a v2 scene's shots, in order, so the person sees what each one
                        // will generate before anything is written. No shot editing here — that is
                        // the Kịch bản shot level of M06-2b.
                        <>
                          {scene.narrative ? (
                            <p>{t('scriptImport.narrative', { narrative: scene.narrative })}</p>
                          ) : null}
                          {scene.compileDescriptionTruncated && (
                            <p className="compatibility-warning">
                              {t('scriptImport.compileTruncated')}
                            </p>
                          )}
                          <ol
                            className="script-import-shots"
                            aria-label={t('scriptImport.shotList')}
                          >
                            {scene.shots.map((shot) => (
                              <li key={shot.shotOrder}>
                                <strong>
                                  {t('scriptImport.shot', { number: shot.shotOrder })}
                                </strong>{' '}
                                {shot.visualDescription}{' '}
                                <span className="mono">
                                  {t('script.duration', { seconds: shot.durationSeconds })}
                                </span>
                                {shot.durationCompatibility === 'unsupported' && (
                                  <span className="compatibility-warning">
                                    {' '}
                                    {t('scriptImport.durationUnsupported')}
                                  </span>
                                )}
                              </li>
                            ))}
                          </ol>
                        </>
                      )}
                      {scene.characterSuggestions.map((suggestion) => (
                        // IMPORT-JSON-UI-01: the whole row is the hit area, at least 44 px tall,
                        // with the native control centred in its own column. Behavior unchanged.
                        <label
                          key={suggestion.hint}
                          className={
                            suggestion.state === 'unique_match' && suggestion.characterId
                              ? 'import-choice'
                              : 'import-choice-text'
                          }
                        >
                          {suggestion.state === 'unique_match' && suggestion.characterId ? (
                            <input
                              type="checkbox"
                              className="import-choice-control"
                              checked={
                                acceptedCharacters[String(scene.sceneOrder)]?.includes(
                                  suggestion.characterId,
                                ) ?? false
                              }
                              onChange={(event) =>
                                setAcceptedCharacters((current) => ({
                                  ...current,
                                  [String(scene.sceneOrder)]: event.target.checked
                                    ? [
                                        ...(current[String(scene.sceneOrder)] ?? []),
                                        suggestion.characterId as string,
                                      ]
                                    : (current[String(scene.sceneOrder)] ?? []).filter(
                                        (id) => id !== suggestion.characterId,
                                      ),
                                }))
                              }
                            />
                          ) : null}
                          <span>
                            {suggestion.state === 'unique_match'
                              ? t('scriptImport.characterMatch', {
                                  hint: suggestion.hint,
                                  character: suggestion.characterName ?? '',
                                })
                              : t('scriptImport.characterUnknown', { hint: suggestion.hint })}
                          </span>
                        </label>
                      ))}
                    </article>
                  ))}
                </div>
                <DirectorPreview
                  client={client}
                  contentId={content.id}
                  contentKind={content.kind}
                  defaultAspect={content.defaultFormat?.aspect ?? null}
                  sourceText={importSource}
                  target={directorTarget}
                  onTarget={setDirectorTarget}
                />
                {importPreview.existingSceneCount > 0 && (
                  <fieldset className="import-strategy">
                    <legend>{t('scriptImport.existing')}</legend>
                    <label className="import-choice">
                      <input
                        type="radio"
                        name="import-strategy"
                        className="import-choice-control"
                        checked={importStrategy === 'replace'}
                        onChange={() => setImportStrategy('replace')}
                      />
                      <span>{t('scriptImport.replace')}</span>
                    </label>
                    <label className="import-choice">
                      <input
                        type="radio"
                        name="import-strategy"
                        className="import-choice-control"
                        checked={importStrategy === 'append'}
                        onChange={() => setImportStrategy('append')}
                      />
                      <span>{t('scriptImport.append')}</span>
                    </label>
                  </fieldset>
                )}
                <button
                  className="button button-primary"
                  type="button"
                  disabled={!importStrategy || importing}
                  onClick={() => void commitImport()}
                >
                  {t('scriptImport.commit')}
                </button>
              </section>
            )}
          </section>
        </div>
      )}
    </section>
  );
}

/** What the upload form can add: the library's own Loại axis, plus a character's own look. */
type UploadKind = StudioLibraryKind | 'character_look';

/** One thing a generation can carry as a reference, resolved to something a person can look at. */

const SLOT_UI_ORDER: ReferenceSlot['role'][] = [
  'character',
  'location',
  'product',
  'style',
  'video',
  'other',
];

/** One reference's thumbnail, or a neutral tile when this build cannot render it. */
function ReferenceThumbnail({ reference }: { reference: PickableReference }) {
  return reference.src === null ? (
    <span className="reference-thumbnail-missing" aria-hidden="true" />
  ) : reference.mediaType === 'video' ? (
    <video src={reference.src} aria-label={reference.label} preload="metadata" muted />
  ) : (
    <img src={reference.src} alt={reference.label} />
  );
}

function ReferenceCaption({ reference }: { reference: PickableReference }) {
  const { t } = useI18n();
  return (
    <>
      <span>{reference.label}</span>
      {reference.slotRole && <small>{t(`slots.role.${reference.slotRole}`)}</small>}
      {reference.slotNote && <small>{reference.slotNote}</small>}
    </>
  );
}

/**
 * Choosing what a generation carries (M06-1e §3.2).
 *
 * One component, placed on all three generation surfaces. Spec §8 says generation is one capability
 * placed three times, and the reference input is part of that capability: before this it existed on
 * one placement, so the library surface said "Không đính kèm tư liệu nào." on every confirmation and
 * the video surface had nothing to attach, which is why selecting an image hung.
 *
 * Two things it never does. It never renders an `asset_id` — the Product Owner's rule from M06-1b §4
 * is that an asset is a thing you look at, not a label you type. And it never decides whether a
 * reference is allowed: it shows what the provider's capability admits and how many, and the
 * application layer refuses independently.
 *
 * The anchor is the point of the whole surface. A character's canonical image is attached by
 * default, marked, and cannot be removed here — the Product Owner's request was to change the
 * clothes without changing the face, and the anchor is which of several references is the face.
 */
export function ReferencePicker({
  anchor,
  automatic,
  available,
  selectedKeys,
  detachedKeys,
  limit,
  onToggle,
  onDetachToggle,
  onUpload,
  uploading,
  acceptsVideo = true,
  acceptsImages = true,
  showAttachmentCount = true,
}: {
  anchor?: PickableReference | undefined;
  automatic: readonly AttachedReference[];
  available: readonly PickableReference[];
  selectedKeys: readonly string[];
  /** Automatic attachments this generation is not carrying, still listed so they can come back. */
  detachedKeys: readonly string[];
  limit: number | null;
  onToggle: (key: string) => void;
  onDetachToggle: (key: string) => void;
  onUpload: (file: File) => void;
  uploading: boolean;
  acceptsVideo?: boolean;
  acceptsImages?: boolean;
  showAttachmentCount?: boolean;
}) {
  const { t } = useI18n();
  const attachedCount =
    (anchor ? 1 : 0) +
    automatic.filter((item) => !detachedKeys.includes(item.key)).length +
    available.filter((item) => selectedKeys.includes(item.key)).length;
  return (
    <section className="reference-picker">
      <header>
        <strong>{t('references.title')}</strong>
        {showAttachmentCount && (
          <small>
            {limit === null
              ? t('references.countUnknownLimit', { count: attachedCount })
              : t('references.count', { count: attachedCount, limit })}
          </small>
        )}
      </header>
      <div className="reference-strip">
        {anchor && (
          <figure className="reference-chip reference-anchor">
            <ReferenceThumbnail reference={anchor} />
            <figcaption>
              <span>{anchor.label}</span>
              <small>
                {t(anchor.mediaType === 'video' ? 'library.mediaVideo' : 'library.mediaImage')}
              </small>
              <small>{t('references.anchor')}</small>
              {/* The one attachment with no control, and the reason is on the surface rather than
                  only in a decision record: the anchor is the face that must survive, and a
                  generation that dropped it is a different generation (D-138, M06-1g §2). */}
              <small className="reference-required">{t('references.anchorRequired')}</small>
            </figcaption>
          </figure>
        )}
        {automatic.map((item) => {
          const detached = detachedKeys.includes(item.key);
          return (
            <figure
              className={`reference-chip reference-automatic ${detached ? 'reference-detached' : ''}`}
              key={item.key}
            >
              <ReferenceThumbnail reference={item} />
              <figcaption>
                <span>{item.label}</span>
                <small>
                  {t(item.mediaType === 'video' ? 'library.mediaVideo' : 'library.mediaImage')}
                </small>
                {/* Where it came from, not merely that it came from somewhere. A person choosing
                    what to remove has to be able to tell the storyboard frame from a character. */}
                <small>{t(`references.origin.${item.origin}` as MessageKey)}</small>
                <button
                  className="button button-quiet reference-detach"
                  type="button"
                  onClick={() => onDetachToggle(item.key)}
                >
                  {t(detached ? 'references.attach' : 'references.detach')}
                </button>
              </figcaption>
            </figure>
          );
        })}
      </div>
      {available.length === 0 ? (
        <p className="field-note">{t('references.libraryEmpty')}</p>
      ) : (
        <div className="reference-strip reference-choices">
          {available.map((item) => {
            const selected = selectedKeys.includes(item.key);
            return (
              <label className={`reference-chip ${selected ? 'selected' : ''}`} key={item.key}>
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={() => onToggle(item.key)}
                  aria-label={item.label}
                />
                <ReferenceThumbnail reference={item} />
                <figcaption>
                  <span>{item.label}</span>
                  <small>
                    {t(item.mediaType === 'video' ? 'library.mediaVideo' : 'library.mediaImage')}
                  </small>
                </figcaption>
              </label>
            );
          })}
        </div>
      )}
      <label className="reference-upload">
        {t('references.upload')}
        <input
          type="file"
          accept={[
            ...(acceptsImages ? ['image/png', 'image/jpeg', 'image/webp'] : []),
            ...(acceptsVideo ? ['video/mp4', 'video/webm'] : []),
          ].join(',')}
          disabled={uploading}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) onUpload(file);
          }}
        />
      </label>
    </section>
  );
}

type StudioGenerationTarget =
  | {
      kind: 'storyboard' | 'content_result';
      projectId: string;
      contentId: string;
      sceneOrder: number;
      /**
       * M06-2c1. The shot, named for every shot of an explicit scene (the primary included) and
       * omitted for an implicit scene; with it, the content revision the request was built from.
       * Declared last, so a target without them serializes exactly as before.
       */
      shotId?: string;
      expectedShotContentRevision?: number;
    }
  | { kind: 'character_look'; projectId: string; characterId: string }
  | { kind: 'library'; projectId: string };

function ReferenceSlotsEditor({
  slots,
  sources,
  references: attached,
  capability,
  requirements,
  frame,
  frameAttached,
  video,
  pickerRole,
  picker,
  onPick,
  onClosePicker,
  onRemove,
  onNote,
  onFrameToggle,
  onOpenStoryboard,
}: {
  slots: readonly ReferenceSlot[];
  sources: readonly PickableReference[];
  references: readonly GenerationReferenceIntent[];
  capability: ProviderCapabilityView['capabilities'][number] | undefined;
  requirements: readonly SceneRequirement[];
  frame: AttachedReference | undefined;
  frameAttached: boolean;
  video: boolean;
  pickerRole: ReferenceSlot['role'] | undefined;
  picker: ReactNode;
  onPick: (role: ReferenceSlot['role']) => void;
  onClosePicker: () => void;
  onRemove: (key: string) => void;
  onNote: (key: string, value: string) => void;
  onFrameToggle: () => void;
  onOpenStoryboard: (() => void) | undefined;
}) {
  const { t } = useI18n();
  const acceptsVideo = (capability?.referenceMediaInputs ?? []).some(
    (item) => item.mediaType === 'video' && item.maxCount > 0,
  );
  const roleLabel = (role: ReferenceSlot['role'] | 'start_frame') => t(`slots.role.${role}`);
  const thumbnail = (slot: ReferenceSlot) => {
    const item = sources.find((item) => item.key === slot.key);
    return (
      <figure className="reference-chip" key={slot.key}>
        {item ? <ReferenceThumbnail reference={item} /> : <span>{t('slots.stale')}</span>}
        <figcaption>
          <span>{item?.label ?? t('slots.stale')}</span>
          <button
            type="button"
            aria-label={t('slots.remove', {
              label: item?.label ?? t('slots.stale'),
              role: roleLabel(slot.role),
            })}
            onClick={() => onRemove(slot.key)}
          >
            ×
          </button>
          {slot.role === 'other' && (
            <label>
              {t('slots.note')}
              <input
                maxLength={200}
                value={slot.note ?? ''}
                onChange={(event) => onNote(slot.key, event.target.value)}
              />
            </label>
          )}
        </figcaption>
      </figure>
    );
  };
  return (
    <section className="reference-slots" aria-label={t('slots.title')}>
      <p className="mono slot-capacity">
        {['image', 'video']
          .filter(
            (media) =>
              media === 'image' ||
              acceptsVideo ||
              attached.some((item) => item.mediaType === 'video'),
          )
          .map((media) => {
            const count = attached.filter((item) => item.mediaType === media).length;
            const quota = capability?.referenceMediaInputs?.find(
              (item) => item.mediaType === media,
            )?.maxCount;
            return (
              t(media === 'image' ? 'production.imageView' : 'library.mediaVideo') +
              ' ' +
              String(count) +
              (quota === undefined ? '' : '/' + String(quota))
            );
          })
          .join(' · ')}
      </p>
      {video && (
        <fieldset className="reference-slot-group" aria-label={roleLabel('start_frame')}>
          <legend>{roleLabel('start_frame')}</legend>
          {frame && frameAttached ? (
            <figure className="reference-chip">
              <ReferenceThumbnail reference={frame} />
              <figcaption>
                <span>{frame.label}</span>
                <button type="button" aria-label={t('slots.removeFrame')} onClick={onFrameToggle}>
                  ×
                </button>
              </figcaption>
            </figure>
          ) : (
            <p className="field-note">{t('slots.empty')}</p>
          )}
          {frame && !frameAttached && (
            <button type="button" onClick={onFrameToggle}>
              {t('slots.attachFrame')}
            </button>
          )}
          {onOpenStoryboard && (
            <button type="button" className="back-link" onClick={onOpenStoryboard}>
              {t('production.openStoryboard')}
            </button>
          )}
        </fieldset>
      )}
      {SLOT_UI_ORDER.filter((role) => role !== 'video' || acceptsVideo).map((role) => (
        <fieldset className="reference-slot-group" key={role} aria-label={roleLabel(role)}>
          <legend>{roleLabel(role)}</legend>
          {(role === 'character' || role === 'location') && (
            <small>{t(role === 'character' ? 'slots.characterHelp' : 'slots.locationHelp')}</small>
          )}
          {requirements
            .filter(
              (item) => !item.resolvedReferenceId && REQUIREMENT_SLOT_ROLE[item.type] === role,
            )
            .map((item) => (
              <p className="field-note" key={item.order}>
                {t('slots.expected', { label: item.label || item.description || item.type })}
              </p>
            ))}
          <div className="reference-strip">
            {slots.filter((slot) => slot.role === role).map(thumbnail)}
            {slots.every((slot) => slot.role !== role) && (
              <span className="field-note">{t('slots.empty')}</span>
            )}
            <button
              type="button"
              className="reference-slot-add"
              aria-label={t('slots.add', { role: roleLabel(role) })}
              onClick={() => onPick(role)}
            >
              +
            </button>
          </div>
        </fieldset>
      ))}
      {!acceptsVideo && slots.some((slot) => slot.role === 'video') && (
        <fieldset className="reference-slot-group" aria-label={t('slots.incompatible')}>
          <legend>{t('slots.incompatible')}</legend>
          {slots.filter((slot) => slot.role === 'video').map(thumbnail)}
        </fieldset>
      )}
      {pickerRole && (
        <section
          className="slot-picker"
          aria-label={t('slots.picker', { role: roleLabel(pickerRole) })}
        >
          <button type="button" onClick={onClosePicker}>
            {t('slots.closePicker')}
          </button>
          {picker}
        </section>
      )}
    </section>
  );
}

/**
 * Which library kinds answer which kind of scene requirement (M06-1f §5).
 *
 * An empty list means the requirement's type does not correspond to a library kind — a `style` or
 * an `other` can be answered by anything — so the picker offers the whole library rather than
 * nothing. It never offers a narrower set than the requirement's own type implies.
 */
const requirementLibraryKinds: Record<StudioReferenceRequirementType, StudioLibraryKind[]> = {
  character_look: ['character'],
  product: ['product'],
  location: ['location'],
  style: [],
  other: [],
};

/**
 * The control that answers a scene's reference requirement (M06-1f §5).
 *
 * M06-1c §7.4 made the requirement durable and left it unanswerable: the video surface rendered
 * *Trang phục đi biển · chưa có tư liệu* as a chip a person could read and not act on, and the
 * generation it gates could never become possible. So the chip is the control, and this is what it
 * opens.
 *
 * Two routes, the same two as everywhere else: choose something the project's library already holds,
 * or upload. Either way it resolves the requirement and attaches the reference in one action — the
 * requirement's whole point is that a generation needs this thing, so answering it and attaching it
 * are not two decisions.
 *
 * Only library entries that carry a KOC reference are offered, because a requirement is answered by
 * a reference identity — with its own revision and hash — and not by a loose asset.
 */
function ReferenceRequirementResolver({
  client,
  projectId,
  contentId,
  sceneOrder,
  requirement,
  libraryItems,
  references,
  onResolved,
  onClose,
}: {
  client: StudioBrowserClient;
  projectId: string;
  contentId: string;
  sceneOrder: number;
  requirement: SceneRequirement;
  libraryItems: readonly StudioProjectLibraryAssetView[];
  references: readonly KocReferenceView[];
  onResolved: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [busy, setBusy] = useState(false);
  const kinds = requirementLibraryKinds[requirement.type];
  const offered = pickableProjectReferences(
    libraryItems.filter(
      (item) =>
        item.referenceId !== null &&
        (kinds.length === 0 || kinds.includes(item.kind as StudioLibraryKind)),
    ),
    references,
    client,
  );
  const resolve = async (referenceId: string) => {
    setBusy(true);
    const updated = await errors.capture(
      () =>
        client.studioSceneReferenceRequirementResolve({
          contentId,
          sceneOrder,
          requirementOrder: requirement.order,
          referenceId,
        }),
      { project: projectId, scene: String(sceneOrder) },
    );
    if (updated) await errors.capture(onResolved, { project: projectId });
    setBusy(false);
    if (updated) onClose();
  };
  return (
    <section className="requirement-resolver" aria-label={requirement.label || requirement.type}>
      <header>
        <strong>
          {t('requirement.resolveTitle', { label: requirement.label || requirement.type })}
        </strong>
        <small>{t(`requirement.type.${requirement.type}` as MessageKey)}</small>
      </header>
      {requirement.description && <p className="field-note">{requirement.description}</p>}
      {/* Said out loud: a style or an other has no library kind of its own, so this list is the
          whole library rather than a filtered one, and a person should know which they are seeing. */}
      <p className="field-note">
        {t(kinds.length === 0 ? 'requirement.filterAll' : 'requirement.filtered')}
      </p>
      {offered.length === 0 ? (
        <p className="field-note">{t('requirement.noneOffered')}</p>
      ) : (
        <div className="reference-strip reference-choices">
          {offered.map((item) => (
            <button
              className="reference-chip"
              type="button"
              key={item.key}
              disabled={busy}
              onClick={() => void resolve(item.key)}
            >
              <ReferenceThumbnail reference={item} />
              {/* A `figcaption` is only valid inside a `figure`, and this chip is a button. */}
              <span className="reference-chip-caption">
                {item.label} ·{' '}
                {t(item.mediaType === 'video' ? 'library.mediaVideo' : 'library.mediaImage')}
              </span>
            </button>
          ))}
        </div>
      )}
      <label className="reference-upload">
        {t('requirement.upload')}
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            void (async () => {
              setBusy(true);
              const uploaded = await errors.capture(
                () =>
                  client.studioProjectLibraryUploadBinary(
                    {
                      projectId,
                      label: file.name.replace(/\.[a-z0-9]+$/iu, ''),
                      // Typed from the requirement rather than guessed, so the library says what
                      // this thing is without anybody retyping it (M06-1c §7).
                      kind: kinds[0] ?? 'character',
                      mimeType: file.type,
                    },
                    file,
                  ),
                { project: projectId },
              );
              setBusy(false);
              if (uploaded?.referenceId) await resolve(uploaded.referenceId);
            })();
          }}
        />
      </label>
      <button className="button button-quiet" type="button" disabled={busy} onClick={onClose}>
        {t('common.cancel')}
      </button>
    </section>
  );
}

/**
 * What the run is waiting for, while it is still waiting (M06-1f §6's other half; M06-1g §3).
 *
 * The evidence half of §6 shipped and the durable events were written; nothing read them, so a
 * person watching a stalled attachment saw exactly what they saw on 2026-09-10 — a spinner, for up
 * to 180 seconds per reference. Four references is twelve minutes inside a 25-minute watch
 * deadline, which is to say the whole improvement was invisible until afterwards, in a directory
 * nobody should have to open to know what their own product is doing.
 *
 * Three facts and nothing else: which reference of how many, what is being waited for, and how long
 * against how long this run will actually wait. The last one is what separates a wait that is
 * progressing from one that is stuck, and it is read from the event rather than from a constant
 * here, so it is the bound the run is enforcing rather than one this file believes in.
 */
function ReferenceAttachWaitNotice({ wait }: { wait: ReferenceAttachWait }) {
  const { t } = useI18n();
  const stepName = optionalMessageKey(`attach.step.${wait.step}`);
  const seconds = Math.floor(wait.elapsedMilliseconds / 1000);
  const limit = Math.floor(wait.deadlineMilliseconds / 1000);
  return (
    <p className="attach-progress" role="status">
      <strong>
        {t('attach.waiting', {
          ordinal: Math.max(wait.ordinal, 1),
          of: Math.max(wait.of, 1),
        })}
      </strong>{' '}
      {/* The step in the person's language where this build has one, and its own name where it does
          not — a step this Studio has no copy for is still more use than "Chưa rõ". */}
      <span>{stepName === '' ? wait.step : t(stepName)}</span>{' '}
      {limit > 0 && <span className="mono">{t('attach.elapsed', { seconds, limit })}</span>}
    </p>
  );
}

/**
 * One setting chosen from a capability's own list (M06-1i §8).
 *
 * A current value the list does not contain is kept visible as an empty choice rather than silently
 * swapped for the first option, so the refusal beneath says what was asked for and why it cannot be.
 */
function SettingSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  return (
    <label>
      {label}
      <select
        value={options.includes(value) ? value : ''}
        onChange={(event) => onChange(event.target.value)}
      >
        {!options.includes(value) && <option value="">{t('generation.chooseValue')}</option>}
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Read-only freshness check against the frozen reference identities, never a replacement plan. */
export async function referenceSlotsStale(
  client: StudioBrowserClient,
  projectId: string,
  plan: SceneGenerationPlan,
): Promise<boolean> {
  if (plan.intent.references.length === 0) return false;
  const [references, library, assets] = await Promise.all([
    client.kocReferencesList({ projectId }),
    client.studioProjectLibraryList(projectId),
    client.assetsList(projectId, 100),
  ]);
  const libraryKeys = new Set(library.map((item) => item.referenceId ?? item.assetId));
  if (plan.slotLibraryKeys.some((key) => !libraryKeys.has(key))) return true;
  const missingAssets = plan.intent.references.filter(
    (reference) =>
      reference.kind === 'managed_asset' &&
      !assets.some((item) => item.id === reference.assetId && item.sha256 === reference.sha256) &&
      !library.some(
        (item) => item.assetId === reference.assetId && item.sha256 === reference.sha256,
      ),
  );
  // A frame may be older than the first page of assets. Resolve its exact opaque ID before
  // treating it as missing; pagination must never make a valid frozen frame stale.
  for (const reference of missingAssets) {
    if (reference.kind !== 'managed_asset') continue;
    const asset = await client.assetsGet(reference.assetId);
    if (asset?.projectId !== projectId || asset.sha256 !== reference.sha256) return true;
  }
  return plan.intent.references.some((reference) => {
    if (reference.kind === 'local_managed_asset')
      return !references.some(
        (item) =>
          item.id === reference.referenceId &&
          !item.archived &&
          item.revision === reference.referenceRevision &&
          item.assetSha256 === reference.sha256,
      );
    return false;
  });
}

export function defaultSlotConfiguration(
  inputs: SceneGenerationInputs,
  configuration: StudioDraftConfiguration,
): StudioDraftConfiguration {
  const plan = planSceneGeneration(inputs, configuration);
  const referenceSlots = [...plan.prefilledReferenceSlots];
  const add = (role: ReferenceSlot['role'], labels: readonly string[]) => {
    const matches = plan.referenceSlotSources.filter(
      (item) =>
        item.mediaType === 'image' && labels.some((label) => sameReferenceName(label, item.label)),
    );
    if (
      matches.length === 1 &&
      matches[0] &&
      !referenceSlots.some((slot) => slot.key === matches[0]?.key)
    )
      referenceSlots.push({ role, key: matches[0].key });
  };
  for (const hint of inputs.characterHints ?? []) add('character', [hint]);
  for (const requirement of inputs.requirements)
    if (!requirement.resolvedReferenceId)
      add(REQUIREMENT_SLOT_ROLE[requirement.type], [requirement.label, requirement.description]);
  return { ...configuration, referenceSlots };
}

/** Omni 1.2 video always carries an explicit mode; Ingredients is what the Studio shows by default. */
function explicitVideoMode(
  mediaType: 'image' | 'video',
  model: string,
  current: StudioDraftConfiguration['videoMode'],
): StudioDraftConfiguration['videoMode'] {
  return (
    current ?? (mediaType === 'video' && model === 'Omni 1.2 Flash' ? 'Ingredients' : undefined)
  );
}

function omni12ReferencesUnverified(model: string): boolean {
  return model === 'Omni 1.2 Flash';
}

/** The shape the prepared route accepts (E1 §1): video, Ingredients, ×1, exactly one Echoo image. */
function omni12PreparedRouteShape(
  plan: Pick<SceneGenerationPlan, 'settings' | 'intentReferences'>,
): boolean {
  const [only] = plan.intentReferences;
  return (
    plan.settings.mediaType === 'video' &&
    plan.settings.videoMode === 'Ingredients' &&
    plan.settings.batchCount === 1 &&
    plan.intentReferences.length === 1 &&
    only?.mediaType === 'image' &&
    only.kind !== 'provider_asset'
  );
}

function sameReferenceName(expected: string, actual: string): boolean {
  return (
    expected.trim().length > 0 && normalizeLibraryName(expected) === normalizeLibraryName(actual)
  );
}

export function requirementFilledThroughSlot(
  requirement: SceneRequirement,
  slots: readonly ReferenceSlot[],
  sources: readonly { key: string; label: string }[],
): boolean {
  return slots.some(
    (slot) =>
      slot.role === REQUIREMENT_SLOT_ROLE[requirement.type] &&
      sources.some(
        (item) =>
          item.key === slot.key &&
          [requirement.label, requirement.description].some((label) =>
            sameReferenceName(label, item.label),
          ),
      ),
  );
}

function referenceCompatibilityCopy(
  capability: ProviderCapabilityView['capabilities'][number] | undefined,
  model: string,
  reason: string,
  t: Translate,
) {
  if (omni12ReferencesUnverified(model)) return t('generation.omni12ReferencesUnverified');
  return t(
    reason === 'reference_media_type:video'
      ? 'references.videoIncompatible'
      : reason.startsWith('reference_media_count:video:')
        ? 'references.oneVideoOnly'
        : reason.startsWith('reference_media_count:image:')
          ? 'references.imageLimit'
          : 'references.mediaMixIncompatible',
    {
      model,
      limit:
        capability?.referenceMediaInputs?.find((item) => item.mediaType === 'image')?.maxCount ?? 0,
    },
  );
}

/**
 * How a generation will prove a person is present (M06-1c §6).
 *
 * Three states, decided by the core's own presence read model and never by the browser. An unlocked
 * session or a switched-off policy means no code is asked for; anything else falls back to the
 * per-action code exactly as before. The application layer refuses independently in all three
 * cases — this only decides which control to render.
 */
export function generationPresenceMode(
  presence: PresenceStateView | undefined,
): 'session' | 'not_required' | 'per_action' {
  const presencePolicy = presence?.policy;
  const presenceSession = presence?.session;
  return presencePolicy && !presencePolicy.presenceRequired
    ? 'not_required'
    : presenceSession
      ? 'session'
      : 'per_action';
}

/**
 * The refusal a preflight that cannot submit turns into, with its code (M06-1c §4).
 *
 * One mapping for the single-scene confirmation and for each scene of a multi-scene launch, so the
 * same refusal reads the same way and carries the same copyable code wherever it is raised.
 */
export function preflightRefusalError(
  preflightView: GenerationPreflightView | undefined,
  t: Translate,
): BrowserApplicationError {
  const reason = preflightView?.refusalReason ?? 'studio_request_incomplete';
  const code =
    reason === 'network_provider_policy_disabled' || reason === 'billable_action_policy_disabled'
      ? 'LIVE_POLICY_DISABLED'
      : reason === 'provider_project_not_linked'
        ? 'STUDIO_PROVIDER_LINK_REQUIRED'
        : reason.startsWith('provider_not_ready:')
          ? 'PROVIDER_NOT_READY'
          : 'PREFLIGHT_BLOCKED';
  return new BrowserApplicationError(code, false, providerGenerationRefusalCopy(reason, t));
}

/**
 * The approval request one generation needs, bound to that generation's own intent.
 *
 * The core binds one approval to one intent (`LIVE_APPROVAL_SNAPSHOT_MISMATCH`), so a multi-scene
 * launch calls this once per scene with that scene's intent — the same call the single-scene
 * confirmation makes, in the same order: the preflight's own refusal, the script preflight, then
 * the request.
 */
/** I6 recovery holds user content only while unresolved. localStorage is readable by
 * same-origin code: this is a recovery aid, not a secure store (KI-225). */
export type LiveEnqueuePayload = {
  scriptId: string;
  approvalRequestId: string;
  clientRequestId: string;
  intent: GenerationIntent;
  studioTarget?: StudioGenerationTarget;
  retry?: { ofJobId: string; snapshotDigest: string };
  /** WS-B1-GEN E2: the approved preparation pair, sent with (and only with) its own job. */
  preparation?: PreparationBinding;
};
export type PendingLiveEnqueueRecord = LiveEnqueuePayload & {
  schemaVersion: 1;
  origin: string;
  scopeDigest: string;
  targetKey: string;
  releaseEpoch: number;
  status: 'approved_pending_enqueue' | 'needs_reconciliation' | 'refused_after_ambiguous';
  ambiguousAttempts: number;
  recordedAt: string;
};
const PENDING_LIVE_PREFIX = 'echoo.pendingLiveEnqueue.v1.';
export const LIVE_OVERRIDE_LOG_KEY = 'echoo.liveEnqueueOverrides.v1';
const liveMemory = new Map<string, string>();
const liveInFlight = new Set<string>();
const liveApprovingTargets = new Set<string>();
export function assertLiveTargetAvailable(targetKey: string) {
  if (pendingLiveEnqueueStore.list(targetKey).length || liveApprovingTargets.has(targetKey))
    throw new BrowserApplicationError(
      'LIVE_ENQUEUE_UNRESOLVED',
      false,
      'An earlier request for this target must be checked first',
    );
}
const pendingEvent = 'echoo-pending-live-enqueue';
// These answers may follow a commit. Every other settled refusal clears only a clean attempt.
const MAY_HAVE_COMMITTED = new Set(['JOB_PERSISTENCE_FAILED', 'REQUEST_REJECTED']);
function liveOrigin() {
  return typeof window === 'undefined' ? 'loopback' : window.location.origin;
}
function isStudioLiveOrigin() {
  try {
    const url = new URL(liveOrigin());
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}
function liveStorage(): Storage[] {
  if (typeof window === 'undefined' || !isStudioLiveOrigin()) return [];
  const stores: Storage[] = [];
  try {
    stores.push(window.localStorage);
  } catch {
    /* Fall back to session or memory. */
  }
  try {
    stores.push(window.sessionStorage);
  } catch {
    /* Memory is still retained. */
  }
  return stores;
}
function liveHash(text: string) {
  return [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]
    .map((seed) => {
      let hash = seed;
      for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
      }
      return (hash >>> 0).toString(16).padStart(8, '0');
    })
    .join('');
}
function stableLiveJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stableLiveJson).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ':' + stableLiveJson(v))
        .join(',') +
      '}'
    );
  return JSON.stringify(value) ?? 'null';
}
export function liveEnqueueClientRequestId(approvalRequestId: string, releaseEpoch = 0) {
  return 'creq_' + liveHash('live_jobs_enqueue:' + approvalRequestId + ':' + String(releaseEpoch));
}
export function liveEnqueueTargetKey(
  payload: Pick<LiveEnqueuePayload, 'scriptId' | 'studioTarget' | 'retry'>,
) {
  if (payload.retry) return 'retry:' + payload.retry.ofJobId;
  const t = payload.studioTarget;
  return stableLiveJson(
    t?.kind === 'storyboard' || t?.kind === 'content_result'
      ? [payload.scriptId, t.kind, t.contentId, t.sceneOrder, t.shotId ?? null]
      : [
          payload.scriptId,
          t?.kind ?? null,
          t && 'characterId' in t ? t.characterId : null,
          t?.projectId ?? null,
        ],
  );
}
export function liveEnqueueScopeDigest(
  payload: Pick<
    LiveEnqueuePayload,
    'scriptId' | 'intent' | 'studioTarget' | 'retry' | 'preparation'
  >,
  origin = liveOrigin(),
) {
  const i = payload.intent;
  const intentDigest = liveHash(
    stableLiveJson({
      prompt: i.prompt,
      references: i.references,
      settings: i.settings,
      outputDelivery: i.outputDelivery,
      authorizedCreditBudget: i.authorizedCreditBudget,
    }),
  );
  return (
    'les_' +
    liveHash(
      stableLiveJson({
        v: 1,
        origin,
        scriptId: payload.scriptId,
        target: payload.studioTarget ?? null,
        intentDigest,
        retry: payload.retry ?? null,
        // Absent for every historical payload, so their digests are unchanged.
        ...(payload.preparation ? { preparation: payload.preparation } : {}),
      }),
    )
  );
}

function validReplayPreparation(value: unknown): boolean {
  if (value === undefined) return true;
  const binding = liveObject(value);
  return (
    liveKeys(binding, ['id', 'digest']) &&
    typeof binding.id === 'string' &&
    typeof binding.digest === 'string' &&
    /^[0-9a-f]{64}$/u.test(binding.digest)
  );
}
function pendingKey(r: PendingLiveEnqueueRecord) {
  return PENDING_LIVE_PREFIX + r.scopeDigest + '.' + liveHash(r.clientRequestId);
}
function changedPending() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(pendingEvent));
}
function writeLiveValue(key: string, value: string) {
  if (!isStudioLiveOrigin())
    throw new BrowserApplicationError(
      'LIVE_RECOVERY_ORIGIN_REFUSED',
      false,
      'Studio loopback origin required',
    );
  liveMemory.set(key, value);
  for (const storage of liveStorage()) {
    try {
      storage.setItem(key, value);
      return;
    } catch {
      /* next fallback */
    }
  }
}
function dropLiveValue(key: string) {
  // Remove every fallback copy; a refresh must never resurrect a resolved payload.
  for (const storage of liveStorage()) {
    try {
      storage.removeItem(key);
    } catch {
      /* Inaccessible storage remains a fail-closed residual. */
    }
  }
  liveMemory.delete(key);
  changedPending();
}
function readLiveValues(prefix: string) {
  const values = new Map<string, string>();
  const merge = (key: string, value: string) => {
    const prior = values.get(key);
    if (key.startsWith(PENDING_LIVE_PREFIX) && prior !== undefined) {
      const a = loadedLiveRecord(key, prior),
        b = loadedLiveRecord(key, value);
      // A corrupt copy must remain visible. Conservative counters survive fallback writes.
      if (!a || (b && a.ambiguousAttempts > b.ambiguousAttempts)) return;
    }
    values.set(key, value);
  };
  // Primary localStorage wins over fallback copies after a reload; memory wins in this page.
  for (const storage of [...liveStorage()].reverse()) {
    try {
      for (let n = 0; n < storage.length; n++) {
        const key = storage.key(n);
        if (key?.startsWith(prefix)) {
          const value = storage.getItem(key);
          if (value !== null) merge(key, value);
        }
      }
    } catch {
      /* retain other copies */
    }
  }
  for (const [key, value] of liveMemory) if (key.startsWith(prefix)) merge(key, value);
  return values;
}
function liveObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function liveKeys(value: Record<string, unknown>, allowed: string[]) {
  return Object.keys(value).every((k) => allowed.includes(k));
}
function validReplayIntent(value: unknown): value is GenerationIntent {
  const i = liveObject(value),
    s = liveObject(i.settings);
  if (
    !liveKeys(i, [
      'prompt',
      'references',
      'settings',
      'outputDelivery',
      'authorizedCreditBudget',
    ]) ||
    typeof i.prompt !== 'string' ||
    !Array.isArray(i.references) ||
    !Number.isFinite(i.authorizedCreditBudget) ||
    !['provider_original', 'provider_upscaled_1080p'].includes(String(i.outputDelivery)) ||
    typeof s.model !== 'string' ||
    !['image', 'video'].includes(String(s.mediaType)) ||
    !liveKeys(s, [
      'mediaType',
      'model',
      'aspectRatio',
      'batchCount',
      ...(s.mediaType === 'video' ? ['resolution', 'duration', 'videoMode'] : []),
    ]) ||
    !['16:9', '9:16', '4:3', '1:1', '3:4'].includes(String(s.aspectRatio)) ||
    ![1, 2, 3, 4].includes(Number(s.batchCount)) ||
    (s.mediaType === 'video' &&
      (!['360p', '720p'].includes(String(s.resolution)) ||
        !generationDurations.some((duration) => duration === s.duration) ||
        (s.videoMode !== undefined && s.videoMode !== 'Frames' && s.videoMode !== 'Ingredients')))
  )
    return false;
  return i.references.every((value) => {
    const r = liveObject(value);
    const shared = ['kind', 'mediaType', 'role'];
    if (!['image', 'video'].includes(String(r.mediaType)) || r.role !== 'reference') return false;
    if (r.kind === 'local_managed_asset')
      return (
        liveKeys(r, [...shared, 'referenceId', 'referenceRevision', 'sha256']) &&
        typeof r.referenceId === 'string' &&
        Number.isSafeInteger(r.referenceRevision) &&
        typeof r.sha256 === 'string'
      );
    if (r.kind === 'managed_asset')
      return (
        liveKeys(r, [...shared, 'assetId', 'sha256']) &&
        typeof r.assetId === 'string' &&
        typeof r.sha256 === 'string'
      );
    return (
      r.kind === 'provider_asset' &&
      liveKeys(r, [...shared, 'providerAssetId']) &&
      typeof r.providerAssetId === 'string'
    );
  });
}
function validReplayTarget(value: unknown) {
  if (value === undefined) return true;
  const t = liveObject(value);
  if (typeof t.projectId !== 'string') return false;
  if (t.kind === 'library') return liveKeys(t, ['kind', 'projectId']);
  if (t.kind === 'character_look')
    return liveKeys(t, ['kind', 'projectId', 'characterId']) && typeof t.characterId === 'string';
  return (
    ['storyboard', 'content_result'].includes(String(t.kind)) &&
    liveKeys(t, [
      'kind',
      'projectId',
      'contentId',
      'sceneOrder',
      'shotId',
      'expectedShotContentRevision',
    ]) &&
    typeof t.contentId === 'string' &&
    Number.isSafeInteger(t.sceneOrder) &&
    (t.shotId === undefined || typeof t.shotId === 'string') &&
    (t.expectedShotContentRevision === undefined ||
      Number.isSafeInteger(t.expectedShotContentRevision))
  );
}
function loadedLiveRecord(key: string, raw: string): PendingLiveEnqueueRecord | null {
  let r: Record<string, unknown> = {};
  try {
    r = liveObject(JSON.parse(raw));
  } catch {
    return null;
  }
  let valid = false;
  try {
    const retry = liveObject(r.retry);
    const payload = r as PendingLiveEnqueueRecord;
    valid =
      liveKeys(r, [
        'schemaVersion',
        'origin',
        'scopeDigest',
        'targetKey',
        'scriptId',
        'approvalRequestId',
        'releaseEpoch',
        'clientRequestId',
        'intent',
        'studioTarget',
        'retry',
        'preparation',
        'status',
        'ambiguousAttempts',
        'recordedAt',
      ]) &&
      r.schemaVersion === 1 &&
      r.origin === liveOrigin() &&
      typeof r.scriptId === 'string' &&
      typeof r.approvalRequestId === 'string' &&
      Number.isSafeInteger(r.releaseEpoch) &&
      Number(r.releaseEpoch) >= 0 &&
      typeof r.clientRequestId === 'string' &&
      typeof r.recordedAt === 'string' &&
      Number.isSafeInteger(r.ambiguousAttempts) &&
      Number(r.ambiguousAttempts) >= 0 &&
      ['approved_pending_enqueue', 'needs_reconciliation', 'refused_after_ambiguous'].includes(
        String(r.status),
      ) &&
      validReplayIntent(r.intent) &&
      validReplayTarget(r.studioTarget) &&
      // A Prepare-bound start keeps its binding through recovery (live 2026-11-13: it was dropped
      // as an unknown key, so the approved start could not be sent).
      validReplayPreparation(r.preparation) &&
      (r.retry === undefined ||
        (liveKeys(retry, ['ofJobId', 'snapshotDigest']) &&
          typeof retry.ofJobId === 'string' &&
          typeof retry.snapshotDigest === 'string')) &&
      r.clientRequestId ===
        liveEnqueueClientRequestId(String(r.approvalRequestId), Number(r.releaseEpoch)) &&
      r.scopeDigest === liveEnqueueScopeDigest(payload) &&
      r.targetKey === liveEnqueueTargetKey(payload) &&
      key === pendingKey(payload);
  } catch {
    valid = false;
  }
  return valid ? (r as PendingLiveEnqueueRecord) : null;
}
type LiveOverrideDecision = { acknowledgedAt: string } & (
  | { ambiguousAttempts: number; approvalRequestId: string; clientRequestId: string }
  | { key: string; reason: 'invalid_record' }
);
function appendLiveOverride(decision: LiveOverrideDecision) {
  const values = readLiveValues(LIVE_OVERRIDE_LOG_KEY);
  let log: unknown[] = [];
  try {
    const prior = JSON.parse(values.get(LIVE_OVERRIDE_LOG_KEY) ?? '[]');
    if (
      !Array.isArray(prior) ||
      !prior.every((value) => {
        const entry = liveObject(value);
        if (typeof entry.acknowledgedAt !== 'string') return false;
        if (entry.reason === 'invalid_record')
          return (
            liveKeys(entry, ['acknowledgedAt', 'key', 'reason']) &&
            typeof entry.key === 'string' &&
            entry.key.startsWith(PENDING_LIVE_PREFIX)
          );
        return (
          liveKeys(entry, [
            'acknowledgedAt',
            'ambiguousAttempts',
            'approvalRequestId',
            'clientRequestId',
          ]) &&
          Number.isSafeInteger(entry.ambiguousAttempts) &&
          Number(entry.ambiguousAttempts) > 0 &&
          typeof entry.approvalRequestId === 'string' &&
          typeof entry.clientRequestId === 'string'
        );
      })
    )
      throw Error('invalid local override log');
    log = prior;
  } catch {
    throw new BrowserApplicationError(
      'LIVE_OVERRIDE_LOG_INVALID',
      false,
      'The local override log could not be verified; the pending attempt is still blocked',
    );
  }
  // Append-only metadata, capped at 50. Neither record type contains prompt history or a server audit.
  writeLiveValue(LIVE_OVERRIDE_LOG_KEY, JSON.stringify([...log, decision].slice(-50)));
}
export type PendingLiveEntry = {
  key: string;
  targetKey: string | null;
  record: PendingLiveEnqueueRecord | null;
};
export const pendingLiveEnqueueStore = {
  list(targetKey?: string): PendingLiveEntry[] {
    const entries: PendingLiveEntry[] = [];
    for (const [key, raw] of readLiveValues(PENDING_LIVE_PREFIX)) {
      let r: Record<string, unknown> = {};
      try {
        r = liveObject(JSON.parse(raw));
      } catch {
        /* invalid record must block, never disappear */
      }
      const record = loadedLiveRecord(key, raw);
      let derived: string | null = null;
      try {
        if (typeof r.scriptId === 'string' && validReplayTarget(r.studioTarget))
          derived = liveEnqueueTargetKey(r as PendingLiveEnqueueRecord);
      } catch {
        /* unresolved unknown scope blocks globally */
      }
      const claimed = typeof r.targetKey === 'string' ? r.targetKey : null;
      const scope = record?.targetKey ?? derived ?? claimed;
      if (
        targetKey === undefined ||
        scope === null ||
        scope === targetKey ||
        (!record && claimed === targetKey)
      )
        entries.push({ key, targetKey: scope, record });
    }
    return entries;
  },
  save(record: PendingLiveEnqueueRecord) {
    writeLiveValue(pendingKey(record), JSON.stringify(record));
    changedPending();
  },
  remove(record: PendingLiveEnqueueRecord) {
    dropLiveValue(pendingKey(record));
  },
  create(payload: LiveEnqueuePayload, releaseEpoch = 0): PendingLiveEnqueueRecord {
    if (!isStudioLiveOrigin())
      throw new BrowserApplicationError(
        'LIVE_RECOVERY_ORIGIN_REFUSED',
        false,
        'Studio loopback origin required',
      );
    const detached = JSON.parse(
      JSON.stringify({
        scriptId: payload.scriptId,
        approvalRequestId: payload.approvalRequestId,
        intent: payload.intent,
        ...(payload.studioTarget ? { studioTarget: payload.studioTarget } : {}),
        ...(payload.retry ? { retry: payload.retry } : {}),
        ...(payload.preparation ? { preparation: payload.preparation } : {}),
      }),
    ) as LiveEnqueuePayload;
    if (
      !validReplayIntent(detached.intent) ||
      !validReplayTarget(detached.studioTarget) ||
      !validReplayPreparation(detached.preparation)
    )
      throw new BrowserApplicationError(
        'LIVE_ENQUEUE_RECOVERY_INVALID',
        false,
        'The replay payload is invalid',
      );
    const record: PendingLiveEnqueueRecord = {
      ...detached,
      clientRequestId: liveEnqueueClientRequestId(payload.approvalRequestId, releaseEpoch),
      schemaVersion: 1,
      origin: liveOrigin(),
      scopeDigest: liveEnqueueScopeDigest(payload),
      targetKey: liveEnqueueTargetKey(payload),
      releaseEpoch,
      status: 'approved_pending_enqueue',
      ambiguousAttempts: 0,
      recordedAt: new Date().toISOString(),
    };
    this.save(record);
    return record;
  },
  acknowledge(record: PendingLiveEnqueueRecord) {
    const current = this.list().find((e) => e.key === pendingKey(record))?.record;
    if (
      !current ||
      current.status !== 'refused_after_ambiguous' ||
      liveInFlight.has(current.clientRequestId)
    )
      return;
    record = current;
    appendLiveOverride({
      acknowledgedAt: new Date().toISOString(),
      ambiguousAttempts: record.ambiguousAttempts,
      approvalRequestId: record.approvalRequestId,
      clientRequestId: record.clientRequestId,
    });
    this.remove(record);
  },
  acknowledgeInvalid(key: string) {
    const entry = this.list().find((entry) => entry.key === key);
    if (!entry || entry.record !== null) return;
    // Corruption proves nothing about a job: only a deliberate warned override removes this key.
    appendLiveOverride({ acknowledgedAt: new Date().toISOString(), key, reason: 'invalid_record' });
    dropLiveValue(key);
  },
};
export async function replayPendingLiveEnqueue(
  liveClient: StudioLiveClient,
  record: PendingLiveEnqueueRecord,
): Promise<JobView> {
  const current = pendingLiveEnqueueStore.list().find((e) => e.key === pendingKey(record))?.record;
  if (!current)
    throw new BrowserApplicationError(
      'LIVE_ENQUEUE_RECOVERY_INVALID',
      false,
      'The unresolved payload could not be verified',
    );
  record = current;
  if (liveInFlight.has(record.clientRequestId))
    throw new BrowserApplicationError(
      'LIVE_ENQUEUE_IN_FLIGHT',
      false,
      'This request is already being sent',
    );
  liveInFlight.add(record.clientRequestId);
  const sending = { ...record, ambiguousAttempts: record.ambiguousAttempts + 1 };
  pendingLiveEnqueueStore.save(sending);
  try {
    const {
      scriptId,
      approvalRequestId,
      clientRequestId,
      intent,
      studioTarget,
      retry,
      preparation,
    } = record;
    const job = await liveClient.liveJobsEnqueue({
      scriptId,
      approvalRequestId,
      clientRequestId,
      intent,
      ...(studioTarget ? { studioTarget } : {}),
      ...(retry ? { retry } : {}),
      ...(preparation ? { preparation } : {}),
    });
    pendingLiveEnqueueStore.remove(record);
    return job;
  } catch (error) {
    if (error instanceof BrowserApplicationError && !MAY_HAVE_COMMITTED.has(error.code)) {
      const settled = {
        ...sending,
        ambiguousAttempts: sending.ambiguousAttempts - 1,
        status: 'refused_after_ambiguous' as const,
      };
      if (settled.ambiguousAttempts === 0) pendingLiveEnqueueStore.remove(record);
      else pendingLiveEnqueueStore.save(settled);
    } else pendingLiveEnqueueStore.save({ ...sending, status: 'needs_reconciliation' });
    throw error;
  } finally {
    liveInFlight.delete(record.clientRequestId);
    changedPending();
  }
}
export function usePendingLiveEntries(targetKey: string) {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const update = () => setVersion((n) => n + 1);
    window.addEventListener(pendingEvent, update);
    window.addEventListener('storage', update);
    return () => {
      window.removeEventListener(pendingEvent, update);
      window.removeEventListener('storage', update);
    };
  }, []);
  return pendingLiveEnqueueStore.list(targetKey);
}
export function PendingLiveEnqueueNotice({
  targetKey,
  liveClient,
  onResolved,
}: {
  targetKey: string;
  liveClient: StudioLiveClient;
  onResolved: (job: JobView) => Promise<void>;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const entries = usePendingLiveEntries(targetKey);
  const [confirm, setConfirm] = useState<string>();
  return (
    <>
      {entries.map(({ key, record }) => (
        <section key={key} className="confirmation-panel" aria-label={t('generation.pendingTitle')}>
          <p role="status">
            {t(
              !record
                ? 'generation.pendingInvalid'
                : record.status === 'refused_after_ambiguous'
                  ? 'generation.pendingAmbiguousRefusal'
                  : 'generation.pendingNotice',
            )}
          </p>
          {record && <p className="mono">{record.approvalRequestId}</p>}
          {record && record.status !== 'refused_after_ambiguous' && (
            <button
              type="button"
              disabled={liveInFlight.has(record.clientRequestId)}
              onClick={() =>
                void errors.capture(async () => {
                  const job = await replayPendingLiveEnqueue(liveClient, record);
                  await onResolved(job);
                }, {})
              }
            >
              {t('generation.pendingReplay')}
            </button>
          )}
          {(!record || record.status === 'refused_after_ambiguous') &&
            (confirm !== key ? (
              <button type="button" className="button button-quiet" onClick={() => setConfirm(key)}>
                {t('generation.pendingOverride')}
              </button>
            ) : (
              <div role="alert">
                <p>{t('generation.pendingOverrideWarning')}</p>
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() =>
                    void errors.capture(async () => {
                      if (record) pendingLiveEnqueueStore.acknowledge(record);
                      else pendingLiveEnqueueStore.acknowledgeInvalid(key);
                      setConfirm(undefined);
                    }, {})
                  }
                >
                  {t('generation.pendingOverrideConfirm')}
                </button>
                <button type="button" onClick={() => setConfirm(undefined)}>
                  {t('confirm.cancel')}
                </button>
              </div>
            ))}
        </section>
      ))}
    </>
  );
}

export async function prepareGenerationApproval({
  client,
  script,
  intent,
  preflightView,
  t,
  target,
  preparation,
}: {
  target?: StudioGenerationTarget;
  /** The reviewed preparation; its exact quote is what the person approves. */
  preparation?: PreparedReview;
  client: StudioBrowserClient;
  script: KocScriptView;
  intent: GenerationIntent;
  preflightView: GenerationPreflightView | undefined;
  t: Translate;
}): Promise<ApprovalRequestView> {
  const targetKey = liveEnqueueTargetKey({
    scriptId: script.id,
    ...(target ? { studioTarget: target } : {}),
  });
  assertLiveTargetAvailable(targetKey);
  if (!preflightView?.canSubmit) throw preflightRefusalError(preflightView, t);
  const report = await client.preflightRun(script.id);
  if (report.verdict !== 'ready')
    throw new BrowserApplicationError('PREFLIGHT_BLOCKED', false, t('generation.preflightBlocked'));
  assertLiveTargetAvailable(targetKey);
  return client.approvalsPrepare({
    scriptId: script.id,
    kind: 'live_google_flow',
    summary: {
      scriptRevision: script.revision,
      profileRevision: report.profileRevision,
      sceneCount: script.scenes.length,
      referenceCount: intent.references.length,
      capabilityCount: report.requiredCapabilities.length,
      estimatedCredits: preparation ? preparation.exactQuote : report.estimatedCredits,
      preflightVerdict: report.verdict,
      preflightReportId: report.id,
    },
    generationIntent: intent,
    ...(preparation ? { preparation: preparation.binding } : {}),
  });
}

/** How one approval decision says a person was present (M06-1c §6). */
export type ApprovalPresence = { sessionId: string } | { proofId: string; code: string } | null;

/**
 * Approve one prepared request and enqueue its job, with that job's own client request id.
 *
 * A session names itself and carries no code; a switched-off policy sends no presence field at all,
 * and the application records that the policy — not this caller — is what made presence
 * unnecessary.
 */
export async function startApprovedGeneration({
  decisionClient,
  liveClient,
  script,
  approval,
  presence,
  intent,
  target,
  preparation,
}: {
  decisionClient: StudioDecisionClient;
  liveClient: StudioLiveClient;
  script: KocScriptView;
  approval: ApprovalRequestView;
  presence: ApprovalPresence;
  intent: GenerationIntent;
  target: StudioGenerationTarget;
  clientRequestId?: string;
  preparation?: PreparationBinding;
}): Promise<JobView> {
  const payload = {
    scriptId: script.id,
    approvalRequestId: approval.id,
    clientRequestId: liveEnqueueClientRequestId(approval.id),
    intent,
    studioTarget: target,
    ...(preparation ? { preparation } : {}),
  };
  const targetKey = liveEnqueueTargetKey(payload),
    pending = pendingLiveEnqueueStore.list(targetKey);
  if (pending.length === 1 && pending[0]?.record?.scopeDigest === liveEnqueueScopeDigest(payload))
    return replayPendingLiveEnqueue(liveClient, pending[0].record);
  assertLiveTargetAvailable(targetKey);
  liveApprovingTargets.add(targetKey);
  try {
    await decisionClient.approvalsDecide({
      requestId: approval.id,
      expectedRevision: approval.revision,
      decision: 'approve',
      note: '',
      ...(presence ? { presence } : {}),
    });
    const record = pendingLiveEnqueueStore.create(payload);
    return await replayPendingLiveEnqueue(liveClient, record);
  } finally {
    liveApprovingTargets.delete(targetKey);
  }
}

export function GenerationSurface({
  client,
  decisionClient,
  liveClient,
  project,
  content,
  script,
  mediaType,
  prompt,
  target,
  references,
  assets,
  additionalReferenceIds = [],
  managedReferenceAssetId,
  requirements = [],
  libraryItems = [],
  anchorReferenceId,
  charactersWithoutImage = [],
  sceneHasNoCharacters = false,
  characterTraits = [],
  composePrompt = false,
  jobEvents = [],
  activeGeneration,
  providers,
  status,
  presence,
  preservedConfiguration,
  launchBlockedReason = '',
  discardable = false,
  productionDetail = false,
  defaultConfiguration,
  requestedDurationSeconds,
  draftShotId,
  saveLabel,
  reviewLabel,
  onConfigurationChange,
  onDraftSaved,
  onOpenStoryboard,
  onRefresh,
}: {
  client: StudioBrowserClient;
  decisionClient: StudioDecisionClient;
  liveClient: StudioLiveClient;
  project: StudioProjectView;
  content: StudioContentView;
  script: KocScriptView;
  mediaType: 'image' | 'video';
  prompt: string;
  target: StudioGenerationTarget;
  references: KocReferenceView[];
  assets: AssetView[];
  additionalReferenceIds?: string[];
  managedReferenceAssetId?: string;
  requirements?: SceneRequirement[];
  /** This project's library, which is what the reference picker offers (M06-1e §3.2). */
  libraryItems?: StudioProjectLibraryAssetView[];
  /** The reference whose face and body must survive. Attached by default and not removable here. */
  anchorReferenceId?: string;
  /**
   * Characters this scene carries whose canonical image cannot be resolved (M06-1f §4).
   *
   * Named on the surface rather than skipped. A generation that quietly leaves a character out
   * produces somebody else, and the person has no way to tell that is what happened.
   */
  charactersWithoutImage?: string[];
  /**
   * The scene carries no character at all (M06-1h §1).
   *
   * Said on the surface because it is the difference between a generation of the character and a
   * generation of a stranger. "Debut Tiểu Hoa" produced strangers twice for exactly this reason: the
   * scene had no character assigned, the storyboard read *Đang đính kèm 0/4*, and nothing said why.
   */
  sceneHasNoCharacters?: boolean;
  /** What the scene's characters invariably look like, for the composed prompt (M06-1f §8). */
  characterTraits?: Array<{ name: string; traits: string }>;
  /**
   * Whether this surface composes and shows the prompt, or receives one already written (§8).
   *
   * A scene surface has no prompt field of its own — the scene is the source — so it is where the
   * composed text is shown and edited. The library and character-look surfaces each have their own
   * prompt box above this component, and adding a second one there would leave a person looking at
   * two fields with no way to know which is sent.
   */
  composePrompt?: boolean;
  /** Events of the jobs still moving, so this surface can say what a run is waiting for (§3). */
  jobEvents?: JobEventView[];
  /**
   * This scene's most recent generation, when it has one (M06-1g §3).
   *
   * Read from the durable scene results rather than from the job this surface happened to enqueue,
   * so a person who reloaded the page still sees what their run is doing — and still sees why it
   * stopped.
   */
  activeGeneration?: StudioGenerationResultView;
  providers: ProviderCapabilityView[];
  status?: SystemStatus;
  presence?: PresenceStateView;
  /**
   * Values a person set on this scene and has not saved, kept while they looked at another scene
   * (M06-1j2 §7). They seed the fields in place of the saved draft. Review, approval and presence are
   * never part of them: those start empty on every mount, because consent belongs to a subject.
   */
  preservedConfiguration?: StudioDraftConfiguration;
  /**
   * Why this request may not be reviewed right now, decided by the surface that owns the rule
   * (M06-2b, D7). The configuration can still be edited and saved; the review cannot open.
   */
  launchBlockedReason?: string;
  /**
   * Whether the surface offers `Bỏ thay đổi`, which puts the saved values back (M06-2c1). Nothing is
   * written: it changes the values on screen only.
   */
  discardable?: boolean;
  productionDetail?: boolean;
  defaultConfiguration?: StudioDraftConfiguration;
  requestedDurationSeconds?: number;
  /** The non-primary shot whose storyboard draft this surface reads and saves (M06-2b). */
  draftShotId?: string;
  /** The save and review actions' words, where the surface hosting this names them (M06-2c1). */
  saveLabel?: string;
  reviewLabel?: string;
  /** Told the current values and whether they differ from what is saved. */
  onConfigurationChange?: (configuration: StudioDraftConfiguration, dirty: boolean) => void;
  onDraftSaved?: (draft: StudioGenerationDraft) => void;
  onOpenStoryboard?: () => void;
  onRefresh: () => Promise<void>;
}) {
  const { locale, t } = useI18n();
  const errors = useStudioErrors();
  // The frame shape this content item was created for. There is no fallback: a content item that
  // does not say what shape it is cannot be checked against a provider that does, and guessing one
  // is how a request gets sent in a shape nobody asked for (M06-1f §7).
  const [initialDefaults] = useState(
    () => defaultConfiguration ?? defaultDraftConfiguration(content, providers, mediaType),
  );
  const seededConfiguration = preservedConfiguration ?? initialDefaults;
  const contentAspect = content.defaultFormat?.aspect ?? '';
  // Every setting below is chosen from the provider's own capability for this media type, starting
  // from the content item's format. A value the capability does not list is shown as unsupported
  // and refused; it is never replaced by a literal (M06-1i §8, spec §9.1).
  const [aspectChoice, setAspectChoice] = useState(seededConfiguration?.aspect ?? contentAspect);
  const [resolution, setResolution] = useState(
    seededConfiguration?.resolution ?? content.defaultFormat?.resolution ?? '',
  );
  const [duration, setDuration] = useState(
    seededConfiguration?.duration ?? content.defaultFormat?.duration ?? '',
  );
  const [videoMode, setVideoMode] = useState<StudioDraftConfiguration['videoMode']>(
    seededConfiguration
      ? seededConfiguration.videoMode
      : mediaType === 'video'
        ? 'Ingredients'
        : undefined,
  );
  // A content item that does not say what shape it is still gets a surface; it is the request that
  // is refused, below, with a reason naming the missing format rather than a provider that is
  // present and willing.
  // The content/profile aspect seeds the field; it does not remove providers from the picker.
  // The exact chosen request is checked against the chosen provider below, so an unsupported saved
  // default remains visible and repairable instead of being silently coerced or hiding the surface.
  const compatible = generationCompatibleProviders(providers, mediaType);
  const [providerId, setProviderId] = useState(
    seededConfiguration?.providerId ?? compatible[0]?.id ?? '',
  );
  const mediaCapabilities = providerMediaCapabilities(
    compatible.find((item) => item.id === providerId),
    mediaType,
  );
  const [model, setModel] = useState(
    seededConfiguration?.model ?? mediaCapabilities[0]?.models[0] ?? '',
  );
  const [batchCount, setBatchCount] = useState(seededConfiguration?.batchCount ?? 1);
  const [budget, setBudget] = useState(
    seededConfiguration?.budget ?? DEFAULT_GENERATION_SPEND_CEILING_CREDITS,
  );
  const [pickedReferenceKeys, setPickedReferenceKeys] = useState<string[]>(
    seededConfiguration?.pickedReferenceKeys ?? [],
  );
  const [referenceSlots, setReferenceSlots] = useState(seededConfiguration?.referenceSlots);
  const [pickerRole, setPickerRole] = useState<ReferenceSlot['role']>();
  /**
   * Automatic attachments a person has taken off this generation (M06-1g §2).
   *
   * Local to the surface and deliberately not durable: it says what *this* request carries, not
   * what the scene is. Removing a character from the scene, or clearing its storyboard frame, are
   * different decisions with their own places, and neither should happen because somebody trimmed
   * one generation to fit under a provider's limit.
   */
  const [detachedKeys, setDetachedKeys] = useState<string[]>(
    seededConfiguration?.detachedKeys ?? [],
  );
  const [uploadingReference, setUploadingReference] = useState(false);
  // Undefined means "nobody has edited it", which is what lets the proposal follow the attachments
  // while a person who has typed keeps exactly what they typed (M06-1f §8).
  const [editedPrompt, setEditedPrompt] = useState<string | undefined>(
    seededConfiguration?.promptOverride ?? undefined,
  );
  const [promptSource, setPromptSource] = useState<PromptSource | undefined>(
    seededConfiguration?.promptSource,
  );
  const [directorPromptContext, setDirectorPromptContext] = useState<string>();
  const [directorFilledPrompt, setDirectorFilledPrompt] = useState<string>();
  const directorPanelRef = useRef<HTMLDivElement>(null);
  const promptContext = (generationDuration: string) =>
    JSON.stringify([
      target,
      model,
      videoMode ?? 'Ingredients',
      generationDuration,
      references.map((r) => [r.id, r.revision, r.orchestratorVisibility, r.archived]),
      referenceSlots,
      pickedReferenceKeys,
      detachedKeys,
    ]);
  const referenceContext = promptContext(duration);
  const directorPromptStale =
    directorPromptContext !== undefined && directorPromptContext !== referenceContext;
  const stalePromptReason = directorPromptStale ? t('directorShot.stalePromptWarning') : '';
  const safeEditedPrompt = directorPromptOverride(
    editedPrompt,
    directorPromptContext,
    referenceContext,
  );
  const [resolvingRequirement, setResolvingRequirement] = useState<number>();
  const [review, setReview] = useState(false);
  const reviewSequence = useRef(0);
  const [preflightView, setPreflightView] = useState<GenerationPreflightView>();
  const [busy, setBusy] = useState(false);
  const [approval, setApproval] = useState<ApprovalRequestView>();
  const [proofId, setProofId] = useState('');
  const [presenceCode, setPresenceCode] = useState('');
  const [job, setJob] = useState<JobView>();
  // The reviewed preparation behind the open review, if this is the prepared Omni route.
  const [preparedReview, setPreparedReview] = useState<PreparedReview>();

  const draftTarget =
    target.kind === 'storyboard' || target.kind === 'content_result' ? target : null;
  // The draft key names a non-primary shot by its id (M06-2b routing): the primary's and the
  // implicit shot's draft is the scene row, read by the scene key exactly as before shots existed.
  const draftShot = draftShotId === undefined ? {} : { shotId: draftShotId };
  const draftIdentity = draftTarget
    ? [draftTarget.contentId, draftTarget.sceneOrder, draftTarget.kind, draftShotId ?? ''].join(':')
    : '';
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [draftRevision, setDraftRevision] = useState(0);
  const [savedConfiguration, setSavedConfiguration] = useState('');
  const [savedAt, setSavedAt] = useState('');
  const configuration: StudioDraftConfiguration = {
    providerId,
    model,
    aspect: aspectChoice,
    resolution,
    duration,
    ...(videoMode === undefined ? {} : { videoMode }),
    batchCount,
    budget,
    promptOverride: safeEditedPrompt ?? null,
    ...(promptSource && safeEditedPrompt !== undefined ? { promptSource } : {}),
    pickedReferenceKeys,
    detachedKeys,
    ...(referenceSlots === undefined ? {} : { referenceSlots }),
  };
  const configurationText = draftConfigurationJson(configuration);
  const initialConfiguration = useRef(draftConfigurationJson(initialDefaults));
  const hasPreservedValues = useRef(preservedConfiguration !== undefined);
  const [configurationChanged, setConfigurationChanged] = useState(false);
  const boundInput = JSON.stringify([
    script.id,
    script.revision,
    project.profileRevision,
    references.map((reference) => [reference.id, reference.revision, reference.archived]),
    libraryItems.map((item) => [item.referenceId, item.assetId, item.sha256]),
    // M06-2c1. The shot content the request is built from: an edit of the shot closes the review.
    draftTarget?.expectedShotContentRevision ?? null,
  ]);
  const previousBoundInput = useRef(boundInput);
  useEffect(() => {
    if (previousBoundInput.current === boundInput) return;
    previousBoundInput.current = boundInput;
    reviewSequence.current += 1;
    setConfigurationChanged(true);
    setReview(false);
    setPreflightView(undefined);
    setApproval(undefined);
    setProofId('');
    setPresenceCode('');
    setJob(undefined);
  }, [boundInput]);
  useEffect(() => {
    let disposed = false;
    if (!draftTarget) {
      setDraftLoaded(true);
      return;
    }
    setDraftLoaded(false);
    void errors
      .capture(
        () =>
          client.studioGenerationDraftGet({
            contentId: draftTarget.contentId,
            sceneOrder: draftTarget.sceneOrder,
            targetKind: draftTarget.kind,
            ...draftShot,
          }),
        { project: project.projectId },
      )
      .then((draft) => {
        if (disposed || draft === undefined) return;
        if (draft) {
          const value = draft.configuration;
          // Unsaved values a person carried back to this scene win over the saved draft; the draft
          // still decides what "saved" means, so they read as unsaved changes (M06-1j2 §7).
          if (!hasPreservedValues.current) {
            setProviderId(value.providerId);
            setModel(value.model);
            setAspectChoice(value.aspect);
            setResolution(value.resolution);
            setDuration(value.duration);
            // A draft saved before video modes existed shows Ingredients; holding it explicitly
            // makes that visible choice the saved one on the next Lưu (production mode).
            setVideoMode(explicitVideoMode(mediaType, value.model, value.videoMode));
            setBatchCount(value.batchCount);
            setBudget(value.budget);
            setEditedPrompt(value.promptOverride ?? undefined);
            setPromptSource(value.promptSource);
            setPickedReferenceKeys(value.pickedReferenceKeys);
            setDetachedKeys(value.detachedKeys);
            setReferenceSlots(value.referenceSlots);
          }
          setDraftRevision(draft.revision);
          setSavedConfiguration(draftConfigurationJson(value));
          setSavedAt(draft.updatedAt);
        } else {
          setDraftRevision(0);
          setSavedConfiguration(initialConfiguration.current);
          setSavedAt('');
        }
        setReview(false);
        setPreflightView(undefined);
        setApproval(undefined);
        setProofId('');
        setPresenceCode('');
        setDraftLoaded(true);
      });
    return () => {
      disposed = true;
    };
    // The identity owns the request; configuration edits must never reload a draft over typing.
  }, [client, draftIdentity]);
  /** `change` saves one explicit value the person accepted (e.g. Flow's derived length). */
  const saveDraft = async (change?: Pick<StudioDraftConfiguration, 'duration'>) => {
    if (!draftTarget) return;
    const saved = await errors.capture(
      () =>
        client.studioGenerationDraftSave({
          contentId: draftTarget.contentId,
          sceneOrder: draftTarget.sceneOrder,
          targetKind: draftTarget.kind,
          ...draftShot,
          expectedRevision: draftRevision,
          configuration: change ? { ...configuration, ...change } : configuration,
        }),
      { project: project.projectId },
    );
    if (saved && change) setDuration(saved.configuration.duration);
    if (saved) {
      setEditedPrompt(saved.configuration.promptOverride ?? undefined);
      setDraftRevision(saved.revision);
      setSavedConfiguration(draftConfigurationJson(saved.configuration));
      setSavedAt(saved.updatedAt);
      onDraftSaved?.(saved);
    }
    return saved;
  };
  const dirty = draftLoaded && configurationText !== savedConfiguration;
  /** `Bỏ thay đổi`: the saved values, back on screen. Nothing is written. */
  const discardChanges = () => {
    if (!savedConfiguration) return;
    const value = JSON.parse(savedConfiguration) as StudioDraftConfiguration;
    invalidateReview();
    setProviderId(value.providerId);
    setModel(value.model);
    setAspectChoice(value.aspect);
    setResolution(value.resolution);
    setDuration(value.duration);
    setVideoMode(value.videoMode);
    setBatchCount(value.batchCount);
    setBudget(value.budget);
    setEditedPrompt(value.promptOverride ?? undefined);
    setPromptSource(value.promptSource);
    setPickedReferenceKeys(value.pickedReferenceKeys);
    setDetachedKeys(value.detachedKeys);
    setReferenceSlots(value.referenceSlots);
  };
  useEffect(() => {
    if (draftLoaded) onConfigurationChange?.(configuration, dirty);
    // Reported when the values or their saved state change, never on every render.
  }, [draftLoaded, configurationText, dirty]);

  // One plan for the values on screen. The multi-scene launch calls the same function with the saved
  // draft, so there is no second way to compute the references, the prompt or the settings
  // (MULTI-SCENE-LAUNCH-01 §2.1).
  const generationInputs: SceneGenerationInputs = {
    client,
    mediaType,
    prompt,
    composePrompt,
    scriptReferenceIds: script.referenceIds,
    references,
    assets,
    additionalReferenceIds,
    ...(managedReferenceAssetId === undefined ? {} : { managedReferenceAssetId }),
    requirements,
    libraryItems,
    ...(anchorReferenceId === undefined ? {} : { anchorReferenceId }),
    characterTraits,
    providers,
    storyboardFrameLabel: t('generation.storyboardAttached'),
  };
  const generationPlan = planSceneGeneration(generationInputs, configuration);
  const referenceTrim =
    dirty &&
    savedConfiguration !== '' &&
    draftOnlyRemovesReferences(
      generationInputs,
      JSON.parse(savedConfiguration) as StudioDraftConfiguration,
      configuration,
    );
  const {
    provider,
    selectedCapability,
    modelUnavailable,
    aspectRatio,
    anchorReference,
    providerAutomaticReferences,
    managedAsset,
    pickable,
    intentReferences,
    referenceCompatibility,
    referencesSupported,
    referenceLimit,
    aspectSupported,
    videoSettings,
    resolutionSupported,
    durationSupported,
    settings,
    confirmationReferences,
    prefilledReferenceSlots,
    referenceSlotSources,
    composedPrompt,
    effectivePrompt,
    intent,
    canReview,
    refusals,
  } = generationPlan;
  // The provider's default for this media type — its first model in capability order — which is
  // also what a new draft starts on. Never a model named here.
  const defaultModel = mediaCapabilities[0]?.models[0] ?? '';
  const omniReferenceNote =
    mediaType === 'video' && intentReferences.length > 0 && omni12ReferencesUnverified(model);
  // The one prepared route (E1 §1): a saved Omni 1.2 Flash / Ingredients / ×1 content-result draft
  // with exactly one managed image. Everything else keeps KI-340's explanation and manual choices.
  const [singleReference] = intent.references;
  const preparationRoute =
    omniReferenceNote &&
    target.kind === 'content_result' &&
    intent.settings.mediaType === 'video' &&
    intent.settings.videoMode === 'Ingredients' &&
    intent.settings.batchCount === 1 &&
    intent.references.length === 1 &&
    singleReference?.mediaType === 'image' &&
    singleReference.kind !== 'provider_asset' &&
    typeof client.studioGenerationPreparationRequest === 'function';
  const intentCanonical = preparationRoute ? canonicalGenerationIntent(intent) : '';
  const [intentDigest, setIntentDigest] = useState<{ text: string; digest: string }>();
  useEffect(() => {
    if (!intentCanonical || typeof crypto === 'undefined' || !crypto.subtle) return;
    let current = true;
    void crypto.subtle
      .digest('SHA-256', new TextEncoder().encode(intentCanonical))
      .then((buffer) => {
        if (!current) return;
        const digest = [...new Uint8Array(buffer)]
          .map((byte) => byte.toString(16).padStart(2, '0'))
          .join('');
        setIntentDigest({ text: intentCanonical, digest });
      });
    return () => {
      current = false;
    };
  }, [intentCanonical]);
  // Only the saved draft can be prepared: unsaved edits first need Lưu cấu hình.
  const preparationRequest: Omit<PreparationRequest, 'clientRequestId'> | null =
    preparationRoute &&
    target.kind === 'content_result' &&
    draftLoaded &&
    !dirty &&
    draftRevision > 0 &&
    project.profileRevision !== undefined &&
    intentDigest?.text === intentCanonical
      ? {
          expectedIntentDigest: intentDigest.digest,
          target: {
            projectId: project.projectId,
            contentId: target.contentId,
            scriptId: script.id,
            sceneOrder: target.sceneOrder,
            kind: 'content_result',
            shot:
              target.shotId === undefined || target.expectedShotContentRevision === undefined
                ? { kind: 'implicit' }
                : {
                    kind: 'explicit',
                    shotId: target.shotId,
                    contentRevision: target.expectedShotContentRevision,
                  },
            contentRevision: content.revision,
            scriptRevision: script.revision,
            profileRevision: project.profileRevision,
            draftRevision,
          },
        }
      : null;
  const reviewPrepared = async (review: PreparedReview) => {
    if (pendingAttempts.length || unresolvedGeneration || liveActionBusy.current) return;
    const sequence = reviewSequence.current;
    setBusy(true);
    const next = await errors.capture(
      () =>
        client.studioGenerationPreflight({
          projectId: project.projectId,
          providerId,
          request: settings,
          authorizedBudget: intent.authorizedCreditBudget,
        }),
      { project: project.projectId, provider: providerId },
    );
    if (next && sequence === reviewSequence.current) {
      setPreparedReview(review);
      setPreflightView(next);
      setReview(true);
      setApproval(undefined);
      setProofId('');
      setConfigurationChanged(false);
    }
    setBusy(false);
  };
  // What this scene's run is doing, read from its own durable events (M06-1g §3). `Date.now()` is
  // read at render, and the App's four-second poll is what moves it: the elapsed number advances
  // because new state arrived, never because a timer in this component decided it should.
  const watchedJobId =
    activeGeneration && projectStudioJob(activeGeneration).moving ? activeGeneration.jobId : '';
  const attachWait = watchedJobId ? referenceAttachWait(jobEvents, watchedJobId, Date.now()) : null;
  // Requirements belong to a scene, so resolving one is only meaningful on a scene surface. The
  // library and character-look surfaces carry none and this stays undefined there.
  const sceneTarget =
    target.kind === 'storyboard' || target.kind === 'content_result' ? target : undefined;
  const policyEnabled = Boolean(status?.networkProvidersEnabled && status.billableActionsEnabled);
  const pendingTargetKey = liveEnqueueTargetKey({ scriptId: script.id, studioTarget: target });
  const pendingAttempts = usePendingLiveEntries(pendingTargetKey);
  // A job that stopped without a confirmed outcome (manual review, or a failure whose provider
  // request may still have run) locks the shot so nothing spends twice by accident. The person who
  // has checked Flow can lift that lock for this one job; the job itself stays as it ended.
  const unlockStorageKey = 'echoo.review-unlock:' + project.projectId + ':' + draftIdentity;
  const [unlockedJobId, setUnlockedJobId] = useState(() => {
    try {
      return localStorage.getItem(unlockStorageKey) ?? '';
    } catch {
      return '';
    }
  });
  useEffect(() => {
    try {
      setUnlockedJobId(localStorage.getItem(unlockStorageKey) ?? '');
    } catch {
      setUnlockedJobId('');
    }
  }, [unlockStorageKey]);
  const [unlockConfirming, setUnlockConfirming] = useState(false);
  const unlockableGeneration = Boolean(
    activeGeneration &&
    activeGeneration.terminal &&
    ['uncertain', 'manual_review'].includes(activeGeneration.state),
  );
  const unresolvedGeneration =
    activeGeneration &&
    !(unlockableGeneration && unlockedJobId === activeGeneration.jobId) &&
    (activeGeneration.terminal === false ||
      [
        'queued',
        'running',
        'interrupted',
        'waiting_for_user',
        'uncertain',
        'reconciling',
        'manual_review',
      ].includes(activeGeneration.state));
  const liveActionBusy = useRef(false);

  const invalidateReview = () => {
    reviewSequence.current += 1;
    setPreparedReview(undefined);
    setReview(false);
    setPreflightView(undefined);
    setApproval(undefined);
    setProofId('');
    setPresenceCode('');
    setJob(undefined);
  };
  // A review describes saved content. Once the content it was built from has unsaved edits it no
  // longer describes what would be sent, so it closes (D7).
  useEffect(() => {
    if (launchBlockedReason !== '') {
      setReview(false);
      setPreflightView(undefined);
      setApproval(undefined);
      setProofId('');
      setPresenceCode('');
    }
  }, [launchBlockedReason]);

  const reviewRequest = async () => {
    if (pendingAttempts.length || unresolvedGeneration || liveActionBusy.current) return;
    if (directorPromptStale) return;
    if (draftTarget && !draftLoaded) return;
    if (discardable && (!draftLoaded || (dirty && !referenceTrim))) return;
    const sequence = reviewSequence.current;
    setBusy(true);
    // Detaching invalidates approval immediately. A new review may open only after this exact
    // trim is durable; edits to settings, prompt, reference order/roles or additions still need Save.
    if (discardable && referenceTrim) {
      const saved = await saveDraft();
      if (
        !saved ||
        draftConfigurationJson(saved.configuration) !== configurationText ||
        sequence !== reviewSequence.current
      ) {
        setBusy(false);
        return;
      }
    }
    const next = await errors.capture(
      () =>
        client.studioGenerationPreflight({
          projectId: project.projectId,
          providerId,
          request: settings,
          authorizedBudget: intent.authorizedCreditBudget,
        }),
      { project: project.projectId, provider: providerId },
    );
    if (next && sequence === reviewSequence.current) {
      setPreflightView(next);
      setReview(true);
      setConfigurationChanged(false);
    }
    setBusy(false);
  };

  // How this generation will prove a person is present (M06-1c §6).
  const presenceSession = presence?.session;
  const presenceMode = generationPresenceMode(presence);

  const prepare = async () => {
    if (
      pendingLiveEnqueueStore.list(pendingTargetKey).length ||
      unresolvedGeneration ||
      liveActionBusy.current
    )
      return;
    if (directorPromptStale) return;
    if (draftTarget && !draftLoaded) return;
    setBusy(true);
    const prepared = await errors.capture(
      async () => {
        if (await referenceSlotsStale(client, project.projectId, generationPlan))
          throw new BrowserApplicationError(
            'STUDIO_REFERENCE_STALE',
            false,
            t('storyboard.stale.references'),
          );
        const request = await prepareGenerationApproval({
          client,
          script,
          intent,
          preflightView,
          target,
          t,
          ...(preparedReview ? { preparation: preparedReview } : {}),
        });
        // A code is minted only when this generation is going to spend one. Inside an unlocked
        // session, or with the switch off, asking for one would be the tiring step the Product
        // Owner asked to remove (M06-1c §6).
        if (presenceMode !== 'per_action') return { request, proofId: '' };
        const challenge = await decisionClient.presenceChallengeCreate({
          purpose: 'approval_decision',
          subjectId: request.id,
          subjectRevision: request.revision,
          decision: 'approve',
        });
        return { request, proofId: challenge.proofId };
      },
      { project: project.projectId, provider: providerId },
    );
    if (prepared) {
      setApproval(prepared.request);
      setProofId(prepared.proofId);
    }
    setBusy(false);
  };

  const approveAndStart = async () => {
    if (
      liveActionBusy.current ||
      pendingLiveEnqueueStore.list(pendingTargetKey).length ||
      unresolvedGeneration
    )
      return;
    if (directorPromptStale) return;
    if (!approval) return;
    if (presenceMode === 'per_action' && !proofId) return;
    liveActionBusy.current = true;
    setBusy(true);
    const created = await errors.capture(
      async () => {
        if (await referenceSlotsStale(client, project.projectId, generationPlan))
          throw new BrowserApplicationError(
            'STUDIO_REFERENCE_STALE',
            false,
            t('storyboard.stale.references'),
          );
        return startApprovedGeneration({
          decisionClient,
          liveClient,
          script,
          approval,
          presence:
            presenceMode === 'session' && presenceSession
              ? { sessionId: presenceSession.id }
              : presenceMode === 'per_action'
                ? { proofId, code: presenceCode.trim() }
                : null,
          intent,
          target,
          clientRequestId: newClientRequestId(),
          ...(preparedReview ? { preparation: preparedReview.binding } : {}),
        });
      },
      { project: project.projectId, provider: providerId },
    );
    liveActionBusy.current = false;
    if (created) {
      setJob(created);
      setPresenceCode('');
      await errors.capture(onRefresh, { project: project.projectId });
    }
    setBusy(false);
  };

  const providerField = (
    <>
      <label>
        {t('provider.forGeneration')}
        <select
          value={providerId}
          onChange={(event) => {
            invalidateReview();
            setProviderId(event.target.value);
            setResolution(
              compatible
                .find((item) => item.id === event.target.value)
                ?.capabilities.find((item) => item.mediaType === mediaType)?.resolutions[0] ?? '',
            );
            setModel(
              compatible
                .find((item) => item.id === event.target.value)
                ?.capabilities.find((item) => item.mediaType === mediaType)?.models[0] ?? '',
            );
          }}
        >
          {compatible.map((item) => (
            <option key={item.id} value={item.id}>
              {item.displayName}
            </option>
          ))}
        </select>
      </label>
    </>
  );
  const modelField = (
    <>
      <label>
        {t('generation.model')}
        <select
          value={model}
          onChange={(event) => {
            invalidateReview();
            setModel(event.target.value);
            setResolution(
              mediaCapabilities.find((capability) => capability.models.includes(event.target.value))
                ?.resolutions[0] ?? '',
            );
            setVideoMode(explicitVideoMode(mediaType, event.target.value, videoMode));
          }}
        >
          {/* A stored model no capability offers any more — a provider rename, for instance — is
                shown as unavailable and stays selected until the person chooses. Without this entry
                the browser would display the first option instead, which reads as a choice nobody
                made; a rename is never mapped to its successor (FLOW-MODEL-CATALOG-01). */}
          {model !== '' && !selectedCapability && (
            <option value={model} disabled>
              {t('generation.modelUnavailable', { model })}
            </option>
          )}
          {mediaCapabilities.flatMap((capability) =>
            capability.models.map((item) => (
              <option key={item} value={item}>
                {t(capability.spendsMoney ? 'generation.modelSpends' : 'generation.modelFree', {
                  model: item,
                })}
              </option>
            )),
          )}
        </select>
      </label>
      {/* One click to the provider's default model, its first in capability order. It changes the
            unsaved values only; the person saves it, and nothing is written implicitly
            (FLOW-MODEL-CATALOG-02 §2.3). */}
      {(modelUnavailable ||
        (activeGeneration?.failure?.code === 'GENERATION_MODEL_RETIRED' &&
          activeGeneration.execution?.model === model)) &&
        defaultModel !== '' &&
        model !== defaultModel && (
          <button
            className="button button-quiet"
            type="button"
            onClick={() => {
              invalidateReview();
              setModel(defaultModel);
              setResolution(mediaCapabilities[0]?.resolutions[0] ?? '');
              setVideoMode(explicitVideoMode(mediaType, defaultModel, videoMode));
            }}
          >
            {t('generation.modelSwitchTo', { model: defaultModel })}
          </button>
        )}
    </>
  );
  const aspectField = (
    <>
      <SettingSelect
        label={t('generation.aspect')}
        value={aspectChoice}
        options={selectedCapability?.aspectRatios ?? []}
        onChange={(value) => {
          invalidateReview();
          setAspectChoice(value);
        }}
      />
    </>
  );
  const resolutionField = (
    <>
      <SettingSelect
        label={t('generation.resolution')}
        value={resolution}
        options={selectedCapability?.resolutions ?? []}
        onChange={(value) => {
          invalidateReview();
          setResolution(value);
        }}
      />
    </>
  );
  const durationValues = providerDurationValues(selectedCapability, videoMode);
  const modeField = (
    <label>
      {t('generation.videoMode')}
      <select
        value={videoMode ?? 'Ingredients'}
        onChange={(event) => {
          invalidateReview();
          setVideoMode(event.target.value as 'Frames' | 'Ingredients');
        }}
      >
        <option value="Frames">Frames</option>
        <option value="Ingredients">Ingredients</option>
      </select>
    </label>
  );
  const durationField = selectedCapability?.durationRange ? (
    <label>
      {t('generation.lengthSeconds')}
      <input
        type="number"
        value={duration.replace(/s$/u, '')}
        min={Number.parseInt(durationValues[0] ?? '', 10)}
        max={Number.parseInt(durationValues.at(-1) ?? '', 10)}
        step={selectedCapability.durationRange.step}
        aria-invalid={!durationSupported || undefined}
        onChange={(event) => {
          invalidateReview();
          setDuration(event.target.value === '' ? '' : `${event.target.value}s`);
        }}
      />
    </label>
  ) : (
    <>
      <SettingSelect
        label={t('generation.duration')}
        value={duration}
        options={durationValues}
        onChange={(value) => {
          invalidateReview();
          setDuration(value);
        }}
      />
    </>
  );
  const outputsField = (
    <>
      <label>
        {t('generation.outputs')}
        <select
          value={batchCount}
          onChange={(event) => {
            invalidateReview();
            setBatchCount(Number(event.target.value));
          }}
        >
          {(selectedCapability?.batchCounts ?? []).map((count) => (
            <option key={count} value={count}>
              {count}
            </option>
          ))}
        </select>
      </label>
    </>
  );
  const budgetField = (
    <>
      <label className="budget-field">
        {t('budget.label')}
        <input
          type="number"
          min={0}
          step={1}
          value={budget}
          onChange={(event) => {
            invalidateReview();
            setBudget(Number(event.target.value));
          }}
        />
        <small className="field-note">{t('budget.help')}</small>
      </label>
    </>
  );
  const [referenceAddError, setReferenceAddError] = useState('');
  const acceptsVideo = Boolean(
    selectedCapability?.referenceMediaInputs?.some(
      (item) => item.mediaType === 'video' && item.maxCount > 0,
    ),
  );
  const effectiveSlots = referenceSlots ?? prefilledReferenceSlots;
  const currentSlots = useRef(effectiveSlots);
  currentSlots.current = effectiveSlots;
  const latestReferencePlan = useRef({ selectedCapability, intentReferences, model });
  latestReferencePlan.current = { selectedCapability, intentReferences, model };
  useEffect(() => {
    if (!acceptsVideo && pickerRole === 'video') setPickerRole(undefined);
  }, [acceptsVideo, pickerRole]);
  const canAddReference = (mediaType: 'image' | 'video') => {
    // Character/library generation keeps its existing picker contract; shot details refuse adds.
    if (!draftTarget) return true;
    const latest = latestReferencePlan.current;
    // The person may attach an image while discovery is pending. Keep their model and block
    // review on the resulting plan; only the explicit model action below can change it.
    if (mediaType === 'image' && omni12ReferencesUnverified(latest.model)) {
      setReferenceAddError('');
      return true;
    }
    const match = providerReferenceCapabilityMatch(latest.selectedCapability, [
      ...latest.intentReferences,
      { mediaType, role: 'reference' },
    ]);
    if (match.available) {
      setReferenceAddError('');
      return true;
    }
    setReferenceAddError(
      referenceCompatibilityCopy(latest.selectedCapability, latest.model, match.reason, t),
    );
    return false;
  };
  const addSlot = (role: ReferenceSlot['role'], key: string) => {
    invalidateReview();
    setReferenceSlots((saved) => {
      const values = saved ?? currentSlots.current;
      return values.some((item) => item.key === key) ? values : [...values, { role, key }];
    });
    setPickerRole(undefined);
  };
  const libraryReferencePicker = (
    <ReferencePicker
      {...(!discardable && anchorReference ? { anchor: anchorReference } : {})}
      automatic={discardable ? [] : providerAutomaticReferences}
      available={
        discardable
          ? referenceSlotSources.filter(
              (item) =>
                item.key !== managedReferenceAssetId &&
                item.mediaType === (pickerRole === 'video' ? 'video' : 'image') &&
                !effectiveSlots.some((slot) => slot.key === item.key),
            )
          : pickable.filter(
              (item) =>
                item.mediaType !== 'video' ||
                acceptsVideo ||
                pickedReferenceKeys.includes(item.key),
            )
      }
      acceptsVideo={discardable ? pickerRole === 'video' && acceptsVideo : acceptsVideo}
      acceptsImages={!discardable || pickerRole !== 'video'}
      showAttachmentCount={!discardable}
      selectedKeys={discardable ? [] : pickedReferenceKeys}
      detachedKeys={discardable ? [] : detachedKeys}
      limit={referenceLimit}
      uploading={uploadingReference}
      onToggle={(key) => {
        if (discardable) {
          const item = referenceSlotSources.find((item) => item.key === key);
          if (pickerRole && item && !uploadingReference && canAddReference(item.mediaType))
            addSlot(pickerRole, key);
          return;
        }
        const item = pickable.find((item) => item.key === key);
        if (!pickedReferenceKeys.includes(key) && item && !canAddReference(item.mediaType)) return;
        invalidateReview();
        setPickedReferenceKeys((current) =>
          current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
        );
      }}
      onDetachToggle={(key) => {
        const item = providerAutomaticReferences.find((item) => item.key === key);
        if (detachedKeys.includes(key) && item && !canAddReference(item.mediaType)) return;
        // Detaching changes what will be sent, so any approval already given stops applying —
        // the same rule editing the prompt obeys.
        invalidateReview();
        setDetachedKeys((current) =>
          current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
        );
      }}
      onUpload={(file) => {
        void (async () => {
          const uploadMediaType = file.type.startsWith('video/') ? 'video' : 'image';
          const slotRole = pickerRole;
          if (
            discardable &&
            (!slotRole || (uploadMediaType === 'video') !== (slotRole === 'video'))
          )
            return;
          if (!canAddReference(uploadMediaType)) return;
          if (file.size > projectLibraryImportLimitBytes(uploadMediaType)) {
            errors.report(
              new BrowserApplicationError(
                'UPLOAD_TOO_LARGE',
                false,
                t('error.uploadTooLarge', {
                  size: (file.size / 1024 / 1024).toFixed(1),
                  limit: projectLibraryImportLimitBytes(uploadMediaType) / 1024 / 1024,
                }),
              ),
              { project: project.projectId },
            );
            return;
          }
          setUploadingReference(true);
          invalidateReview();
          const uploaded = await errors.capture(
            () =>
              client.studioProjectLibraryUploadBinary(
                {
                  projectId: project.projectId,
                  label: file.name.replace(/\.[a-z0-9]+$/iu, ''),
                  // An image attached to a generation is a reference to a character or a thing;
                  // the person can retype it in the library if they want a different Loại.
                  kind: uploadMediaType === 'video' ? 'sample_video' : 'character',
                  mimeType: file.type,
                },
                file,
              ),
            { project: project.projectId },
          );
          if (uploaded?.referenceId) {
            // Selected straight away, because a person who uploaded a file into this surface has
            // already said they want it attached.
            if (discardable && slotRole) {
              if (canAddReference(uploadMediaType)) addSlot(slotRole, uploaded.referenceId);
            } else
              setPickedReferenceKeys((current) => [...current, uploaded.referenceId as string]);
            await errors.capture(onRefresh, { project: project.projectId });
          }
          setUploadingReference(false);
        })();
      }}
    />
  );
  const frameReference = providerAutomaticReferences.find(
    (item) => item.origin === 'storyboard_frame',
  );
  const referencePicker = discardable ? (
    <ReferenceSlotsEditor
      slots={effectiveSlots}
      sources={referenceSlotSources}
      references={intentReferences}
      capability={selectedCapability}
      requirements={requirements.filter(
        (requirement) =>
          !requirement.resolvedReferenceId &&
          !requirementFilledThroughSlot(requirement, effectiveSlots, referenceSlotSources),
      )}
      frame={frameReference}
      frameAttached={Boolean(frameReference && !detachedKeys.includes(frameReference.key))}
      video={mediaType === 'video'}
      pickerRole={pickerRole}
      picker={libraryReferencePicker}
      onPick={setPickerRole}
      onClosePicker={() => setPickerRole(undefined)}
      onOpenStoryboard={onOpenStoryboard}
      onRemove={(key) => {
        invalidateReview();
        setReferenceAddError('');
        setReferenceSlots((saved) =>
          (saved ?? currentSlots.current).filter((slot) => slot.key !== key),
        );
      }}
      onNote={(key, value) => {
        invalidateReview();
        setReferenceSlots((saved) =>
          (saved ?? currentSlots.current).map((slot) =>
            slot.key === key ? { role: slot.role, key, ...(value ? { note: value } : {}) } : slot,
          ),
        );
      }}
      onFrameToggle={() => {
        if (
          !frameReference ||
          (detachedKeys.includes(frameReference.key) && !canAddReference('image'))
        )
          return;
        invalidateReview();
        setReferenceSlots((saved) => saved ?? currentSlots.current);
        setDetachedKeys((keys) =>
          keys.includes(frameReference.key)
            ? keys.filter((key) => key !== frameReference.key)
            : [...keys, frameReference.key],
        );
      }}
    />
  ) : (
    libraryReferencePicker
  );
  const durationAdjustment =
    productionDetail && draftRevision === 0 && requestedDurationSeconds !== undefined
      ? videoDurationAdjustment(requestedDurationSeconds, configuration)
      : null;
  const adoptAiPromptDraft = (text: string, source?: PromptSource) => {
    setPromptSource(source);
    setEditedPrompt(text);
    setDirectorFilledPrompt(undefined);
    setDirectorPromptContext(undefined);
    invalidateReview();
  };
  useEffect(() => {
    if (!draftTarget || !draftLoaded) return;
    return subscribeShotPromptDraft(
      content.id,
      draftTarget.shotId ?? 'implicit:' + String(draftTarget.sceneOrder),
      adoptAiPromptDraft,
    );
  }, [draftIdentity, draftLoaded]);

  if (providers.length === 0)
    return (
      <div className="provider-notice">
        <strong>{t('provider.offTitle')}</strong>
        <p>{t('provider.offHelp')}</p>
      </div>
    );
  if (compatible.length === 0)
    return (
      <p className="provider-notice">
        {t(mediaType === 'image' ? 'provider.noImage' : 'provider.noVideo')}
      </p>
    );

  return (
    <section className="generation-surface">
      {productionDetail && draftLoaded && draftRevision === 0 && (
        <p className="field-note">{t('storyboard.launch.default')}</p>
      )}
      {durationAdjustment && (
        <p className="field-note">
          {t('production.durationAdjustment', { value: durationAdjustment })}
        </p>
      )}
      {configurationChanged && <p role="status">{t('generation.configurationChanged')}</p>}
      {draftLoaded && (!provider || !selectedCapability) && (
        <p role="alert">
          {locale === 'vi'
            ? 'Cấu hình cần xử lý: nhà cung cấp hoặc model không còn được hỗ trợ.'
            : 'Configuration needs attention: provider or model is no longer supported.'}{' '}
          {providerId} · {model}
        </p>
      )}
      <div className="generation-fields">
        {!productionDetail && providerField}
        {modelField}
        {!productionDetail && aspectField}
        {!productionDetail && videoSettings && resolutionField}
        {videoSettings && durationField}
        {videoSettings && modeField}
        {!productionDetail && (
          <>
            {outputsField}
            {budgetField}
          </>
        )}
      </div>
      {productionDetail && (
        <details className="production-expanded-settings">
          <summary>{t('production.expanded')}</summary>
          <p className="mono">{draftConfigurationSummary(configuration, mediaType)}</p>
          <div className="generation-fields">
            {providerField}
            {aspectField}
            {videoSettings && resolutionField}
            {outputsField}
            {budgetField}
          </div>
          {!discardable && referencePicker}
        </details>
      )}
      {productionDetail && discardable && referencePicker}
      {/* Composition is visible and editable, and this field is what is sent. Echoo assembles a
          proposal from the scene, the characters and the attached references — deterministically,
          locally, with no model call — and a person may change any of it (M06-1f §8). */}
      {draftTarget?.shotId && (
        <div ref={directorPanelRef}>
          <DirectorShotPanel
            client={client}
            contentId={content.id}
            shotId={draftTarget.shotId}
            target={{
              providerId,
              model,
              targetKind: mediaType === 'video' ? 'shot_video' : 'storyboard_frame',
              aspectRatio: aspectChoice,
              ...(mediaType === 'video'
                ? {
                    generationDuration: duration,
                    ...(videoMode === undefined ? {} : { videoMode }),
                  }
                : {}),
            }}
            referenceContext={promptContext('')}
            pickableKeys={referenceSlotSources.map((r) => r.key)}
            onFillSlots={(slots) => {
              setReferenceSlots(slots);
              invalidateReview();
            }}
            onApplyRegenerationBrief={(brief) => {
              if (brief.duration) setDuration(brief.duration);
              setBatchCount(1);
              setPromptSource(undefined);
              setEditedPrompt(brief.prompt);
              setDirectorFilledPrompt(brief.prompt);
              setDirectorPromptContext(promptContext(brief.duration ?? duration));
              invalidateReview();
            }}
            onFillPrompt={(text) => {
              setPromptSource(undefined);
              setEditedPrompt(text);
              setDirectorFilledPrompt(text);
              setDirectorPromptContext(referenceContext);
              invalidateReview();
            }}
          />
        </div>
      )}
      {draftTarget && (
        <PromptAssistPanel
          key={draftIdentity}
          client={client}
          input={{
            projectId: project.projectId,
            contentId: content.id,
            shotId: draftTarget.shotId ?? 'implicit:' + draftTarget.sceneOrder,
            sourceRevision: {
              scriptRevision: script.revision,
              shotContentRevision:
                draftTarget.expectedShotContentRevision ??
                content.sceneDetails?.[String(draftTarget.sceneOrder)]?.shots?.find(
                  (shot) =>
                    !shot.archived &&
                    (draftTarget.shotId ? shot.shotId === draftTarget.shotId : shot.isPrimary),
                )?.contentRevision ??
                null,
            },
            currentPrompt: effectivePrompt,
            attachedReferenceKeys: (referenceSlots ?? prefilledReferenceSlots).map((s) => s.key),
            attachedReferences: (referenceSlots ?? prefilledReferenceSlots).map((s) => ({
              key: s.key,
              role: s.role,
              ...(s.note ? { note: s.note } : {}),
            })),
            target: {
              providerId,
              model,
              targetKind: mediaType === 'video' ? 'shot_video' : 'storyboard_frame',
              aspectRatio: aspectChoice,
              ...(mediaType === 'video'
                ? { generationDuration: duration, ...(videoMode ? { videoMode } : {}) }
                : {}),
            },
          }}
          onUse={adoptAiPromptDraft}
        />
      )}
      {promptSource && (
        <p className="field-note">
          Prompt từ AI · {new Date(promptSource.selectedAt).toLocaleString()} · lưu cùng bản nháp
          khi anh bấm Lưu.
        </p>
      )}
      {composePrompt && (
        <>
          <label className="prompt-field">
            {t('generation.promptToSend')}
            <textarea
              rows={5}
              value={directorPromptStale ? editedPrompt : effectivePrompt}
              readOnly={directorPromptStale}
              aria-invalid={directorPromptStale || undefined}
              title={stalePromptReason || undefined}
              onChange={(event) => {
                if (directorPromptStale) return;
                invalidateReview();
                if (event.target.value !== effectivePrompt)
                  setPromptSource((source) => (source ? { ...source, edited: true } : source));
                setEditedPrompt(event.target.value);
                if (directorPromptContext !== referenceContext) setDirectorPromptContext(undefined);
              }}
            />
          </label>
          {directorPromptStale && (
            <div className="provider-notice" role="alert">
              <p>{stalePromptReason}</p>
              <p>{t('directorShot.refillInstructions')}</p>
              <button
                type="button"
                className="button button-quiet"
                onClick={() =>
                  directorPanelRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
                }
              >
                {t('directorShot.regeneratePrompt')}
              </button>
              <button
                type="button"
                className="button button-quiet"
                onClick={() => {
                  invalidateReview();
                  setEditedPrompt(undefined);
                  setPromptSource(undefined);
                  setDirectorPromptContext(undefined);
                }}
              >
                {t('directorShot.useDefaultPrompt')}
              </button>
            </div>
          )}
          <small className="field-note">
            {t(
              editedPrompt === undefined
                ? 'generation.promptComposed'
                : directorPromptContext !== undefined && editedPrompt === directorFilledPrompt
                  ? 'generation.promptDirector'
                  : 'generation.promptEdited',
            )}
          </small>
          {!directorPromptStale &&
            editedPrompt !== undefined &&
            editedPrompt !== composedPrompt && (
              <button
                className="button button-quiet"
                type="button"
                onClick={() => {
                  invalidateReview();
                  setEditedPrompt(undefined);
                  setPromptSource(undefined);
                }}
              >
                {t('generation.promptReset')}
              </button>
            )}
        </>
      )}

      {!productionDetail && referencePicker}
      {referenceAddError && <p role="alert">{referenceAddError}</p>}
      {/* KI-340 stays for every Omni + reference case the prepared route does not cover. */}
      {omniReferenceNote && !preparationRoute && (
        <p className="provider-notice" role="alert">
          {t('generation.omni12ReferencesUnverified')}
        </p>
      )}
      {preparationRoute && (
        <GenerationPreparationPanel
          client={client}
          request={preparationRequest}
          disabled={
            pendingAttempts.length > 0 ||
            Boolean(unresolvedGeneration) ||
            busy ||
            launchBlockedReason !== ''
          }
          onReviewRequested={(review) => void reviewPrepared(review)}
          savedDuration={duration}
          onAcceptDuration={async (observed) => Boolean(await saveDraft({ duration: observed }))}
          onInvalidated={() => {
            if (preparedReview) invalidateReview();
          }}
        />
      )}
      {!referenceCompatibility.available && !omni12ReferencesUnverified(model) && (
        <p className="provider-notice" role="alert">
          {referenceCompatibilityCopy(selectedCapability, model, referenceCompatibility.reason, t)}
        </p>
      )}
      {requirements.length > 0 && (
        <div className="reference-requirements">
          <strong>{t('generation.references')}</strong>
          {/* The chip is the control (M06-1f §5). An unresolved requirement used to be a label a
              person could read and not act on, which left the generation it gates permanently
              impossible. A resolved one names what answered it. */}
          {requirements.map((item) => {
            const resolved = item.resolvedReferenceId
              ? references.find((entry) => entry.id === item.resolvedReferenceId)
              : undefined;
            return requirementFilledThroughSlot(item, effectiveSlots, referenceSlotSources) ? (
              <span key={item.order} className="resolved">
                {item.label || item.type} · {t('generation.slotResolved')}
              </span>
            ) : item.resolvedReferenceId ? (
              <span key={item.order} className="resolved">
                {item.label || item.type} · {resolved ? resolved.label : t('generation.resolved')}
              </span>
            ) : (
              <button
                className="requirement-chip unresolved"
                type="button"
                key={item.order}
                disabled={!sceneTarget}
                onClick={() => setResolvingRequirement(item.order)}
              >
                {item.label || item.type} · {t('generation.unresolved')}
              </button>
            );
          })}
        </div>
      )}
      {sceneTarget &&
        requirements
          .filter((item) => item.order === resolvingRequirement)
          .map((item) => (
            <ReferenceRequirementResolver
              key={item.order}
              client={client}
              projectId={project.projectId}
              contentId={sceneTarget.contentId}
              sceneOrder={sceneTarget.sceneOrder}
              requirement={item}
              libraryItems={libraryItems}
              references={references}
              onResolved={async () => {
                invalidateReview();
                await onRefresh();
              }}
              onClose={() => setResolvingRequirement(undefined)}
            />
          ))}
      {managedReferenceAssetId && (
        <p className={managedAsset ? 'field-note' : 'provider-notice'}>
          {managedAsset ? t('generation.storyboardAttached') : t('generation.storyboardMissing')}
        </p>
      )}
      {!referencesSupported && referenceCompatibility.available && intentReferences.length > 0 && (
        <p className="provider-notice">{t('generation.referencesUnsupported')}</p>
      )}
      {sceneHasNoCharacters && !effectiveSlots.some((slot) => slot.role === 'character') && (
        <p className="provider-notice">{t('generation.sceneHasNoCharacters')}</p>
      )}
      {charactersWithoutImage.length > 0 && (
        <p className="provider-notice">
          {t('generation.characterWithoutImage', { names: charactersWithoutImage.join(', ') })}
        </p>
      )}
      {!aspectSupported &&
        (aspectRatio.length === 0 ? (
          <p className="provider-notice">{t('generation.aspectUnknown')}</p>
        ) : (
          <p className="provider-notice">
            {t('generation.aspectUnsupported', {
              aspect: aspectRatio,
              offered: (selectedCapability?.aspectRatios ?? []).join(', ') || t('common.unknown'),
            })}
          </p>
        ))}
      {videoSettings && !resolutionSupported && (
        <p className="provider-notice">
          {t('generation.settingUnsupported', {
            setting: t('generation.resolution'),
            value: resolution || t('common.unknown'),
            model,
          })}
        </p>
      )}
      {videoSettings && !durationSupported && (
        <p className="provider-notice">
          {t('generation.settingUnsupported', {
            setting: t('generation.duration'),
            value: duration || t('common.unknown'),
            model,
          })}
        </p>
      )}
      {!project.providerLink && <p className="provider-notice">{t('generation.linkRequired')}</p>}
      {!policyEnabled && <p className="provider-notice">{t('create.policyOff')}</p>}
      {provider?.readiness.state === 'unknown' && (
        <p className="field-note">{t('provider.unknown', { reason: provider.readiness.reason })}</p>
      )}
      {provider?.readiness.state === 'not_ready' && (
        <p className="provider-notice">
          {t('provider.notReady', { reason: provider.readiness.reason })}
        </p>
      )}
      {attachWait && <ReferenceAttachWaitNotice wait={attachWait} />}
      {/* Why it stopped, where the person was standing when it did. The same notice Kết quả shows,
          because a failure a person has to change tabs to read is a failure they read late. */}
      <PendingLiveEnqueueNotice
        targetKey={pendingTargetKey}
        liveClient={liveClient}
        onResolved={async (created) => {
          setJob(created);
          setPresenceCode('');
          await errors.capture(onRefresh, { project: project.projectId });
        }}
      />
      {activeGeneration && (
        <GenerationAttention
          generation={activeGeneration}
          client={client}
          onRefresh={onRefresh}
          onOpen={() => {
            invalidateReview();
            document.querySelector<HTMLTextAreaElement>('.generation-surface textarea')?.focus();
          }}
        />
      )}
      {activeGeneration && unlockableGeneration && (
        <aside className="generation-attention" aria-label={t('generation.unresolved.title')}>
          <strong>{t('generation.unresolved.title')}</strong>
          {unlockedJobId === activeGeneration.jobId ? (
            <p role="status">{t('generation.unresolved.unlocked')}</p>
          ) : (
            <>
              <p>{t('generation.unresolved.explain')}</p>
              {unlockConfirming ? (
                <>
                  <p className="field-note" role="alert">
                    {t('generation.unresolved.confirm')}
                  </p>
                  <div className="attention-actions">
                    <button
                      className="button button-primary"
                      type="button"
                      onClick={() => {
                        try {
                          localStorage.setItem(unlockStorageKey, activeGeneration.jobId);
                        } catch {
                          /* Keep the current session usable when browser storage is disabled. */
                        }
                        setUnlockedJobId(activeGeneration.jobId);
                        setUnlockConfirming(false);
                      }}
                    >
                      {t('generation.unresolved.confirmAction')}
                    </button>
                    <button
                      className="button button-quiet"
                      type="button"
                      onClick={() => setUnlockConfirming(false)}
                    >
                      {t('generation.unresolved.cancel')}
                    </button>
                  </div>
                </>
              ) : (
                <div className="attention-actions">
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => setUnlockConfirming(true)}
                  >
                    {t('generation.unresolved.unlock')}
                  </button>
                </div>
              )}
            </>
          )}
        </aside>
      )}
      {activeGeneration?.failure && (
        <GenerationFailureNotice
          candidates={activeGeneration.candidates}
          uncertain={projectStudioJob(activeGeneration).status === 'unknown'}
          onEdit={() => {
            invalidateReview();
            document.querySelector<HTMLTextAreaElement>('.generation-surface textarea')?.focus();
          }}
          code={activeGeneration.failure.code}
          detail={activeGeneration.failure.detail}
          fields={{
            time: activeGeneration.updatedAt,
            project: project.projectId,
            scene: sceneTarget ? String(sceneTarget.sceneOrder) : 'not_available',
            errorCode: activeGeneration.failure.code,
            correlationId: 'not_available',
            jobId: activeGeneration.jobId,
            provider: activeGeneration.providerId ?? 'not_available',
            locatorVersion: 'not_available',
            appVersion: '1',
          }}
        />
      )}
      <div className="generation-actions">
        {draftTarget && (
          <small className={`draft-state${dirty ? ' draft-state-dirty' : ''}`} role="status">
            {!draftLoaded
              ? t('generation.draftLoading')
              : dirty
                ? t('generation.draftDirty')
                : savedAt
                  ? t('generation.draftSavedAt', { time: formatClockTime(savedAt) })
                  : t('generation.draftNotSaved')}
          </small>
        )}
        {directorPromptStale && (
          <small className="create-scene-launch-reason">{stalePromptReason}</small>
        )}
        <div className="form-actions">
          {draftTarget && (
            <button
              className="button button-secondary"
              type="button"
              disabled={
                !draftLoaded || busy || (!dirty && !(productionDetail && draftRevision === 0))
              }
              title={stalePromptReason || undefined}
              onClick={() => void saveDraft()}
            >
              {saveLabel ?? t('generation.saveDraft')}
            </button>
          )}
          {draftTarget && discardable && (
            <button
              className="button button-quiet"
              type="button"
              disabled={!dirty}
              onClick={discardChanges}
            >
              {t('storyboard.detail.discard')}
            </button>
          )}
          <button
            className="button button-primary"
            type="button"
            disabled={
              pendingAttempts.length > 0 ||
              Boolean(unresolvedGeneration) ||
              directorPromptStale ||
              Boolean(draftTarget && !draftLoaded) ||
              !canReview ||
              busy ||
              (discardable && dirty && !referenceTrim) ||
              launchBlockedReason !== ''
            }
            title={stalePromptReason || undefined}
            onClick={() => void reviewRequest()}
          >
            {reviewLabel ?? t('create.review')}
          </button>
        </div>
        {launchBlockedReason !== '' && (
          <small className="create-scene-launch-reason">{launchBlockedReason}</small>
        )}
        {refusals.includes('frames_references') && (
          <small className="create-scene-launch-reason" role="status">
            {t('create.launch.refusal.framesReferences')}
          </small>
        )}
        {discardable && dirty && !referenceTrim && launchBlockedReason === '' && (
          <small className="create-scene-launch-reason">{t('create.review.saveFirst')}</small>
        )}
        {modelUnavailable && (
          <small className="create-scene-launch-reason">
            {t('generation.modelUnavailableBlock')}
          </small>
        )}
      </div>
      {discardable && referenceTrim && (
        <small className="field-note">{t('generation.referenceTrimSaveOnReview')}</small>
      )}
      {review &&
        preflightView &&
        !directorPromptStale &&
        pendingAttempts.length === 0 &&
        !unresolvedGeneration && (
          <section className="confirmation-panel" aria-label={t('confirm.title')}>
            <h3>{t('confirm.title')}</h3>
            <dl>
              <div>
                <dt>{t('confirm.what')}</dt>
                {/* The final text, not the scene it was built from. What a person approves here is
                  what is sent, character for character (M06-1f §8). */}
                <dd className="confirm-prompt">{effectivePrompt}</dd>
              </div>
              <div>
                <dt>{t('confirm.settings')}</dt>
                <dd className="mono">
                  {/* The model the intent carries, not the select's state: the two are equal while a
                    review is open, and this is the one that is sent (FLOW-MODEL-CATALOG-02 §2.5). */}
                  {t(`generation.mediaType.${mediaType}`)} · {intent.settings.model} · {aspectRatio}
                  {videoSettings
                    ? ` · ${videoMode ?? 'Ingredients'} · ${videoSettings.resolution} · ${videoSettings.duration}`
                    : ''}{' '}
                  · ×{batchCount}
                </dd>
              </div>
              <div>
                <dt>{t('confirm.references')}</dt>
                <dd>
                  {/* Not a count. This is the one screen where "what exactly am I about to send"
                    has to be answerable by looking, so every reference that will be attached is
                    shown as the image it is (M06-1c §5). */}
                  {confirmationReferences.length === 0 ? (
                    <span>{t('confirm.noReferences')}</span>
                  ) : (
                    <ul className="confirm-references">
                      {confirmationReferences.map((item) => (
                        <li key={item.key}>
                          <ReferenceThumbnail reference={item} />
                          <ReferenceCaption reference={item} />
                        </li>
                      ))}
                    </ul>
                  )}
                </dd>
              </div>
              <div>
                <dt>{t('confirm.quote')}</dt>
                <dd>
                  {preparedReview
                    ? `${String(preparedReview.exactQuote)} ${preflightView.authorizedBudget.unit}`
                    : preflightView.quote.state === 'not_requested'
                      ? t('generation.quoteAtProvider')
                      : preflightView.quote.state === 'readable'
                        ? `${String(preflightView.quote.amount)} ${preflightView.quote.unit}`
                        : t('confirm.unreadable')}
                </dd>
              </div>
              <div>
                <dt>{t('confirm.budget')}</dt>
                <dd className="mono">
                  {preflightView.authorizedBudget.amount} {preflightView.authorizedBudget.unit}
                </dd>
              </div>
            </dl>
            <CreditCeilingNotice warning={preflightView.creditCeilingWarning} />
            {preparedReview && <p className="field-note">{t('prepare.approvedExplain')}</p>}
            {!approval ? (
              <div className="form-actions">
                <button
                  className="button button-secondary"
                  type="button"
                  onClick={() => setReview(false)}
                >
                  {t('confirm.cancel')}
                </button>
                <button
                  className="button button-primary"
                  type="button"
                  disabled={busy}
                  onClick={() => void prepare()}
                >
                  {t('generation.requestCode')}
                </button>
              </div>
            ) : !job ? (
              <div className="presence-inline">
                {presenceMode === 'per_action' ? (
                  <label>
                    {t('generation.presenceCode')}
                    <input
                      value={presenceCode}
                      onChange={(event) => setPresenceCode(event.target.value)}
                    />
                  </label>
                ) : (
                  <p className="field-note">
                    {t(
                      presenceMode === 'session'
                        ? 'presence.sessionActive'
                        : 'presence.notRequired',
                    )}
                  </p>
                )}
                <button
                  className="button button-primary"
                  type="button"
                  disabled={busy || (presenceMode === 'per_action' && !presenceCode.trim())}
                  onClick={() => void approveAndStart()}
                >
                  {t('generation.approveAndStart')}
                </button>
              </div>
            ) : (
              <p className="save-status saved">{t('generation.queued', { id: job.id })}</p>
            )}
          </section>
        )}
    </section>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Storyboard (M06-2c1): the board is for seeing the story; settings appear only on demand.
 *
 * Scenes in order, each with its active shots as frame cards in `shot_order`. A card shows the frame,
 * one line and a status only when it matters — never a provider, a model, a ratio or a budget.
 * Clicking a card opens one detail area for that shot; the image prompt and settings it holds are
 * the shot's own storyboard draft, routed by the store (M06-2b). Every shot of an explicit scene
 * generates with its own `shotId`, the primary included; a legacy implicit scene shows one card and
 * generates exactly as it always did.
 * ---------------------------------------------------------------------------------------------- */

/** One shot on the board: an explicit shot, or the one implicit shot of a legacy scene. */
export type StoryboardShot = {
  /** The shot's id, or `implicit:<scene>` — the same key Kịch bản holds unsaved values under. */
  key: string;
  sceneOrder: number;
  /** Null for the implicit shot of a scene with no shot rows. */
  shot: StudioShotView | null;
  /** The display position, from the current `shot_order`; 1 for an implicit shot. A label only. */
  position: number;
  description: string;
  durationSeconds: number;
  frame: NonNullable<StudioSceneCreativeDetailView['storyboardFrame']> | null;
  /** This shot's own results: on an explicit scene, only the generations resolved to it. */
  result: StudioSceneResultView | undefined;
};

export type StoryboardScene = {
  scene: { order: number; description: string; durationSeconds: number };
  detail: StudioSceneCreativeDetailView | undefined;
  title: string;
  shots: StoryboardShot[];
};

/** The board's scenes in story order, each with its active shots in `shot_order`. */
export function storyboardScenes(
  script: KocScriptView | undefined,
  content: StudioContentView,
  sceneResults: readonly StudioSceneResultView[],
): StoryboardScene[] {
  return (script?.scenes ?? []).map((scene) => {
    const detail = content.sceneDetails?.[String(scene.order)];
    const sceneResult = sceneResults.find((item) => item.sceneOrder === scene.order);
    const explicit = (detail?.shots?.length ?? 0) > 0;
    const shots: StoryboardShot[] = explicit
      ? activeShots(detail).map((shot) => ({
          key: shot.shotId,
          sceneOrder: scene.order,
          shot,
          position: shot.shotOrder ?? 0,
          description: shot.visualDescription,
          durationSeconds: shot.durationSeconds,
          frame: shot.storyboardFrame ?? null,
          result: shotSceneResult(sceneResult, shot.shotId),
        }))
      : [
          {
            key: implicitShotKey(scene.order),
            sceneOrder: scene.order,
            shot: null,
            position: 1,
            description: scene.description,
            durationSeconds: scene.durationSeconds,
            frame: detail?.storyboardFrame ?? null,
            result: sceneResult,
          },
        ];
    return {
      scene,
      detail,
      // An empty title is absent for this heading; the scene's own words name it instead.
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
      title: detail?.title || scene.description,
      shots,
    };
  });
}

/**
 * A shot's storyboard prompt: its own `storyboard_prompt`, else its visual description (design
 * §1.6.4). An implicit shot reads the scene record exactly as the scene's frame always did.
 */
export function storyboardShotPrompt(
  scene: { description: string },
  detail: StudioSceneCreativeDetailView | undefined,
  shot: StudioShotView | null,
): string {
  if (shot) return shot.storyboardPrompt !== '' ? shot.storyboardPrompt : shot.visualDescription;
  return storyboardFramePrompt(scene, detail);
}

/**
 * What a shot's storyboard generation is built from: the shot's prompt, and the scene's characters,
 * references and requirements, inherited under D1. The open detail area and the shot batch both
 * plan from this, so a batch sends what the same shot sends on its own.
 */
export function storyboardShotInputs({
  client,
  content,
  script,
  scene,
  detail,
  shot,
  references,
  assets,
  libraryItems,
  characters,
  providers,
  storyboardFrameLabel,
}: {
  client: StudioBrowserClient;
  content: StudioContentView;
  script: KocScriptView;
  scene: { order: number; description: string };
  detail: StudioSceneCreativeDetailView | undefined;
  shot: StudioShotView | null;
  references: KocReferenceView[];
  assets: AssetView[];
  libraryItems: StudioProjectLibraryAssetView[];
  characters: StudioCharacterView[];
  providers: ProviderCapabilityView[];
  storyboardFrameLabel: string;
}): SceneGenerationInputs & { attachments: ReturnType<typeof sceneCharacterAttachments> } {
  const attachments = sceneCharacterAttachments(
    content.sceneCharacterIds?.[String(scene.order)] ?? [],
    characters,
    references,
  );
  return {
    client,
    mediaType: 'image',
    prompt: storyboardShotPrompt(scene, detail, shot),
    composePrompt: true,
    scriptReferenceIds: script.referenceIds,
    references,
    assets,
    additionalReferenceIds: attachments.referenceIds,
    requirements: detail?.referenceRequirements ?? [],
    characterHints: detail?.characterHints ?? [],
    libraryItems,
    ...(attachments.anchorReferenceId ? { anchorReferenceId: attachments.anchorReferenceId } : {}),
    characterTraits: attachments.traits,
    providers,
    storyboardFrameLabel,
    attachments,
  };
}

/** Why a shot cannot be ticked for a shot batch, in the order they are checked (UI-03). */
export type StoryboardShotBlock =
  'shot_unsaved' | 'loading' | 'dirty' | 'model_unavailable' | 'invalid';

/**
 * Whether a shot may join a shot batch (UI-03 applied to the board).
 *
 * The content comes before its configuration: a shot with unsaved Kịch bản values is blocked first
 * (D7). A shot with no saved storyboard draft is **eligible**: it uses the storyboard default, which
 * the review shows in full. Unsaved values in its detail area block it, because a batch sends only
 * what is saved. The plan is the saved (or default) configuration's own plan.
 */
export function storyboardShotBlock(input: {
  scriptUnsaved: boolean;
  /** The shot's saved draft; null when it has none; undefined while it has not been read. */
  draft: StudioGenerationDraft | null | undefined;
  dirty: boolean;
  plan: { canReview: boolean; refusals: readonly SceneGenerationRefusal[] } | null;
}): StoryboardShotBlock | null {
  if (input.scriptUnsaved) return 'shot_unsaved';
  if (input.draft === undefined) return 'loading';
  if (input.dirty) return 'dirty';
  if (input.plan?.refusals.includes('model_unavailable')) return 'model_unavailable';
  if (!input.plan?.canReview) return 'invalid';
  return null;
}

const STORYBOARD_SHOT_BLOCK_COPY: Record<Exclude<StoryboardShotBlock, 'invalid'>, MessageKey> = {
  shot_unsaved: 'create.launch.block.shotUnsaved',
  loading: 'storyboard.block.loading',
  dirty: 'storyboard.block.dirty',
  model_unavailable: 'generation.modelUnavailableBlock',
};

/** The scene checkbox (UI-03): a quick select over the scene's eligible shots, never a scene video. */
export function storyboardSceneSelection(
  eligibleKeys: readonly string[],
  selection: readonly string[],
): 'checked' | 'indeterminate' | 'unchecked' | 'disabled' {
  if (eligibleKeys.length === 0) return 'disabled';
  const chosen = eligibleKeys.filter((key) => selection.includes(key)).length;
  return chosen === 0 ? 'unchecked' : chosen === eligibleKeys.length ? 'checked' : 'indeterminate';
}

/**
 * The shot id a storyboard draft key names (M06-2b routing): a non-primary shot's id; nothing for
 * the primary or the implicit shot, whose draft is the scene row read by the scene key.
 */
function storyboardDraftShotId(shot: StudioShotView | null): string | undefined {
  return shot && !shot.isPrimary ? shot.shotId : undefined;
}

/** `9:16` → `9 / 16`, for a frame drawn at its request's shape. */
function cssAspectRatio(aspect: string): string {
  const [width, height] = aspect.split(':').map(Number);
  return width && height ? `${String(width)} / ${String(height)}` : '1 / 1';
}

/** Shared frame and size control for the Storyboard and Video Production Board. */
function BoardFrame({
  frame,
  aspect,
  label,
  client,
}: {
  frame: StoryboardShot['frame'];
  aspect: string;
  label: string;
  client: StudioBrowserClient;
}) {
  const { t } = useI18n();
  const [loadedAspect, setLoadedAspect] = useState<{ assetId: string; ratio: string }>();
  return (
    <span
      className="board-frame"
      style={{
        aspectRatio:
          loadedAspect && loadedAspect.assetId === frame?.assetId
            ? loadedAspect.ratio
            : cssAspectRatio(aspect),
      }}
    >
      {frame ? (
        <img
          src={client.studioManagedAssetUrl?.(frame.assetId) ?? ''}
          alt={label}
          onLoad={(event) => {
            const image = event.currentTarget;
            if (image.naturalWidth > 0 && image.naturalHeight > 0)
              setLoadedAspect({
                assetId: frame.assetId,
                ratio: String(image.naturalWidth) + ' / ' + String(image.naturalHeight),
              });
          }}
        />
      ) : (
        <span className="board-frame-empty">{t('storyboard.missing')}</span>
      )}
    </span>
  );
}
function BoardSizeControl({
  size,
  onChange,
  storeSize = storeStoryboardGridSize,
}: {
  size: ReturnType<typeof readStoryboardGridSize>;
  onChange: (size: ReturnType<typeof readStoryboardGridSize>) => void;
  storeSize?: typeof storeStoryboardGridSize;
}) {
  const { t } = useI18n();
  return (
    <div className="board-size-control" role="group" aria-label={t('storyboard.gridSize')}>
      {(['S', 'M', 'L'] as const).map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={size === value}
          onClick={() => {
            onChange(value);
            storeSize(value);
          }}
        >
          {value}
        </button>
      ))}
    </div>
  );
}

export function productionCardMedia(result: StudioSceneResultView | undefined) {
  const jobs = (
    result?.generations.filter((job) => job.targetKind === 'content_result') ?? []
  ).sort(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) || left.jobId.localeCompare(right.jobId),
  );
  const latest = jobs.at(-1);
  const outcome = latest ? generationOutcome(latest) : null;
  if (outcome === 'running') return { state: 'running' as const, candidate: null };
  if (outcome === 'uncertain') return { state: 'uncertain' as const, candidate: null };
  const candidate = [...jobs]
    .reverse()
    .flatMap((job) => [...job.candidates].reverse())
    .find((item) => item.usable && item.assetId && item.mimeType?.startsWith('video/'));
  return candidate
    ? { state: 'video' as const, candidate }
    : { state: 'empty' as const, candidate: null };
}

/** One shot of an open shot-batch review, frozen when the review opened (§4). */
type StoryboardLaunchEntry = {
  key: string;
  sceneOrder: number;
  shotId: string | null;
  position: number;
  description: string;
  /** The draft revision the review froze, or null for the storyboard default. */
  draftRevision: number | null;
  draftShotId: string | undefined;
  /** The shot's content revision the request was built from; null for an implicit shot. */
  shotContentRevision: number | null;
  /** The script revision an implicit shot's content was read at. */
  scriptRevision: number;
  usesDefault: boolean;
  plan: SceneGenerationPlan;
  target: StudioGenerationTarget;
  preflight?: GenerationPreflightView;
  preflightFailure?: SceneLaunchFailure;
};

type StoryboardStaleReason = 'content' | 'draft' | 'model' | 'missing' | 'references';

type StoryboardLaunchOutcome =
  | { state: 'queued'; jobId: string }
  | ({ state: 'failed' } & SceneLaunchFailure)
  | { state: 'stale'; reason: StoryboardStaleReason };

/** Shared per-shot freeze validation for storyboard and video reviews. */
async function revalidateShotLaunch(
  client: StudioBrowserClient,
  contentId: string,
  projectId: string,
  scriptId: string,
  targetKind: 'storyboard' | 'content_result',
  mediaType: 'image' | 'video',
  entry: Pick<
    StoryboardLaunchEntry,
    | 'plan'
    | 'shotId'
    | 'sceneOrder'
    | 'shotContentRevision'
    | 'scriptRevision'
    | 'draftShotId'
    | 'draftRevision'
  >,
): Promise<StoryboardStaleReason | null> {
  const model = entry.plan.intent.settings.model;
  const providers = await client.providerCapabilitiesList();
  const offered = providerMediaCapabilities(
    generationCompatibleProviders(providers, mediaType).find(
      (item) => item.id === entry.plan.provider?.id,
    ),
    mediaType,
  ).some((capability) => capability.models.includes(model));
  if (!offered) return 'model';
  if (entry.shotId !== null) {
    const fresh = await client.studioContentsGet(contentId);
    const shot = fresh?.sceneDetails?.[String(entry.sceneOrder)]?.shots?.find(
      (item) => item.shotId === entry.shotId,
    );
    if (!shot || shot.archived) return 'missing';
    if (shot.contentRevision !== entry.shotContentRevision) return 'content';
  } else {
    const fresh = await client.kocScriptsGet(scriptId);
    if (fresh?.revision !== entry.scriptRevision) return 'content';
  }
  const draft = await client.studioGenerationDraftGet({
    contentId,
    sceneOrder: entry.sceneOrder,
    targetKind,
    ...(entry.draftShotId === undefined ? {} : { shotId: entry.draftShotId }),
  });
  if ((draft?.revision ?? null) !== entry.draftRevision) return 'draft';
  if (await referenceSlotsStale(client, projectId, entry.plan)) return 'references';
  return null;
}

/** The scene checkbox, whose mixed state is the DOM property and not an attribute. */
function SceneShotCheckbox({
  state,
  label,
  describedBy,
  disabled,
  onToggle,
}: {
  state: 'checked' | 'indeterminate' | 'unchecked' | 'disabled';
  label: string;
  describedBy?: string;
  disabled: boolean;
  onToggle: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'indeterminate';
  }, [state]);
  return (
    <label className="board-pick-target" onClick={(event) => event.stopPropagation()}>
      <input
        ref={ref}
        type="checkbox"
        className="board-pick"
        aria-label={label}
        checked={state === 'checked'}
        disabled={disabled || state === 'disabled'}
        {...(describedBy ? { 'aria-describedby': describedBy } : {})}
        onChange={onToggle}
      />
    </label>
  );
}

function StoryboardBoard(
  props: Parameters<typeof ProjectSurface>[0] &
    DetailValuesProps & {
      content: StudioContentView;
      script?: KocScriptView;
      gridSize: ReturnType<typeof readStoryboardGridSize>;
      onGridSize: (size: ReturnType<typeof readStoryboardGridSize>) => void;
      /** A scene a person came here to try again from Kết quả, brought into view (M06-1i §3). */
      focusScene?: number;
      focusShot?: string;
      /** Kịch bản shot keys with unsaved values; each blocks its own shot only (D7). */
      unsavedShotKeys?: readonly string[];
      /** Opens Kịch bản on this shot. */
      onEditShot?: (target: ShotTarget) => void;
    },
) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const { client, content, script, project } = props;
  const focused = useRef<HTMLElement | null>(null);
  useEffect(() => {
    focused.current?.scrollIntoView?.({ block: 'start' });
  }, [props.focusScene]);
  const unsavedShotKeys = props.unsavedShotKeys ?? [];
  const { gridSize, onGridSize: setGridSize } = props;
  const scenes = storyboardScenes(script, content, props.sceneResults);
  const allShots = scenes.flatMap((scene) => scene.shots);
  const [openKey, setOpenKey] = useState<string | undefined>(props.focusShot);
  // Each shot's saved storyboard draft. Undefined until read; null when the shot has none.
  const [drafts, setDrafts] = useState<Record<string, StudioGenerationDraft | null>>({});
  // Values typed into a detail area and not saved, per shot. Values only, as in Tạo (M06-1j2 §7).
  const { unsaved, onUnsaved: setUnsaved } = props;
  const [choosing, setChoosing] = useState('');
  const [selection, setSelection] = useState<string[]>([]);
  const [launch, setLaunch] = useState<{
    entries: StoryboardLaunchEntry[];
    maxConcurrentJobs: number | null;
  }>();
  const [launchOutcomes, setLaunchOutcomes] = useState<Record<string, StoryboardLaunchOutcome>>({});
  const [launchOpening, setLaunchOpening] = useState(false);
  const [launching, setLaunching] = useState(false);
  const launchingRef = useRef(false);
  const [launchApproval, setLaunchApproval] = useState<{
    key: string;
    request: ApprovalRequestView;
    proofId: string;
  }>();
  const [launchCode, setLaunchCode] = useState('');

  // One JSON value naming every shot's draft key, so the reads re-run only when the set changes.
  const draftKeys = JSON.stringify(
    allShots.map((item) => [item.sceneOrder, storyboardDraftShotId(item.shot) ?? '', item.key]),
  );
  useEffect(() => {
    let disposed = false;
    const keys = JSON.parse(draftKeys) as Array<[number, string, string]>;
    void Promise.all(
      keys.map(async ([sceneOrder, shotId, key]) => {
        try {
          const draft = await client.studioGenerationDraftGet({
            contentId: content.id,
            sceneOrder,
            targetKind: 'storyboard',
            ...(shotId === '' ? {} : { shotId }),
          });
          return [[key, draft] as const];
        } catch {
          return [];
        }
      }),
    ).then((entries) => {
      if (!disposed) setDrafts(Object.fromEntries(entries.flat()));
    });
    return () => {
      disposed = true;
    };
  }, [client, content.id, draftKeys]);

  const storyboardFrameLabel = t('generation.storyboardAttached');
  const defaultConfiguration = defaultDraftConfiguration(content, props.capabilities, 'image');
  const rows = scenes.map((entry) => ({
    ...entry,
    shots: entry.shots.map((item) => {
      const inputs = script
        ? storyboardShotInputs({
            client,
            content,
            script,
            scene: entry.scene,
            detail: entry.detail,
            shot: item.shot,
            references: props.references,
            assets: props.assets,
            libraryItems: props.projectLibrary,
            characters: props.characters,
            providers: props.capabilities,
            storyboardFrameLabel,
          })
        : undefined;
      const draft = drafts[item.key];
      // A shot with no saved draft is planned on the storyboard default — what its detail area
      // opens on, and what a batch sends for it.
      const configuration =
        draft === undefined
          ? undefined
          : (draft?.configuration ??
            (inputs
              ? defaultSlotConfiguration(inputs, defaultConfiguration)
              : defaultConfiguration));
      const plan = inputs && configuration ? planSceneGeneration(inputs, configuration) : null;
      const scriptUnsaved = unsavedShotKeys.includes(item.key);
      const dirty = unsaved[item.key]?.dirty ?? false;
      const block = storyboardShotBlock({ scriptUnsaved, draft, dirty, plan });
      const latest = item.result?.generations.at(-1);
      const outcome = latest ? generationOutcome(latest) : null;
      // A status only when it matters, in the order a person needs to act on it.
      const status: MessageKey | null =
        scriptUnsaved || dirty
          ? 'storyboard.status.unsaved'
          : outcome === 'running'
            ? 'storyboard.status.running'
            : outcome === 'failed' || outcome === 'refused'
              ? 'storyboard.status.error'
              : sceneFrameChoiceOwed(item.result, item.frame)
                ? 'storyboard.status.choiceOwed'
                : null;
      const aspect = (draft?.configuration.aspect ?? '') || (content.defaultFormat?.aspect ?? '');
      return { ...item, inputs, draft, configuration, plan, block, status, aspect, latest };
    }),
  }));
  const rowShots = rows.flatMap((entry) => entry.shots);
  const shotLabel = (item: StoryboardShot) =>
    item.shot
      ? t('shotPanel.title', { scene: item.sceneOrder, shot: item.position })
      : t('script.scene', { number: item.sceneOrder });
  const blockCopy = (item: (typeof rowShots)[number]) =>
    item.block === null
      ? ''
      : item.block === 'invalid'
        ? t('create.launch.block.invalid', {
            reasons: (item.plan?.refusals ?? [])
              .map((refusal) => sceneGenerationRefusalCopy(refusal, item.plan, t))
              .join(', '),
          })
        : t(STORYBOARD_SHOT_BLOCK_COPY[item.block]);
  // Nothing blocked is ever launched, however it was ticked; and a shot that becomes blocked leaves
  // the selection for good, so it is not selected again when it becomes eligible (UI-03).
  const launchable = rowShots.filter((item) => selection.includes(item.key) && item.block === null);
  const blockedKeys = JSON.stringify(
    rowShots.filter((item) => item.block !== null).map((item) => item.key),
  );
  useEffect(() => {
    const blocked = new Set(JSON.parse(blockedKeys) as string[]);
    setSelection((current) => {
      const kept = current.filter((key) => !blocked.has(key));
      return kept.length === current.length ? current : kept;
    });
  }, [blockedKeys]);
  const presenceMode = generationPresenceMode(props.presence);

  const resetLaunch = () => {
    setLaunch(undefined);
    setLaunchOutcomes({});
    setLaunchApproval(undefined);
    setLaunchCode('');
  };
  // A review describes what is saved now. If a reviewed shot's draft, content or model moves while
  // it is open, it closes rather than describing something else; it is never rebuilt silently. A
  // shot that already has an outcome is settled: its row keeps saying what happened to it.
  const launchStale = Boolean(
    launch?.entries.some((entry) => {
      if (launchOutcomes[entry.key]) return false;
      const item = rowShots.find((candidate) => candidate.key === entry.key);
      if (!item) return true;
      return (
        (item.draft === undefined ? -1 : (item.draft?.revision ?? null)) !== entry.draftRevision ||
        (unsaved[entry.key]?.dirty ?? false) ||
        (item.shot?.contentRevision ?? null) !== entry.shotContentRevision ||
        item.block !== null
      );
    }),
  );
  useEffect(() => {
    if (launchStale && !launchingRef.current) resetLaunch();
  }, [launchStale]);

  const toggleShot = (key: string) => {
    setSelection((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key],
    );
    resetLaunch();
  };
  const toggleScene = (eligibleKeys: string[]) => {
    const state = storyboardSceneSelection(eligibleKeys, selection);
    if (state === 'disabled') return;
    setSelection((current) =>
      state === 'checked'
        ? current.filter((key) => !eligibleKeys.includes(key))
        : [...current, ...eligibleKeys.filter((key) => !current.includes(key))],
    );
    resetLaunch();
  };

  const openLaunchReview = async () => {
    if (!script || launchingRef.current) return;
    setLaunchOpening(true);
    resetLaunch();
    const maxConcurrentJobs = await (client.systemSettingsGet?.() ?? Promise.resolve(null)).then(
      (settings) => settings?.maxConcurrentJobs ?? null,
      () => null,
    );
    const entries: StoryboardLaunchEntry[] = [];
    // Scene order, then shot order: also the order the jobs are enqueued in.
    for (const item of [...launchable].sort(
      (left, right) => left.sceneOrder - right.sceneOrder || left.position - right.position,
    )) {
      if (!item.plan || item.draft === undefined) continue;
      const entry: StoryboardLaunchEntry = {
        key: item.key,
        sceneOrder: item.sceneOrder,
        shotId: item.shot?.shotId ?? null,
        position: item.position,
        description: item.description,
        draftRevision: item.draft?.revision ?? null,
        draftShotId: storyboardDraftShotId(item.shot),
        shotContentRevision: item.shot?.contentRevision ?? null,
        scriptRevision: script.revision,
        usesDefault: item.draft === null,
        plan: item.plan,
        target: {
          kind: 'storyboard',
          projectId: project.projectId,
          contentId: content.id,
          sceneOrder: item.sceneOrder,
          ...(item.shot
            ? { shotId: item.shot.shotId, expectedShotContentRevision: item.shot.contentRevision }
            : {}),
        },
      };
      try {
        entry.preflight = await client.studioGenerationPreflight({
          projectId: project.projectId,
          providerId: item.plan.provider?.id ?? '',
          request: item.plan.settings,
          authorizedBudget: item.plan.intent.authorizedCreditBudget,
        });
      } catch (error) {
        if (isStudioSessionFailure(error)) errors.report(error);
        entry.preflightFailure = sceneLaunchFailure(error);
      }
      entries.push(entry);
    }
    setLaunch({ entries, maxConcurrentJobs });
    setLaunchOpening(false);
  };

  /**
   * The frozen request is still the one that would be sent (§4): the shot's content, its draft and
   * the model's availability, read again now. A change refuses this shot as stale; the request is
   * never altered to fit, and the other shots continue.
   */
  const revalidate = (entry: StoryboardLaunchEntry) =>
    revalidateShotLaunch(
      client,
      content.id,
      project.projectId,
      script?.id ?? '',
      'storyboard',
      'image',
      entry,
    );

  const prepareLaunchShot = (entry: StoryboardLaunchEntry) => {
    if (!script)
      throw new BrowserApplicationError('PREFLIGHT_BLOCKED', false, t('create.noScenes'));
    if (entry.preflightFailure)
      throw new BrowserApplicationError(
        entry.preflightFailure.code,
        false,
        entry.preflightFailure.message,
      );
    return prepareGenerationApproval({
      client,
      script,
      intent: entry.plan.intent,
      preflightView: entry.preflight,
      target: entry.target,
      t,
    });
  };

  // Queued shots are done, and a stale shot needs a new review: only a failed one may be confirmed
  // again here, with a new approval and a new id.
  const pendingEntries = (launch?.entries ?? []).filter(
    (entry) =>
      selection.includes(entry.key) &&
      launchOutcomes[entry.key]?.state !== 'queued' &&
      launchOutcomes[entry.key]?.state !== 'stale',
  );

  const finishLaunch = async (outcomes: Record<string, StoryboardLaunchOutcome>) => {
    // Queued shots leave the selection; failed and stale ones stay, so a second confirmation can
    // only re-attempt those — with new approvals and new ids, after a new review.
    setSelection((current) => current.filter((key) => outcomes[key]?.state !== 'queued'));
    await errors.capture(props.onRefresh, { project: project.projectId });
  };

  /** One confirmation: each pending shot, in order, with its own approval, intent and id. */
  const confirmLaunch = async () => {
    if (!script || launchingRef.current || pendingEntries.length === 0) return;
    if (presenceMode === 'per_action') return;
    const presenceField: ApprovalPresence =
      presenceMode === 'session' && props.presence?.session
        ? { sessionId: props.presence.session.id }
        : null;
    launchingRef.current = true;
    setLaunching(true);
    const launches = pendingEntries.map((entry) => ({
      entry,
      clientRequestId: newClientRequestId(),
    }));
    const outcomes: Record<string, StoryboardLaunchOutcome> = {};
    for (const { entry, clientRequestId } of launches) {
      let outcome: StoryboardLaunchOutcome;
      try {
        const stale = await revalidate(entry);
        if (stale) {
          outcome = { state: 'stale', reason: stale };
        } else {
          const approval = await prepareLaunchShot(entry);
          const job = await startApprovedGeneration({
            decisionClient: props.decisionClient,
            liveClient: props.liveClient,
            script,
            approval,
            presence: presenceField,
            intent: entry.plan.intent,
            target: entry.target,
            clientRequestId,
          });
          outcome = { state: 'queued', jobId: job.id };
        }
      } catch (error) {
        if (isStudioSessionFailure(error)) errors.report(error);
        outcome = { state: 'failed', ...sceneLaunchFailure(error) };
      }
      outcomes[entry.key] = outcome;
      setLaunchOutcomes((current) => ({ ...current, [entry.key]: outcome }));
    }
    await finishLaunch(outcomes);
    launchingRef.current = false;
    setLaunching(false);
  };

  /** One shot under per-action presence: the code is asked for, as on the open detail area. */
  const requestLaunchCode = async () => {
    const [entry] = pendingEntries;
    if (!entry || pendingEntries.length !== 1 || launchingRef.current) return;
    launchingRef.current = true;
    setLaunching(true);
    try {
      const stale = await revalidate(entry);
      if (stale) {
        setLaunchOutcomes((current) => ({
          ...current,
          [entry.key]: { state: 'stale', reason: stale },
        }));
      } else {
        const request = await prepareLaunchShot(entry);
        const challenge = await props.decisionClient.presenceChallengeCreate({
          purpose: 'approval_decision',
          subjectId: request.id,
          subjectRevision: request.revision,
          decision: 'approve',
        });
        setLaunchApproval({ key: entry.key, request, proofId: challenge.proofId });
      }
    } catch (error) {
      if (isStudioSessionFailure(error)) errors.report(error);
      const outcome: StoryboardLaunchOutcome = { state: 'failed', ...sceneLaunchFailure(error) };
      setLaunchOutcomes((current) => ({ ...current, [entry.key]: outcome }));
    }
    launchingRef.current = false;
    setLaunching(false);
  };

  const confirmLaunchWithCode = async () => {
    const entry = pendingEntries.find((item) => item.key === launchApproval?.key);
    if (!script || !entry || !launchApproval || launchingRef.current || !launchCode.trim()) return;
    launchingRef.current = true;
    setLaunching(true);
    let outcome: StoryboardLaunchOutcome;
    try {
      const job = await startApprovedGeneration({
        decisionClient: props.decisionClient,
        liveClient: props.liveClient,
        script,
        approval: launchApproval.request,
        presence: { proofId: launchApproval.proofId, code: launchCode.trim() },
        intent: entry.plan.intent,
        target: entry.target,
        clientRequestId: newClientRequestId(),
      });
      outcome = { state: 'queued', jobId: job.id };
    } catch (error) {
      if (isStudioSessionFailure(error)) errors.report(error);
      outcome = { state: 'failed', ...sceneLaunchFailure(error) };
    }
    setLaunchOutcomes((current) => ({ ...current, [entry.key]: outcome }));
    setLaunchApproval(undefined);
    setLaunchCode('');
    await finishLaunch({ [entry.key]: outcome });
    launchingRef.current = false;
    setLaunching(false);
  };

  const choose = async (item: StoryboardShot, assetId: string) => {
    setChoosing(assetId);
    const updated = await errors.capture(
      () =>
        client.studioSceneFrameChoose({
          contentId: content.id,
          sceneOrder: item.sceneOrder,
          assetId,
          ...(item.shot ? { shotId: item.shot.shotId } : {}),
        }),
      { project: project.projectId, scene: String(item.sceneOrder) },
    );
    if (updated) await errors.capture(props.onRefresh, { project: project.projectId });
    setChoosing('');
  };

  const launchEntries = launch?.entries ?? [];
  const launchBudgetTotal = launchEntries.reduce(
    (sum, entry) => sum + entry.plan.intent.authorizedCreditBudget,
    0,
  );
  const presenceBlocksSet = presenceMode === 'per_action' && pendingEntries.length >= 2;
  const totalSeconds = allShots.reduce((sum, item) => sum + item.durationSeconds, 0);

  const renderDetail = (item: (typeof rowShots)[number], entry: StoryboardScene) => {
    if (!script || !item.inputs) return null;
    const preserved = unsaved[item.key]?.configuration;
    const kichBanBlock = item.block === 'shot_unsaved' ? blockCopy(item) : '';
    const candidates = (item.result?.generations ?? []).flatMap((generation) =>
      generation.candidates
        .filter(
          (candidate) =>
            candidate.usable &&
            candidate.assetId !== null &&
            (candidate.mimeType ?? '').startsWith('image/'),
        )
        .map((candidate) => ({ generation, candidate })),
    );
    return (
      <section
        id={`storyboard-detail-${item.key}`}
        className="board-detail"
        aria-label={shotLabel(item)}
      >
        <header className="board-detail-head">
          <h3>{shotLabel(item)}</h3>
          <button
            className="button button-quiet"
            type="button"
            onClick={() => setOpenKey(undefined)}
          >
            {t('storyboard.detail.close')}
          </button>
        </header>
        <div className="board-detail-description">
          <span className="eyebrow">{t('storyboard.detail.description')}</span>
          <p>{item.description}</p>
          {props.onEditShot && (
            <button
              className="button button-quiet"
              type="button"
              onClick={() =>
                props.onEditShot?.(
                  item.shot
                    ? {
                        key: item.shot.shotId,
                        kind: 'shot',
                        sceneOrder: item.sceneOrder,
                        shotId: item.shot.shotId,
                      }
                    : {
                        key: implicitShotKey(item.sceneOrder),
                        kind: 'implicit',
                        sceneOrder: item.sceneOrder,
                        shotId: null,
                      },
                )
              }
            >
              {t('storyboard.detail.editScript')}
            </button>
          )}
        </div>
        <GenerationSurface
          // The shot is the subject of the request: its review, approval and presence never carry
          // over to another shot (M06-1g review F1).
          key={item.key}
          libraryItems={props.projectLibrary}
          client={client}
          decisionClient={props.decisionClient}
          liveClient={props.liveClient}
          project={project}
          content={content}
          script={script}
          mediaType="image"
          defaultConfiguration={item.configuration ?? defaultConfiguration}
          prompt={item.inputs.prompt}
          target={{
            kind: 'storyboard',
            projectId: project.projectId,
            contentId: content.id,
            sceneOrder: item.sceneOrder,
            ...(item.shot
              ? { shotId: item.shot.shotId, expectedShotContentRevision: item.shot.contentRevision }
              : {}),
          }}
          references={props.references}
          assets={props.assets}
          additionalReferenceIds={item.inputs.attachments.referenceIds}
          charactersWithoutImage={item.inputs.attachments.withoutCanonicalImage}
          sceneHasNoCharacters={
            (content.sceneCharacterIds?.[String(item.sceneOrder)] ?? []).length === 0
          }
          characterTraits={item.inputs.attachments.traits}
          jobEvents={props.jobEvents}
          {...(item.latest ? { activeGeneration: item.latest } : {})}
          composePrompt
          {...(item.inputs.anchorReferenceId
            ? { anchorReferenceId: item.inputs.anchorReferenceId }
            : {})}
          requirements={entry.detail?.referenceRequirements ?? []}
          providers={props.capabilities}
          {...(props.status ? { status: props.status } : {})}
          {...(props.presence ? { presence: props.presence } : {})}
          {...(preserved ? { preservedConfiguration: preserved } : {})}
          {...(kichBanBlock ? { launchBlockedReason: kichBanBlock } : {})}
          discardable
          {...(item.shot && !item.shot.isPrimary ? { draftShotId: item.shot.shotId } : {})}
          saveLabel={t('storyboard.detail.save')}
          reviewLabel={t('storyboard.detail.review')}
          onConfigurationChange={(configuration, dirty) =>
            setUnsaved((current) => retainDetailValue(current, item.key, configuration, dirty))
          }
          onDraftSaved={(saved) => setDrafts((current) => ({ ...current, [item.key]: saved }))}
          onRefresh={props.onRefresh}
        />
        <section className="board-candidates" aria-label={t('storyboard.detail.candidates')}>
          <h4>{t('storyboard.detail.candidates')}</h4>
          {/* How this shot's frame came to be the one, and — since the machine never replaces a
              person's choice — whether a later generation produced something nobody has looked at
              (M06-1g §1). Said here, beside the candidates, rather than on the board. */}
          {item.frame && (
            <p className="field-note">
              {t(
                item.frame.chosenBy === 'person'
                  ? 'storyboard.frameChosen'
                  : 'storyboard.frameOnlyCandidate',
              )}
            </p>
          )}
          {sceneHasUnreviewedResults(item.result, item.frame) && (
            <p className="field-note frame-unreviewed">{t('storyboard.frameSuperseded')}</p>
          )}
          {candidates.length === 0 ? (
            <p className="field-note">{t('storyboard.detail.noCandidates')}</p>
          ) : (
            <div className="candidate-grid">
              {candidates.map(({ generation, candidate }) => {
                const chosen = item.frame?.assetId === candidate.assetId;
                return (
                  <div
                    key={`${generation.jobId}-${String(candidate.ordinal)}`}
                    className={`candidate${chosen ? ' candidate-chosen' : ''}`}
                  >
                    <CandidateMedia candidate={candidate} client={client} />
                    {chosen && (
                      <small className="candidate-chosen-mark">{t('results.chosen')}</small>
                    )}
                    <button
                      className="button button-secondary"
                      type="button"
                      disabled={chosen || choosing !== ''}
                      onClick={() => void choose(item, candidate.assetId as string)}
                    >
                      {t('storyboard.detail.use')}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </section>
    );
  };

  return (
    <section className={`storyboard-surface storyboard-board board-size-${gridSize}`}>
      <header className="page-heading board-heading">
        <BoardSizeControl size={gridSize} onChange={setGridSize} />
        <h2>
          {t('storyboard.board.summary', {
            title: content.title,
            scenes: scenes.length,
            shots: allShots.length,
            seconds: totalSeconds,
          })}
        </h2>
        {content.defaultFormat?.aspect && (
          <p className="mono">
            {t('storyboard.board.aspect', { aspect: content.defaultFormat.aspect })}
          </p>
        )}
      </header>
      <FlowTabHint client={client} results={props.sceneResults} />
      {launchable.length > 0 && (
        <div
          className="create-launch-bar board-launch-bar"
          role="group"
          aria-label={t('storyboard.launch.barLabel')}
        >
          <strong>{t('storyboard.launch.selected', { count: launchable.length })}</strong>
          <div className="form-actions">
            <button
              className="button button-primary"
              type="button"
              disabled={launchOpening || launching}
              onClick={() => void openLaunchReview()}
            >
              {t('storyboard.launch.review', { count: launchable.length })}
            </button>
            <button
              className="button button-secondary"
              type="button"
              disabled={launching}
              onClick={() => {
                setSelection([]);
                resetLaunch();
              }}
            >
              {t('create.launch.clear')}
            </button>
          </div>
          {presenceMode === 'per_action' && (
            <small className="field-note">{t('storyboard.launch.presenceNeeded')}</small>
          )}
        </div>
      )}
      {launch && (
        <section
          className="confirmation-panel create-launch-review"
          aria-label={t('storyboard.launch.title')}
        >
          <h3>{t('storyboard.launch.title')}</h3>
          <div className="create-launch-totals">
            <p>{t('storyboard.launch.jobs', { count: launchEntries.length })}</p>
            <p>
              {t('create.launch.concurrency', {
                count: launch.maxConcurrentJobs ?? t('common.unknown'),
              })}
            </p>
            <p className="mono">{t('create.launch.budgetTotal', { amount: launchBudgetTotal })}</p>
          </div>
          {launchEntries.map((entry) => {
            const { plan } = entry;
            const outcome = launchOutcomes[entry.key];
            const failure =
              outcome?.state === 'failed' ? outcome : (entry.preflightFailure ?? null);
            const label = entry.shotId
              ? t('shotPanel.title', { scene: entry.sceneOrder, shot: entry.position })
              : t('script.scene', { number: entry.sceneOrder });
            return (
              <article
                key={entry.key}
                className="create-launch-scene"
                data-shot-key={entry.key}
                aria-label={label}
              >
                <h4>
                  {label} · {entry.description}
                </h4>
                {entry.usesDefault && (
                  <p className="field-note">{t('storyboard.launch.default')}</p>
                )}
                <dl>
                  <div>
                    <dt>{t('create.launch.providerModel')}</dt>
                    <dd className="mono">
                      {plan.provider?.displayName ?? plan.intent.settings.model} ·{' '}
                      {plan.intent.settings.model}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('confirm.settings')}</dt>
                    <dd className="mono">
                      {t(`generation.mediaType.${plan.intent.settings.mediaType}`)} ·{' '}
                      {plan.aspectRatio} · ×{plan.intent.settings.batchCount}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('confirm.references')}</dt>
                    <dd>
                      {plan.confirmationReferences.length === 0 ? (
                        <span>{t('confirm.noReferences')}</span>
                      ) : (
                        <ul className="confirm-references">
                          {plan.confirmationReferences.map((reference) => (
                            <li key={reference.key}>
                              <ReferenceThumbnail reference={reference} />
                              <ReferenceCaption reference={reference} />
                            </li>
                          ))}
                        </ul>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('confirm.what')}</dt>
                    {/* The text the intent carries, character for character. */}
                    <dd className="confirm-prompt">{plan.intent.prompt}</dd>
                  </div>
                  <div>
                    <dt>{t('confirm.budget')}</dt>
                    <dd className="mono">
                      {entry.preflight
                        ? `${String(entry.preflight.authorizedBudget.amount)} ${entry.preflight.authorizedBudget.unit}`
                        : `${String(plan.intent.authorizedCreditBudget)} credit`}
                    </dd>
                  </div>
                </dl>
                {entry.preflight && !entry.preflight.canSubmit && (
                  <p className="provider-notice">
                    {providerGenerationRefusalCopy(
                      entry.preflight.refusalReason ?? 'studio_request_incomplete',
                      t,
                    )}
                  </p>
                )}
                <CreditCeilingNotice warning={entry.preflight?.creditCeilingWarning} />
                {outcome?.state === 'queued' && (
                  <p className="save-status saved" role="status">
                    {t('create.launch.queued', { id: outcome.jobId })}
                  </p>
                )}
                {outcome?.state === 'stale' && (
                  <p className="provider-notice" role="alert">
                    {t('storyboard.launch.stale', {
                      reason: t(`storyboard.stale.${outcome.reason}`),
                    })}
                  </p>
                )}
                {failure && (
                  <div className="create-launch-failure" role="alert">
                    <p>{t('create.launch.failed', { message: failure.message })}</p>
                    <code className="mono">{failure.code}</code>
                    <ErrorReportButton
                      fields={{
                        time: new Date().toISOString(),
                        project: project.projectId,
                        scene: String(entry.sceneOrder),
                        errorCode: failure.code,
                        correlationId: 'not_available',
                        jobId: 'not_available',
                        provider: plan.provider?.id ?? 'not_available',
                        locatorVersion: 'not_available',
                        appVersion: '1',
                      }}
                    />
                  </div>
                )}
              </article>
            );
          })}
          {launching && (
            <p className="field-note" role="status">
              {t('storyboard.launch.running')}
            </p>
          )}
          {presenceBlocksSet && (
            <div className="create-launch-presence">
              <p className="provider-notice">{t('storyboard.launch.presenceNeeded')}</p>
              <PresenceBar
                decisionClient={props.decisionClient}
                {...(props.presence ? { presence: props.presence } : {})}
                onChanged={props.onPresenceChanged ?? props.onRefresh}
              />
            </div>
          )}
          <div className="form-actions">
            <button
              className="button button-secondary"
              type="button"
              disabled={launching}
              onClick={resetLaunch}
            >
              {t('confirm.cancel')}
            </button>
            {pendingEntries.length > 0 &&
              (presenceMode === 'per_action' && pendingEntries.length === 1 ? (
                launchApproval ? (
                  <div className="presence-inline">
                    <label>
                      {t('generation.presenceCode')}
                      <input
                        value={launchCode}
                        onChange={(event) => setLaunchCode(event.target.value)}
                      />
                    </label>
                    <button
                      className="button button-primary"
                      type="button"
                      disabled={launching || !launchCode.trim()}
                      onClick={() => void confirmLaunchWithCode()}
                    >
                      {t('generation.approveAndStart')}
                    </button>
                  </div>
                ) : (
                  <button
                    className="button button-primary"
                    type="button"
                    disabled={launching}
                    onClick={() => void requestLaunchCode()}
                  >
                    {t('generation.requestCode')}
                  </button>
                )
              ) : (
                <button
                  className="button button-primary"
                  type="button"
                  disabled={launching || presenceBlocksSet}
                  onClick={() => void confirmLaunch()}
                >
                  {t('storyboard.launch.confirm', { count: pendingEntries.length })}
                </button>
              ))}
          </div>
        </section>
      )}
      <div className="board-scenes">
        {rows.map((entry) => {
          const eligibleKeys = entry.shots
            .filter((item) => item.block === null)
            .map((item) => item.key);
          const sceneState = storyboardSceneSelection(eligibleKeys, selection);
          const sceneReasonId = `storyboard-scene-reason-${String(entry.scene.order)}`;
          const sceneSeconds = entry.shots.reduce((sum, item) => sum + item.durationSeconds, 0);
          return (
            <section
              key={entry.scene.order}
              className={`board-scene${props.focusScene === entry.scene.order ? ' board-scene-focused' : ''}`}
              data-scene-order={entry.scene.order}
              aria-label={t('script.scene', { number: entry.scene.order })}
              {...(props.focusScene === entry.scene.order ? { ref: focused } : {})}
            >
              <header className="board-scene-head">
                <SceneShotCheckbox
                  state={sceneState}
                  label={t('storyboard.pick.scene', { number: entry.scene.order })}
                  disabled={launching}
                  {...(sceneState === 'disabled' ? { describedBy: sceneReasonId } : {})}
                  onToggle={() => toggleScene(eligibleKeys)}
                />
                <h3>
                  {t('storyboard.scene.heading', {
                    number: entry.scene.order,
                    title: entry.title,
                    shots: entry.shots.length,
                    seconds: sceneSeconds,
                  })}
                </h3>
                {sceneState === 'disabled' && (
                  <small id={sceneReasonId} className="create-scene-launch-reason">
                    {t('storyboard.pick.sceneNone')}
                  </small>
                )}
              </header>
              <div className="board-grid">
                {entry.shots.flatMap((item) => {
                  const open = openKey === item.key;
                  const label = shotLabel(item);
                  const reasonId = `storyboard-shot-reason-${item.key}`;
                  const number = String(item.position).padStart(2, '0');
                  const card = (
                    <article
                      key={item.key}
                      className={`board-card${open ? ' board-card-open' : ''}`}
                      data-shot-key={item.key}
                      aria-label={label}
                    >
                      <button
                        type="button"
                        className="board-card-target"
                        aria-expanded={open}
                        aria-controls={`storyboard-detail-${item.key}`}
                        aria-label={t('storyboard.card.open', { label })}
                        onClick={() => setOpenKey(open ? undefined : item.key)}
                      >
                        <BoardFrame
                          frame={item.frame}
                          aspect={item.aspect}
                          label={label}
                          client={client}
                        />
                        <span className="board-card-line" title={item.description}>
                          <span className="mono">{`${number} · `}</span>
                          <span className="board-card-description">{item.description}</span>
                          <span className="mono">{` · ${String(item.durationSeconds)}s`}</span>
                        </span>
                        {item.status && (
                          <span
                            className={`board-card-status board-card-status-${item.status.split('.').at(-1) ?? ''}`}
                          >
                            {t(item.status)}
                          </span>
                        )}
                      </button>
                      {/* Its own control in the corner, never inside the card's button: ticking
                          selects the shot, clicking the card opens it, and neither does the other. */}
                      <label
                        className="board-pick-target board-card-pick"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          className="board-pick"
                          aria-label={t('storyboard.pick.shot', { label })}
                          checked={item.block === null && selection.includes(item.key)}
                          disabled={item.block !== null || launching}
                          {...(item.block === null ? {} : { 'aria-describedby': reasonId })}
                          onChange={() => toggleShot(item.key)}
                        />
                      </label>
                      {!item.frame && (
                        <button
                          className="button button-secondary board-card-generate"
                          type="button"
                          onClick={() => setOpenKey(item.key)}
                        >
                          {t('storyboard.card.generate')}
                        </button>
                      )}
                      {item.block !== null && (
                        <small id={reasonId} className="create-scene-launch-reason">
                          {blockCopy(item)}
                        </small>
                      )}
                    </article>
                  );
                  return open
                    ? [
                        card,
                        <Fragment key={`${item.key}-detail`}>{renderDetail(item, entry)}</Fragment>,
                      ]
                    : [card];
                })}
              </div>
            </section>
          );
        })}
      </div>
      {scenes.length === 0 && <p className="field-note">{t('create.noScenes')}</p>}
    </section>
  );
}

/**
 * The storyboard prompt of a scene's frame generation.
 *
 * An empty storyboard prompt falls back to the scene's own words: a scene record written by the
 * Studio or by the 027 backfill has one, and an empty string is not a prompt (M06-1h §1). An explicit
 * scene (M06-2a) is generated as its primary shot by flag, so the same rule reads the primary shot's
 * storyboard prompt, else its visual description.
 */
export function storyboardFramePrompt(
  scene: { description: string },
  detail: StudioSceneCreativeDetailView | undefined,
): string {
  const primary = primaryStudioShot(detail);
  if (primary)
    return primary.storyboardPrompt !== '' ? primary.storyboardPrompt : primary.visualDescription;
  return detail?.storyboardPrompt !== undefined && detail.storyboardPrompt !== ''
    ? detail.storyboardPrompt
    : scene.description;
}

/**
 * The configuration a request starts on when nothing is saved for it: the first compatible
 * provider, its first model in capability order, the content item's own format, one output and the
 * default ceiling. The open form starts here, and a storyboard shot with no saved draft is planned
 * and sent on exactly this (M06-2c1) — so the default a review shows is the one a form shows.
 */
function draftConfigurationJson(configuration: StudioDraftConfiguration): string {
  // Field insertion order differs between defaults, parsed drafts and edits.
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(configuration).sort(([left], [right]) => left.localeCompare(right)),
    ),
  );
}

/** A person may review a reference trim; the review action persists it before preflight. */
export function draftOnlyRemovesReferences(
  inputs: SceneGenerationInputs,
  saved: StudioDraftConfiguration,
  current: StudioDraftConfiguration,
): boolean {
  const withoutReferences = (value: StudioDraftConfiguration) =>
    draftConfigurationJson({
      ...value,
      pickedReferenceKeys: [],
      detachedKeys: [],
      referenceSlots: [],
    });
  if (withoutReferences(saved) !== withoutReferences(current)) return false;
  const before = planSceneGeneration(inputs, saved);
  const after = planSceneGeneration(inputs, current);
  const orderedSubset = <T,>(values: T[], original: T[]) =>
    JSON.stringify(
      original.filter((item) =>
        values.some((value) => JSON.stringify(value) === JSON.stringify(item)),
      ),
    ) === JSON.stringify(values);
  return (
    after.intentReferences.length < before.intentReferences.length &&
    orderedSubset(after.intentReferences, before.intentReferences) &&
    orderedSubset(current.pickedReferenceKeys, saved.pickedReferenceKeys) &&
    saved.detachedKeys.every((key) => current.detachedKeys.includes(key)) &&
    orderedSubset(
      current.referenceSlots ?? after.prefilledReferenceSlots,
      saved.referenceSlots ?? before.prefilledReferenceSlots,
    )
  );
}

export function defaultDraftConfiguration(
  content: StudioContentView,
  providers: ProviderCapabilityView[],
  mediaType: 'image' | 'video',
): StudioDraftConfiguration {
  const provider = generationCompatibleProviders(providers, mediaType)[0];
  return {
    providerId: provider?.id ?? '',
    model: providerMediaCapabilities(provider, mediaType)[0]?.models[0] ?? '',
    aspect: content.defaultFormat?.aspect ?? '',
    resolution: content.defaultFormat?.resolution ?? '',
    duration: content.defaultFormat?.duration ?? '',
    batchCount: 1,
    budget: DEFAULT_GENERATION_SPEND_CEILING_CREDITS,
    promptOverride: null,
    pickedReferenceKeys: [],
    detachedKeys: [],
    ...(mediaType === 'video' ? { videoMode: 'Ingredients' as const } : {}),
  };
}

/** The same default seeds the video detail and review; saved drafts always win. */
export function videoDefaultConfiguration(
  content: StudioContentView,
  providers: ProviderCapabilityView[],
  durationSeconds: number,
): StudioDraftConfiguration {
  const configuration = defaultDraftConfiguration(content, providers, 'video');
  const provider = generationCompatibleProviders(providers, 'video')[0];
  const capability = providerMediaCapabilities(provider, 'video')[0];
  const durations = providerDurationValues(capability, configuration.videoMode)
    .map((value) => ({ value, seconds: Number.parseFloat(value) }))
    .filter((item) => Number.isFinite(item.seconds))
    .sort((a, b) => a.seconds - b.seconds);
  const duration = durations.find((item) => item.seconds >= durationSeconds);
  return {
    ...configuration,
    resolution:
      ['9:16', '16:9'].includes(configuration.aspect) && capability?.resolutions.includes('720p')
        ? '720p'
        : (capability?.resolutions[0] ?? ''),
    duration: duration?.value ?? '',
  };
}
export function videoDurationAdjustment(
  durationSeconds: number,
  configuration: StudioDraftConfiguration,
): string | null {
  return Number.parseFloat(configuration.duration) === durationSeconds
    ? null
    : String(durationSeconds) + 's → ' + configuration.duration;
}
/** A chip reads this shot's existing job projection. */
export function videoProductionStatus(
  result: StudioSceneResultView | undefined,
  block: SceneLaunchBlock | null,
): { key: MessageKey; count: number } {
  const jobs =
    projectSceneJobs(result ? [result] : [])[0]?.jobs.filter(
      (node) => node.job.targetKind === 'content_result',
    ) ?? [];
  if (jobs.some((node) => node.moving)) return { key: 'production.running', count: 0 };
  const latest = jobs.at(-1);
  if (latest?.status === 'unknown') return { key: 'production.uncertain', count: 0 };
  if (latest?.status === 'failed' || latest?.status === 'refused')
    return { key: 'production.failed', count: 0 };
  const count = jobs.reduce((sum, node) => sum + node.usableCount, 0);
  if (count > 0) return { key: 'production.hasVideo', count };
  return { key: block === null ? 'production.ready' : 'production.blocked', count: 0 };
}
export function flowTabIsDriven(results: readonly StudioSceneResultView[]): boolean {
  return results.some((scene) =>
    scene.generations.some(
      (job) =>
        job.providerId === 'google_flow' && projectStudioJob(job).moving && job.state === 'running',
    ),
  );
}
function FlowTabHint({
  results,
  client,
}: {
  results: readonly StudioSceneResultView[];
  client: StudioBrowserClient;
}) {
  const { t } = useI18n();
  const [globalDriven, setGlobalDriven] = useState(false);
  useEffect(() => {
    let disposed = false;
    const read = async () => {
      try {
        const view = await client.studioJobCenter();
        if (!disposed)
          setGlobalDriven(
            flowTabIsDriven([
              {
                sceneOrder: 0,
                sceneLabel: '',
                generations: (view?.entries ?? []).map((entry) => entry.generation),
                requestedOutputCount: 0,
                usableOutputCount: 0,
              },
            ]),
          );
      } catch {
        if (!disposed) setGlobalDriven(false);
      }
    };
    void read();
    // Global jobs can stop while this project has no moving jobs, so its project watcher is idle.
    // Read only the existing projection at the shared cadence; this never contacts the provider.
    const timer = setInterval(() => void read(), STUDIO_JOB_POLL_MILLISECONDS);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [client]);
  return globalDriven || flowTabIsDriven(results) ? (
    <p className="field-note flow-tab-hint" role="status">
      {t('production.flowHint')}
    </p>
  ) : null;
}

/** `Veo 3.1 Lite · 16:9 · 720p · 8s · ×2` — what a scene's saved draft will send (M06-1j2 §7). */
export function draftConfigurationSummary(
  configuration: StudioDraftConfiguration,
  mediaType: 'image' | 'video',
): string {
  return [
    configuration.model,
    configuration.aspect,
    mediaType === 'video' ? configuration.resolution : '',
    mediaType === 'video' ? configuration.duration : '',
    mediaType === 'video' ? (configuration.videoMode ?? 'Ingredients') : '',
    `×${String(configuration.batchCount)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Why a scene cannot be ticked for a multi-scene launch, in the order they are checked (§2.2). */
export type SceneLaunchBlock =
  'shot_unsaved' | 'not_saved' | 'dirty' | 'frame_choice' | 'model_unavailable' | 'invalid';

/**
 * Whether a scene may join a multi-scene launch (MULTI-SCENE-LAUNCH-01 §2.2).
 *
 * A saved draft or the video default can launch. Unsaved edits still block their own shot;
 * the review shows the exact plan, using the same inputs as the detail form.
 */
export function sceneLaunchBlock(input: {
  /**
   * The shot this scene generates — its primary, or its implicit shot — has unsaved values in Kịch
   * bản (Amendment A02 §4, D7). Tạo sends saved content only, so the person could otherwise read
   * new text and send the old. Checked first: the content comes before its configuration.
   */
  shotUnsaved?: boolean;
  draft: StudioGenerationDraft | null | undefined;
  dirty: boolean;
  frameChoiceOwed: boolean;
  plan: { canReview: boolean; refusals?: readonly SceneGenerationRefusal[] } | null;
}): SceneLaunchBlock | null {
  if (input.shotUnsaved) return 'shot_unsaved';
  if (input.draft === undefined) return 'not_saved';
  if (input.dirty) return 'dirty';
  if (input.frameChoiceOwed) return 'frame_choice';
  // Its own reason rather than one more entry in a list: the settings that follow from a missing
  // capability would otherwise read as several faults where there is one (FLOW-MODEL-CATALOG-02).
  if (input.plan?.refusals?.includes('model_unavailable')) return 'model_unavailable';
  if (!input.plan?.canReview) return 'invalid';
  return null;
}

const SCENE_LAUNCH_BLOCK_COPY: Record<Exclude<SceneLaunchBlock, 'invalid'>, MessageKey> = {
  shot_unsaved: 'create.launch.block.shotUnsaved',
  not_saved: 'storyboard.block.loading',
  dirty: 'create.launch.block.dirty',
  frame_choice: 'create.launch.block.frameChoice',
  model_unavailable: 'generation.modelUnavailableBlock',
};

const SCENE_GENERATION_REFUSAL_COPY: Record<SceneGenerationRefusal, MessageKey> = {
  provider: 'create.launch.refusal.provider',
  prompt: 'create.launch.refusal.prompt',
  model: 'create.launch.refusal.model',
  model_unavailable: 'generation.modelUnavailableRefusal',
  batch: 'create.launch.refusal.batch',
  references: 'create.launch.refusal.references',
  aspect: 'create.launch.refusal.aspect',
  resolution: 'create.launch.refusal.resolution',
  duration: 'create.launch.refusal.duration',
  reference_missing: 'create.launch.refusal.referenceMissing',
  frame_missing: 'create.launch.refusal.frameMissing',
  requirement: 'create.launch.refusal.requirement',
  frames_references: 'create.launch.refusal.framesReferences',
};

/** Explain the actual reference gate consistently in Storyboard and Create, without changing the plan. */
export function sceneGenerationRefusalCopy(
  refusal: SceneGenerationRefusal,
  plan: Pick<SceneGenerationPlan, 'settings' | 'intentReferences'> | null | undefined,
  t: Translate,
): string {
  if (
    refusal === 'references' &&
    plan?.intentReferences.length &&
    omni12ReferencesUnverified(plan.settings.model)
  )
    return t(
      omni12PreparedRouteShape(plan)
        ? 'generation.omni12UsePrepare'
        : 'generation.omni12ReferencesUnverified',
    );
  return t(SCENE_GENERATION_REFUSAL_COPY[refusal]);
}

/** One scene of an open multi-scene review, frozen when the review opened. */
type SceneLaunchEntry = StoryboardLaunchEntry & {
  order: number;
  durationAdjustment: string | null;
};

type SceneLaunchFailure = { code: string; message: string };

type SceneLaunchOutcome =
  | { state: 'queued'; jobId: string }
  | ({ state: 'failed' } & SceneLaunchFailure)
  | { state: 'stale'; reason: StoryboardStaleReason };

function sceneLaunchFailure(error: unknown): SceneLaunchFailure {
  return {
    code: errorCode(error) || 'UNEXPECTED_STUDIO_ERROR',
    message: error instanceof Error && error.message ? error.message : 'Unexpected Studio error',
  };
}

/** Scene quick-select never admits an ineligible shot, even before the pruning effect runs. */
export function toggleEligibleShotSelection(
  current: string[],
  candidates: readonly { key: string; eligible: boolean }[],
): string[] {
  const eligible = candidates.filter((item) => item.eligible).map((item) => item.key);
  return eligible.every((key) => current.includes(key))
    ? current.filter((key) => !eligible.includes(key))
    : [...new Set([...current, ...eligible])];
}

/** Tạo lists active explicit shots, or one unchanged row for an implicit scene.
 * Values stay per shot; approvals never travel between rows. Scene selection is a quick-select
 * over eligible shots, and the existing launch path creates a separate approved job for each.
 */
function CreateSurface({
  unsaved,
  onUnsaved: setUnsaved,
  gridSize,
  onGridSize: setGridSize,
  initialScene,
  initialShot,
  onOpenStoryboard,
  client,
  decisionClient,
  liveClient,
  project,
  content,
  script,
  references,
  assets,
  libraryItems,
  characters,
  providers,
  results,
  jobEvents,
  unsavedShotKeys = [],
  status,
  presence,
  onRefresh,
  onPresenceChanged,
}: DetailValuesProps & {
  /** The scene to open on, when a person came here to try one again (M06-1i §3). */
  initialScene?: number;
  gridSize: ReturnType<typeof readStoryboardGridSize>;
  onGridSize: (size: ReturnType<typeof readStoryboardGridSize>) => void;
  initialShot?: string;
  onOpenStoryboard: (scene: number, shotId?: string) => void;
  /** Scenes whose generated shot has unsaved Kịch bản values; each is blocked here, alone (D7). */
  unsavedShotKeys?: readonly string[];
  client: StudioBrowserClient;
  decisionClient: StudioDecisionClient;
  liveClient: StudioLiveClient;
  project: StudioProjectView;
  content: StudioContentView;
  script?: KocScriptView;
  references: KocReferenceView[];
  assets: AssetView[];
  libraryItems: StudioProjectLibraryAssetView[];
  characters: StudioCharacterView[];
  providers: ProviderCapabilityView[];
  /** Read only to find out whether this scene still owes a choice of image (M06-1f §3). */
  results: StudioSceneResultView[];
  /** Events of the jobs still moving, so the surface can say what a run is waiting for (§3). */
  jobEvents: JobEventView[];
  status?: SystemStatus;
  presence?: PresenceStateView;
  onRefresh: () => Promise<void>;
  /** Re-reads the presence state after the unlock control on the launch review changed it. */
  onPresenceChanged?: () => Promise<void>;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const scenes = storyboardScenes(script, content, results);
  const allShots = scenes.flatMap((scene) => scene.shots);
  const [selected, setSelected] = useState<string | undefined>(
    () =>
      initialShot ??
      allShots.find(
        (item) => item.sceneOrder === initialScene && (!item.shot || item.shot.isPrimary),
      )?.key,
  );
  const labelOf = (sceneOrder: number, shotId: string | null, position: number) =>
    shotId
      ? t('shotPanel.title', { scene: sceneOrder, shot: position })
      : t('script.scene', { number: sceneOrder });
  // Each scene's saved draft, for its row. A scene whose read failed has no entry and no summary,
  // rather than a summary claiming it was never saved.
  const [drafts, setDrafts] = useState<Record<string, StudioGenerationDraft | null>>({});
  // Session-local values a person has not saved, per scene. Values only (M06-1j2 §7).
  const [mediaView, setMediaView] = useState(readProductionMediaView);
  // The scenes ticked for a multi-scene launch, and the review of them once opened. Neither is
  // durable: a launch set is not a stored thing, and each job it creates is (decision 3).
  const [launchSelection, setLaunchSelection] = useState<string[]>([]);
  const [launch, setLaunch] = useState<{
    entries: SceneLaunchEntry[];
    maxConcurrentJobs: number | null;
  }>();
  const [launchOutcomes, setLaunchOutcomes] = useState<Record<string, SceneLaunchOutcome>>({});
  const [launchOpening, setLaunchOpening] = useState(false);
  const [launching, setLaunching] = useState(false);
  // Synchronous, unlike state: a second click that lands before the first re-render is still refused.
  const launchingRef = useRef(false);
  // A per-action code for a launch of one scene, which works exactly as the single path does.
  const [launchApproval, setLaunchApproval] = useState<{
    key: string;
    request: ApprovalRequestView;
    proofId: string;
  }>();
  const [launchCode, setLaunchCode] = useState('');
  const draftKeys = JSON.stringify(
    allShots.map((item) => [item.sceneOrder, storyboardDraftShotId(item.shot) ?? '', item.key]),
  );
  useEffect(() => {
    let disposed = false;
    const keys = JSON.parse(draftKeys) as Array<[number, string, string]>;
    void Promise.all(
      keys.map(async ([sceneOrder, shotId, key]) => {
        try {
          const draft = await client.studioGenerationDraftGet({
            contentId: content.id,
            sceneOrder,
            targetKind: 'content_result',
            ...(shotId === '' ? {} : { shotId }),
          });
          return [[key, draft] as const];
        } catch {
          return [];
        }
      }),
    ).then((entries) => {
      if (!disposed) setDrafts(Object.fromEntries(entries.flat()));
    });
    return () => {
      disposed = true;
    };
  }, [client, content.id, draftKeys]);

  const storyboardFrameLabel = t('generation.storyboardAttached');
  const rows = scenes.flatMap((entry) =>
    entry.shots.map((shotItem) => {
      const { scene: item, detail } = entry;
      const { key, shot, position, result: sceneResult, frame } = shotItem;
      const draft = drafts[key];
      const inputs = script
        ? createSceneGenerationInputs({
            client,
            content,
            script,
            scene: item,
            shot,
            references,
            assets,
            libraryItems,
            characters,
            providers,
            storyboardFrameLabel,
          })
        : undefined;
      const choiceOwed = sceneFrameChoiceOwed(sceneResult, frame);
      const baseConfiguration =
        draft?.configuration ??
        (content.kind === 'video'
          ? videoDefaultConfiguration(content, providers, shotItem.durationSeconds)
          : defaultDraftConfiguration(content, providers, content.kind));
      const configuration =
        draft === null && inputs
          ? defaultSlotConfiguration(inputs, baseConfiguration)
          : baseConfiguration;
      const savedPlan =
        inputs && draft !== undefined ? planSceneGeneration(inputs, configuration) : null;
      const block = sceneLaunchBlock({
        shotUnsaved: unsavedShotKeys.includes(key),
        draft,
        dirty: unsaved[key]?.dirty ?? false,
        frameChoiceOwed: choiceOwed,
        plan: savedPlan,
      });
      return {
        item,
        detail,
        key,
        shot,
        position,
        frame,
        durationSeconds: shotItem.durationSeconds,
        configuration,
        durationAdjustment:
          draft === null ? videoDurationAdjustment(shotItem.durationSeconds, configuration) : null,
        draft,
        inputs,
        sceneResult,
        choiceOwed,
        savedPlan,
        block,
      };
    }),
  );
  const launchable = rows.filter((row) => launchSelection.includes(row.key) && row.block === null);
  const eligibleKeys = JSON.stringify(
    rows.filter((row) => row.block === null).map((row) => row.key),
  );
  useEffect(() => {
    const eligible = JSON.parse(eligibleKeys) as string[];
    setLaunchSelection((current) => current.filter((key) => eligible.includes(key)));
  }, [eligibleKeys]);
  const presenceMode = generationPresenceMode(presence);

  const resetLaunch = () => {
    setLaunch(undefined);
    setLaunchOutcomes({});
    setLaunchApproval(undefined);
    setLaunchCode('');
  };
  // A review describes the saved configurations it was opened on. Saving or editing one of them
  // afterwards means it no longer describes what would be sent, so it closes rather than going
  // stale (the same rule the single path applies to a held approval).
  const launchStale = Boolean(
    launch?.entries.some(
      (entry) =>
        (drafts[entry.key]?.revision ?? null) !== entry.draftRevision ||
        (unsaved[entry.key]?.dirty ?? false),
    ),
  );
  useEffect(() => {
    if (launchStale && !launchingRef.current) resetLaunch();
  }, [launchStale]);

  const toggleLaunchScene = (order: string) => {
    setLaunchSelection((current) =>
      current.includes(order) ? current.filter((item) => item !== order) : [...current, order],
    );
    resetLaunch();
  };

  const toggleSceneShots = (sceneOrder: number) => {
    const candidates = rows
      .filter((row) => row.item.order === sceneOrder)
      .map((row) => ({ key: row.key, eligible: row.block === null }));
    setLaunchSelection((current) => toggleEligibleShotSelection(current, candidates));
    resetLaunch();
  };
  const revalidate = (entry: SceneLaunchEntry) =>
    revalidateShotLaunch(
      client,
      content.id,
      project.projectId,
      script?.id ?? '',
      'content_result',
      content.kind,
      entry,
    );

  const openLaunchReview = async () => {
    if (!script || launchingRef.current) return;
    setLaunchOpening(true);
    resetLaunch();
    // Read for the review line only; a build without system settings says the limit is unknown.
    const maxConcurrentJobs = await (client.systemSettingsGet?.() ?? Promise.resolve(null)).then(
      (settings) => settings?.maxConcurrentJobs ?? null,
      () => null,
    );
    const entries: SceneLaunchEntry[] = [];
    // Ascending scene order, which is also the order the jobs are enqueued in (§2.4).
    for (const row of [...launchable].sort(
      (left, right) => left.item.order - right.item.order || left.position - right.position,
    )) {
      if (!row.savedPlan || row.draft === undefined) continue;
      const entry: SceneLaunchEntry = {
        order: row.item.order,
        key: row.key,
        sceneOrder: row.item.order,
        shotId: row.shot?.shotId ?? null,
        position: row.position,
        draftShotId: storyboardDraftShotId(row.shot),
        shotContentRevision: row.shot?.contentRevision ?? null,
        scriptRevision: script.revision,
        description: row.shot?.visualDescription ?? row.item.description,
        draftRevision: row.draft?.revision ?? null,
        usesDefault: row.draft === null,
        durationAdjustment: row.durationAdjustment,
        plan: row.savedPlan,
        target: {
          kind: 'content_result',
          projectId: project.projectId,
          contentId: content.id,
          sceneOrder: row.item.order,
          ...(row.shot
            ? { shotId: row.shot.shotId, expectedShotContentRevision: row.shot.contentRevision }
            : {}),
        },
      };
      try {
        // The same preflight the single-scene review card reads, so its advisory credit warning is
        // shown here too. It is a warning; nothing in this review adds a limit of its own (D-191).
        entry.preflight = await client.studioGenerationPreflight({
          projectId: project.projectId,
          providerId: row.configuration.providerId,
          request: row.savedPlan.settings,
          authorizedBudget: row.savedPlan.intent.authorizedCreditBudget,
        });
      } catch (error) {
        if (isStudioSessionFailure(error)) errors.report(error);
        entry.preflightFailure = sceneLaunchFailure(error);
      }
      entries.push(entry);
    }
    setLaunch({ entries, maxConcurrentJobs });
    setLaunchOpening(false);
  };

  /** One scene's own preflight and approval request, bound to its own intent. */
  const prepareLaunchScene = (entry: SceneLaunchEntry) => {
    if (!script)
      throw new BrowserApplicationError('PREFLIGHT_BLOCKED', false, t('create.noScenes'));
    if (entry.preflightFailure)
      throw new BrowserApplicationError(
        entry.preflightFailure.code,
        false,
        entry.preflightFailure.message,
      );
    return prepareGenerationApproval({
      client,
      script,
      intent: entry.plan.intent,
      preflightView: entry.preflight,
      target: entry.target,
      t,
    });
  };

  const pendingEntries = (launch?.entries ?? []).filter(
    (entry) => launchSelection.includes(entry.key) && launchOutcomes[entry.key]?.state !== 'queued',
  );

  const finishLaunch = async (outcomes: Record<string, SceneLaunchOutcome>) => {
    // Enqueued scenes leave the selection and failed ones stay, so the only thing a second
    // confirmation can re-attempt is what failed — with new approvals and new ids (§2.4).
    setLaunchSelection((current) => current.filter((order) => outcomes[order]?.state !== 'queued'));
    await errors.capture(onRefresh, { project: project.projectId });
  };

  /**
   * Confirm once: each pending scene in ascending order gets its own approval request, its own
   * decision and its own job with its own client request id. A scene that fails is reported on its
   * own and never stops the next one; a scene already enqueued is never rolled back or re-sent.
   */
  const confirmLaunch = async () => {
    if (!script || launchingRef.current || pendingEntries.length === 0) return;
    // Per-action presence never reaches this loop: one scene asks for its code below, and two or
    // more are refused on the surface before this button is live.
    if (presenceMode === 'per_action') return;
    const presenceField: ApprovalPresence =
      presenceMode === 'session' && presence?.session ? { sessionId: presence.session.id } : null;
    launchingRef.current = true;
    setLaunching(true);
    const entries = [...pendingEntries].sort(
      (left, right) => left.order - right.order || left.position - right.position,
    );
    // Generated once per confirmation, one per scene. A re-attempt is a new confirmation and so a
    // new id; reusing one across the set would collapse the jobs into one.
    const launches = entries.map((entry) => ({ entry, clientRequestId: newClientRequestId() }));
    const outcomes: Record<string, SceneLaunchOutcome> = {};
    for (const { entry, clientRequestId } of launches) {
      let outcome: SceneLaunchOutcome;
      try {
        const stale = await revalidate(entry);
        if (stale) {
          outcome = { state: 'stale', reason: stale };
          outcomes[entry.key] = outcome;
          setLaunchOutcomes((current) => ({ ...current, [entry.key]: outcome }));
          continue;
        }
        const approval = await prepareLaunchScene(entry);
        const job = await startApprovedGeneration({
          decisionClient,
          liveClient,
          script,
          approval,
          presence: presenceField,
          intent: entry.plan.intent,
          target: entry.target,
          clientRequestId,
        });
        outcome = { state: 'queued', jobId: job.id };
      } catch (error) {
        if (isStudioSessionFailure(error)) errors.report(error);
        outcome = { state: 'failed', ...sceneLaunchFailure(error) };
      }
      outcomes[entry.key] = outcome;
      setLaunchOutcomes((current) => ({ ...current, [entry.key]: outcome }));
    }
    await finishLaunch(outcomes);
    launchingRef.current = false;
    setLaunching(false);
  };

  /** A launch of one scene under per-action presence: the code is asked for, as on the open form. */
  const requestLaunchCode = async () => {
    const [entry] = pendingEntries;
    if (!entry || pendingEntries.length !== 1 || launchingRef.current) return;
    launchingRef.current = true;
    setLaunching(true);
    try {
      const stale = await revalidate(entry);
      if (stale) {
        setLaunchOutcomes((current) => ({
          ...current,
          [entry.key]: { state: 'stale', reason: stale },
        }));
        launchingRef.current = false;
        setLaunching(false);
        return;
      }
      const request = await prepareLaunchScene(entry);
      const challenge = await decisionClient.presenceChallengeCreate({
        purpose: 'approval_decision',
        subjectId: request.id,
        subjectRevision: request.revision,
        decision: 'approve',
      });
      setLaunchApproval({ key: entry.key, request, proofId: challenge.proofId });
    } catch (error) {
      const outcome: SceneLaunchOutcome = { state: 'failed', ...sceneLaunchFailure(error) };
      setLaunchOutcomes((current) => ({ ...current, [entry.key]: outcome }));
    }
    launchingRef.current = false;
    setLaunching(false);
  };

  const confirmLaunchWithCode = async () => {
    const entry = pendingEntries.find((item) => item.key === launchApproval?.key);
    if (!script || !entry || !launchApproval || launchingRef.current || !launchCode.trim()) return;
    launchingRef.current = true;
    setLaunching(true);
    let outcome: SceneLaunchOutcome;
    try {
      const stale = await revalidate(entry);
      if (stale)
        throw new BrowserApplicationError(
          'STUDIO_SHOT_TARGET_CONFLICT',
          false,
          t('storyboard.launch.stale', { reason: t(`storyboard.stale.${stale}`) }),
        );
      const job = await startApprovedGeneration({
        decisionClient,
        liveClient,
        script,
        approval: launchApproval.request,
        presence: { proofId: launchApproval.proofId, code: launchCode.trim() },
        intent: entry.plan.intent,
        target: entry.target,
        clientRequestId: newClientRequestId(),
      });
      outcome = { state: 'queued', jobId: job.id };
    } catch (error) {
      if (isStudioSessionFailure(error)) errors.report(error);
      outcome = { state: 'failed', ...sceneLaunchFailure(error) };
    }
    setLaunchOutcomes((current) => ({ ...current, [entry.key]: outcome }));
    // The code and the approval it was bound to are spent either way; a re-attempt asks again.
    setLaunchApproval(undefined);
    setLaunchCode('');
    await finishLaunch({ [entry.key]: outcome });
    launchingRef.current = false;
    setLaunching(false);
  };

  const launchEntries = launch?.entries ?? [];
  const launchBudgetTotal = launchEntries.reduce(
    (sum, entry) => sum + entry.plan.intent.authorizedCreditBudget,
    0,
  );
  // Decision 2: one confirmation must be real. In per-action mode two scenes would need two codes,
  // so the set confirmation is unavailable until a session is unlocked or presence is off.
  const presenceBlocksSet = presenceMode === 'per_action' && pendingEntries.length >= 2;

  return (
    <section className={'create-surface production-board board-size-' + gridSize}>
      <header className="page-heading board-heading">
        <BoardSizeControl size={gridSize} onChange={setGridSize} />
        <div className="board-size-control" role="group" aria-label={t('production.mediaView')}>
          {(['image', 'video'] as const).map((view) => (
            <button
              type="button"
              key={view}
              aria-pressed={mediaView === view}
              onClick={() => {
                setMediaView(view);
                storeProductionMediaView(view);
              }}
            >
              {t(view === 'image' ? 'production.imageView' : 'library.mediaVideo')}
            </button>
          ))}
        </div>
        <h2>
          {t('production.heading', {
            title: content.title,
            scenes: scenes.length,
            shots: allShots.length,
          })}
        </h2>
      </header>
      {script && content.kind === 'video' && (
        <PromptBatchPanel
          key={content.id}
          client={client}
          contentId={content.id}
          projectId={project.projectId}
          scriptRevision={script.revision}
          shots={allShots.map(({ shot, sceneOrder, position }) => ({
            id: shot?.shotId ?? 'implicit:' + String(sceneOrder),
            label: labelOf(sceneOrder, shot?.shotId ?? null, position),
            revision: shot?.contentRevision ?? null,
          }))}
          onRetry={(shotId) => {
            const row = allShots.find(
              ({ shot, sceneOrder }) =>
                (shot?.shotId ?? 'implicit:' + String(sceneOrder)) === shotId,
            );
            if (row) {
              setMediaView('video');
              setSelected(row.key);
            }
          }}
        />
      )}
      <FlowTabHint client={client} results={results} />
      {launchable.length > 0 && (
        <div
          className="create-launch-bar board-launch-bar"
          role="group"
          aria-label={t('create.launch.barLabel')}
        >
          <strong>
            {t('create.launch.selectedShots', {
              count: launchable.length,
            })}
          </strong>
          <div className="form-actions">
            <button
              className="button button-primary"
              type="button"
              disabled={launchable.length === 0 || launchOpening || launching}
              onClick={() => void openLaunchReview()}
            >
              {t('create.launch.reviewShots', {
                count: launchable.length,
              })}
            </button>
            <button
              className="button button-secondary"
              type="button"
              disabled={launching}
              onClick={() => {
                setLaunchSelection([]);
                resetLaunch();
              }}
            >
              {t('create.launch.clear')}
            </button>
          </div>
          {/* Said before the second scene is ticked, not after the confirmation refuses. */}
          {presenceMode === 'per_action' && (
            <small className="field-note">{t('create.launch.presenceNeeded')}</small>
          )}
        </div>
      )}
      {launch && (
        <section
          className="confirmation-panel create-launch-review"
          aria-label={t('create.launch.title')}
        >
          <h3>{t('create.launch.title')}</h3>
          <div className="create-launch-totals">
            <p>
              {t('create.launch.jobsShots', {
                count: launchEntries.length,
              })}
            </p>
            <p>
              {t('create.launch.concurrency', {
                count: launch.maxConcurrentJobs ?? t('common.unknown'),
              })}
            </p>
            <p className="mono">{t('create.launch.budgetTotal', { amount: launchBudgetTotal })}</p>
          </div>
          {launchEntries.map((entry) => {
            const { plan } = entry;
            const outcome = launchOutcomes[entry.key];
            const failure =
              outcome?.state === 'failed' ? outcome : (entry.preflightFailure ?? null);
            return (
              <article
                key={entry.key}
                className="create-launch-scene"
                data-scene-order={entry.order}
                aria-label={labelOf(entry.order, entry.shotId, entry.position)}
              >
                <h4>
                  {labelOf(entry.order, entry.shotId, entry.position)} · {entry.description}
                </h4>
                {entry.usesDefault && (
                  <p className="field-note">{t('storyboard.launch.default')}</p>
                )}
                {entry.durationAdjustment && (
                  <p className="field-note">
                    {t('production.durationAdjustment', { value: entry.durationAdjustment })}
                  </p>
                )}
                <dl>
                  <div>
                    <dt>{t('create.launch.providerModel')}</dt>
                    <dd className="mono">
                      {plan.provider?.displayName ?? plan.intent.settings.model} ·{' '}
                      {plan.intent.settings.model}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('confirm.settings')}</dt>
                    <dd className="mono">
                      {t(`generation.mediaType.${plan.intent.settings.mediaType}`)} ·{' '}
                      {plan.aspectRatio}
                      {plan.videoSettings
                        ? ` · ${plan.intent.settings.mediaType === 'video' ? (plan.intent.settings.videoMode ?? 'Ingredients') : ''} · ${plan.videoSettings.resolution} · ${plan.videoSettings.duration}`
                        : ''}{' '}
                      · ×{plan.intent.settings.batchCount}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('confirm.references')}</dt>
                    <dd>
                      {plan.confirmationReferences.length === 0 ? (
                        <span>{t('confirm.noReferences')}</span>
                      ) : (
                        <ul className="confirm-references">
                          {plan.confirmationReferences.map((item) => (
                            <li key={item.key}>
                              <ReferenceThumbnail reference={item} />
                              <ReferenceCaption reference={item} />
                            </li>
                          ))}
                        </ul>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('confirm.what')}</dt>
                    {/* The text the intent carries, character for character. */}
                    <dd className="confirm-prompt">{plan.intent.prompt}</dd>
                  </div>
                  <div>
                    <dt>{t('confirm.budget')}</dt>
                    <dd className="mono">
                      {entry.preflight
                        ? `${String(entry.preflight.authorizedBudget.amount)} ${entry.preflight.authorizedBudget.unit}`
                        : `${String(plan.intent.authorizedCreditBudget)} credit`}
                    </dd>
                  </div>
                </dl>
                {entry.preflight && !entry.preflight.canSubmit && (
                  <p className="provider-notice">
                    {providerGenerationRefusalCopy(
                      entry.preflight.refusalReason ?? 'studio_request_incomplete',
                      t,
                    )}
                  </p>
                )}
                <CreditCeilingNotice warning={entry.preflight?.creditCeilingWarning} />
                {outcome?.state === 'queued' && (
                  <p className="save-status saved" role="status">
                    {t('create.launch.queued', { id: outcome.jobId })}
                  </p>
                )}
                {outcome?.state === 'stale' && (
                  <p className="provider-notice" role="alert">
                    {t('storyboard.launch.stale', {
                      reason: t(`storyboard.stale.${outcome.reason}`),
                    })}
                  </p>
                )}
                {failure && (
                  <div className="create-launch-failure" role="alert">
                    <p>{t('create.launch.failed', { message: failure.message })}</p>
                    <code className="mono">{failure.code}</code>
                    <ErrorReportButton
                      fields={{
                        time: new Date().toISOString(),
                        project: project.projectId,
                        scene: String(entry.order),
                        errorCode: failure.code,
                        correlationId: 'not_available',
                        jobId: 'not_available',
                        provider: plan.provider?.id ?? 'not_available',
                        locatorVersion: 'not_available',
                        appVersion: '1',
                      }}
                    />
                  </div>
                )}
              </article>
            );
          })}
          {launching && (
            <p className="field-note" role="status">
              {t('create.launch.running')}
            </p>
          )}
          {presenceBlocksSet && (
            <div className="create-launch-presence">
              <p className="provider-notice">{t('create.launch.presenceNeeded')}</p>
              <PresenceBar
                decisionClient={decisionClient}
                {...(presence ? { presence } : {})}
                onChanged={onPresenceChanged ?? onRefresh}
              />
            </div>
          )}
          <div className="form-actions">
            <button
              className="button button-secondary"
              type="button"
              disabled={launching}
              onClick={resetLaunch}
            >
              {t('confirm.cancel')}
            </button>
            {pendingEntries.length > 0 &&
              (presenceMode === 'per_action' && pendingEntries.length === 1 ? (
                launchApproval ? (
                  <div className="presence-inline">
                    <label>
                      {t('generation.presenceCode')}
                      <input
                        value={launchCode}
                        onChange={(event) => setLaunchCode(event.target.value)}
                      />
                    </label>
                    <button
                      className="button button-primary"
                      type="button"
                      disabled={launching || !launchCode.trim()}
                      onClick={() => void confirmLaunchWithCode()}
                    >
                      {t('generation.approveAndStart')}
                    </button>
                  </div>
                ) : (
                  <button
                    className="button button-primary"
                    type="button"
                    disabled={launching}
                    onClick={() => void requestLaunchCode()}
                  >
                    {t('generation.requestCode')}
                  </button>
                )
              ) : (
                <button
                  className="button button-primary"
                  type="button"
                  disabled={launching || presenceBlocksSet}
                  onClick={() => void confirmLaunch()}
                >
                  {t('create.launch.confirmShots', {
                    count: pendingEntries.length,
                  })}
                </button>
              ))}
          </div>
        </section>
      )}
      <div className="board-scenes create-scene-list">
        {scenes.map((scene) => {
          const sceneRows = rows.filter((row) => row.item.order === scene.scene.order);
          const state = storyboardSceneSelection(
            sceneRows.filter((row) => row.block === null).map((row) => row.key),
            launchSelection,
          );
          const sceneReasonId = 'create-scene-reason-' + String(scene.scene.order);
          return (
            <section
              className="board-scene"
              key={scene.scene.order}
              aria-label={t('script.scene', { number: scene.scene.order })}
              data-scene-order={scene.scene.order}
            >
              <header className="board-scene-head">
                <SceneShotCheckbox
                  state={state}
                  label={t('create.launch.pick', { number: scene.scene.order })}
                  disabled={launching}
                  {...(state === 'disabled'
                    ? {
                        describedBy:
                          sceneRows.length === 1
                            ? 'create-launch-reason-' + (sceneRows[0]?.key ?? '')
                            : sceneReasonId,
                      }
                    : {})}
                  onToggle={() => toggleSceneShots(scene.scene.order)}
                />
                <h3>
                  {t('storyboard.scene.heading', {
                    number: scene.scene.order,
                    title: scene.title,
                    shots: sceneRows.length,
                    seconds: sceneRows.reduce((sum, row) => sum + row.durationSeconds, 0),
                  })}
                </h3>
                {state === 'disabled' && (
                  <small id={sceneReasonId} className="create-scene-launch-reason">
                    {t('create.launch.noneEligible')}
                  </small>
                )}
              </header>
              <div className="board-grid">
                {sceneRows.flatMap((row) => {
                  const {
                    item,
                    key,
                    shot,
                    position,
                    inputs,
                    sceneResult,
                    choiceOwed,
                    savedPlan,
                    block,
                    frame,
                    durationSeconds,
                  } = row;
                  const open = selected === key;
                  const latestGeneration = sceneResult?.generations.at(-1);
                  const preserved = unsaved[key]?.configuration;
                  const blockCopy =
                    block === null
                      ? ''
                      : block === 'invalid'
                        ? t('create.launch.block.invalid', {
                            reasons: (savedPlan?.refusals ?? [])
                              .map((refusal) => sceneGenerationRefusalCopy(refusal, savedPlan, t))
                              .join(', '),
                          })
                        : t(SCENE_LAUNCH_BLOCK_COPY[block]);
                  const reasonId = 'create-launch-reason-' + key;
                  const label = t('shotPanel.title', { scene: item.order, shot: position });
                  const statusChip = videoProductionStatus(sceneResult, block);
                  const preview = productionCardMedia(sceneResult);
                  const aspect =
                    mediaView === 'video'
                      ? row.configuration.aspect
                      : frame
                        ? (sceneResult?.generations.find((job) => job.jobId === frame.jobId)
                            ?.execution?.aspectRatio ??
                          content.defaultFormat?.aspect ??
                          '')
                        : (content.defaultFormat?.aspect ?? '');
                  const card = (
                    <article
                      key={key}
                      className={
                        'board-card create-scene' +
                        (open ? ' board-card-open create-scene-open' : '')
                      }
                      data-scene-order={item.order}
                      data-shot-id={shot?.shotId}
                      data-shot-key={key}
                      aria-label={label}
                    >
                      <button
                        type="button"
                        className="board-card-target create-scene-row"
                        aria-expanded={open}
                        aria-controls={'production-detail-' + key}
                        aria-label={t('production.open', { label })}
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelected(open ? undefined : key);
                        }}
                      >
                        {mediaView === 'image' || preview.state === 'running' ? (
                          <span className={mediaView === 'video' ? 'production-running-frame' : ''}>
                            <BoardFrame
                              frame={frame}
                              aspect={aspect}
                              label={label}
                              client={client}
                            />
                            {mediaView === 'video' && <span>{t('production.running')}</span>}
                          </span>
                        ) : (
                          <span
                            className="board-frame"
                            data-media-state={preview.state}
                            style={{ aspectRatio: cssAspectRatio(aspect) }}
                          >
                            {preview.state !== 'video' && (
                              <span className="board-frame-empty">
                                {t(
                                  preview.state === 'uncertain'
                                    ? 'production.previewUncertain'
                                    : 'production.noVideo',
                                )}
                              </span>
                            )}
                          </span>
                        )}
                        <span
                          className="board-card-line create-scene-title"
                          title={shot?.visualDescription ?? item.description}
                        >
                          <span className="mono create-scene-chevron">
                            {String(position).padStart(2, '0') + ' · '}
                          </span>
                          <span className="board-card-description">
                            {shot?.visualDescription ?? item.description}
                          </span>
                          <span className="mono">{' · ' + String(durationSeconds) + 's'}</span>
                        </span>
                        <span
                          className={
                            'board-card-status board-card-status-' +
                            (statusChip.key.split('.').at(-1) ?? '')
                          }
                          title={blockCopy}
                        >
                          {t(statusChip.key, { count: statusChip.count, reason: blockCopy })}
                        </span>
                      </button>
                      {mediaView === 'video' && preview.candidate?.assetId && (
                        <video
                          className="board-video-preview"
                          aria-label={label}
                          src={client.studioManagedAssetUrl?.(preview.candidate.assetId)}
                          style={{ aspectRatio: cssAspectRatio(aspect) }}
                          controls
                          muted
                          preload="metadata"
                        />
                      )}
                      {block !== null && (
                        <span id={reasonId} className="sr-only">
                          {blockCopy}
                        </span>
                      )}
                      <label
                        className="board-pick-target board-card-pick create-scene-pick-target"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          className="board-pick create-scene-pick"
                          aria-label={t('storyboard.pick.shot', { label })}
                          checked={block === null && launchSelection.includes(key)}
                          disabled={block !== null || launching}
                          {...(block === null ? {} : { 'aria-describedby': reasonId })}
                          onChange={() => toggleLaunchScene(key)}
                        />
                      </label>
                    </article>
                  );
                  if (!open) return [card];
                  return [
                    card,
                    <section
                      className="board-detail production-detail create-scene-body"
                      data-scene-order={item.order}
                      data-shot-id={shot?.shotId}
                      id={'production-detail-' + key}
                      key={key + '-detail'}
                      aria-label={t('production.detail', { scene: item.order, shot: position })}
                    >
                      <header className="board-detail-head">
                        <h3>{t('production.detail', { scene: item.order, shot: position })}</h3>
                        <button
                          className="button button-quiet"
                          type="button"
                          onClick={() => setSelected(undefined)}
                        >
                          {t('common.close')}
                        </button>
                      </header>
                      <div className="production-start-frame">
                        <BoardFrame frame={frame} aspect={aspect} label={label} client={client} />
                        <button
                          className="button button-quiet"
                          type="button"
                          onClick={() => onOpenStoryboard(item.order, shot?.shotId)}
                        >
                          {t('production.openStoryboard')}
                        </button>
                      </div>
                      {choiceOwed && (
                        <p className="provider-notice">{t('create.frameChoiceRequired')}</p>
                      )}
                      {script && inputs && (
                        <GenerationSurface
                          // Not noise. Changing the scene changes the subject of the request, and a
                          // request's review, approval and presence belong to its subject. Without the
                          // key React keeps one instance across the switch and scene 1's approval carries
                          // into scene 2 (M06-1g review F1). Collapsing is a rendering change; this key is
                          // the lifetime rule, and it stays.
                          key={key}
                          productionDetail={content.kind === 'video'}
                          defaultConfiguration={row.configuration}
                          onOpenStoryboard={() => onOpenStoryboard(item.order, shot?.shotId)}
                          requestedDurationSeconds={durationSeconds}
                          discardable
                          saveLabel={t('storyboard.detail.save')}
                          reviewLabel={t('production.review')}
                          libraryItems={inputs.libraryItems}
                          client={client}
                          decisionClient={decisionClient}
                          liveClient={liveClient}
                          project={project}
                          content={content}
                          script={script}
                          mediaType={inputs.mediaType}
                          prompt={inputs.prompt}
                          target={{
                            kind: 'content_result',
                            projectId: project.projectId,
                            contentId: content.id,
                            sceneOrder: item.order,
                            ...(shot
                              ? {
                                  shotId: shot.shotId,
                                  expectedShotContentRevision: shot.contentRevision,
                                }
                              : {}),
                          }}
                          {...(shot && !shot.isPrimary ? { draftShotId: shot.shotId } : {})}
                          references={inputs.references}
                          assets={inputs.assets}
                          additionalReferenceIds={inputs.additionalReferenceIds}
                          charactersWithoutImage={inputs.attachments.withoutCanonicalImage}
                          sceneHasNoCharacters={
                            (content.sceneCharacterIds?.[String(item.order)] ?? []).length === 0
                          }
                          characterTraits={inputs.characterTraits}
                          jobEvents={jobEvents}
                          {...(latestGeneration ? { activeGeneration: latestGeneration } : {})}
                          composePrompt={inputs.composePrompt}
                          {...(inputs.anchorReferenceId
                            ? { anchorReferenceId: inputs.anchorReferenceId }
                            : {})}
                          {...(inputs.managedReferenceAssetId
                            ? { managedReferenceAssetId: inputs.managedReferenceAssetId }
                            : {})}
                          requirements={inputs.requirements}
                          providers={inputs.providers}
                          {...(status ? { status } : {})}
                          {...(presence ? { presence } : {})}
                          {...(preserved ? { preservedConfiguration: preserved } : {})}
                          {...(block === 'shot_unsaved' || choiceOwed
                            ? { launchBlockedReason: blockCopy }
                            : {})}
                          onConfigurationChange={(configuration, dirty) =>
                            setUnsaved((current) =>
                              retainDetailValue(current, key, configuration, dirty),
                            )
                          }
                          onDraftSaved={(saved) =>
                            setDrafts((current) => ({ ...current, [key]: saved }))
                          }
                          onRefresh={onRefresh}
                        />
                      )}
                      <div className="board-candidates production-videos">
                        {projectSceneJobs(sceneResult ? [sceneResult] : [])[0]
                          ?.jobs.filter((node) => node.job.targetKind === 'content_result')
                          .reverse()
                          .map((node) => (
                            <article key={node.job.jobId} data-job-id={node.job.jobId}>
                              <JobStatus node={node} />
                              {node.job.candidates.map((candidate) => (
                                <div key={candidate.ordinal}>
                                  <CandidateMedia candidate={candidate} client={client} />
                                  {candidate.assetId &&
                                    candidate.mimeType?.startsWith('video/') && (
                                      <AiQcCard
                                        client={client}
                                        projectId={project.projectId}
                                        contentId={content.id}
                                        assetId={candidate.assetId}
                                      />
                                    )}
                                </div>
                              ))}
                            </article>
                          ))}
                      </div>
                    </section>,
                  ];
                })}
              </div>
            </section>
          );
        })}
      </div>
      {rows.length === 0 && <p className="field-note">{t('create.noScenes')}</p>}
    </section>
  );
}

/**
 * One candidate's media, or a stated reason there is none (M06-1f §1).
 *
 * The Product Owner paid for these, Flow produced them, Echoo stored them, and the screen showed
 * *"Đã có media"* beside an empty box. So the rule here is that every branch says something true: a
 * usable candidate shows its bytes, a failed one shows the provider's own words, and one whose asset
 * this build cannot address says so rather than rendering a frame that will never fill.
 *
 * "Broken image" is the failure mode this whole component exists to remove, so `onError` is handled
 * rather than left to the browser's placeholder.
 */
function CandidateMedia({
  candidate,
  client,
}: {
  candidate: StudioCandidateView;
  client: StudioBrowserClient;
}) {
  const { t } = useI18n();
  const [unreadable, setUnreadable] = useState(false);
  if (!candidate.usable || !candidate.assetId) return null;
  const source = client.studioManagedAssetUrl?.(candidate.assetId);
  if (!source) return <p className="candidate-unreadable">{t('results.mediaUnavailable')}</p>;
  if (unreadable) return <p className="candidate-unreadable">{t('results.mediaUnreadable')}</p>;
  if ((candidate.mimeType ?? '').startsWith('video/')) {
    return (
      <>
        <video
          className="candidate-media"
          src={source}
          controls
          preload="metadata"
          onError={() => setUnreadable(true)}
        />
        <MediaSourceInfoAction client={client} assetId={candidate.assetId} />
      </>
    );
  }
  return (
    <img
      className="candidate-media"
      src={source}
      alt={t('results.candidate', { number: candidate.ordinal })}
      onError={() => setUnreadable(true)}
    />
  );
}

/**
 * One candidate card (M06-1i §6, §9, §12).
 *
 * Every card says three things of its own: what Echoo makes of it, what the provider said about it
 * in the provider's own words, and the one action it allows. The provider's words are quoted and
 * attributed, beneath Echoo's reading and never in place of it.
 */
function CandidateCard({
  generation,
  candidate,
  client,
  storage,
  exportRecord,
  chosen,
  frameRefusal,
  choosing,
  canChoose,
  chooseLabel,
  onChoose,
  onEdit,
  onEnlarge,
  onRefresh,
  showProviderMessage,
}: {
  generation: StudioGenerationResultView;
  candidate: StudioCandidateView;
  client: StudioBrowserClient;
  storage: ProjectStorageView | null;
  exportRecord: ProjectMediaExportView | undefined;
  chosen: boolean;
  frameRefusal: string | null;
  choosing: boolean;
  canChoose: boolean;
  /** The choose action's words; a shot's frame names its shot (M06-2b). */
  chooseLabel?: string;
  onChoose: () => void;
  onEdit: () => void;
  onEnlarge: () => void;
  onRefresh: () => Promise<void>;
  showProviderMessage: boolean;
}) {
  const { t } = useI18n();
  const refused =
    candidate.disposition === 'rejected_provider' || candidate.disposition === 'provider_failed';
  return (
    <div
      className={`candidate candidate-${candidate.disposition} ${chosen ? 'candidate-chosen' : ''}`}
    >
      <strong>{t('results.candidate', { number: candidate.ordinal })}</strong>
      <CandidateMedia candidate={candidate} client={client} />
      <span className="candidate-status">
        {candidate.usable
          ? t('state.completed')
          : t(`results.disposition.${candidate.disposition}` as MessageKey)}
      </span>
      {chosen && <small className="candidate-chosen-mark">{t('results.chosen')}</small>}
      {refused && (
        <small className="candidate-reading">
          {t(`results.reading.${candidate.disposition}` as MessageKey)}
        </small>
      )}
      {showProviderMessage && candidate.providerMessage && (
        <blockquote className="provider-verbatim" lang="en">
          <small>
            {candidate.providerMessageSource
              ? t('results.providerSaid', { provider: candidate.providerMessageSource })
              : t('results.providerSaidUnattributed')}
          </small>
          <p>{candidate.providerMessage}</p>
        </blockquote>
      )}
      {/* Only where the provider itself reports a failure. An uncertain candidate may have spent
          money, and saying otherwise here would be Echoo inventing a fact (M06-1i §12). */}
      {candidate.disposition === 'uncertain' ? (
        // No safe re-read exists behind this yet, so the action is shown as what it is — unavailable,
        // with the reason — rather than as a button that does nothing. Never a retry (spec §6).
        <div className="candidate-actions">
          <button
            className="button button-secondary"
            type="button"
            disabled
            aria-describedby={`uncertain-${generation.jobId}-${String(candidate.ordinal)}`}
          >
            {t('action.checkAgain')}
          </button>
          <small id={`uncertain-${generation.jobId}-${String(candidate.ordinal)}`}>
            {t('results.checkAgainUnavailable')}
          </small>
        </div>
      ) : candidate.usable && candidate.assetId ? (
        <>
          <div className="candidate-actions">
            {frameRefusal === null ? (
              <button
                className="button button-secondary"
                type="button"
                disabled={chosen || choosing || !canChoose}
                onClick={onChoose}
              >
                {chooseLabel ?? t('results.use')}
              </button>
            ) : (
              // Why not, in the person's words — never a button that can only fail.
              <small className="candidate-not-choosable">
                {t(`results.cannotChoose.${frameRefusal}` as MessageKey)}
              </small>
            )}
            {(candidate.mimeType ?? '').startsWith('image/') && (
              <button className="button button-quiet" type="button" onClick={onEnlarge}>
                {t('results.enlarge')}
              </button>
            )}
            <button className="button button-quiet" type="button" onClick={onEdit}>
              {t('results.editFrom')}
            </button>
          </div>
          <ProjectExportStatus
            client={client}
            storage={storage}
            record={exportRecord}
            onChanged={onRefresh}
          />
        </>
      ) : null}
    </div>
  );
}

/**
 * Kết quả: Content → Scene → Job → candidates (M06-1j2 §1, §2).
 *
 * Every job of a scene is listed under that scene, newest first, numbered by its place among all of
 * the scene's durable jobs. A job that produced nothing is collapsed, never hidden, so a gap in the
 * numbering cannot appear. Each run says what it was — kind, time, and the settings its own intent
 * carried — and expanding it shows only its own candidates.
 */
function SceneResults({
  client,
  projectId,
  storage,
  exports,
  content,
  results,
  onEdit,
  onRetry,
  onRefresh,
}: {
  client: StudioBrowserClient;
  projectId: string;
  storage: ProjectStorageView | null;
  exports: ProjectMediaExportView[];
  content?: StudioContentView;
  results: StudioSceneResultView[];
  onEdit: () => void;
  /** Sends a person to the surface a run came from, with its scene chosen. Never a retry itself. */
  onRetry: (
    target: StudioGenerationResultView['targetKind'],
    sceneOrder: number,
    shotId?: string | null,
  ) => void;
  onRefresh: () => Promise<void>;
}) {
  const { locale, t } = useI18n();
  const errors = useStudioErrors();
  const [choosing, setChoosing] = useState('');
  const [preview, setPreview] = useState<{ assetId: string; label: string }>();
  const [sceneFilter, setSceneFilter] = useState<number | 'all'>('all');
  const [kindFilter, setKindFilter] = useState<StudioJobKind | 'all'>('all');
  const [view, setView] = useState<'scene' | 'latest'>('scene');
  const [latestLimit, setLatestLimit] = useState(20);
  useEffect(() => {
    setLatestLimit(20);
    setView('scene');
    setSceneFilter('all');
    setKindFilter('all');
  }, [projectId]);
  const tree = projectSceneJobs(results);
  const kinds = (['video', 'frame', 'image'] as const).filter((kind) =>
    tree.some((scene) => scene.jobs.some((node) => studioJobKind(node.job) === kind)),
  );
  // Filters pick nodes inside the hierarchy; they never flatten it and never renumber (§1.6).
  const visible = filterSceneJobs(
    tree.filter((scene) => sceneFilter === 'all' || scene.sceneOrder === sceneFilter),
    (node) => kindFilter === 'all' || studioJobKind(node.job) === kindFilter,
    { keepEmptyScenes: kindFilter === 'all' },
  );
  // Match projectSceneJobs' createdAt/jobId comparator, descending. Keep its nodes and ordinals.
  const latest = tree
    .flatMap((sceneNode) => sceneNode.jobs.map((node) => ({ sceneNode, node })))
    .filter(({ node }) => kindFilter === 'all' || studioJobKind(node.job) === kindFilter)
    .sort((a, b) =>
      a.node.job.createdAt < b.node.job.createdAt
        ? 1
        : a.node.job.createdAt > b.node.job.createdAt
          ? -1
          : a.node.job.jobId < b.node.job.jobId
            ? 1
            : -1,
    );
  const changeKind = (kind: StudioJobKind | 'all') => {
    setKindFilter(kind);
    setLatestLimit(20);
  };
  const changeView = (next: 'scene' | 'latest') => {
    if (next === 'latest') setLatestLimit(20);
    setView(next);
  };
  const displayed =
    view === 'scene'
      ? visible.map((sceneNode) => ({ sceneNode, latestNode: null }))
      : latest.slice(0, latestLimit).map(({ sceneNode, node }) => ({
          sceneNode: {
            ...sceneNode,
            jobs: [node],
          },
          latestNode: node,
        }));
  return (
    <section className="scene-results job-tree">
      <header className="page-heading">
        <h2>{t('results.title')}</h2>
        <p>{t('results.subtitle')}</p>
      </header>
      {tree.length > 0 && (
        <>
          <FilterBar
            label={t('results.view.label')}
            value={view}
            onChange={changeView}
            options={[
              { value: 'scene', label: t('results.view.scene') },
              { value: 'latest', label: t('results.view.latest') },
            ]}
          />
          <div className="result-filters">
            {view === 'scene' && (
              <label>
                {t('jobs.sceneFilter.label')}
                <select
                  value={String(sceneFilter)}
                  onChange={(event) =>
                    setSceneFilter(
                      event.target.value === 'all' ? 'all' : Number(event.target.value),
                    )
                  }
                >
                  <option value="all">{t('jobs.sceneFilter.all')}</option>
                  {tree.map((scene) => (
                    <option key={scene.sceneOrder} value={scene.sceneOrder}>
                      {t('script.scene', { number: scene.sceneOrder })}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {kinds.length > 0 && (
              <FilterBar
                label={t('jobs.kindFilter.label')}
                value={kindFilter}
                onChange={changeKind}
                options={[
                  { value: 'all' as const, label: t('jobs.filter.all') },
                  ...kinds.map((kind) => ({ value: kind, label: t(`jobs.kind.${kind}`) })),
                ]}
              />
            )}
          </div>
        </>
      )}
      {displayed.map(({ sceneNode, latestNode }) => {
        const scene = results.find((item) => item.sceneOrder === sceneNode.sceneOrder);
        if (!scene) return null;
        const sceneDetail = content?.sceneDetails?.[String(scene.sceneOrder)];
        // M06-2c1. An explicit scene is grouped Scene → Shot → Job: every generation sits under the
        // shot the store resolved it to, and each shot is its own frame context. An implicit scene
        // renders exactly as before, with the scene as its one frame context.
        const sceneShots = sceneDetail?.shots ?? [];
        const explicit = sceneShots.length > 0;
        const primary = primaryStudioShot(sceneDetail);
        const shotOf = (generation: StudioGenerationResultView) =>
          generation.shotId ?? primary?.shotId ?? null;
        const shotName = (shotId: string | null, generation?: StudioGenerationResultView) => {
          const shot = sceneShots.find((item) => item.shotId === shotId);
          const order = shot ? shot.shotOrder : (generation?.shotOrder ?? null);
          return order === null || order === undefined
            ? t('results.shotArchived')
            : t('script.shot', { number: order });
        };
        // The one rule for "may this become the frame?", read here so the action is never offered
        // where the store is guaranteed to refuse it (M06-1h §2). `fromThisContent` is true by
        // construction: this list is the content item's own generations, bound to its id; and a
        // shot's group lists only that shot's generations, so `fromThisShot` is true by the same.
        const sceneExists = sceneDetail !== undefined;
        const frameRefusal = (
          generation: StudioGenerationResultView,
          candidate: StudioCandidateView,
        ) =>
          studioSceneFrameRefusal({
            sceneExists,
            assetInProject: generation.projectId === content?.projectId,
            mimeType: candidate.mimeType,
            fromThisContent: true,
            usable: candidate.usable && candidate.assetId !== null,
          });
        // The scene-level frame: the implicit shot's, or the primary's by its flag.
        const frame = sceneDetail?.storyboardFrame ?? null;
        // Two states, never one (M06-1i §3): what the scene has, and how its newest run went.
        const usability = sceneUsability(scene, frame);
        const latestOutcome = sceneLatestRunOutcome(scene);
        const latest = scene.generations.at(-1);
        const retryTarget =
          latest &&
          (latestOutcome === 'refused' || latestOutcome === 'failed') &&
          (latest.targetKind === 'storyboard' || latest.targetKind === 'content_result')
            ? latest.targetKind
            : null;
        const choose = async (assetId: string, shotId: string | null) => {
          if (!content) return;
          setChoosing(assetId);
          const updated = await errors.capture(
            () =>
              client.studioSceneFrameChoose({
                contentId: content.id,
                sceneOrder: scene.sceneOrder,
                assetId,
                ...(shotId === null ? {} : { shotId }),
              }),
            { project: projectId, scene: String(scene.sceneOrder) },
          );
          if (updated) await errors.capture(onRefresh, { project: projectId });
          setChoosing('');
        };
        /** One frame context: the implicit scene, or one shot of an explicit scene. */
        type FrameContext = {
          shot: StudioShotView | null;
          result: StudioSceneResultView;
          frame: StudioSceneCreativeDetailView['storyboardFrame'] | null;
          /** The newest ordinal of this context, whatever the filter shows. */
          latestOrdinal: number;
        };
        const contextOf = (shot: StudioShotView | null): FrameContext => {
          const result = shot === null ? scene : (shotSceneResult(scene, shot.shotId) ?? scene);
          return {
            shot,
            result,
            frame: shot === null ? frame : (shot.storyboardFrame ?? null),
            latestOrdinal:
              shot === null
                ? (tree.find((item) => item.sceneOrder === scene.sceneOrder)?.jobs.length ?? 0)
                : result.generations.length,
          };
        };
        const renderJob = (
          node: (typeof sceneNode.jobs)[number],
          context: FrameContext,
          level: number,
        ) => {
          const generation = node.job;
          const settings = executionSummary(generation.execution);
          return (
            <Disclosure
              key={generation.jobId}
              className={`result-run result-run-${node.bucket}`}
              kind="row"
              level={level}
              defaultOpen={node.ordinal === context.latestOrdinal || node.moving}
              summary={
                <span className="result-run-summary">
                  <span className="job-summary-line">
                    <JobHeadline node={node} showShot={false} />
                    {generationSuperseded(context.result, generation) && (
                      <small className="run-superseded">{t('results.superseded')}</small>
                    )}
                  </span>
                  {settings && <span className="job-settings mono">{settings}</span>}
                  <span className="job-summary-line">
                    <JobStatus node={node} elapsed={false} />
                    {!node.moving && (
                      <small className="mono">
                        {generation.candidates.length === 0
                          ? t('jobs.candidatesNone')
                          : t('jobs.candidatesUsable', {
                              usable: node.usableCount,
                              total: Math.max(
                                generation.requestedOutputCount,
                                generation.candidates.length,
                              ),
                            })}
                      </small>
                    )}
                  </span>
                </span>
              }
            >
              <p className="job-identity mono">
                #{node.ordinal} · {shortJobId(generation.jobId)} ·{' '}
                {formatJobTime(generation.createdAt)}
              </p>
              {/* The one resolution block, shared with Hoạt động and the Job Center. */}
              <JobResolution
                generation={generation}
                sceneOrder={scene.sceneOrder}
                client={client}
                onRefresh={onRefresh}
                onOpen={() => onRetry(generation.targetKind, scene.sceneOrder, generation.shotId)}
              />
              {generation.candidates.length > 0 && (
                <div className="candidate-grid">
                  {generation.candidates.map((candidate) => (
                    <CandidateCard
                      key={`${generation.jobId}-${String(candidate.ordinal)}`}
                      generation={generation}
                      candidate={candidate}
                      client={client}
                      storage={storage}
                      exportRecord={projectMediaExportForCandidate(
                        exports,
                        generation.jobId,
                        candidate.assetId,
                      )}
                      chosen={
                        candidate.assetId !== null && context.frame?.assetId === candidate.assetId
                      }
                      frameRefusal={frameRefusal(generation, candidate)}
                      choosing={choosing !== ''}
                      canChoose={Boolean(content) && !context.shot?.archived}
                      {...(context.shot
                        ? {
                            chooseLabel: t('results.useForShot', {
                              number: context.shot.shotOrder ?? 0,
                            }),
                          }
                        : {})}
                      onChoose={() =>
                        void choose(candidate.assetId as string, context.shot?.shotId ?? null)
                      }
                      onEdit={onEdit}
                      onRefresh={onRefresh}
                      showProviderMessage={!generation.failure}
                      onEnlarge={() =>
                        setPreview({
                          assetId: candidate.assetId as string,
                          label: t('results.candidate', { number: candidate.ordinal }),
                        })
                      }
                    />
                  ))}
                </div>
              )}
            </Disclosure>
          );
        };
        /** What a frame context owes, said where its candidates are (M06-1f §3, M06-1g §1). */
        const contextNotices = (context: FrameContext) => (
          <>
            {sceneFrameChoiceOwed(context.result, context.frame) && (
              <p className="provider-notice">{t('results.choiceOwed')}</p>
            )}
            {sceneHasUnreviewedResults(context.result, context.frame) && (
              <p className="field-note">{t('results.newerAvailable')}</p>
            )}
          </>
        );
        const latestShotId = latestNode && explicit ? shotOf(latestNode.job) : null;
        return (
          <article className="result-scene" key={latestNode?.job.jobId ?? scene.sceneOrder}>
            <Disclosure
              className="result-scene-disclosure"
              kind="group"
              level={0}
              defaultOpen
              summary={
                latestNode ? (
                  <span className="result-latest-heading">
                    <strong>
                      {explicit
                        ? t('results.latestRunShot', {
                            scene: scene.sceneOrder,
                            shot: shotName(latestShotId, latestNode.job),
                            ordinal: latestNode.ordinal,
                          })
                        : t('results.latestRun', {
                            scene: scene.sceneOrder,
                            ordinal: latestNode.ordinal,
                          })}
                    </strong>
                    <small>{scene.sceneLabel || t('results.untitledScene')}</small>
                  </span>
                ) : (
                  <span className="result-scene-summary">
                    <span>
                      <span className="eyebrow">
                        {t('script.scene', { number: scene.sceneOrder })}
                      </span>
                      <h3>{scene.sceneLabel || t('results.untitledScene')}</h3>
                      <small className="mono">
                        {t('jobs.sceneSummary', {
                          runs: sceneNode.jobs.length,
                          usable: sceneNode.usableCount,
                        })}
                        {sceneNode.counts.running > 0 &&
                          ` · ${t('jobs.count.running', { count: sceneNode.counts.running })}`}
                        {sceneNode.counts.attention > 0 &&
                          ` · ${t('jobs.count.attention', { count: sceneNode.counts.attention })}`}
                      </small>
                    </span>
                    <span className="scene-states">
                      <strong className={`scene-usability scene-usability-${usability}`}>
                        {t(`results.usability.${usability}` as MessageKey)}
                      </strong>
                      {latestOutcome && (
                        <span className={`scene-latest scene-latest-${latestOutcome}`}>
                          {latest ? studioJobLabels[projectStudioJob(latest).status][locale] : ''}
                        </span>
                      )}
                    </span>
                  </span>
                )
              }
            >
              {latestNode && (
                <button
                  className="button button-quiet"
                  type="button"
                  onClick={() => {
                    setSceneFilter(scene.sceneOrder);
                    changeView('scene');
                  }}
                >
                  {t('results.viewInScene')}
                </button>
              )}
              {retryTarget && (
                <div className="scene-retry">
                  <p className="field-note">{t('results.retryNote')}</p>
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() =>
                      onRetry(
                        retryTarget,
                        scene.sceneOrder,
                        latestNode?.job.shotId ?? latest?.shotId,
                      )
                    }
                  >
                    {t(`results.retryAt.${retryTarget}`)}
                  </button>
                </div>
              )}
              {!explicit ? (
                <>
                  {contextNotices(contextOf(null))}
                  {sceneNode.jobs.length === 0 && (
                    <p className="result-empty">{t('results.sceneEmpty')}</p>
                  )}
                  {[...sceneNode.jobs].reverse().map((node) => renderJob(node, contextOf(null), 1))}
                </>
              ) : latestNode ? (
                (() => {
                  const shot = sceneShots.find((item) => item.shotId === latestShotId) ?? null;
                  return renderJob(latestNode, contextOf(shot), 1);
                })()
              ) : (
                <>
                  {sceneNode.jobs.length === 0 && kindFilter !== 'all' && (
                    <p className="result-empty">{t('results.sceneEmpty')}</p>
                  )}
                  {sceneShots
                    .filter(
                      (shot) =>
                        (!shot.archived && kindFilter === 'all') ||
                        sceneNode.jobs.some((node) => shotOf(node.job) === shot.shotId),
                    )
                    .map((shot) => {
                      const context = contextOf(shot);
                      const nodes = sceneNode.jobs.filter(
                        (node) => shotOf(node.job) === shot.shotId,
                      );
                      const shotUsability = sceneUsability(context.result, context.frame);
                      return (
                        <Disclosure
                          key={shot.shotId}
                          className="result-shot"
                          kind="group"
                          level={1}
                          defaultOpen
                          summary={
                            <span className="result-shot-summary">
                              <strong>
                                {shotName(shot.shotId)} ·{' '}
                                <span className="result-shot-description">
                                  {shot.visualDescription}
                                </span>
                              </strong>
                              <small className="mono">
                                {t('jobs.sceneSummary', {
                                  runs: nodes.length,
                                  usable: nodes.reduce((sum, node) => sum + node.usableCount, 0),
                                })}
                              </small>
                              <strong
                                className={`scene-usability scene-usability-${shotUsability}`}
                              >
                                {t(`results.usability.${shotUsability}` as MessageKey)}
                              </strong>
                            </span>
                          }
                        >
                          {contextNotices(context)}
                          {nodes.length === 0 && (
                            <p className="result-empty">{t('results.sceneEmpty')}</p>
                          )}
                          {[...nodes].reverse().map((node) => renderJob(node, context, 2))}
                        </Disclosure>
                      );
                    })}
                </>
              )}
            </Disclosure>
          </article>
        );
      })}
      {view === 'latest' && latest.length > latestLimit && (
        <button
          className="button button-secondary"
          type="button"
          onClick={() => setLatestLimit((limit) => limit + 20)}
        >
          {t('results.showMore')}
        </button>
      )}
      {results.length > 0 && (view === 'latest' ? latest.length === 0 : visible.length === 0) && (
        <p className="empty-state">{t('jobs.noMatch')}</p>
      )}
      {results.length === 0 && <p className="empty-state">{t('results.noScenes')}</p>}
      {preview && (
        <div
          className="candidate-preview"
          role="dialog"
          aria-modal="true"
          aria-label={preview.label}
        >
          <img src={client.studioManagedAssetUrl?.(preview.assetId) ?? ''} alt={preview.label} />
          <button
            className="button button-secondary"
            type="button"
            onClick={() => setPreview(undefined)}
          >
            {t('results.closePreview')}
          </button>
        </div>
      )}
    </section>
  );
}

function CharacterPanel({
  client,
  decisionClient,
  liveClient,
  project,
  contents,
  characters,
  references,
  assets,
  libraryItems,
  providers,
  status,
  presence,
  onRefresh,
}: {
  client: StudioBrowserClient;
  decisionClient: StudioDecisionClient;
  liveClient: StudioLiveClient;
  project: StudioProjectView;
  contents: StudioContentView[];
  characters: StudioCharacterView[];
  references: KocReferenceView[];
  assets: AssetView[];
  libraryItems: StudioProjectLibraryAssetView[];
  providers: ProviderCapabilityView[];
  status?: SystemStatus;
  presence?: PresenceStateView;
  onRefresh: () => Promise<void>;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const projectId = project.projectId;
  const [choice, setChoice] = useState(characters[0]?.id ?? '__new__');
  const [name, setName] = useState('');
  const [traits, setTraits] = useState('');
  const [image, setImage] = useState<File>();
  const [fileKey, setFileKey] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const generationContent = contents[0];
  const [generationScript, setGenerationScript] = useState<KocScriptView>();
  const [lookPrompt, setLookPrompt] = useState('');
  const selected = characters.find((character) => character.id === choice);
  useEffect(() => {
    if (!generationContent) {
      setGenerationScript(undefined);
      return;
    }
    void errors
      .capture(() => client.kocScriptsGet(generationContent.scriptId), { project: projectId })
      .then((value) => setGenerationScript(value ?? undefined));
  }, [client, errors, generationContent, projectId]);
  useEffect(() => {
    if (selected) setLookPrompt(selected.invariantTraits);
  }, [selected]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!image) return;
    setSubmitting(true);
    const created = await errors.capture(
      () =>
        client.studioCharacterUpload(
          { projectId, name, invariantTraits: traits, mimeType: image.type },
          image,
        ),
      { project: projectId },
    );
    setSubmitting(false);
    if (!created) return;
    setName('');
    setTraits('');
    setImage(undefined);
    setFileKey((value) => value + 1);
    setChoice(created.id);
    await onRefresh();
  };
  return (
    <section className="characters-surface">
      <header className="page-heading split-heading">
        <div>
          <h2>{t('characters.title')}</h2>
          <p>{t('characters.subtitle')}</p>
        </div>
        <select
          aria-label={t('characters.choice')}
          value={choice}
          onChange={(event) => setChoice(event.target.value)}
        >
          {characters.map((character) => (
            <option key={character.id} value={character.id}>
              {character.name}
            </option>
          ))}
          <option value="__new__">{t('characters.createNew')}</option>
        </select>
      </header>
      <div className="character-grid">
        {characters.map((character) => (
          <button
            className={`character-card ${character.id === choice ? 'selected' : ''}`}
            key={character.id}
            type="button"
            onClick={() => setChoice(character.id)}
          >
            <img
              src={client.studioReferenceImageUrl(character.canonicalReferenceId)}
              alt={character.name}
            />
            <span>
              <strong>{character.name}</strong>
              {character.isMain && <small className="main-badge">{t('characters.main')}</small>}
            </span>
          </button>
        ))}
      </div>
      {characters.length === 0 && choice !== '__new__' && (
        <p className="empty-state">{t('characters.empty')}</p>
      )}
      {choice === '__new__' && (
        <form className="character-form" onSubmit={(event) => void submit(event)}>
          <h3 className="wide-field">{t('characters.newTitle')}</h3>
          <label>
            {t('characters.name')}
            <input value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="wide-field">
            {t('characters.soul')}
            <textarea rows={4} value={traits} onChange={(event) => setTraits(event.target.value)} />
          </label>
          <label>
            {t('characters.canonical')}
            <input
              key={fileKey}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(event) => {
                const selectedFile = event.target.files?.[0];
                if (selectedFile && selectedFile.size > MAX_STUDIO_UPLOAD_BYTES) {
                  errors.report(
                    new BrowserApplicationError(
                      'UPLOAD_TOO_LARGE',
                      false,
                      t('error.uploadTooLarge', {
                        size: (selectedFile.size / 1024 / 1024).toFixed(1),
                        limit: MAX_STUDIO_UPLOAD_BYTES / 1024 / 1024,
                      }),
                    ),
                    { project: projectId },
                  );
                  setImage(undefined);
                  setFileKey((value) => value + 1);
                  return;
                }
                setImage(selectedFile);
              }}
            />
          </label>
          <button
            className="button button-primary"
            disabled={!name.trim() || !traits.trim() || !image || submitting}
            type="submit"
          >
            {t('characters.create')}
          </button>
        </form>
      )}
      {selected && (
        <section className="character-detail">
          <img
            src={client.studioReferenceImageUrl(selected.canonicalReferenceId)}
            alt={selected.name}
          />
          <div>
            <span className="canonical-badge">{t('characters.canonical')}</span>
            <h2>{selected.name}</h2>
            <h3>{t('characters.soul')}</h3>
            <p>{selected.invariantTraits}</p>
          </div>
          {/* The looks belong to the character, beside its canonical image — not in a strip under
              the generator, where a finished look used to appear below a long form and could be
              acted on nowhere (M06-1h §3). Each one is also in the project library, which is what
              makes it attachable from any generation's reference picker (§4). */}
          {(selected.lookAssetIds ?? []).length > 0 && (
            <div className="character-looks">
              <h3>{t('characters.looks')}</h3>
              <div className="character-look-grid">
                {(selected.lookAssetIds ?? []).map((assetId) => (
                  <figure key={assetId} className="character-look">
                    <img
                      src={client.studioManagedAssetUrl?.(assetId)}
                      alt={t('characters.generatedLook', { character: selected.name })}
                    />
                    <CharacterLookRemoval
                      client={client}
                      projectId={projectId}
                      character={selected}
                      assetId={assetId}
                      libraryItem={libraryItems.find((item) => item.assetId === assetId)}
                      onRemoved={onRefresh}
                    />
                  </figure>
                ))}
              </div>
              <p className="field-note">{t('characters.looksInLibrary')}</p>
            </div>
          )}
        </section>
      )}
      {selected && (
        <section className="character-generation">
          <h3>{t('characters.generateLook')}</h3>
          <label>
            {t('characters.lookPrompt')}
            <textarea
              rows={4}
              value={lookPrompt}
              onChange={(event) => setLookPrompt(event.target.value)}
            />
          </label>
          {generationContent && generationScript ? (
            <GenerationSurface
              // Not noise. Changing the character changes the subject of the request, and a
              // request's local state — picks, detachments, review, approval — belongs to its
              // subject. Without the key one instance survives the switch and the previous
              // character's approval is still held (M06-1g review F1).
              key={choice}
              libraryItems={libraryItems}
              {...(selected ? { anchorReferenceId: selected.canonicalReferenceId } : {})}
              client={client}
              decisionClient={decisionClient}
              liveClient={liveClient}
              project={project}
              content={generationContent}
              script={generationScript}
              mediaType="image"
              prompt={lookPrompt}
              target={{ kind: 'character_look', projectId, characterId: selected.id }}
              references={references}
              assets={assets}
              additionalReferenceIds={[selected.canonicalReferenceId]}
              providers={providers}
              {...(status ? { status } : {})}
              {...(presence ? { presence } : {})}
              onRefresh={onRefresh}
            />
          ) : (
            <p className="provider-notice">{t('generation.contentRequired')}</p>
          )}
        </section>
      )}
    </section>
  );
}

/** "A look of Tiểu Hoa", "Scene 1 of Debut Tiểu Hoa" — where a generated item came from (§4). */
function libraryOriginLabel(
  origin: StudioGeneratedFor,
  t: ReturnType<typeof useI18n>['t'],
): string {
  const content = origin.contentTitle ?? t('common.unknown');
  const scene = String(origin.sceneOrder ?? 0);
  if (origin.target === 'character_look')
    return t('library.origin.character_look', {
      character: origin.characterName ?? t('common.unknown'),
    });
  if (origin.target === 'storyboard')
    return origin.shotOrder == null
      ? t('library.origin.storyboard', { content, scene })
      : t('library.origin.storyboardShot', { content, scene, shot: origin.shotOrder });
  if (origin.target === 'content_result')
    return origin.shotOrder == null
      ? t('library.origin.content_result', { content, scene })
      : t('library.origin.content_resultShot', { content, scene, shot: origin.shotOrder });
  return t('library.origin.library');
}

function libraryUsageLabel(
  usage: StudioLibraryItemUsage,
  t: ReturnType<typeof useI18n>['t'],
): string {
  switch (usage.kind) {
    case 'storyboard_frame':
      return t('library.usage.storyboard_frame', {
        content: usage.contentTitle,
        scene: String(usage.sceneOrder),
      });
    case 'character_canonical':
      return t('library.usage.character_canonical', { character: usage.characterName });
    case 'character_look':
      return t('library.usage.character_look', { character: usage.characterName });
    case 'scene_requirement':
      return t('library.usage.scene_requirement', {
        content: usage.contentTitle,
        scene: String(usage.sceneOrder),
        label: usage.label,
      });
    case 'script_reference':
      return t('library.usage.script_reference', { content: usage.contentTitle });
  }
}

/**
 * Taking one item out of this project's library (M06-1h §5).
 *
 * Two steps, and the first one is what makes it safe: it says what uses the item, and it says that
 * the image itself stays — in Echoo's store, in every result, in every frame and look that uses it.
 * Removing from the library is a decision about this project's collection, and the surface must not
 * let it read as deletion.
 */
/**
 * Takes one generated look off a character (M06-1i §7).
 *
 * The library removal's treatment for the library removal's shape of link: say what else uses the
 * image first, then remove only the link. The image stays in the project library and in every frame
 * or generation that uses it.
 */
function CharacterLookRemoval({
  client,
  projectId,
  character,
  assetId,
  libraryItem,
  onRemoved,
}: {
  client: StudioBrowserClient;
  projectId: string;
  character: StudioCharacterView;
  assetId: string;
  libraryItem: StudioProjectLibraryAssetView | undefined;
  onRemoved: () => Promise<void>;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  // Everything else that uses the image: this character's own look is the link being removed.
  let ownLookSkipped = false;
  const otherUsages = (libraryItem?.usages ?? []).filter((usage) => {
    if (
      !ownLookSkipped &&
      usage.kind === 'character_look' &&
      usage.characterName === character.name
    ) {
      ownLookSkipped = true;
      return false;
    }
    return true;
  });
  const label = libraryItem?.label ?? t('characters.generatedLook', { character: character.name });
  if (!confirming)
    return (
      <button className="button button-quiet" type="button" onClick={() => setConfirming(true)}>
        {t('character.looks.remove')}
      </button>
    );
  return (
    <div
      className="library-removal"
      role="group"
      aria-label={t('character.looks.removeTitle', { label })}
    >
      <p>{t('character.looks.removeTitle', { label })}</p>
      {otherUsages.length > 0 ? (
        <>
          <p className="provider-notice">{t('character.looks.usedBy')}</p>
          <ul>
            {otherUsages.map((usage, index) => (
              <li key={`${usage.kind}-${String(index)}`}>{libraryUsageLabel(usage, t)}</li>
            ))}
          </ul>
        </>
      ) : (
        <p className="field-note">{t('character.looks.unused')}</p>
      )}
      <p className="field-note">{t('character.looks.removeBody')}</p>
      <div className="form-actions">
        <button
          className="button button-secondary"
          type="button"
          disabled={removing}
          onClick={() => setConfirming(false)}
        >
          {t('common.cancel')}
        </button>
        <button
          className="button button-primary"
          type="button"
          disabled={removing}
          onClick={() => {
            void (async () => {
              setRemoving(true);
              const removed = await errors.capture(
                () =>
                  client.studioCharacterLookRemove({
                    characterId: character.id,
                    projectId,
                    assetId,
                  }),
                { project: projectId },
              );
              if (removed) await errors.capture(onRemoved, { project: projectId });
              setRemoving(false);
              if (removed) setConfirming(false);
            })();
          }}
        >
          {t('character.looks.confirmRemove')}
        </button>
      </div>
    </div>
  );
}

function LibraryItemRemoval({
  client,
  projectId,
  item,
  onRemoved,
}: {
  client: StudioBrowserClient;
  projectId: string;
  item: StudioProjectLibraryAssetView;
  onRemoved: () => Promise<void>;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  if (!confirming)
    return (
      <button className="button button-quiet" type="button" onClick={() => setConfirming(true)}>
        {t('library.remove')}
      </button>
    );
  return (
    <div className="library-removal" role="group" aria-label={t('library.removeTitle')}>
      {item.usages.length > 0 ? (
        <>
          <p className="provider-notice">
            {t('library.removeInUse', { count: item.usages.length })}
          </p>
          <ul>
            {item.usages.map((usage, index) => (
              <li key={`${usage.kind}-${String(index)}`}>{libraryUsageLabel(usage, t)}</li>
            ))}
          </ul>
        </>
      ) : (
        <p className="field-note">{t('library.removeUnused')}</p>
      )}
      <p className="field-note">{t('library.removeKeepsBytes')}</p>
      <div className="form-actions">
        <button
          className="button button-secondary"
          type="button"
          disabled={removing}
          onClick={() => setConfirming(false)}
        >
          {t('common.cancel')}
        </button>
        <button
          className="button button-primary"
          type="button"
          disabled={removing}
          onClick={() => {
            void (async () => {
              setRemoving(true);
              const removed = await errors.capture(
                () => client.studioProjectLibraryRemove({ projectId, assetId: item.assetId }),
                { project: projectId },
              );
              if (removed) await errors.capture(onRemoved, { project: projectId });
              setRemoving(false);
              if (removed) setConfirming(false);
            })();
          }}
        >
          {t('library.removeConfirm')}
        </button>
      </div>
    </div>
  );
}

function MediaPreviewFrame({ children }: { children: React.ReactNode }) {
  return <div className="library-media-preview">{children}</div>;
}

function LibraryItemRename({
  client,
  projectId,
  item,
  onRefresh,
}: {
  client: StudioBrowserClient;
  projectId: string;
  item: StudioProjectLibraryAssetView;
  onRefresh: () => Promise<void>;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(item.label);
  const [busy, setBusy] = useState(false);
  const cancel = () => {
    setValue(item.label);
    setEditing(false);
  };
  if (!editing)
    return (
      <button
        type="button"
        onClick={() => {
          setValue(item.label);
          setEditing(true);
        }}
      >
        {t('library.rename')}
      </button>
    );
  return (
    <form
      className="library-rename"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        void errors
          .capture(
            () =>
              client.studioProjectLibraryRename({
                projectId,
                assetId: item.assetId,
                label: value.trim(),
              }),
            { project: projectId },
          )
          .then(async (result) => {
            if (result) {
              setEditing(false);
              await errors.capture(onRefresh, { project: projectId });
            }
          })
          .finally(() => setBusy(false));
      }}
    >
      <label>
        {t('library.rename')}
        <input
          autoFocus
          value={value}
          maxLength={120}
          disabled={busy}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              cancel();
            }
          }}
        />
      </label>
      <button type="submit" disabled={busy}>
        {t('library.saveName')}
      </button>
      <button type="button" disabled={busy} onClick={cancel}>
        {t('common.cancel')}
      </button>
    </form>
  );
}

function ProjectLibrary({
  client,
  decisionClient,
  liveClient,
  project,
  contents,
  characters,
  items,
  availableAssets,
  references,
  assets,
  providers,
  status,
  presence,
  onRefresh,
}: {
  client: StudioBrowserClient;
  decisionClient: StudioDecisionClient;
  liveClient: StudioLiveClient;
  project: StudioProjectView;
  contents: StudioContentView[];
  characters: StudioCharacterView[];
  items: StudioProjectLibraryAssetView[];
  availableAssets: ExternalManagedAssetView[];
  references: KocReferenceView[];
  assets: AssetView[];
  providers: ProviderCapabilityView[];
  status?: SystemStatus;
  presence?: PresenceStateView;
  onRefresh: () => Promise<void>;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const projectId = project.projectId;
  const [autoNameCount, setAutoNameCount] = useState<number>();
  const [gridSize, setGridSize] = useState(readLibraryGridSize);
  const [autoNaming, setAutoNaming] = useState(false);
  const [type, setType] = useState('all');
  const [source, setSource] = useState('all');
  const [file, setFile] = useState<File>();
  const [label, setLabel] = useState('');
  const [uploadKind, setUploadKind] = useState<UploadKind>('character');
  const [lookCharacterId, setLookCharacterId] = useState(characters[0]?.id ?? '');
  const [fileKey, setFileKey] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [linkingAssetId, setLinkingAssetId] = useState('');
  const [generationPrompt, setGenerationPrompt] = useState('');
  const generationContent = contents[0];
  const [generationScript, setGenerationScript] = useState<KocScriptView>();
  useEffect(() => {
    if (!generationContent) {
      setGenerationScript(undefined);
      return;
    }
    void errors
      .capture(() => client.kocScriptsGet(generationContent.scriptId), { project: projectId })
      .then((value) => setGenerationScript(value ?? undefined));
  }, [client, errors, generationContent, projectId]);
  const visible = useMemo(
    () =>
      items.filter(
        (item) =>
          (type === 'all' || item.kind === type) && (source === 'all' || item.source === source),
      ),
    [items, source, type],
  );
  const upload = async (event: FormEvent) => {
    event.preventDefault();
    if (!file) return;
    setSubmitting(true);
    const uploaded = await errors.capture(
      () =>
        client.studioProjectLibraryUploadBinary(
          {
            projectId,
            label,
            // "Another look of this character" is not a fifth kind of thing in the library; it is a
            // character reference that is also attached to that character. The bytes land in the
            // library exactly once either way.
            kind: uploadKind === 'character_look' ? 'character' : uploadKind,
            mimeType: file.type,
          },
          file,
        ),
      { project: projectId },
    );
    if (uploaded && uploadKind === 'character_look' && lookCharacterId && uploaded.referenceId) {
      await errors.capture(
        () =>
          client.studioCharacterLooksAdd({
            characterId: lookCharacterId,
            projectId,
            referenceId: uploaded.referenceId as string,
          }),
        { project: projectId },
      );
    }
    setSubmitting(false);
    if (!uploaded) return;
    setFile(undefined);
    setFileKey((value) => value + 1);
    setLabel('');
    await errors.capture(onRefresh, { project: projectId });
  };
  const link = async (assetId: string) => {
    setLinkingAssetId(assetId);
    const linked = await errors.capture(
      () => client.studioProjectLibraryLink({ projectId, assetId }),
      { project: projectId },
    );
    if (linked) await errors.capture(onRefresh, { project: projectId });
    setLinkingAssetId('');
  };
  const reusable = availableAssets.filter(
    (asset) => !items.some((item) => item.assetId === asset.id),
  );
  return (
    <section className={`project-library library-size-${gridSize}`}>
      <header className="page-heading">
        <h2>{t('library.projectTitle')}</h2>
        <p>{t('library.projectSubtitle')}</p>
      </header>
      <div className="library-naming-actions">
        {autoNameCount === undefined ? (
          <button
            type="button"
            disabled={autoNaming}
            onClick={() => {
              setAutoNaming(true);
              void errors
                .capture(() => client.studioProjectLibraryAutoName({ projectId, confirm: false }), {
                  project: projectId,
                })
                .then((result) => {
                  if (result) setAutoNameCount(result.count);
                })
                .finally(() => setAutoNaming(false));
            }}
          >
            {t('library.autoName')}
          </button>
        ) : (
          <div role="group" aria-label={t('library.autoName')}>
            <p>{t('library.autoNameCount', { count: autoNameCount })}</p>
            <button
              type="button"
              disabled={autoNaming || autoNameCount === 0}
              onClick={() => {
                setAutoNaming(true);
                void errors
                  .capture(
                    () => client.studioProjectLibraryAutoName({ projectId, confirm: true }),
                    { project: projectId },
                  )
                  .then(async (result) => {
                    if (result) {
                      setAutoNameCount(undefined);
                      await errors.capture(onRefresh, { project: projectId });
                    }
                  })
                  .finally(() => setAutoNaming(false));
              }}
            >
              {t('library.autoNameConfirm')}
            </button>
            <button type="button" disabled={autoNaming} onClick={() => setAutoNameCount(undefined)}>
              {t('common.cancel')}
            </button>
          </div>
        )}
      </div>
      <div className="library-filters">
        <BoardSizeControl size={gridSize} onChange={setGridSize} storeSize={storeLibraryGridSize} />
        <label>
          {t('library.type')}
          <select value={type} onChange={(event) => setType(event.target.value)}>
            <option value="all">{t('library.all')}</option>
            <option value="character">{t('library.character')}</option>
            <option value="product">{t('library.product')}</option>
            {/* Bối cảnh is a real filter now that it is a real Loại a person can choose on upload
                (M06-1c §7). The deferred capability is reusable *set entities* attachable to a
                scene, not the ability to say an image is a location. */}
            <option value="location">{t('library.background')}</option>
            <option value="sample_video">{t('library.sampleVideo')}</option>
            <option value="generated">{t('library.generated')}</option>
          </select>
        </label>
        <label>
          {t('library.source')}
          <select value={source} onChange={(event) => setSource(event.target.value)}>
            <option value="all">{t('library.all')}</option>
            <option value="uploaded">{t('library.uploaded')}</option>
            <option value="generated">{t('library.echoo')}</option>
          </select>
        </label>
      </div>
      <div className="library-grid">
        {visible.map((item) => (
          <article className="library-asset" key={item.assetId}>
            <MediaPreviewFrame>
              {item.mediaType === 'video' && client.studioManagedAssetUrl ? (
                <video
                  src={client.studioManagedAssetUrl(item.assetId)}
                  aria-label={item.label}
                  preload="metadata"
                  controls
                />
              ) : item.referenceId ? (
                <img src={client.studioReferenceImageUrl(item.referenceId)} alt={item.label} />
              ) : item.mimeType.startsWith('image/') && client.studioManagedAssetUrl ? (
                <img src={client.studioManagedAssetUrl(item.assetId)} alt={item.label} />
              ) : (
                <div className="media-file">
                  <span>{item.mimeType}</span>
                </div>
              )}
            </MediaPreviewFrame>
            <div>
              <strong title={item.label}>{item.label}</strong>
              <small>
                {t(item.mediaType === 'video' ? 'library.mediaVideo' : 'library.mediaImage')}
              </small>
              <small>
                {item.provenance.origin === 'uploaded'
                  ? t('library.uploaded')
                  : t('library.provenanceGenerated', {
                      provider: item.provenance.providerId,
                      model: item.provenance.model,
                    })}
              </small>
              {/* What it was made for, read from its generation's own target (M06-1h §4). */}
              {item.generatedFor && <small>{libraryOriginLabel(item.generatedFor, t)}</small>}
              {item.mediaType === 'video' && (
                <MediaSourceInfoAction client={client} assetId={item.assetId} />
              )}
              <LibraryItemRename
                client={client}
                projectId={projectId}
                item={item}
                onRefresh={onRefresh}
              />
              <LibraryItemRemoval
                client={client}
                projectId={projectId}
                item={item}
                onRemoved={onRefresh}
              />
            </div>
          </article>
        ))}
      </div>
      {visible.length === 0 && <p className="empty-state">{t('library.empty')}</p>}
      {/* Bối cảnh is a real Loại a person can choose on upload (M06-1c §7). What stays deferred is
          a reusable **set entity** with its own canonical image, attachable to a scene the way a
          character is — so the placeholder keeps its place in the library and states that, rather
          than sitting behind a filter value that now works. */}
      <ProductPlaceholder titleKey="placeholder.sets.title" bodyKey="placeholder.sets.body" />
      <section className="library-generation">
        <h3>{t('generation.libraryTitle')}</h3>
        <label>
          {t('generation.prompt')}
          <textarea
            rows={3}
            value={generationPrompt}
            onChange={(event) => setGenerationPrompt(event.target.value)}
          />
        </label>
        {generationContent && generationScript ? (
          <GenerationSurface
            libraryItems={items}
            client={client}
            decisionClient={decisionClient}
            liveClient={liveClient}
            project={project}
            content={generationContent}
            script={generationScript}
            mediaType="image"
            prompt={generationPrompt}
            target={{ kind: 'library', projectId }}
            references={references}
            assets={assets}
            providers={providers}
            {...(status ? { status } : {})}
            {...(presence ? { presence } : {})}
            onRefresh={onRefresh}
          />
        ) : (
          <p className="provider-notice">{t('generation.contentRequired')}</p>
        )}
      </section>
      <div className="library-actions">
        <form className="library-upload" onSubmit={(event) => void upload(event)}>
          <h3>{t('library.upload')}</h3>
          <label>
            {t('library.file')}
            <input
              key={fileKey}
              type="file"
              accept="image/png,image/jpeg,image/webp,video/mp4,video/webm"
              onChange={(event) => {
                const selectedFile = event.target.files?.[0];
                const mediaLimit = selectedFile?.type.startsWith('video/')
                  ? MAX_PROJECT_LIBRARY_VIDEO_IMPORT_BYTES
                  : MAX_PROJECT_LIBRARY_IMAGE_IMPORT_BYTES;
                if (selectedFile && selectedFile.size > mediaLimit) {
                  errors.report(
                    new BrowserApplicationError(
                      'UPLOAD_TOO_LARGE',
                      false,
                      t('error.uploadTooLarge', {
                        size: (selectedFile.size / 1024 / 1024).toFixed(1),
                        limit: mediaLimit / 1024 / 1024,
                      }),
                    ),
                    { project: projectId },
                  );
                  setFile(undefined);
                  setFileKey((value) => value + 1);
                  return;
                }
                setFile(selectedFile);
              }}
            />
          </label>
          <label>
            {t('library.label')}
            <input value={label} onChange={(event) => setLabel(event.target.value)} />
          </label>
          {/* The library's own Loại axis, chosen deliberately (M06-1c §7). It used to be inferred
              from whichever browse filter happened to be selected, which meant a person could not
              say what kind of thing they were adding at all. */}
          <label>
            {t('library.uploadKind')}
            <select
              value={uploadKind}
              onChange={(event) => setUploadKind(event.target.value as UploadKind)}
            >
              <option value="character">{t('library.character')}</option>
              <option value="product">{t('library.product')}</option>
              <option value="location">{t('library.background')}</option>
              <option value="sample_video">{t('library.sampleVideo')}</option>
              {characters.length > 0 && (
                <option value="character_look">{t('library.characterLook')}</option>
              )}
            </select>
          </label>
          {uploadKind === 'character_look' && (
            <label>
              {t('library.lookCharacter')}
              <select
                value={lookCharacterId}
                onChange={(event) => setLookCharacterId(event.target.value)}
              >
                {characters.map((character) => (
                  <option key={character.id} value={character.id}>
                    {character.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {/* Provenance is recorded, not asked for. Echoo already knows a person uploaded these
              bytes, so it says so instead of offering a box to type it into. */}
          <p className="field-note">{t('library.provenanceUploaded')}</p>
          <button
            className="button button-primary"
            disabled={!file || !label.trim() || submitting}
            type="submit"
          >
            {t('library.uploadAction')}
          </button>
        </form>
        <section className="library-link">
          <h3>{t('library.reuse')}</h3>
          <p>{t('library.reuseHelp')}</p>
          <div className="asset-picker">
            {reusable.map((asset) => (
              <article key={asset.id}>
                <img src={client.studioReferenceImageUrl(asset.referenceId)} alt={asset.label} />
                <strong>{asset.label}</strong>
                <small>{t('library.uploaded')}</small>
                <button
                  className="button button-secondary"
                  type="button"
                  disabled={linkingAssetId === asset.id}
                  onClick={() => void link(asset.id)}
                >
                  {t('library.linkAction')}
                </button>
              </article>
            ))}
          </div>
          {reusable.length === 0 && <p className="empty-state">{t('library.reuseEmpty')}</p>}
        </section>
      </div>
    </section>
  );
}

export function StudioIcon({
  name,
}: {
  name:
    | 'gear'
    | 'close'
    | 'folder'
    | 'save'
    | 'bolt'
    | 'info'
    | 'image'
    | 'refresh'
    | 'document'
    | 'check'
    | 'checkCircle'
    | 'clock'
    | 'minus'
    | 'warning'
    | 'shield'
    | 'key';
}) {
  const paths = {
    gear: 'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm0-11.5v2m0 12v2m8-8h-2M6 12H4m13.66-5.66-1.42 1.42M7.76 16.24l-1.42 1.42m11.32 0-1.42-1.42M7.76 7.76 6.34 6.34',
    close: 'm6 6 12 12M18 6 6 18',
    folder:
      'M3 7.5A2.5 2.5 0 0 1 5.5 5H10l2 2h6.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5v-9Z',
    save: 'M5 4h12l3 3v13H4V5a1 1 0 0 1 1-1Zm3 0v5h8V4m-7 16v-6h6v6',
    bolt: 'm13 2-9 12h7l-1 8 10-13h-7l0-7Z',
    info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm0-11v6m0-10h.01',
    image:
      'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm2 11 4-4 3 3 2-2 3 3M8.5 9.5h.01',
    refresh: 'M20 11a8 8 0 0 0-14.9-3M4 5v4h4m-4 4a8 8 0 0 0 14.9 3M20 19v-4h-4',
    document: 'M7 3h7l4 4v14H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm6 0v5h5',
    check: 'm5 12 4 4L19 6',
    checkCircle: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm-4-10 3 3 5-6',
    clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm0-6v-4l3-2',
    minus: 'M7 12h10',
    warning: 'M12 3 2.8 20h18.4L12 3Zm0 6v5m0 3h.01',
    shield:
      'M12 3 4.5 6v5c0 4.8 3.1 8.7 7.5 10 4.4-1.3 7.5-5.2 7.5-10V6L12 3Zm-3.5 9 2.2 2.2 4.8-4.8',
    key: 'M15 7a4 4 0 1 0-3.5 6l-6 6V21h2v-2h2v-2h2l1.2-1.2A4 4 0 0 0 15 7Z',
  } as const;
  return (
    <svg aria-hidden="true" className="project-storage-icon" viewBox="0 0 24 24">
      <path
        d={paths[name]}
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </svg>
  );
}

function ProjectSettings({
  client,
  project,
  storage,
  providers,
  status,
  onRefresh,
  onClose,
}: {
  client: StudioBrowserClient;
  project: StudioProjectView;
  storage: ProjectStorageView | null;
  providers: ProviderCapabilityView[];
  status?: SystemStatus;
  presence?: PresenceStateView;
  onRefresh: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [submitting, setSubmitting] = useState(false);
  const [folderSubmitting, setFolderSubmitting] = useState(false);
  const [pickerPending, setPickerPending] = useState(false);
  const [autoSaving, setAutoSaving] = useState(false);
  const [backfillLoading, setBackfillLoading] = useState(false);
  const [folderError, setFolderError] = useState<MessageKey | null>(null);
  const [autoError, setAutoError] = useState<MessageKey | null>(null);
  const [backfillError, setBackfillError] = useState<MessageKey | null>(null);
  const [backfillPreview, setBackfillPreview] = useState<{
    eligible: number;
    alreadyExportedAtCurrentRevision: number;
    pendingAtCurrentRevision: number;
    nonRetryableAtCurrentRevision: number;
    willQueue: number;
    expectedRevision: number;
  } | null>(null);
  const [backfillResult, setBackfillResult] = useState<{
    queued: number;
    failed: number;
    skipped: number;
  } | null>(null);
  /**
   * The stored settings as this panel last learned them: from the prop, from what a save returned, or
   * from a reload after a conflict. The parent refresh is fired and forgotten, so the prop can lag a
   * save; every save sends this revision, never the prop's.
   */
  const [stored, setStored] = useState<ProjectStorageView | null>(storage);
  const [mediaOutputFolder, setMediaOutputFolder] = useState(storage?.mediaOutputFolder ?? '');
  const [suggestedFolder, setSuggestedFolder] = useState<string | null>(null);
  const suggestionRead = useRef(false);
  const [autoExportGeneratedMedia, setAutoExportGeneratedMedia] = useState(
    storage?.autoExportGeneratedMedia ?? true,
  );
  const [providerId, setProviderId] = useState(
    project.providerLink?.providerId ?? providers[0]?.id ?? '',
  );
  const [providerProjectId, setProviderProjectId] = useState(
    project.providerLink?.providerProjectId ?? '',
  );
  const [providerProjectName, setProviderProjectName] = useState(
    project.providerLink?.providerProjectName ?? '',
  );
  const [providerProjectUrl, setProviderProjectUrl] = useState(
    project.providerLink?.providerProjectUrl ?? '',
  );
  const adoptStored = (view: ProjectStorageView | null) => {
    setStored(view);
    setAutoExportGeneratedMedia(view?.autoExportGeneratedMedia ?? true);
  };
  useEffect(() => {
    // Only a newer revision replaces what a save already returned; a lagging refresh does not.
    if (!storage) return;
    if (stored?.projectId === storage.projectId && storage.revision <= stored.revision) return;
    adoptStored(storage);
    if (storage.mediaOutputFolder !== (stored?.mediaOutputFolder ?? null))
      setMediaOutputFolder(storage.mediaOutputFolder ?? '');
  }, [storage]);
  useEffect(() => {
    if (suggestionRead.current || stored?.mediaOutputFolder || !client.projectStorageSuggestFolder)
      return;
    suggestionRead.current = true;
    void client
      .projectStorageSuggestFolder(project.projectId)
      .then(({ suggestion }) => {
        if (!suggestion) return;
        setSuggestedFolder(suggestion);
        setMediaOutputFolder((current) => current || suggestion);
      })
      .catch(() => undefined);
  }, [client, project.projectId, stored?.mediaOutputFolder]);
  const messageFor = (
    code: string,
    fallback: MessageKey = 'projectStorage.validation.default',
  ): MessageKey => {
    const key = `projectStorage.validation.${code}` as MessageKey;
    return key in studioMessages.vi ? key : fallback;
  };
  const errorCode = (error: unknown) =>
    error instanceof BrowserApplicationError ? error.code : 'default';
  /**
   * A stale save is never retried: on a revision conflict, reload what the server holds and let the
   * person decide. Only a successful reload may say it reloaded.
   */
  const failureMessage = async (code: string, fallback: MessageKey): Promise<MessageKey> => {
    if (code !== 'STUDIO_PROJECT_STORAGE_REVISION_CONFLICT') return messageFor(code, fallback);
    if (!client.projectStorageGet) return fallback;
    try {
      adoptStored(await client.projectStorageGet(project.projectId));
      return messageFor(code);
    } catch {
      return fallback;
    }
  };
  const refreshExisting = async () => {
    if (!stored || !client.projectStorageExportExistingPreview) {
      setBackfillPreview(null);
      return;
    }
    setBackfillLoading(true);
    setBackfillError(null);
    try {
      const preview = await client.projectStorageExportExistingPreview(project.projectId);
      setBackfillPreview({ ...preview, expectedRevision: stored.revision });
    } catch (error) {
      setBackfillError(messageFor(errorCode(error)));
    } finally {
      setBackfillLoading(false);
    }
  };
  useEffect(() => {
    void refreshExisting();
  }, [client, project.projectId, stored]);
  const saveStorage = async () => {
    if (!client.projectStorageSet) return;
    setFolderSubmitting(true);
    setFolderError(null);
    try {
      const saved = await client.projectStorageSet({
        projectId: project.projectId,
        mediaOutputFolder: mediaOutputFolder.trim() || null,
        autoExportGeneratedMedia: stored?.autoExportGeneratedMedia ?? true,
        expectedRevision: stored?.revision ?? 1,
      });
      adoptStored(saved);
      setMediaOutputFolder(saved.mediaOutputFolder ?? '');
      // The folder is saved; a failed parent refresh must not be reported as a failed save.
      await onRefresh().catch(() => undefined);
    } catch (error) {
      setFolderError(await failureMessage(errorCode(error), 'projectStorage.validation.default'));
    } finally {
      setFolderSubmitting(false);
    }
  };
  const pickFolder = async () => {
    if (!client.projectStoragePickFolder) return;
    setPickerPending(true);
    setFolderError(null);
    try {
      const result = await client.projectStoragePickFolder(project.projectId);
      if (result.status === 'selected') setMediaOutputFolder(result.path);
      else if (result.status === 'failed') {
        setFolderError(messageFor(result.reason));
      }
    } catch (error) {
      setFolderError(messageFor(error instanceof BrowserApplicationError ? error.code : 'default'));
    } finally {
      setPickerPending(false);
    }
  };
  const saveAutoExport = async (next: boolean) => {
    if (!client.projectStorageSet) return;
    const previous = autoExportGeneratedMedia;
    setAutoExportGeneratedMedia(next);
    setAutoSaving(true);
    setAutoError(null);
    try {
      adoptStored(
        await client.projectStorageSet({
          projectId: project.projectId,
          mediaOutputFolder: stored?.mediaOutputFolder ?? null,
          autoExportGeneratedMedia: next,
          expectedRevision: stored?.revision ?? 1,
        }),
      );
      void onRefresh().catch(() => undefined);
    } catch (error) {
      // Revert, then let a successful conflict reload replace it with the server's value.
      setAutoExportGeneratedMedia(previous);
      setAutoError(await failureMessage(errorCode(error), 'projectStorage.autoExportError'));
    } finally {
      setAutoSaving(false);
    }
  };
  const runExistingMediaExport = async () => {
    if (!stored || !backfillPreview || !client.projectStorageExportExistingRun) return;
    setBackfillLoading(true);
    setBackfillError(null);
    try {
      const result = await client.projectStorageExportExistingRun({
        projectId: project.projectId,
        expectedRevision: backfillPreview.expectedRevision,
      });
      setBackfillResult(result);
      await onRefresh();
      await refreshExisting();
    } catch (error) {
      const code = errorCode(error);
      if (code === 'STUDIO_PROJECT_STORAGE_REVISION_CONFLICT') {
        try {
          await onRefresh();
        } catch {
          // The next normal refresh remains the recovery path; a stale click is not an error dialog.
        }
        return;
      }
      setBackfillError(messageFor(code));
    } finally {
      setBackfillLoading(false);
    }
  };
  const preview =
    backfillPreview ??
    ({
      eligible: 0,
      alreadyExportedAtCurrentRevision: 0,
      pendingAtCurrentRevision: 0,
      nonRetryableAtCurrentRevision: 0,
      willQueue: 0,
    } as const);
  const banner: {
    tone: 'neutral' | 'warning' | 'success';
    title: string;
    description: string | null;
  } = !stored?.mediaOutputFolder
    ? { tone: 'neutral', title: t('projectStorage.exportExisting.noFolder'), description: null }
    : preview.willQueue > 0
      ? {
          tone: 'neutral',
          title: t('projectStorage.exportExisting.willQueue', { count: preview.willQueue }),
          description: null,
        }
      : preview.eligible === 0
        ? {
            tone: 'neutral',
            title: t('projectStorage.exportExisting.empty'),
            description: t('projectStorage.exportExisting.emptyDescription'),
          }
        : preview.nonRetryableAtCurrentRevision > 0
          ? {
              tone: 'warning',
              title: t('projectStorage.exportExisting.problem'),
              description: t('projectStorage.exportExisting.problemDescription', {
                count: preview.nonRetryableAtCurrentRevision,
              }),
            }
          : {
              tone: 'success',
              title: t('projectStorage.exportExisting.complete'),
              description: t('projectStorage.exportExisting.completeDescription'),
            };
  const bannerIcon = { success: 'checkCircle', warning: 'warning', neutral: 'info' } as const;
  const statTiles = [
    ['eligible', 'document', 'projectStorage.stat.eligible', preview.eligible],
    ['exported', 'check', 'projectStorage.stat.exported', preview.alreadyExportedAtCurrentRevision],
    ['pending', 'clock', 'projectStorage.stat.pending', preview.pendingAtCurrentRevision],
    ['notExported', 'minus', 'projectStorage.stat.notExported', preview.willQueue],
    ['errors', 'warning', 'projectStorage.stat.errors', preview.nonRetryableAtCurrentRevision],
  ] as const;
  return (
    <section className="settings-panel">
      <header className="project-storage-panel-header">
        <div className="project-storage-heading">
          <span className="project-storage-icon-tile">
            <StudioIcon name="gear" />
          </span>
          <div>
            <h2>{t('settings.title')}</h2>
            <p>{t('link.subtitle')}</p>
          </div>
        </div>
        <button className="button button-secondary" type="button" onClick={onClose}>
          <StudioIcon name="close" />
          {t('common.close')}
        </button>
      </header>
      {status?.networkProvidersEnabled !== true && (
        <p className="provider-notice">{t('provider.supportedDisabled')}</p>
      )}
      <form
        aria-label={t('projectStorage.title')}
        className="project-storage-settings"
        onSubmit={(event) => {
          event.preventDefault();
          void saveStorage();
        }}
      >
        <div className="project-storage-card-row">
          <section className="project-storage-card project-storage-folder-card">
            <header className="project-storage-card-header">
              <span className="project-storage-icon-tile">
                <StudioIcon name="folder" />
              </span>
              <div>
                <h3>{t('projectStorage.title')}</h3>
                <p>{t('projectStorage.help')}</p>
              </div>
            </header>
            <label className="project-storage-field">
              {t('projectStorage.folderPath')}
              <span className="project-storage-folder-input">
                <span className="project-storage-path">
                  <StudioIcon name="folder" />
                  <input
                    value={mediaOutputFolder}
                    onChange={(event) => setMediaOutputFolder(event.target.value)}
                    placeholder={t('projectStorage.folderHint')}
                  />
                </span>
                <button
                  className="button button-secondary"
                  disabled={pickerPending || !client.projectStoragePickFolder}
                  type="button"
                  onClick={() => void pickFolder()}
                >
                  <StudioIcon name="folder" />
                  {pickerPending
                    ? t('projectStorage.pickFolderPending')
                    : t('projectStorage.pickFolder')}
                </button>
              </span>
            </label>
            <button
              className="button button-primary project-storage-folder-save"
              disabled={folderSubmitting}
              type="submit"
            >
              <StudioIcon name="save" />
              {t('projectStorage.save')}
            </button>
            <p className="project-storage-current">
              {stored?.mediaOutputFolder ? (
                <>
                  {t('projectStorage.current.label')} <strong>{stored.mediaOutputFolder}</strong>
                </>
              ) : (
                t('projectStorage.current.notConfigured')
              )}
            </p>
            {suggestedFolder && !stored?.mediaOutputFolder && (
              <p className="project-storage-note">{t('projectStorage.suggested')}</p>
            )}
            {folderError && (
              <p className="project-storage-card-error" role="alert">
                {t(folderError)}
              </p>
            )}
          </section>
          <section className="project-storage-card project-storage-auto-card">
            <header className="project-storage-card-header">
              <span className="project-storage-icon-tile">
                <StudioIcon name="bolt" />
              </span>
              <div>
                <h3>{t('projectStorage.autoExport')}</h3>
                <p>{t('projectStorage.autoExportHelp')}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoExportGeneratedMedia}
                aria-label={t('projectStorage.autoExport')}
                className="project-storage-switch"
                disabled={autoSaving || !client.projectStorageSet}
                onClick={() => void saveAutoExport(!autoExportGeneratedMedia)}
              >
                <span className="project-storage-switch-knob" aria-hidden="true" />
              </button>
            </header>
            <p className="project-storage-info">
              <StudioIcon name="info" />
              <span>{t('projectStorage.autoExportInfo')}</span>
            </p>
            {autoSaving && <p className="project-storage-note">{t('projectStorage.saving')}</p>}
            {autoError && (
              <p className="project-storage-card-error" role="alert">
                {t(autoError)}
              </p>
            )}
          </section>
        </div>
        <section className="project-storage-card project-storage-existing">
          <header className="project-storage-existing-header">
            <div className="project-storage-heading">
              <span className="project-storage-icon-tile">
                <StudioIcon name="image" />
              </span>
              <div>
                <h3>{t('projectStorage.existing.title')}</h3>
                <p>{t('projectStorage.existing.subtitle')}</p>
              </div>
            </div>
            <button
              className="button button-secondary"
              disabled={backfillLoading || !client.projectStorageExportExistingPreview}
              onClick={() => void refreshExisting()}
              type="button"
            >
              <StudioIcon name="refresh" />
              {t('projectStorage.existing.refresh')}
            </button>
          </header>
          <div className="project-storage-stat-grid">
            {statTiles.map(([tile, icon, label, value]) => (
              <div className={`project-storage-stat project-storage-stat-${tile}`} key={tile}>
                <span className="project-storage-stat-icon">
                  <StudioIcon name={icon} />
                </span>
                <strong>{value}</strong>
                <span>{t(label)}</span>
              </div>
            ))}
          </div>
          <div className={`project-storage-banner project-storage-banner-${banner.tone}`}>
            <span className="project-storage-banner-icon">
              <StudioIcon name={bannerIcon[banner.tone]} />
            </span>
            <div className="project-storage-banner-text">
              <strong>{banner.title}</strong>
              {banner.description && <p>{banner.description}</p>}
              {backfillResult && (
                <p role="status">{t('projectStorage.exportExisting.result', backfillResult)}</p>
              )}
              {backfillError && <p role="alert">{t(backfillError)}</p>}
            </div>
            {stored?.mediaOutputFolder && preview.willQueue > 0 && (
              <button
                className="button button-primary"
                disabled={backfillLoading || !client.projectStorageExportExistingRun}
                type="button"
                onClick={() => void runExistingMediaExport()}
              >
                {t('projectStorage.exportExisting.run', { count: preview.willQueue })}
              </button>
            )}
          </div>
        </section>
      </form>
      {providers.length === 0 ? (
        <div className="provider-notice">
          <strong>{t('provider.offTitle')}</strong>
          <p>{t('provider.offHelp')}</p>
        </div>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setSubmitting(true);
            void errors
              .capture(
                async () => {
                  await client.studioProjectProviderLinkSet({
                    projectId: project.projectId,
                    providerId,
                    providerProjectId,
                    providerProjectName,
                    providerProjectUrl,
                    expectedRevision: project.providerLink?.revision ?? null,
                  });
                  await onRefresh();
                },
                { project: project.projectId, provider: providerId },
              )
              .finally(() => setSubmitting(false));
          }}
        >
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
          <label className="wide-field">
            {t('link.projectUrl')}
            <input
              value={providerProjectUrl}
              onChange={(event) => setProviderProjectUrl(event.target.value)}
            />
          </label>
          <button
            className="button button-primary"
            disabled={
              submitting ||
              !providerId ||
              !providerProjectId ||
              !providerProjectName ||
              !providerProjectUrl
            }
            type="submit"
          >
            {t('link.save')}
          </button>
        </form>
      )}
    </section>
  );
}
