import { useEffect, useState, type ReactNode } from 'react';
import type { StudioBrowserClient } from '../../../packages/loopback-transport/src/browser-client/index';
import type { JobEventView } from '../../../packages/loopback-transport/src/contracts/index';
import {
  emptyStudioSceneJobCounts,
  filterSceneJobs,
  projectSceneJobs,
  projectStudioJob,
  studioJobBuckets,
  studioJobDuration,
  studioJobFilters,
  studioJobLabels,
  type StudioJobFilter,
  type StudioGenerationExecutionView,
  type StudioGenerationResultView,
  type StudioJobBucket,
  type StudioSceneJobCounts,
  type StudioSceneJobNode,
  type StudioSceneNode,
  type StudioSceneResultView,
} from '../../../packages/loopback-transport/src/contracts/studio';
import { useI18n } from './i18n';
import { JobResolution } from './StudioPrimitives';

/* ------------------------------------------------------------------------------------------------
 * Job identity (M06-1j2 §1.2, §1.3). Every piece is read from the durable job and its immutable
 * intent; a field the record does not carry is left out, never filled from today's draft.
 * ---------------------------------------------------------------------------------------------- */

export type StudioJobKind = 'frame' | 'video' | 'image';

export function studioJobKind(generation: StudioGenerationResultView): StudioJobKind | null {
  if (generation.targetKind === 'storyboard') return 'frame';
  if (generation.execution?.mediaType === 'video') return 'video';
  if (generation.execution?.mediaType === 'image') return 'image';
  return null;
}

/** `job_b3067127d1a1469d` → `job_b3067127`: short enough to read, long enough to find. */
export function shortJobId(jobId: string): string {
  return jobId.startsWith('job_') ? jobId.slice(0, 12) : jobId.slice(0, 8);
}

/**
 * The same shortening for any prefixed identifier: `project_f84986c7…` → `project_f84986c7`.
 *
 * Used where a row has no name to show (M06-1k2 §4). Two rows a person cannot tell apart is the
 * defect; a name would be better, and an id is what is left when there is no name to be had.
 */
export function shortEntityId(id: string): string {
  const separator = id.indexOf('_');
  return separator === -1 ? id.slice(0, 8) : id.slice(0, separator + 9);
}

const pad = (value: number) => String(value).padStart(2, '0');

/** `17/09 22:14`, in the person's local time. */
export function formatJobTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * `22:14:05`, in the person's local time (M06-1k2 §5).
 *
 * What a job card's body says about when, given that its header four lines above already says the
 * date and the minute. The body used to repeat the whole instant at a second precision — `#14 ·
 * Video · 17/09 22:45` over `job_b3067127 · 17/09/2026 · 22:45:05 · …` — which is the same fact
 * twice and the date three times a scene. The seconds are the part the header does not carry, so
 * they are the part that stays.
 */
export function formatSecondsTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** `22:14`, in the person's local time. */
export function formatClockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * `48s`, `5m51s`, `3h00m00s` (M06-1k §7 F2).
 *
 * `Math.floor(seconds / 60)` used to be printed raw with no unit above minutes, so a correct
 * three-hour job read `180m00s` and a day-long one read four digits of minutes. The only tests were
 * `48s` and `5m51s`, both under six minutes, so nothing exercised an hour.
 *
 * There is no unit above hours on purpose. Days would be a unit nothing in this product should ever
 * legitimately produce for a single execution, and a number that reads `2d` is a number nobody looks
 * at twice — whereas `52h13m07s` is visibly wrong, which is what someone reading it needs.
 */
export function formatElapsed(milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  if (seconds < 60) return `${String(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)}m${pad(seconds % 60)}s`;
  return `${String(Math.floor(minutes / 60))}h${pad(minutes % 60)}m${pad(seconds % 60)}s`;
}

/** `Omni 1.1 Flash · 9:16 · 720p · 10s · ×2`, from what execution used, or `''` when unrecorded. */
export function executionSummary(execution: StudioGenerationExecutionView | null | undefined) {
  if (!execution) return '';
  return [
    execution.model,
    execution.aspectRatio,
    execution.resolution,
    execution.duration,
    `×${String(execution.batchCount)}`,
  ]
    .filter((part): part is string => Boolean(part))
    .join(' · ');
}

const statusIcon: Record<StudioJobBucket, string> = {
  running: '●',
  attention: '⚠',
  completed: '✓',
  problem: '✕',
  cancelled: '–',
};

/**
 * How long a stopped job took, or nothing (M06-1k §7 F1).
 *
 * This used to be `updatedAt - createdAt`, with no branch on status — the age of the job row rather
 * than how long anything ran. A job created 09/09 21:19 and discarded on 18/09 rendered
 * `12230m30s`: eight and a half days of sitting in a queue, presented as how long the job took.
 *
 * Now the duration comes from the job's own `runs` rows, and it is shown only when it can be
 * attributed to execution. Three honest outcomes, and no fourth:
 *
 *  - one or more completed attempts → their total active execution time, with `N lần thử` when there
 *    was more than one, because one job is not one run;
 *  - nothing ever started → *Huỷ trước khi chạy*, which is a fact rather than a number;
 *  - an attempt started and has not finished → nothing at all.
 *
 * It is never derived from `now()`, and queue waiting is never presented as execution time.
 */
export function JobDuration({ job }: { job: StudioGenerationResultView }) {
  const { t } = useI18n();
  const duration = studioJobDuration(job.runs ?? []);
  if (duration.neverStarted) return <>{` · ${t('jobs.duration.neverStarted')}`}</>;
  if (duration.milliseconds === null) return null;
  return (
    <>
      {` · ${formatElapsed(duration.milliseconds)}`}
      {duration.attemptCount > 1
        ? ` · ${t('jobs.duration.attempts', { count: duration.attemptCount })}`
        : ''}
    </>
  );
}

export function JobStatus({
  node,
  elapsed = true,
}: {
  node: StudioSceneJobNode<StudioGenerationResultView>;
  /** Whether a stopped job also says how long it took, as Hoạt động does. */
  elapsed?: boolean;
}) {
  const { locale } = useI18n();
  return (
    <span className={`job-status job-status-${node.bucket}`}>
      <span className="job-status-marker" aria-hidden="true">
        {statusIcon[node.bucket]}
      </span>{' '}
      {studioJobLabels[node.status][locale]}
      {elapsed && !node.moving && node.bucket !== 'attention' && <JobDuration job={node.job} />}
    </span>
  );
}

/**
 * `#4 · Video · 17/09 22:14` — the line that identifies a run inside its scene.
 *
 * On an explicit scene `#k` is local to the shot (M06-2c1), so the line names the shot first —
 * `Shot 2 · #1 · …` — wherever the shot is not already the heading above it.
 */
export function JobHeadline({
  node,
  showShot = true,
}: {
  node: StudioSceneJobNode<StudioGenerationResultView>;
  showShot?: boolean;
}) {
  const { t } = useI18n();
  const kind = studioJobKind(node.job);
  const shot =
    showShot && node.job.shotId !== undefined
      ? node.job.shotOrder === null || node.job.shotOrder === undefined
        ? t('results.shotArchived')
        : t('script.shot', { number: node.job.shotOrder })
      : '';
  return (
    <strong className="job-headline">
      {[
        shot,
        `#${String(node.ordinal)}`,
        kind ? t(`jobs.kind.${kind}`) : '',
        formatJobTime(node.job.createdAt),
      ]
        .filter(Boolean)
        .join(' · ')}
    </strong>
  );
}

/**
 * A disclosure whose default follows the job, and whose state a person may override.
 *
 * A running job opens, a finished one closes, and a person who opened a finished one keeps it open
 * across polls: the default is re-applied only when it changes.
 */
/**
 * Where a disclosure sits in a job tree (M06-1k2 §1).
 *
 * A **group** summarises a subtree; a **row** is one thing that happened. They are different objects
 * and must not look the same, which is the distinction the stylesheet hangs on. `level` is the
 * nesting depth, and it is what draws the indentation rail — Kết quả and Hoạt động have one level of
 * groups, the Job Center has three.
 */
export type JobTreeKind = 'group' | 'row';

export function Disclosure({
  defaultOpen,
  className,
  kind,
  level = 0,
  summary,
  children,
}: {
  defaultOpen: boolean;
  className: string;
  /** Omitted only where a disclosure is not part of a job tree at all. */
  kind?: JobTreeKind;
  level?: number;
  summary: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => setOpen(defaultOpen), [defaultOpen]);
  return (
    <details
      className={[className, kind ? `job-tree-${kind}` : ''].filter(Boolean).join(' ')}
      {...(kind ? { 'data-level': String(level) } : {})}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

const countOrder: readonly StudioJobBucket[] = studioJobBuckets;

export function SceneCounts({ counts }: { counts: StudioSceneJobCounts }) {
  const { t } = useI18n();
  const parts = countOrder.filter((bucket) => counts[bucket] > 0);
  return (
    <small className="scene-counts">
      {parts.length === 0
        ? t('jobs.count.none')
        : parts.map((bucket) => t(`jobs.count.${bucket}`, { count: counts[bucket] })).join(' · ')}
    </small>
  );
}

export function SceneHeading({ scene }: { scene: { sceneOrder: number; sceneLabel: string } }) {
  const { t } = useI18n();
  return (
    <span className="scene-heading">
      {scene.sceneLabel
        ? t('jobs.sceneHeading', { number: scene.sceneOrder, label: scene.sceneLabel })
        : t('script.scene', { number: scene.sceneOrder })}
    </span>
  );
}

/**
 * The filter a surface is showing (M06-1k §7 F3).
 *
 * Derived from `studioJobFilters`, which is derived from `studioJobBuckets`, so it is impossible to
 * add a bucket and forget its chip. The hand-written list this replaces omitted `cancelled`: the
 * scene header named five categories and the filter row offered four, leaving six of the Product
 * Owner's thirty-eight jobs reachable through no chip at all.
 */
export type ActivityFilter = StudioJobFilter;

export function FilterBar<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="job-filters" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={option.value === value ? 'active' : ''}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Hoạt động (M06-1j2 §3).
 * ---------------------------------------------------------------------------------------------- */

const stepLabels: Record<string, [string, string]> = {
  opening_picker: ['Mở bộ chọn tư liệu', 'Open reference picker'],
  supplying_bytes: ['Cung cấp dữ liệu tư liệu', 'Supply reference bytes'],
  resolving_picker_identity: [
    'Chờ nhà cung cấp nhận diện tư liệu',
    'Wait for provider reference identity',
  ],
  // Kept for historical runs recorded before KI-194 split this interval at setInputFiles.
  uploading_bytes: ['Tải tư liệu', 'Upload reference'],
  confirming_chip: ['Xác nhận tư liệu', 'Confirm reference'],
  synchronizing_grid_identity: ['Đồng bộ tư liệu với lưới', 'Synchronize reference with grid'],
  grid_identity_appeared: ['Tư liệu đã xuất hiện trên lưới', 'Reference appeared on grid'],
  grid_identity_settled: ['Tư liệu đã được ghi nhận', 'Reference recorded on grid'],
  choosing_source: ['Tìm tư liệu', 'Find reference'],
  selecting_source: ['Chọn tư liệu', 'Select reference'],
  source_selected: ['Chọn tư liệu', 'Select reference'],
  opening_library: ['Mở thư viện', 'Open library'],
  selecting_image: ['Chọn ảnh tư liệu', 'Select reference image'],
  attaching: ['Đính kèm tư liệu', 'Attach reference'],
  typing_prompt: ['Nhập và kiểm tra lời nhắc', 'Type and verify prompt'],
  reading_quote: ['Đọc báo giá nhà cung cấp', 'Read provider quote'],
  establishing_baseline: [
    'Ổn định mốc lưới kết quả trước khi gửi',
    'Establish result grid baseline before submission',
  ],
  reconciling_precreate_grid: ['Đối chiếu lưới trước khi gửi', 'Reconcile grid before submission'],
  create_attempt: ['Gửi yêu cầu tạo', 'Attempt Create'],
  waiting_provider: ['Chờ nhà cung cấp tạo', 'Wait for provider generation'],
  downloading: ['Tải kết quả', 'Download results'],
  recording_result: ['Ghi nhận kết quả', 'Record results'],
};

export type JobStep = {
  event: JobEventView;
  elapsed: number;
  deadline: number;
  running: boolean;
  overdue: boolean;
};

/**
 * One job's steps, oldest first, each with its own duration (M06-1j2 §3).
 *
 * A step ends when the next one starts, or — for the last one — when the job stopped moving. Nothing
 * is removed when a job finishes; a finished job simply has no running step.
 */
export function jobSteps(
  generation: StudioGenerationResultView,
  events: readonly JobEventView[],
  now: number,
): JobStep[] {
  const steps = events
    .filter(
      (event) =>
        event.jobId === generation.jobId &&
        ['reference_attach_progress', 'generation_step'].includes(event.eventType),
    )
    .sort((a, b) => a.sequence - b.sequence);
  const terminalTime = !projectStudioJob(generation).moving
    ? Date.parse(generation.updatedAt)
    : null;
  return steps.map((event, index) => {
    const nextStep = steps[index + 1];
    const end = nextStep ? Date.parse(nextStep.createdAt) : terminalTime;
    const elapsed = Math.max(0, (end ?? now) - Date.parse(event.createdAt));
    const deadline =
      typeof event.payload.stepDeadlineMilliseconds === 'number'
        ? event.payload.stepDeadlineMilliseconds
        : 0;
    return {
      event,
      elapsed,
      deadline,
      running: end === null,
      overdue: deadline > 0 && elapsed > deadline,
    };
  });
}

const clock = (ms: number) =>
  `${String(Math.floor(ms / 60000))}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

function StepList({ steps }: { steps: JobStep[] }) {
  const { locale, t } = useI18n();
  const vi = locale === 'vi';
  if (steps.length === 0) return <p className="field-note">{t('activity.noSteps')}</p>;
  return (
    <ol className="activity-steps">
      {steps.map((step) => (
        <li
          key={`${step.event.jobId}:${String(step.event.sequence)}`}
          className={step.running ? 'step-running' : 'step-done'}
        >
          <span>
            {step.running ? '●' : '✓'}{' '}
            {stepLabels[String(step.event.payload.step)]?.[vi ? 0 : 1] ??
              (vi ? 'Chuẩn bị tư liệu' : 'Prepare references')}
            {typeof step.event.payload.referenceOrdinal === 'number'
              ? ` ${String(step.event.payload.referenceOrdinal)}/${String(
                  typeof step.event.payload.referenceCount === 'number'
                    ? step.event.payload.referenceCount
                    : '?',
                )}`
              : ''}
          </span>
          <span className="mono">
            {step.running
              ? step.deadline > 0
                ? `${clock(step.elapsed)} / ${t('activity.maximum')} ${clock(step.deadline)}`
                : clock(step.elapsed)
              : formatElapsed(step.elapsed)}
          </span>
          {step.overdue && <mark>{t('activity.overdue')}</mark>}
        </li>
      ))}
    </ol>
  );
}

function ActivityJob({
  node,
  events,
  now,
  sceneOrder,
  forceOpen,
  client,
  onOpen,
  onRefresh,
}: {
  node: StudioSceneJobNode<StudioGenerationResultView>;
  events: readonly JobEventView[];
  now: number;
  sceneOrder: number;
  forceOpen: boolean;
  client: StudioBrowserClient;
  onOpen: (generation: StudioGenerationResultView) => void;
  onRefresh: () => Promise<void>;
}) {
  const job = node.job;
  return (
    <Disclosure
      className={`activity-job activity-job-${node.bucket}`}
      kind="row"
      level={1}
      defaultOpen={node.moving || forceOpen}
      summary={
        <>
          <JobHeadline node={node} />
          <JobStatus node={node} />
        </>
      }
    >
      <div className="activity-job-body job-tree-body">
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
        <StepList steps={jobSteps(job, events, now)} />
        {/* The same component the other two surfaces render, so a failure reads identically
            wherever a person meets it (M06-1k2 §2). This replaces a local block that showed the
            provider's words and then a bare error code, with no sentence saying what went wrong. */}
        <JobResolution
          generation={job}
          sceneOrder={sceneOrder}
          client={client}
          onRefresh={onRefresh}
          onOpen={() => onOpen(job)}
        />
      </div>
    </Disclosure>
  );
}

/**
 * Hoạt động: Content → Scene → Job → steps (M06-1j2 §1, §3).
 *
 * One card is one durable job, under the scene it belongs to, newest first. A finished job keeps its
 * steps and collapses; a running one is open. Filters select jobs inside the hierarchy and never
 * flatten it. Read-only apart from the waiting-job actions.
 */
export function ContentActivity({
  results,
  events,
  client,
  onOpen,
  onRefresh,
}: {
  results: StudioSceneResultView[];
  events: JobEventView[];
  client: StudioBrowserClient;
  onOpen: (generation: StudioGenerationResultView, sceneOrder: number) => void;
  onRefresh: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [now, setNow] = useState(Date.now());
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const tree = projectSceneJobs(results);
  const totals = tree.reduce<StudioSceneJobCounts>((sum, scene) => {
    for (const bucket of countOrder) sum[bucket] += scene.counts[bucket];
    return sum;
  }, emptyStudioSceneJobCounts());
  const moving = totals.running > 0;
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [moving]);
  const visible: StudioSceneNode<StudioGenerationResultView>[] =
    filter === 'all'
      ? tree
      : filterSceneJobs(tree, (node) => node.bucket === filter, { keepEmptyScenes: false });
  const filters: readonly ActivityFilter[] = studioJobFilters;
  return (
    <section className="content-activity job-tree" aria-label={t('tabs.activity')}>
      <header className="page-heading">
        <h2>{t('tabs.activity')}</h2>
      </header>
      <FilterBar
        label={t('jobs.filter.label')}
        value={filter}
        onChange={setFilter}
        options={filters.map((value) => ({
          value,
          label:
            value === 'all'
              ? t('jobs.filter.all')
              : `${t(`jobs.filter.${value}`)} ${String(totals[value])}`,
        }))}
      />
      {visible.length === 0 && <p className="empty-state">{t('jobs.noMatch')}</p>}
      {visible.map((scene) => (
        <Disclosure
          key={scene.sceneOrder}
          className="activity-scene"
          kind="group"
          level={0}
          defaultOpen={filter !== 'all' || scene.counts.running > 0}
          summary={
            <>
              <SceneHeading scene={scene} />
              <SceneCounts counts={scene.counts} />
            </>
          }
        >
          {scene.jobs.length === 0 ? (
            <p className="field-note">{t('jobs.count.none')}</p>
          ) : (
            [...scene.jobs]
              .reverse()
              .map((node) => (
                <ActivityJob
                  key={node.job.jobId}
                  node={node}
                  events={events}
                  now={now}
                  sceneOrder={scene.sceneOrder}
                  forceOpen={filter === 'attention'}
                  client={client}
                  onRefresh={onRefresh}
                  onOpen={(generation) => onOpen(generation, scene.sceneOrder)}
                />
              ))
          )}
        </Disclosure>
      ))}
    </section>
  );
}
