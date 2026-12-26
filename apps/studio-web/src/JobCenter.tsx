import {
  PendingLiveEnqueueNotice,
  pendingLiveEnqueueStore,
  replayPendingLiveEnqueue,
  liveEnqueueClientRequestId,
  assertLiveTargetAvailable,
  usePendingLiveEntries,
} from './M06Studio';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ProjectMediaExportView,
  ProjectStorageView,
  StudioBrowserClient,
  StudioDecisionClient,
  StudioLiveClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import type { PresenceStateView } from '../../../packages/loopback-transport/src/contracts/index';
import type { UncertainRequestView } from '../../../packages/loopback-transport/src/contracts/presence';
import {
  filterJobCenter,
  projectJobCenter,
  projectStudioJob,
  studioJobActions,
  studioJobFilters,
  STUDIO_UNTARGETED_CONTENT_ID,
  STUDIO_UNTARGETED_SCENE_ORDER,
  type StudioGenerationResultView,
  type StudioJobBucket,
  type StudioJobCenterContent,
  type StudioJobCenterProject,
  type StudioJobCenterTree,
  type StudioJobFilter,
  type StudioRetryPlanView,
  type StudioSceneJobCounts,
  type StudioSceneJobNode,
  type StudioSceneNode,
} from '../../../packages/loopback-transport/src/contracts/studio';
import {
  Disclosure,
  FilterBar,
  JobHeadline,
  JobStatus,
  SceneCounts,
  SceneHeading,
  executionSummary,
  formatSecondsTime,
  shortEntityId,
  shortJobId,
} from './GenerationLifecycle';
import { JobResolution } from './StudioPrimitives';
import {
  STUDIO_JOB_POLL_MILLISECONDS,
  STUDIO_JOB_WATCH_DEADLINE_MILLISECONDS,
} from './StudioJobWatch';
import { useI18n } from './i18n';
import { useStudioErrors } from './StudioErrors';
import { ProjectExportStatus, projectMediaExportForCandidate } from './ProjectExportStatus';
import { Reconciliation } from './Reconciliation';
import { providerGenerationRefusalCopy } from './provider-generation-refusal';

/* ------------------------------------------------------------------------------------------------
 * Reading at volume (M06-1k2 §11).
 *
 * The Product Owner is deliberately filling this database with media to see how the product reads
 * when it is full. One scene of his already holds eighteen runs; the question is what a hundred does.
 * These two numbers are the whole answer, and they are deliberately not a windowing library: honest
 * truncation, a sensible collapse default and a visible "N more" solve the problem he has, and
 * virtualisation solves one he does not have yet.
 * ---------------------------------------------------------------------------------------------- */

/** How many jobs of one group are rendered at a time. Expanding reveals another page. */
export const JOB_GROUP_PAGE_SIZE = 20;

/**
 * Above this many jobs, a group starts collapsed whatever the filter says.
 *
 * A filter that opens every group is useful at four jobs a scene and unusable at a hundred, so past
 * this point the header — which carries the counts — is the useful thing and the list is opt-in.
 */
export const JOB_GROUP_COLLAPSE_ABOVE = JOB_GROUP_PAGE_SIZE;

/**
 * Where a person who clicks *Sửa & tạo lại* is sent (M06-1k §6).
 *
 * A deep link, never a second editor. The Job Center opens the project, the content, the scene and
 * the surface that already configures a generation, and that surface loads the saved per-target
 * draft it already keys by `(content · scene · target kind)`. One place edits a generation.
 */
export type JobCenterDestination = {
  projectId: string;
  contentId: string;
  sceneOrder: number;
  kind: 'storyboard' | 'content_result';
};

type ProjectExportState = {
  storage: ProjectStorageView | null;
  exports: ProjectMediaExportView[];
};

/** A Job Center view only: reconciliation is not a shared job-state bucket. */
type JobCenterTab = StudioJobFilter | 'reconciliation';
type ReconciliationReadState = 'loading' | 'ready' | 'failed';

/**
 * The global Job Center (M06-1k).
 *
 * It answers one question the per-content surfaces cannot: *across everything I have, what needs me?*
 * Everything else it shows — the status, the bucket, the scene-local ordinal, the counts, which
 * actions a job offers — is the projection Kết quả and Hoạt động already use, wrapped in Project and
 * Content. There is no second implementation here, and a value that disagreed with the local
 * surfaces would be a bug rather than a variant.
 */
export function JobCenter({
  client,
  decisionClient,
  liveClient,
  presence,
  disconnected = false,
  onOpenTarget,
}: {
  client: StudioBrowserClient;
  decisionClient: StudioDecisionClient;
  liveClient: StudioLiveClient;
  presence?: PresenceStateView;
  disconnected?: boolean;
  onOpenTarget: (destination: JobCenterDestination) => void;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [view, setView] = useState<Awaited<
    ReturnType<StudioBrowserClient['studioJobCenter']>
  > | null>(null);
  const [filter, setFilter] = useState<JobCenterTab>('all');
  const [watchExpired, setWatchExpired] = useState(false);
  const [projectExports, setProjectExports] = useState<Record<string, ProjectExportState>>({});
  const [openReconciliations, setOpenReconciliations] = useState<UncertainRequestView[]>([]);
  const [reconciliationRead, setReconciliationRead] = useState<ReconciliationReadState>('loading');
  const refreshReconciliations = useCallback(async () => {
    if (typeof decisionClient.reconciliationsList !== 'function') {
      setOpenReconciliations([]);
      setReconciliationRead('ready');
      return;
    }
    try {
      const requests = await decisionClient.reconciliationsList({ limit: 50 });
      setOpenReconciliations(requests);
      setReconciliationRead('ready');
    } catch {
      setReconciliationRead('failed');
    }
  }, [decisionClient]);
  const refresh = useCallback(async () => {
    const next = await client.studioJobCenter();
    setView(next);
    const projectIds = [
      ...new Set(
        next.entries
          .map((entry) => entry.projectId)
          .filter((projectId): projectId is string => Boolean(projectId)),
      ),
    ];
    if (!client.projectStorageGet || !client.projectStorageExports) {
      await refreshReconciliations();
      return;
    }
    const getStorage = (projectId: string) => client.projectStorageGet?.(projectId);
    const listExports = (projectId: string) => client.projectStorageExports?.(projectId);
    const states = await Promise.all(
      projectIds.map(async (projectId) => {
        try {
          return [
            projectId,
            {
              storage: (await getStorage(projectId)) ?? null,
              exports: (await listExports(projectId)) ?? [],
            },
          ] as const;
        } catch {
          // Delivery-copy status must not make the Job Center's durable job history unreadable.
          return [projectId, { storage: null, exports: [] as ProjectMediaExportView[] }] as const;
        }
      }),
    );
    const nextProjectExports: Record<string, ProjectExportState> = {};
    for (const [projectId, state] of states) nextProjectExports[projectId] = state;
    setProjectExports(nextProjectExports);
    await refreshReconciliations();
  }, [client, refreshReconciliations]);
  useEffect(() => {
    void errors.capture(refresh, {});
  }, [errors, refresh]);
  const movingCount =
    view?.entries.filter((entry) => projectStudioJob(entry.generation).moving).length ?? 0;
  const watching = movingCount > 0 && !watchExpired;
  useEffect(() => {
    if (!watching) return undefined;
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - startedAt >= STUDIO_JOB_WATCH_DEADLINE_MILLISECONDS) {
        setWatchExpired(true);
        return;
      }
      void errors.capture(refresh, {});
    }, STUDIO_JOB_POLL_MILLISECONDS);
    return () => clearInterval(timer);
  }, [errors, refresh, watching]);

  if (!view)
    return (
      <section className="job-center" aria-label={t('jobCenter.title')}>
        <header className="page-heading">
          <h2>{t('jobCenter.title')}</h2>
        </header>
        <p className="field-note">{t('jobCenter.loading')}</p>
      </section>
    );

  const tree: StudioJobCenterTree<StudioGenerationResultView> = projectJobCenter({
    projects: view.projects,
    contents: view.contents,
    sceneLabels: view.sceneLabels,
    jobs: view.entries.map((entry) => ({
      job: entry.generation,
      projectId: entry.projectId,
      contentId: entry.contentId,
      sceneOrder: entry.sceneOrder,
    })),
  });
  const jobFilter = filter === 'reconciliation' ? 'all' : filter;
  const visible =
    jobFilter === 'all' ? tree : filterJobCenter(tree, (node) => node.bucket === jobFilter);
  const empty = visible.projects.length === 0 && visible.unassigned.length === 0;
  // Chưa phân loại holding one sentinel scene needs no scene row of its own: the group above has
  // already said the job belongs to nothing (M06-1k2 §3).
  const unassignedOnly = degenerateScene(visible.unassigned);
  const jobProps: JobCardServices = {
    client,
    decisionClient,
    liveClient,
    onOpenTarget,
    onRefresh: refresh,
    projectExports,
    ...(presence ? { presence } : {}),
  };
  return (
    <section className="job-center job-tree" aria-label={t('jobCenter.title')}>
      <header className="page-heading">
        <h2>{t('jobCenter.title')}</h2>
        <p className="field-note">{t('jobCenter.subtitle')}</p>
      </header>
      <FilterBar
        label={t('jobs.filter.label')}
        value={filter}
        onChange={setFilter}
        options={([...studioJobFilters, 'reconciliation'] as JobCenterTab[]).map((value) => ({
          value,
          label:
            value === 'reconciliation'
              ? `${t('jobCenter.reconciliation.title')} ${
                  reconciliationRead === 'ready' ? String(openReconciliations.length) : '—'
                }`
              : value === 'all'
                ? `${t('jobs.filter.all')} ${String(view.entries.length)}`
                : `${t(`jobs.filter.${value}`)} ${String(tree.counts[value])}`,
        }))}
      />
      {watchExpired && movingCount > 0 && (
        <div className="top-alert" role="status">
          <span>{t('jobCenter.watchExpired', { count: movingCount })}</span>
          <button
            type="button"
            onClick={() => {
              setWatchExpired(false);
              void errors.capture(refresh, {});
            }}
          >
            {t('action.checkAgain')}
          </button>
        </div>
      )}
      {filter === 'reconciliation' ? (
        !disconnected && reconciliationRead === 'failed' ? (
          <section className="panel" aria-label={t('jobCenter.reconciliation.title')}>
            <p role="alert">{t('jobCenter.reconciliation.loadFailed')}</p>
            <button
              type="button"
              className="button button-quiet"
              onClick={() => void refreshReconciliations()}
            >
              {t('action.checkAgain')}
            </button>
          </section>
        ) : (
          <Reconciliation
            client={decisionClient}
            disconnected={disconnected}
            initialRequests={openReconciliations}
            emptyMessage={t('jobCenter.reconciliation.empty')}
            onRequestsChanged={(requests) => {
              setOpenReconciliations(requests);
              setReconciliationRead('ready');
            }}
          />
        )
      ) : (
        <>
          {/* A bounded read that says it was bounded. Silence here would be the same untruth as a filter
              row that offers four of five buckets. */}
          {view.truncated && (
            <p role="status" className="field-note">
              {t('jobCenter.truncated', {
                shown: view.entries.length,
                total: view.totalJobCount,
              })}
            </p>
          )}
          {empty && <p className="empty-state">{t('jobs.noMatch')}</p>}
          {orderProjects(visible.projects).map((project) => (
            <Disclosure
              key={project.projectId}
              className="job-center-project"
              kind="group"
              level={0}
              defaultOpen={filter !== 'all' || project.counts.attention > 0}
              summary={
                <>
                  <strong>{project.projectName || t('jobCenter.unnamedProject')}</strong>
                  {/* A row with no name must still be one a person can tell from the next one. */}
                  {!project.projectName && (
                    <small className="mono">{shortEntityId(project.projectId)}</small>
                  )}
                  <SceneCounts counts={project.counts} />
                </>
              }
            >
              {orderContents(project.contents).map((content) => (
                <ContentGroup
                  key={content.contentId || 'untargeted'}
                  content={content}
                  projectId={project.projectId}
                  filter={filter}
                  {...jobProps}
                />
              ))}
            </Disclosure>
          ))}
          {/* Always rendered when it holds anything: a job that fell out of every grouping rule is the
              one most likely to be the problem, so it is the easiest to find rather than the hardest. */}
          {visible.unassigned.length > 0 && (
            <Disclosure
              className="job-center-unassigned"
              kind="group"
              level={0}
              defaultOpen
              summary={
                <>
                  <strong>{t('jobCenter.unassigned')}</strong>
                  <SceneCounts counts={sumScenes(visible.unassigned)} />
                </>
              }
            >
              {/* The same collapse: one sentinel scene under Chưa phân loại is not worth a row of its
                  own, because the group above already said the job belongs to nothing. */}
              {unassignedOnly ? (
                <JobList scene={unassignedOnly} projectId="" contentId="" {...jobProps} />
              ) : (
                visible.unassigned.map((scene) => (
                  <SceneGroup
                    key={scene.sceneOrder}
                    scene={scene}
                    projectId=""
                    contentId=""
                    filter={filter}
                    {...jobProps}
                  />
                ))
              )}{' '}
            </Disclosure>
          )}
          {/* And again at the end, where the rows that were dropped would have been (§11.1). The read is
              newest-first, so what a bound removes is the oldest work — which is exactly what a person
              who has scrolled to the bottom is looking for, and exactly who a note at the top misses. */}
          {view.truncated && (
            <p className="empty-state job-tree-truncation">
              {t('jobCenter.olderHidden', {
                shown: view.entries.length,
                hidden: view.totalJobCount - view.entries.length,
              })}
            </p>
          )}
        </>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Ordering (§4).
 *
 * Cần xử lý first, then running, then the rest — at each grouping level, and **without reordering
 * history inside a group**. A scene's jobs stay in the ordinal order the projection assigned them.
 * ---------------------------------------------------------------------------------------------- */

const attentionFirst = (a: StudioSceneJobCounts, b: StudioSceneJobCounts) =>
  b.attention - a.attention || b.running - a.running;

function orderProjects(projects: StudioJobCenterProject<StudioGenerationResultView>[]) {
  return [...projects].sort((a, b) => attentionFirst(a.counts, b.counts));
}

function orderContents<T extends { counts: StudioSceneJobCounts }>(contents: T[]) {
  return [...contents].sort((a, b) => attentionFirst(a.counts, b.counts));
}

function orderScenes(scenes: StudioSceneNode<StudioGenerationResultView>[]) {
  return [...scenes].sort(
    (a, b) => attentionFirst(a.counts, b.counts) || a.sceneOrder - b.sceneOrder,
  );
}

function sumScenes(scenes: StudioSceneNode<StudioGenerationResultView>[]): StudioSceneJobCounts {
  const total: StudioSceneJobCounts = {
    running: 0,
    attention: 0,
    completed: 0,
    problem: 0,
    cancelled: 0,
  };
  for (const scene of scenes)
    for (const bucket of Object.keys(total) as StudioJobBucket[])
      total[bucket] += scene.counts[bucket];
  return total;
}

/**
 * Whether a level exists only as a sentinel and is not worth a row of its own (M06-1k2 §3).
 *
 * A project with no content and no scene used to render three stacked rows carrying the same counts
 * — *Không thuộc nội dung nào*, then *Không thuộc cảnh nào*, then the job — so reaching one job took
 * three clicks and read the same absence three times.
 *
 * This is a rendering decision and nothing more. `projectJobCenter` still files an absent level under
 * its sentinel key, because "an absent level is a key rather than a branch" is the right shape for
 * the data; it is only the surface that stops repeating itself.
 */
function degenerateScene(
  scenes: readonly StudioSceneNode<StudioGenerationResultView>[],
): StudioSceneNode<StudioGenerationResultView> | null {
  const [only] = scenes;
  return scenes.length === 1 && only?.sceneOrder === STUDIO_UNTARGETED_SCENE_ORDER ? only : null;
}

function ContentGroup({
  content,
  projectId,
  filter,
  ...jobProps
}: {
  content: StudioJobCenterContent<StudioGenerationResultView>;
  projectId: string;
  filter: StudioJobFilter;
} & JobCardServices) {
  const { t } = useI18n();
  const untargeted = content.contentId === STUDIO_UNTARGETED_CONTENT_ID;
  const size = content.scenes.reduce((total, scene) => total + scene.jobs.length, 0);
  const large = size > JOB_GROUP_COLLAPSE_ABOVE;
  // One row instead of two when the content is a sentinel and holds exactly one sentinel scene. It
  // still says the job belongs to no content and no scene — once, rather than three times.
  const collapsed = untargeted ? degenerateScene(content.scenes) : null;
  return (
    <Disclosure
      className="job-center-content"
      kind="group"
      level={1}
      defaultOpen={!large && (filter !== 'all' || content.counts.attention > 0)}
      summary={
        <>
          <span className="scene-heading">
            {collapsed
              ? t('jobCenter.untargetedAndNoScene')
              : untargeted
                ? t('jobCenter.untargeted')
                : content.contentTitle || t('jobCenter.unnamedContent')}
          </span>
          {large && (
            <small className="scene-counts">{t('jobCenter.groupTotal', { count: size })}</small>
          )}
          <SceneCounts counts={content.counts} />
        </>
      }
    >
      {collapsed ? (
        <JobList
          scene={collapsed}
          projectId={projectId}
          contentId={content.contentId}
          {...jobProps}
        />
      ) : (
        orderScenes(content.scenes).map((scene) => (
          <SceneGroup
            key={scene.sceneOrder}
            scene={scene}
            projectId={projectId}
            contentId={content.contentId}
            filter={filter}
            {...jobProps}
          />
        ))
      )}
    </Disclosure>
  );
}

/**
 * A scene's job cards, newest first.
 *
 * The ordinal each job carries is unchanged: this reverses the presentation, it never renumbers.
 */
function JobList({
  scene,
  projectId,
  contentId,
  ...jobProps
}: {
  scene: StudioSceneNode<StudioGenerationResultView>;
  projectId: string;
  contentId: string;
} & JobCardServices) {
  const { t } = useI18n();
  const [shown, setShown] = useState(JOB_GROUP_PAGE_SIZE);
  // Newest first, as Hoạt động shows them. The ordinal each job carries travels on the node, so
  // reversing and slicing change what is on screen and never what a run is called (M06-1j2 §1.2).
  const ordered = [...scene.jobs].reverse();
  const visible = ordered.slice(0, shown);
  const remaining = ordered.length - visible.length;
  return (
    <>
      {visible.map((node) => (
        <JobCard
          key={node.job.jobId}
          node={node}
          projectId={projectId || node.job.projectId}
          contentId={contentId}
          sceneOrder={scene.sceneOrder}
          {...jobProps}
        />
      ))}
      {/* Where the rows that are not on screen would have been, saying how many and offering them —
          rather than a list that simply stops (§11.1). */}
      {remaining > 0 && (
        <button
          className="button button-quiet job-tree-more"
          type="button"
          onClick={() => setShown((current) => current + JOB_GROUP_PAGE_SIZE)}
        >
          {t('jobCenter.moreRuns', { count: remaining })}
        </button>
      )}
    </>
  );
}

function SceneGroup({
  scene,
  projectId,
  contentId,
  filter,
  ...jobProps
}: {
  scene: StudioSceneNode<StudioGenerationResultView>;
  projectId: string;
  contentId: string;
  filter: StudioJobFilter;
} & JobCardServices) {
  const { t } = useI18n();
  const large = scene.jobs.length > JOB_GROUP_COLLAPSE_ABOVE;
  return (
    <Disclosure
      className="job-center-scene"
      kind="group"
      level={2}
      // A large group stays shut even under a filter: opening forty rows to show a person the two
      // that match is not what the filter was for (§11.2).
      defaultOpen={!large && (filter !== 'all' || scene.counts.attention > 0)}
      summary={
        <>
          {scene.sceneOrder === STUDIO_UNTARGETED_SCENE_ORDER ? (
            <span className="scene-heading">{t('jobCenter.noScene')}</span>
          ) : (
            <SceneHeading scene={scene} />
          )}
          {large && (
            <small className="scene-counts">
              {t('jobCenter.groupTotal', { count: scene.jobs.length })}
            </small>
          )}
          <SceneCounts counts={scene.counts} />
        </>
      }
    >
      <JobList scene={scene} projectId={projectId} contentId={contentId} {...jobProps} />
    </Disclosure>
  );
}

type JobCardServices = {
  client: StudioBrowserClient;
  decisionClient: StudioDecisionClient;
  liveClient: StudioLiveClient;
  presence?: PresenceStateView;
  onOpenTarget: (destination: JobCenterDestination) => void;
  onRefresh: () => Promise<void>;
  projectExports: Record<string, ProjectExportState>;
};

/**
 * One durable job, and what it offers.
 *
 * The actions come from `studioJobActions`, the same function Hoạt động calls, so a job that offers
 * Retry here offers it there and a job that does not, does not. This component chooses how to render
 * them; it never chooses which ones exist.
 */
function JobCard({
  node,
  projectId,
  contentId,
  sceneOrder,
  client,
  decisionClient,
  liveClient,
  presence,
  onOpenTarget,
  onRefresh,
  projectExports,
}: {
  node: StudioSceneJobNode<StudioGenerationResultView>;
  projectId: string;
  contentId: string;
  sceneOrder: number;
} & JobCardServices) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const job = node.job;
  const [retryOpen, setRetryOpen] = useState(false);
  const [recoveringResult, setRecoveringResult] = useState(false);
  const hasSceneTarget =
    contentId !== STUDIO_UNTARGETED_CONTENT_ID &&
    sceneOrder !== STUDIO_UNTARGETED_SCENE_ORDER &&
    (job.targetKind === 'storyboard' || job.targetKind === 'content_result');
  const eligibility = studioJobActions(node, {
    hasSceneTarget,
    ...(job.canDiscard === undefined ? {} : { canDiscard: job.canDiscard }),
  });
  const openTarget = () => {
    if (job.targetKind !== 'storyboard' && job.targetKind !== 'content_result') return;
    onOpenTarget({ projectId, contentId, sceneOrder, kind: job.targetKind });
  };
  return (
    <Disclosure
      className={`job-center-job job-center-job-${node.bucket}`}
      kind="row"
      level={3}
      defaultOpen={node.moving || node.status === 'attention'}
      summary={
        <>
          <JobThumbnail job={job} client={client} />
          <JobHeadline node={node} />
          <JobStatus node={node} />
        </>
      }
    >
      <div className="job-center-job-body job-tree-body">
        <p className="job-identity mono">
          {[
            shortJobId(job.jobId),
            formatSecondsTime(job.createdAt),
            job.providerDisplayName ?? '',
            executionSummary(job.execution),
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {/* Lineage, shown on both jobs. The predecessor stays exactly as it ended. */}
        {job.retryOfJobId && (
          <p className="field-note">
            {t('jobCenter.retryOf', { job: shortJobId(job.retryOfJobId) })}
          </p>
        )}
        {/* What happened, and — for a waiting job — its reason-specific action (M06-1k2 §2).
            `studioJobActions` was already computing that action here; nothing rendered it, so a
            waiting job had no primary action on the one surface built to resolve it. This is the
            same component Kết quả and Hoạt động render, not a second copy of its prose. */}
        <JobResolution
          generation={job}
          {...(hasSceneTarget ? { sceneOrder } : {})}
          client={client}
          onRefresh={onRefresh}
          onOpen={openTarget}
        />
        {job.candidates
          .filter((candidate) => candidate.usable && candidate.assetId)
          .map((candidate) => {
            const state = projectExports[job.projectId || projectId];
            return (
              <ProjectExportStatus
                key={candidate.assetId}
                client={client}
                storage={state?.storage}
                record={projectMediaExportForCandidate(
                  state?.exports ?? [],
                  job.jobId,
                  candidate.assetId,
                )}
                onChanged={onRefresh}
              />
            );
          })}
        <div className="attention-actions">
          {job.canRecoverResult && liveClient.liveResultRecover && (
            <button
              type="button"
              className="button button-primary"
              disabled={recoveringResult}
              onClick={() =>
                void errors.capture(
                  async () => {
                    setRecoveringResult(true);
                    try {
                      const recover = liveClient.liveResultRecover?.bind(liveClient);
                      if (!recover) return;
                      await recover({ jobId: job.jobId });
                      await onRefresh();
                    } finally {
                      setRecoveringResult(false);
                    }
                  },
                  { project: job.projectId, jobId: job.jobId },
                )
              }
            >
              {recoveringResult ? 'Đang tải lại kết quả…' : 'Tải lại kết quả từ Flow'}
            </button>
          )}
          {eligibility.actions.includes('edit') && (
            <button
              className={
                eligibility.primary === 'edit' ? 'button button-primary' : 'button button-secondary'
              }
              type="button"
              onClick={openTarget}
            >
              {t(
                node.status === 'refused'
                  ? 'jobCenter.action.adjustAndRetry'
                  : 'jobCenter.action.edit',
              )}
            </button>
          )}
          {eligibility.actions.includes('retry') && job.execution && (
            <button
              className={
                eligibility.primary === 'retry'
                  ? 'button button-primary'
                  : 'button button-secondary'
              }
              type="button"
              onClick={() => setRetryOpen((open) => !open)}
            >
              {t('jobCenter.action.retry')}
            </button>
          )}
          {eligibility.actions.includes('cancel') && node.status !== 'attention' && (
            <button
              className={
                eligibility.primary === 'cancel' ? 'button button-primary' : 'button button-quiet'
              }
              type="button"
              onClick={() =>
                void errors.capture(
                  async () => {
                    await client.fakeJobsCancel(job.jobId);
                    await onRefresh();
                  },
                  { project: job.projectId, jobId: job.jobId },
                )
              }
            >
              {t(node.moving ? 'jobCenter.action.stop' : 'attention.discard')}
            </button>
          )}
        </div>
        {/* Cancel means different things on each side of the submit checkpoint, and the button never
            claims more than Echoo can do (§6). A job that has reached the provider is stopped as far
            as Echoo can stop it and keeps reconciling; it is not relabelled as cancelled. */}
        {node.moving && eligibility.actions.includes('cancel') && (
          <p className="field-note">{t('jobCenter.stopMeaning')}</p>
        )}
        {eligibility.actions.includes('retry') && !job.execution && (
          <p className="field-note">{t('jobCenter.retry.unavailable')}</p>
        )}
        {retryOpen && job.execution && (
          <RetryCard
            jobId={job.jobId}
            client={client}
            decisionClient={decisionClient}
            liveClient={liveClient}
            {...(presence ? { presence } : {})}
            onDone={async () => {
              setRetryOpen(false);
              await onRefresh();
            }}
          />
        )}
      </div>
    </Disclosure>
  );
}

function JobThumbnail({
  job,
  client,
}: {
  job: StudioGenerationResultView;
  client: StudioBrowserClient;
}) {
  const { t } = useI18n();
  const [unreadableSource, setUnreadableSource] = useState<string | null>(null);
  const candidate = job.candidates.find(
    (item) => item.usable && item.assetId !== null && item.mimeType !== null,
  );
  const mimeType = candidate?.mimeType ?? '';
  const source =
    candidate?.assetId && mimeType.startsWith('image/')
      ? client.studioManagedAssetUrl?.(candidate.assetId)
      : undefined;

  if (source && source !== unreadableSource)
    return (
      <span className="job-thumbnail">
        <img
          src={source}
          alt={t('jobCenter.thumbnail.image')}
          loading="lazy"
          onError={() => setUnreadableSource(source)}
        />
      </span>
    );

  const video = mimeType.startsWith('video/');
  return (
    <span
      className={`job-thumbnail job-thumbnail-placeholder${video ? ' job-thumbnail-video' : ''}`}
      aria-label={t(video ? 'jobCenter.thumbnail.video' : 'jobCenter.thumbnail.unavailable')}
      role="img"
    >
      <span aria-hidden="true">{video ? '▶' : '◇'}</span>
    </span>
  );
}

/**
 * The Retry confirmation, which is also the Retry button (M06-1k §5).
 *
 * The card shows exactly what the first-run confirmation card shows — the prompt that will be sent,
 * the settings, every reference, and the authorized ceiling — because that is the condition under
 * which one click is honest. The click is the confirmation.
 *
 * Provider eligibility is advisory here and is authoritatively rechecked by `liveJobsEnqueue` for
 * both first-run and Retry. The click then obtains a fresh `preflightRun`, approval, and the presence
 * step the policy requires. The new job gets its own approval record and proof; the predecessor's
 * are never reused. Enqueue also re-derives the snapshot digest this card displayed and refuses if
 * it moved.
 */
function RetryCard({
  jobId,
  client,
  decisionClient,
  liveClient,
  presence,
  onDone,
}: {
  jobId: string;
  client: StudioBrowserClient;
  decisionClient: StudioDecisionClient;
  liveClient: StudioLiveClient;
  presence?: PresenceStateView;
  onDone: () => Promise<void>;
}) {
  const { t } = useI18n();
  const errors = useStudioErrors();
  const [plan, setPlan] = useState<StudioRetryPlanView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const running = useRef(false);
  const retryTargetKey = 'retry:' + jobId;
  const retryPending = usePendingLiveEntries(retryTargetKey);
  useEffect(() => {
    let disposed = false;
    void errors
      .capture(() => client.studioJobRetryPlan(jobId), { jobId })
      .then((next) => {
        if (disposed) return;
        setPlan(next ?? null);
        setLoaded(true);
      });
    return () => {
      disposed = true;
    };
  }, [client, errors, jobId]);

  // Exactly the three states the first-run flow has, read from the core's own presence model and
  // never decided here. A retry invents no presence rule of its own, and the click itself is never
  // treated as a proof (§5 item 3).
  const presenceMode: 'session' | 'not_required' | 'per_action' =
    presence?.policy && !presence.policy.presenceRequired
      ? 'not_required'
      : presence?.session
        ? 'session'
        : 'per_action';

  if (!loaded) return <p className="field-note">{t('jobCenter.retry.loading')}</p>;
  if (!plan?.display || !plan.intent)
    return <p className="field-note">{t('jobCenter.retry.unavailable')}</p>;
  const display = plan.display;
  const intent = plan.intent;

  const run = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    const created = await errors.capture(
      async () => {
        const pending = pendingLiveEnqueueStore.list(retryTargetKey);
        if (pending.length === 1 && pending[0]?.record)
          return replayPendingLiveEnqueue(liveClient, pending[0].record);
        assertLiveTargetAvailable(retryTargetKey);
        // The predecessor's unspent authorization is released first, through the route built for
        // exactly this (D-107). It frees that predecessor's unused spend authorization and starts
        // nothing; the reservation row is untouched, and the new job takes its own.
        if (plan.release.required) await liveClient.liveAuthorizationRelease({ jobId: plan.jobId });
        const report = await client.preflightRun(plan.scriptId);
        if (report.verdict !== 'ready') throw new Error(t('generation.preflightBlocked'));
        assertLiveTargetAvailable(retryTargetKey);
        const request = await client.approvalsPrepare({
          scriptId: plan.scriptId,
          kind: 'live_google_flow',
          summary: {
            scriptRevision: report.scriptRevision,
            profileRevision: report.profileRevision,
            sceneCount: plan.sceneCount,
            referenceCount: intent.references.length,
            capabilityCount: report.requiredCapabilities.length,
            estimatedCredits: report.estimatedCredits,
            preflightVerdict: report.verdict,
            preflightReportId: report.id,
          },
          generationIntent: intent,
        });
        // A code is minted only where a first run would mint one. Inside an unlocked session, or
        // with the policy off, nothing is asked for — and a fresh derived proof is still made.
        const proofId =
          presenceMode === 'per_action'
            ? (
                await decisionClient.presenceChallengeCreate({
                  purpose: 'approval_decision',
                  subjectId: request.id,
                  subjectRevision: request.revision,
                  decision: 'approve',
                })
              ).proofId
            : '';
        await decisionClient.approvalsDecide({
          requestId: request.id,
          expectedRevision: request.revision,
          decision: 'approve',
          note: '',
          ...(presenceMode === 'session' && presence?.session
            ? { presence: { sessionId: presence.session.id } }
            : presenceMode === 'per_action'
              ? { presence: { proofId, code: code.trim() } }
              : {}),
        });
        const payload = {
          scriptId: plan.scriptId,
          approvalRequestId: request.id,
          clientRequestId: liveEnqueueClientRequestId(request.id),
          intent,
          ...(plan.target
            ? {
                studioTarget: {
                  kind: plan.target.kind,
                  projectId: plan.projectId,
                  contentId: plan.target.contentId,
                  sceneOrder: plan.target.sceneOrder,
                  // The predecessor's stored shot, verbatim (M06-2c1); absent when it named none.
                  ...(plan.target.shotId === undefined ? {} : { shotId: plan.target.shotId }),
                },
              }
            : {}),
          // What binds the click to the card. The service recomputes it from current durable rows.
          retry: { ofJobId: plan.jobId, snapshotDigest: plan.snapshotDigest },
        };
        const record = pendingLiveEnqueueStore.create(payload);
        return replayPendingLiveEnqueue(liveClient, record);
      },
      { project: plan.projectId, jobId: plan.jobId },
    );
    running.current = false;
    setBusy(false);
    setCode('');
    if (created) await onDone();
  };

  return (
    <section className="confirmation-panel" aria-label={t('jobCenter.retry.title')}>
      <h4>{t('jobCenter.retry.title')}</h4>
      <PendingLiveEnqueueNotice
        targetKey={retryTargetKey}
        liveClient={liveClient}
        onResolved={async () => onDone()}
      />
      <dl>
        <div>
          <dt>{t('confirm.what')}</dt>
          <dd className="confirm-prompt">{display.prompt}</dd>
        </div>
        <div>
          <dt>{t('confirm.settings')}</dt>
          <dd className="mono">
            {t(`generation.mediaType.${display.settings.mediaType}`)} ·{' '}
            {executionSummary(display.settings)}
          </dd>
        </div>
        <div>
          <dt>{t('confirm.references')}</dt>
          <dd>
            {display.references.length === 0 ? (
              <span>{t('confirm.noReferences')}</span>
            ) : (
              <ul>
                {display.references.map((reference) => (
                  <li className="mono" key={reference.label}>
                    {reference.label}
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>
        <div>
          <dt>{t('confirm.budget')}</dt>
          <dd className="mono">{display.authorizedCreditBudget} credit</dd>
        </div>
      </dl>
      {/* A retry that cannot run says why, in the words of its own cause, and offers looking rather
          than acting. It is the same degrade the lifecycle model defines, not a new state. */}
      {!plan.eligible ? (
        <p role="alert">
          {plan.degrade === 'provider_gate_refused'
            ? providerGenerationRefusalCopy(plan.providerRefusal, t)
            : t(`jobCenter.retry.degrade.${plan.degrade ?? 'not_retryable'}`)}
        </p>
      ) : (
        <div className="presence-inline">
          {presenceMode === 'per_action' ? (
            <label>
              {t('generation.presenceCode')}
              <input value={code} onChange={(event) => setCode(event.target.value)} />
            </label>
          ) : (
            <p className="field-note">
              {t(presenceMode === 'session' ? 'presence.sessionActive' : 'presence.notRequired')}
            </p>
          )}
          <button
            className="button button-primary"
            type="button"
            disabled={
              busy || retryPending.length > 0 || (presenceMode === 'per_action' && !code.trim())
            }
            onClick={() => void run()}
          >
            {t('jobCenter.retry.confirm')}
          </button>
        </div>
      )}
    </section>
  );
}
