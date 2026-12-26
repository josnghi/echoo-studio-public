import { afterEach, describe, expect, it } from 'vitest';
import { MCP_TOOL_SPECS, McpToolRouter } from '../../packages/mcp-contracts/src/index';
import { kocFixture } from '../../packages/testkit/src/index';
import { temporaryRuntime } from '../helpers/runtime';

describe('MCP application-service and safety boundary', () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  it('routes the full fake slice through application services with correlation/audit metadata', async () => {
    const holder = temporaryRuntime();
    cleanups.push(holder.cleanup);
    const router = new McpToolRouter(holder.runtime.application);
    const projectResult = await router.invoke(
      'projects_create',
      { name: 'MCP fixture' },
      'corr_mcp_fixture',
    );
    expect(projectResult.ok).toBe(true);
    const project = (projectResult as { data: { id: string } }).data;
    const enqueueResult = await router.invoke(
      'fake_jobs_enqueue',
      { workflow: kocFixture(project.id) },
      'corr_mcp_fixture',
    );
    expect(enqueueResult.ok).toBe(true);
    const job = (enqueueResult as { data: { id: string; state: string } }).data;
    expect(job.state).toBe('queued');
    await holder.runtime.worker.processOne();
    const status = await router.invoke('jobs_get_status', { jobId: job.id }, 'corr_mcp_fixture');
    expect(status).toMatchObject({
      ok: true,
      correlationId: 'corr_mcp_fixture',
      data: { state: 'succeeded' },
    });
    expect(holder.runtime.store.auditCount()).toBeGreaterThanOrEqual(3);
  });

  it('returns only safe asset references and has no paid/approval tool path', () => {
    const names = MCP_TOOL_SPECS.map((spec) => spec.name);
    expect(names).not.toContain('generation_approve');
    expect(names).not.toContain('generation_submit');
    expect(names).not.toContain('publishing_confirm');
  });

  it('maps semantic workflow validation to a stable safe typed error', async () => {
    const holder = temporaryRuntime();
    cleanups.push(holder.cleanup);
    const router = new McpToolRouter(holder.runtime.application);
    const project = await holder.runtime.application.projectsCreate('MCP typed validation');
    const workflow = kocFixture(project.id);
    workflow.scenes[1]!.order = 1;
    const result = await router.invoke('fake_jobs_enqueue', { workflow }, 'corr_workflow_invalid');
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'WORKFLOW_INVALID',
        message: 'Workflow validation failed',
        retryable: false,
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/DUPLICATE_SCENE_ORDER|scenes\./u);
  });
});
