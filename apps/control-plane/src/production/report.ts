import type {
  ProductionBoardView,
  ProductionCreditEvidence,
  ProductionRunState,
} from '../../../../packages/contracts/src/production-run';

type RunEvent = { to: ProductionRunState; createdAt: string };
type Board = Pick<
  ProductionBoardView,
  'run' | 'items' | 'jobs' | 'decisions' | 'quality' | 'credits'
>;

export function productionReport(board: Board, transitions: readonly RunEvent[], now: string) {
  const stageTimes = new Map<ProductionRunState, number>();
  const finished = ['completed', 'completed_with_omissions', 'cancelled', 'failed'];
  for (const [index, event] of transitions.entries()) {
    if (finished.includes(event.to)) continue;
    const end = transitions[index + 1]?.createdAt ?? now;
    const elapsedMs = Math.max(0, Date.parse(end) - Date.parse(event.createdAt));
    stageTimes.set(event.to, (stageTimes.get(event.to) ?? 0) + elapsedMs);
  }

  // Report one observation per job and evidence class. The board still shows the audit history.
  const latest = new Map<string, ProductionCreditEvidence>();
  for (const entry of board.credits.evidence) {
    const key = entry.jobId + ':' + entry.class;
    if (!latest.has(key)) latest.set(key, entry);
  }
  const totals = new Map<
    ProductionCreditEvidence['class'],
    { jobs: number; amount: number | null }
  >();
  for (const observation of latest.values()) {
    const total = totals.get(observation.class) ?? { jobs: 0, amount: 0 };
    total.jobs += 1;
    total.amount =
      observation.amount === null || total.amount === null
        ? null
        : total.amount + observation.amount;
    totals.set(observation.class, total);
  }
  return {
    runId: board.run.id,
    stageTimes: Array.from(stageTimes, ([state, elapsedMs]) => ({ state, elapsedMs })),
    creditByClass: Array.from(totals, ([kind, total]) => ({ kind, ...total })),
    quality: board.quality ?? [],
    verdicts: board.decisions.filter(
      ({ kind, refs }) => kind === 'verdict_ref' && refs[0] !== 'existing_take',
    ),
    repairs: board.jobs.flatMap((job) =>
      job.kind === 'retake' && job.repairJobId
        ? [
            {
              jobId: job.id,
              itemId: job.itemId,
              repairId: job.repairJobId,
              parentTakeId: job.parentTakeId,
            },
          ]
        : [],
    ),
    omissions: board.decisions.filter(({ kind }) => kind === 'omission'),
    decisions: board.decisions,
  };
}
