import { randomUUID } from 'node:crypto';
import {
  WORKFLOW_RUNTIME_PROFILE as P,
  type WorkflowRuntimePort,
  type WorkflowScheduler,
} from '../../contracts/src/workflow-runtime';
import type { WorkflowRunService } from './workflow-runtime-service';
export class WorkflowRuntimeSupervisor {
  private running = false;
  private timer: unknown;
  private heartbeat: unknown;
  private child: AbortController | undefined;
  private active: Promise<void> | undefined;
  private errorDelay = 250;
  private readonly owner = 'wfw_' + randomUUID();
  public constructor(
    private readonly repository: WorkflowRuntimePort,
    private readonly service: Pick<WorkflowRunService, 'execute' | 'stopAdmission'>,
    private readonly scheduler: WorkflowScheduler = {
      schedule: (fn, ms) => setTimeout(fn, ms),
      cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
  ) {}
  public start() {
    if (this.running) return;
    this.running = true;
    this.schedule(0);
  }
  private schedule(ms: number) {
    if (this.running)
      this.timer = this.scheduler.schedule(() => {
        this.active = this.poll();
      }, ms);
  }
  private async poll() {
    let delay = 250;
    try {
      this.repository.recover();
      if (!this.running) return;
      const claim = this.repository.claimWork
        ? this.repository.claimWork(this.owner)
        : this.repository.claim(this.owner);
      this.errorDelay = 250;
      if (claim) {
        const child = new AbortController();
        this.child = child;
        const renew = () => {
          if (!this.running || child.signal.aborted) return;
          try {
            this.repository.heartbeat(claim);
            this.heartbeat = this.scheduler.schedule(renew, P.heartbeatMs);
          } catch {
            child.abort();
          }
        };
        this.heartbeat = this.scheduler.schedule(renew, P.heartbeatMs);
        try {
          await this.service.execute(claim, child.signal);
        } finally {
          this.scheduler.cancel(this.heartbeat);
          this.child = undefined;
        }
        delay = 0;
      }
    } catch {
      delay = this.errorDelay;
      this.errorDelay = Math.min(10000, this.errorDelay * 2);
    } finally {
      this.schedule(delay);
    }
  }
  public async stop() {
    this.service.stopAdmission();
    this.running = false;
    this.scheduler.cancel(this.timer);
    this.scheduler.cancel(this.heartbeat);
    this.child?.abort();
    await this.active;
  }
}
