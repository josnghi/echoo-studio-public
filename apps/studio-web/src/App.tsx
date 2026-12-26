import {
  Folder,
  List,
  Radio,
  Image as ImageIcon,
  Settings,
  SlidersHorizontal,
  Lock,
  Unlock,
} from 'lucide-react';
import { LeaveContentDialog } from './ScriptShots';
import { projectStudioJob } from '../../../packages/loopback-transport/src/contracts/studio';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  ProjectMediaExportView,
  ProjectStorageView,
  StudioBrowserClient,
  StudioDecisionClient,
  StudioLiveClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import type {
  AssetView,
  JobEventView,
  JobView,
  KocChannelProfileView,
  KocReferenceView,
  KocScriptView,
  SystemStatus,
} from '../../../packages/loopback-transport/src/contracts/index';
import type { PresenceStateView } from '../../../packages/loopback-transport/src/contracts/index';
import type {
  ExternalManagedAssetView,
  ProviderCapabilityView,
  StudioCharacterView,
  StudioContentView,
  StudioProjectView,
  StudioSceneResultView,
  StudioProjectLibraryAssetView,
} from '../../../packages/loopback-transport/src/contracts/studio';
import { I18nProvider, providerMessage, useI18n, type Locale } from './i18n';
import { JobCenter } from './JobCenter';
import {
  applyThemePreference,
  readThemePreference,
  storeThemePreference,
  type ThemePreference,
} from './theme';
import {
  PresenceBar,
  ProjectGallery,
  ProjectSurface,
  ProductPlaceholder,
  type ContentStage,
  type ProjectSection,
} from './M06Studio';
import { SystemSettingsView } from './SystemSettingsView';
import { readLocalePreference, storeLocalePreference } from './locale';
import { useSidebar } from './useSidebar';
import { StudioErrorProvider, useStudioErrors } from './StudioErrors';
import {
  STUDIO_JOB_POLL_MILLISECONDS,
  STUDIO_JOB_WATCH_DEADLINE_MILLISECONDS,
} from './StudioJobWatch';

export {
  STUDIO_JOB_POLL_MILLISECONDS,
  STUDIO_JOB_WATCH_DEADLINE_MILLISECONDS,
} from './StudioJobWatch';

/**
 * How many of each content job's most recent events are read — the transport's maximum.
 *
 * Hoạt động shows a finished job's whole step history (M06-1j2 §3). A live job keeps appending
 * events after its steps — acquisition, recording, state — and the Product Owner's jobs carry 78 to
 * 100 events with their first step at sequence 6, so the former window of 40 had already dropped
 * every early step by the time a job finished: that, not the surface, is why steps appeared to be
 * deleted. A job with more events than this still loses its oldest steps (KI-193).
 */
export const CONTENT_JOB_EVENT_LIMIT = 100;

export function isJobStillMoving(state: string): boolean {
  return projectStudioJob({ state }).moving;
}

/**
 * The workspace's top-level surfaces.
 *
 * `jobCenter` is a peer of `projects`, not a tab inside one (M06-1k §3.0). It answers *across
 * everything I have, what needs me?*, which is unanswerable from inside a single project — and a
 * surface reachable only after choosing a project could not show the jobs that belong to no project.
 */
export type TopView = 'projects' | 'jobCenter' | 'channel' | 'resultLibrary' | 'system';
export type ProjectTab = ContentStage;
type ConnectionState = 'connecting' | 'ready' | 'disconnected';

function readEditorRoute(): { projectId: string; contentId: string } | null {
  try {
    const route = JSON.parse(sessionStorage.getItem('echoo.editor.route') ?? 'null') as Record<
      string,
      unknown
    > | null;
    return route && typeof route.projectId === 'string' && typeof route.contentId === 'string'
      ? { projectId: route.projectId, contentId: route.contentId }
      : null;
  } catch {
    return null;
  }
}

function safeMessage(error: unknown): string {
  return error instanceof Error ? error.message : '';
}

export function App(props: {
  client: StudioBrowserClient;
  decisionClient: StudioDecisionClient;
  liveClient: StudioLiveClient;
}) {
  const [locale, setLocale] = useState<Locale>(readLocalePreference);
  const [theme, setTheme] = useState<ThemePreference>(readThemePreference);
  useEffect(() => {
    applyThemePreference(theme);
    storeThemePreference(theme);
  }, [theme]);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return (
    <I18nProvider locale={locale}>
      <StudioErrorProvider locale={locale}>
        <StudioApp
          {...props}
          locale={locale}
          onLocaleChange={(nextLocale) => {
            setLocale(nextLocale);
            storeLocalePreference(nextLocale);
          }}
          theme={theme}
          onThemeChange={setTheme}
        />
      </StudioErrorProvider>
    </I18nProvider>
  );
}

function StudioApp({
  client,
  decisionClient,
  liveClient,
  locale,
  onLocaleChange,
  theme,
  onThemeChange,
}: {
  client: StudioBrowserClient;
  decisionClient: StudioDecisionClient;
  liveClient: StudioLiveClient;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  theme: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
}) {
  const { t } = useI18n();
  const studioErrors = useStudioErrors();
  const [initialRoute] = useState(readEditorRoute);
  const restoredRoute = useRef(false);
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [topView, setTopView] = useState<TopView>('projects');
  const leaveGuard = useRef<{ count: number; discard: () => void } | null>(null);
  const [pendingNavigation, setPendingNavigation] = useState<(() => void) | null>(null);
  const registerLeaveGuard = useCallback((guard: { count: number; discard: () => void } | null) => {
    leaveGuard.current = guard;
  }, []);
  const navigate = (action: () => void) => {
    if ((leaveGuard.current?.count ?? 0) > 0) setPendingNavigation(() => action);
    else action();
  };
  const navigateTop = (next: TopView) => {
    if (next !== topView) navigate(() => setTopView(next));
  };
  const [section, setSection] = useState<ProjectSection>('content');
  const [stage, setStage] = useState<ContentStage>(initialRoute ? 'editor' : 'script');
  const [status, setStatus] = useState<SystemStatus>();
  const [projects, setProjects] = useState<StudioProjectView[]>([]);
  const [capabilities, setCapabilities] = useState<ProviderCapabilityView[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState(initialRoute?.projectId ?? '');
  const [selectedContentId, setSelectedContentId] = useState(initialRoute?.contentId ?? '');
  const editorFocus =
    topView === 'projects' && section === 'content' && stage === 'editor' && !!selectedContentId;
  const sidebar = useSidebar(editorFocus);
  const [loadedContents, setContents] = useState<StudioContentView[]>([]);
  const contents = loadedContents.filter((content) => content.projectId === selectedProjectId);
  const selectedProjectRef = useRef(selectedProjectId);
  selectedProjectRef.current = selectedProjectId;
  const [script, setScript] = useState<KocScriptView>();
  const [sceneResults, setSceneResults] = useState<StudioSceneResultView[]>([]);
  const [projectStorage, setProjectStorage] = useState<ProjectStorageView | null>(null);
  const [projectExports, setProjectExports] = useState<ProjectMediaExportView[]>([]);
  const [profiles, setProfiles] = useState<KocChannelProfileView[]>([]);
  const [references, setReferences] = useState<KocReferenceView[]>([]);
  const [jobs, setJobs] = useState<JobView[]>([]);
  /** Durable step events for every generation linked to the open content. */
  const [jobEvents, setJobEvents] = useState<JobEventView[]>([]);
  const [assets, setAssets] = useState<AssetView[]>([]);
  const [externalAssets, setExternalAssets] = useState<ExternalManagedAssetView[]>([]);
  const [characters, setCharacters] = useState<StudioCharacterView[]>([]);
  const [projectLibrary, setProjectLibrary] = useState<StudioProjectLibraryAssetView[]>([]);
  const [pendingDecisions, setPendingDecisions] = useState(0);
  const [error, setError] = useState('');
  const [watchExpired, setWatchExpired] = useState(false);
  /** The scene a Job Center deep link asked for, cleared when the person navigates themselves. */
  const [focusScene, setFocusScene] = useState<number>();
  const [presence, setPresence] = useState<PresenceStateView>();
  const selectedProject = projects.find((project) => project.projectId === selectedProjectId);
  const selectedContent = contents.find((content) => content.id === selectedContentId);
  useEffect(() => {
    if (connection !== 'ready') return;
    try {
      if (editorFocus && selectedProject && selectedContent)
        sessionStorage.setItem(
          'echoo.editor.route',
          JSON.stringify({ projectId: selectedProjectId, contentId: selectedContentId }),
        );
      else sessionStorage.removeItem('echoo.editor.route');
    } catch {
      /* Route restoration is optional when browser storage is unavailable. */
    }
  }, [
    connection,
    editorFocus,
    selectedProjectId,
    selectedContentId,
    selectedProject,
    selectedContent,
  ]);
  const pendingResultApplications = useRef<
    Array<{
      contentId: string;
      jobId?: string;
      resultIds: string[];
      jobIds: string[];
      resultCount: number;
      sceneOrder?: number;
    }>
  >([]);

  const resultMetadata = useCallback((results: StudioSceneResultView[]) => {
    const generations = results.flatMap((scene) => scene.generations);
    const resultBearing = generations
      .map((generation) => ({
        jobId: generation.jobId,
        resultIds: generation.candidates.flatMap((candidate) => candidate.resultId ?? []),
      }))
      .filter((generation) => generation.resultIds.length > 0);
    return {
      resultIds: [...new Set(resultBearing.flatMap((generation) => generation.resultIds))],
      jobIds: [...new Set(resultBearing.map((generation) => generation.jobId))],
    };
  }, []);

  const recordUiEvidence = useCallback(
    async (input: Parameters<StudioBrowserClient['studioUiEvidence']>[0]) => {
      // Diagnostics are observation only. Losing one never changes product state or execution truth.
      await client.studioUiEvidence(input).catch(() => undefined);
    },
    [client],
  );

  const refreshContentJobEvents = useCallback(
    async (results: StudioSceneResultView[]) => {
      const jobIds = [
        ...new Set(
          results.flatMap((scene) => scene.generations.map((generation) => generation.jobId)),
        ),
      ];
      setJobEvents(
        (
          await Promise.all(
            jobIds.map((jobId) => client.jobEvents(jobId, { limit: CONTENT_JOB_EVENT_LIMIT })),
          )
        ).flat(),
      );
    },
    [client],
  );

  const refreshContentResults = useCallback(
    async (contentId: string, jobId?: string, sceneOrderHint?: number) => {
      if (!selectedProjectId || !contentId) return;
      const emptyMetadata = { resultCount: 0, resultIds: [], jobIds: [] };
      void recordUiEvidence({
        projectId: selectedProjectId,
        contentId,
        phase: 'results_request_sent',
        ...(jobId ? { jobId } : {}),
        ...(sceneOrderHint === undefined ? {} : { sceneOrder: sceneOrderHint }),
        ...emptyMetadata,
      });
      let nextResults: StudioSceneResultView[];
      try {
        nextResults = await client.studioContentResults(contentId);
      } catch (error) {
        void recordUiEvidence({
          projectId: selectedProjectId,
          contentId,
          phase: 'results_request_failed',
          ...(jobId ? { jobId } : {}),
          ...(sceneOrderHint === undefined ? {} : { sceneOrder: sceneOrderHint }),
          ...emptyMetadata,
        });
        throw error;
      }
      const metadata = resultMetadata(nextResults);
      const sceneOrder =
        nextResults.find((scene) =>
          scene.generations.some((generation) => generation.jobId === jobId),
        )?.sceneOrder ?? sceneOrderHint;
      const evidence = {
        projectId: selectedProjectId,
        contentId,
        ...(jobId ? { jobId } : {}),
        ...(sceneOrder === undefined ? {} : { sceneOrder }),
        resultCount: metadata.resultIds.length,
        ...metadata,
      };
      void recordUiEvidence({ ...evidence, phase: 'results_response_received' });
      void recordUiEvidence({ ...evidence, phase: 'state_update_requested' });
      pendingResultApplications.current.push({
        contentId,
        ...(jobId ? { jobId } : {}),
        ...(sceneOrder === undefined ? {} : { sceneOrder }),
        resultCount: metadata.resultIds.length,
        ...metadata,
      });
      setSceneResults(nextResults);
      void refreshContentJobEvents(nextResults).catch(() => undefined);
    },
    [client, recordUiEvidence, refreshContentJobEvents, resultMetadata, selectedProjectId],
  );

  const refreshProject = useCallback(
    async (projectId: string) => {
      if (!projectId) return;
      const [
        detail,
        nextContents,
        nextProfiles,
        nextReferences,
        nextJobs,
        nextAssets,
        nextExternal,
        nextCharacters,
        nextLibrary,
        nextStorage,
        nextExports,
      ] = await Promise.all([
        client.studioProjectsGet(projectId),
        client.studioContentsList(projectId),
        client.kocProfilesList({ projectId, limit: 50 }),
        client.kocReferencesList({ projectId, includeArchived: false, limit: 100 }),
        client.jobsList({ projectId, limit: 100 }),
        client.assetsList(projectId, 100),
        client.externalManagedAssetsList(undefined, 100),
        client.studioCharactersList(projectId),
        client.studioProjectLibraryList(projectId),
        client.projectStorageGet ? client.projectStorageGet(projectId) : Promise.resolve(null),
        client.projectStorageExports
          ? client.projectStorageExports(projectId)
          : Promise.resolve([]),
      ]);
      if (selectedProjectRef.current !== projectId) return;
      if (detail)
        setProjects((current) =>
          current.map((project) => (project.projectId === projectId ? detail : project)),
        );
      setContents(nextContents);
      setProfiles(nextProfiles);
      setReferences(nextReferences);
      setJobs(nextJobs);
      setAssets(nextAssets);
      setExternalAssets(nextExternal);
      setCharacters(nextCharacters);
      setProjectLibrary(nextLibrary);
      setProjectStorage(nextStorage);
      setProjectExports(nextExports);
      if (selectedContentId) {
        const content = nextContents.find((item) => item.id === selectedContentId);
        if (content) {
          const [nextScript, nextResults] = await Promise.all([
            client.kocScriptsGet(content.scriptId),
            client.studioContentResults(content.id),
          ]);
          if (selectedProjectRef.current !== projectId) return;
          setScript(nextScript ?? undefined);
          setSceneResults(nextResults);
          await refreshContentJobEvents(nextResults);
        } else {
          setSelectedContentId('');
          setJobEvents([]);
        }
      } else {
        setJobEvents([]);
      }
    },
    [client, refreshContentJobEvents, selectedContentId],
  );

  const connect = useCallback(async () => {
    setConnection('connecting');
    setError('');
    try {
      await Promise.all([
        client.initialize(),
        decisionClient.initialize(),
        liveClient.initialize(),
      ]);
      const [nextStatus, nextProjects, nextCapabilities, decisions, nextPresence] =
        await Promise.all([
          client.systemStatus(),
          client.studioProjectsList(),
          client.providerCapabilitiesList(),
          decisionClient.approvalsList({ state: 'pending', limit: 100 }),
          decisionClient.presenceState(),
        ]);
      setStatus(nextStatus);
      setProjects(nextProjects);
      setCapabilities(nextCapabilities);
      setPendingDecisions(decisions.length);
      setPresence(nextPresence);
      if (
        initialRoute &&
        !restoredRoute.current &&
        nextProjects.some((project) => project.projectId === initialRoute.projectId)
      )
        await refreshProject(initialRoute.projectId);
      else if (initialRoute && !restoredRoute.current) {
        setSelectedProjectId('');
        setSelectedContentId('');
      }
      restoredRoute.current = true;
      setConnection('ready');
    } catch (caught) {
      setError(safeMessage(caught));
      setConnection('disconnected');
    }
  }, [client, decisionClient, liveClient]);
  useEffect(() => {
    void connect();
  }, [connect]);

  // The Studio watches its own project while anything in it is still moving, and stops watching
  // when everything has stopped — or when it has watched for longer than anyone should have to
  // (M06-1c §2, §3). It reads; it never decides what a job state means.
  const movingJobs = jobs.filter((job) => isJobStillMoving(job.state));
  const watching = movingJobs.length > 0 && !watchExpired;
  useEffect(() => {
    if (!selectedProjectId || !watching) return undefined;
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - startedAt > STUDIO_JOB_WATCH_DEADLINE_MILLISECONDS) {
        setWatchExpired(true);
        return;
      }
      void studioErrors.capture(() => refreshProject(selectedProjectId), {
        project: selectedProjectId,
      });
    }, STUDIO_JOB_POLL_MILLISECONDS);
    return () => clearInterval(timer);
  }, [refreshProject, selectedProjectId, studioErrors, watching]);

  /**
   * One direct result read whenever a job in the open content stops moving (M06-1j §8).
   *
   * The poll above reads everything in parallel, and it is also the poll that sees the last moving
   * job finish — after which it stops. A generation writes its look, its library link or its frame
   * and only then marks the job finished, but parallel reads carry no order among themselves: the job
   * list can come back finished while the character or library read was answered a moment earlier,
   * from before the capture. Twice the Product Owner watched a finished generation reach the screen
   * only after pressing F5.
   *
   * So the trigger is the job list itself, not the timer: whenever a linked job that was moving is
   * no longer moving, this reads the open content's Results directly. It runs for every transition,
   * including the last one, which is precisely the one the timer no longer covers. Sibling jobs do
   * not participate in this decision.
   */
  const movingJobIds = movingJobs.map((job) => job.id).join('|');
  const previouslyMoving = useRef<string[]>([]);
  const observedProjectId = useRef('');
  useEffect(() => {
    const current = movingJobIds === '' ? [] : movingJobIds.split('|');
    if (observedProjectId.current !== selectedProjectId) {
      observedProjectId.current = selectedProjectId;
      previouslyMoving.current = current;
      return;
    }
    const finished = previouslyMoving.current.filter((jobId) => !current.includes(jobId));
    previouslyMoving.current = current;
    if (finished.length === 0 || !selectedProjectId || !selectedContentId) return;
    for (const jobId of finished) {
      const sceneOrder = sceneResults.find((scene) =>
        scene.generations.some((generation) => generation.jobId === jobId),
      )?.sceneOrder;
      // The pre-terminal read may have been answered before the durable link became visible. Read
      // the open content anyway; the response then supplies the scene when this job belongs here,
      // or honestly shows that this content omitted the job when it belongs elsewhere.
      const emptyMetadata = { resultCount: 0, resultIds: [] as string[], jobIds: [] as string[] };
      void recordUiEvidence({
        projectId: selectedProjectId,
        contentId: selectedContentId,
        phase: 'moving_set_departure',
        jobId,
        ...(sceneOrder === undefined ? {} : { sceneOrder }),
        ...emptyMetadata,
      });
      void recordUiEvidence({
        projectId: selectedProjectId,
        contentId: selectedContentId,
        phase: 'result_refresh_requested',
        jobId,
        ...(sceneOrder === undefined ? {} : { sceneOrder }),
        ...emptyMetadata,
      });
      void studioErrors.capture(() => refreshContentResults(selectedContentId, jobId, sceneOrder), {
        project: selectedProjectId,
        jobId,
      });
    }
  }, [
    movingJobIds,
    recordUiEvidence,
    refreshContentResults,
    sceneResults,
    selectedContentId,
    selectedProjectId,
    studioErrors,
  ]);

  useEffect(() => {
    if (pendingResultApplications.current.length === 0) return;
    const metadata = resultMetadata(sceneResults);
    const applied = pendingResultApplications.current.filter(
      (pending) =>
        metadata.resultIds.join('|') === pending.resultIds.join('|') &&
        metadata.jobIds.join('|') === pending.jobIds.join('|'),
    );
    pendingResultApplications.current = pendingResultApplications.current.filter(
      (pending) => !applied.includes(pending),
    );
    for (const pending of applied) {
      const evidence = {
        projectId: selectedProjectId,
        contentId: pending.contentId,
        ...(pending.jobId ? { jobId: pending.jobId } : {}),
        ...(pending.sceneOrder === undefined ? {} : { sceneOrder: pending.sceneOrder }),
        resultCount: pending.resultCount,
        resultIds: pending.resultIds,
        jobIds: pending.jobIds,
      };
      void recordUiEvidence({ ...evidence, phase: 'state_update_applied' });
      // Membership is a property of the projection, not of the tab a person is looking at: six of
      // the eight runs of 2026-09-17 had no such row because the Product Owner stood on Tạo
      // (M06-1j2 §5).
      if (!pending.jobId || pending.jobIds.includes(pending.jobId))
        void recordUiEvidence({ ...evidence, phase: 'projection_contains_result' });
    }
  }, [recordUiEvidence, resultMetadata, sceneResults, selectedProjectId]);

  const refreshPresence = useCallback(async () => {
    setPresence(await decisionClient.presenceState());
  }, [decisionClient]);

  const openProject = (projectId: string) =>
    navigate(() => {
      leaveGuard.current = null;
      setWatchExpired(false);
      setSelectedProjectId(projectId);
      selectedProjectRef.current = projectId;
      setSelectedContentId('');
      setSection('content');
      setTopView('projects');
      void studioErrors.capture(() => refreshProject(projectId), { project: projectId });
    });
  /**
   * Opens one content item, on the stage the caller asked for.
   *
   * The stage is a parameter rather than something the caller sets afterwards, because this runs
   * asynchronously: a `setStage` beside the call would be overwritten the moment the content read
   * came back, which is how a deep link lands on the wrong tab (M06-1k §6).
   */
  const openContent = (contentId: string, stage: ContentStage = 'script') => {
    const open = () => {
      void (async () => {
        const content =
          contents.find((item) => item.id === contentId) ??
          (await client.studioContentsGet(contentId));
        if (!content) return;
        setSelectedContentId(contentId);
        setStage(stage);
        const [nextScript, nextResults] = await Promise.all([
          client.kocScriptsGet(content.scriptId),
          client.studioContentResults(contentId),
        ]);
        setScript(nextScript ?? undefined);
        setSceneResults(nextResults);
        await refreshContentJobEvents(nextResults);
      })().catch((caught: unknown) => studioErrors.report(caught, { project: selectedProjectId }));
    };
    if (contentId !== selectedContentId) navigate(open);
    else open();
  };

  return (
    <div
      className={`product-shell${sidebar.collapsed ? ' sidebar-collapsed' : ''}${editorFocus ? ' editor-focus' : ''}`}
    >
      {pendingNavigation && (
        <LeaveContentDialog
          count={leaveGuard.current?.count ?? 0}
          onStay={() => setPendingNavigation(null)}
          onLeave={() => {
            leaveGuard.current?.discard();
            leaveGuard.current = null;
            setPendingNavigation(null);
            pendingNavigation();
          }}
        />
      )}
      <aside className="product-sidebar">
        <button
          type="button"
          className="sidebar-toggle"
          onClick={sidebar.toggle}
          aria-label={sidebar.collapsed ? 'Mở rộng thanh điều hướng' : 'Thu gọn thanh điều hướng'}
          title={sidebar.collapsed ? 'Mở rộng thanh điều hướng' : 'Thu gọn thanh điều hướng'}
        >
          {sidebar.collapsed ? '»' : '«'}
        </button>
        <div className="brand-lockup">
          <span className="brand-mark" aria-hidden="true">
            E
          </span>
          <div>
            <strong>{t('app.name')}</strong>
            <small>{t('app.tagline')}</small>
          </div>
        </div>
        <nav className="primary-nav">
          <NavButton
            active={topView === 'projects'}
            onClick={() =>
              navigate(() => {
                setTopView('projects');
                setSelectedProjectId('');
                setSelectedContentId('');
              })
            }
            label={t('nav.projects')}
            icon={editorFocus ? <Folder size={16} strokeWidth={1.8} aria-hidden="true" /> : '▦'}
          >
            {t('nav.projects')}
          </NavButton>
          <NavButton
            active={topView === 'jobCenter'}
            onClick={() => navigateTop('jobCenter')}
            label={t('nav.jobCenter')}
            icon={editorFocus ? <List size={16} strokeWidth={1.8} aria-hidden="true" /> : '☰'}
          >
            {t('nav.jobCenter')}
          </NavButton>
          <NavButton
            label={t('nav.channelIntelligence')}
            active={topView === 'channel'}
            onClick={() => navigateTop('channel')}
            icon={editorFocus ? <Radio size={16} strokeWidth={1.8} aria-hidden="true" /> : '◎'}
          >
            {t('nav.channelIntelligence')}
            <span className="nav-dev-badge">{t('placeholder.badge')}</span>
          </NavButton>
          <NavButton
            active={topView === 'resultLibrary'}
            onClick={() => navigateTop('resultLibrary')}
            label={t('nav.resultLibrary')}
            icon={editorFocus ? <ImageIcon size={16} strokeWidth={1.8} aria-hidden="true" /> : '◇'}
          >
            {t('nav.resultLibrary')}
            <span className="nav-dev-badge">{t('placeholder.badge')}</span>
          </NavButton>
          <div className="nav-spacer" />
          {pendingDecisions > 0 && (
            <span className="decision-badge">{t('nav.pending', { count: pendingDecisions })}</span>
          )}
          <NavButton
            label={t('nav.system')}
            active={topView === 'system'}
            onClick={() => navigateTop('system')}
            icon={editorFocus ? <Settings size={16} strokeWidth={1.8} aria-hidden="true" /> : '⚙'}
          >
            {t('nav.system')}
          </NavButton>
        </nav>
        <div className="sidebar-footer">
          {/* Always visible, from anywhere: Khoá lại must be one click, not a logout hunt, and an
              unlock nobody can see is worse than a prompt they can (M06-1c §6). */}
          <details className="rail-presence" open={!sidebar.collapsed || undefined}>
            <summary
              aria-label={presence?.session ? 'Đã mở khoá' : 'Đang khoá'}
              title={presence?.session ? 'Đã mở khoá' : 'Đang khoá'}
            >
              <span aria-hidden="true">
                {editorFocus ? (
                  presence?.session ? (
                    <Unlock size={16} strokeWidth={1.8} />
                  ) : (
                    <Lock size={16} strokeWidth={1.8} />
                  )
                ) : presence?.session ? (
                  '🔓'
                ) : (
                  '🔒'
                )}
              </span>
              <i data-unlocked={!!presence?.session} />
            </summary>
            <div className="rail-popover">
              <PresenceBar
                decisionClient={decisionClient}
                {...(presence ? { presence } : {})}
                onChanged={refreshPresence}
              />
            </div>
          </details>
          <div className={`connection-chip connection-${connection}`} role="status">
            <span aria-hidden="true" />
            {t(`connection.${connection}`)}
          </div>
          <details className="rail-settings" open={!sidebar.collapsed || undefined}>
            <summary
              aria-label="Tuỳ chọn giao diện và ngôn ngữ"
              title="Tuỳ chọn giao diện và ngôn ngữ"
            >
              {editorFocus ? (
                <SlidersHorizontal size={16} strokeWidth={1.8} aria-hidden="true" />
              ) : (
                '⚙'
              )}
            </summary>
            <div className="sidebar-preferences rail-popover">
              <div className="language-switch">
                <button
                  className={locale === 'vi' ? 'active' : ''}
                  onClick={() => onLocaleChange('vi')}
                  type="button"
                >
                  {t('language.vi')}
                </button>
                <button
                  className={locale === 'en' ? 'active' : ''}
                  onClick={() => onLocaleChange('en')}
                  type="button"
                >
                  {t('language.en')}
                </button>
              </div>
              <div aria-label={t('theme.label')} className="theme-switch" role="group">
                {(['system', 'light', 'dark'] as const).map((option) => (
                  <button
                    aria-label={t(`theme.${option}`)}
                    aria-pressed={theme === option}
                    className={theme === option ? 'active' : ''}
                    key={option}
                    onClick={() => onThemeChange(option)}
                    title={t(`theme.${option}`)}
                    type="button"
                  >
                    <ThemeIcon name={option} />
                  </button>
                ))}
              </div>
            </div>
          </details>
        </div>
      </aside>
      <main className="product-main">
        {connection === 'connecting' && <p role="status">Đang tải dự án…</p>}
        {connection === 'disconnected' && (
          <div className="top-alert" role="alert">
            <span>{providerMessage(locale, error)}</span>
            <button type="button" onClick={() => void connect()}>
              {t('connection.retry')}
            </button>
          </div>
        )}
        {selectedProject && watchExpired && movingJobs.length > 0 && (
          <div className="top-alert" role="alert">
            <span>{t('watch.expired', { count: movingJobs.length })}</span>
            <button
              type="button"
              onClick={() => {
                setWatchExpired(false);
                void studioErrors.capture(() => refreshProject(selectedProject.projectId), {
                  project: selectedProject.projectId,
                });
              }}
            >
              {t('action.checkAgain')}
            </button>
          </div>
        )}
        {connection === 'ready' && topView === 'projects' && !selectedProject && (
          <ProjectGallery
            client={client}
            projects={projects}
            capabilities={capabilities}
            onCreated={(project) => {
              setProjects((current) => [project, ...current]);
              openProject(project.projectId);
            }}
            onOpen={openProject}
          />
        )}
        {connection === 'ready' && topView === 'projects' && selectedProject && (
          <ProjectSurface
            client={client}
            decisionClient={decisionClient}
            liveClient={liveClient}
            locale={locale}
            project={{
              ...selectedProject,
              profileRevision:
                profiles.find((profile) => profile.id === script?.profileId)?.revision ?? 0,
            }}
            contents={contents}
            {...(selectedContent ? { selectedContent } : {})}
            {...(script ? { script } : {})}
            sceneResults={sceneResults}
            projectStorage={projectStorage}
            projectExports={projectExports}
            profiles={profiles}
            references={references}
            assets={assets}
            externalAssets={externalAssets}
            characters={characters}
            projectLibrary={projectLibrary}
            capabilities={capabilities}
            {...(status ? { status } : {})}
            {...(presence ? { presence } : {})}
            jobs={jobs}
            jobEvents={jobEvents}
            section={section}
            stage={stage}
            {...(focusScene === undefined ? {} : { focusScene })}
            onContentLeaveGuard={registerLeaveGuard}
            onSection={(next) => (next !== section ? navigate(() => setSection(next)) : undefined)}
            onStage={setStage}
            onBack={() =>
              navigate(() => {
                setSelectedProjectId('');
                setSelectedContentId('');
              })
            }
            onContentOpen={openContent}
            onContentClose={() => navigate(() => setSelectedContentId(''))}
            onOpenSystem={() => navigateTop('system')}
            onRefresh={() => refreshProject(selectedProject.projectId)}
            onPresenceChanged={refreshPresence}
          />
        )}
        {topView === 'jobCenter' && (
          <JobCenter
            client={client}
            decisionClient={decisionClient}
            liveClient={liveClient}
            disconnected={connection === 'disconnected'}
            {...(presence ? { presence } : {})}
            onOpenTarget={(destination) => {
              // A deep link, not a second editor (M06-1k §6). It opens the project, then the content,
              // then the surface that already configures that target — which loads the saved draft
              // keyed by (content · scene · target kind) on its own.
              setTopView('projects');
              setWatchExpired(false);
              setSelectedProjectId(destination.projectId);
              selectedProjectRef.current = destination.projectId;
              setSection('content');
              setFocusScene(destination.sceneOrder);
              openContent(
                destination.contentId,
                destination.kind === 'storyboard' ? 'storyboard' : 'create',
              );
              void studioErrors.capture(() => refreshProject(destination.projectId), {
                project: destination.projectId,
              });
            }}
          />
        )}
        {topView === 'channel' && (
          <ProductPlaceholder
            titleKey="placeholder.channel.title"
            bodyKey="placeholder.channel.body"
            linkKey="placeholder.channel.link"
            onLink={() => setTopView('projects')}
          />
        )}
        {topView === 'resultLibrary' && (
          <ProductPlaceholder
            titleKey="placeholder.results.title"
            bodyKey="placeholder.results.body"
            linkKey="placeholder.results.link"
            onLink={() => setTopView('projects')}
          />
        )}
        {topView === 'system' && (
          <SystemSettingsView
            client={client}
            decisionClient={decisionClient}
            {...(presence ? { presence } : {})}
            onPresenceChanged={refreshPresence}
          />
        )}
      </main>
    </div>
  );
}

function NavButton({
  label,
  active,
  onClick,
  icon,
  children,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <button
      aria-label={label}
      title={label}
      className={active ? 'active' : ''}
      onClick={onClick}
      type="button"
    >
      <span aria-hidden="true">{icon}</span>
      <span className="nav-label">{children}</span>
    </button>
  );
}

/** Match system, light and dark: small enough to sit beside VI / EN in the rail footer. */
function ThemeIcon({ name }: { name: ThemePreference }) {
  const paths = {
    system: 'M4 5h16v11H4zM9 20h6m-3-4v4',
    light:
      'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0-13v2m0 14v2M3 12h2m14 0h2M5.6 5.6l1.4 1.4m10 10 1.4 1.4m0-12.8L17 7m-10 10-1.4 1.4',
    dark: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z',
  } as const;
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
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
