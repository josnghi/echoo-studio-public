import { z, type ZodType } from 'zod';
import { ApplicationError, type ControlPlaneServices } from '../../application/src/index';
import {
  cancelJobSchema,
  createProjectSchema,
  newClientRequestId,
  enqueueFakeJobSchema,
  getByIdSchema,
  listAssetsSchema,
  validateWorkflowSchema,
} from '../../contracts/src/index';
import { correlationId } from '../../observability/src/index';
import { ControlPlaneTransportError } from '../../loopback-transport/src/contracts/index';

export type ToolAnnotations = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
};

export type McpToolSpec = {
  name: string;
  title: string;
  description: string;
  inputSchema: ZodType;
  annotations: ToolAnnotations;
};

const readOnly: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const write: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};
const cancelWrite: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

export const MCP_TOOL_SPECS: readonly McpToolSpec[] = [
  {
    name: 'system_status',
    title: 'Echoo Studio system status',
    description: 'Report the local M02a deterministic-fake runtime status and safety boundaries.',
    inputSchema: z.object({}).strict(),
    annotations: readOnly,
  },
  {
    name: 'projects_list',
    title: 'List projects',
    description: 'List local Echoo Studio projects without returning filesystem or secret data.',
    inputSchema: z.object({}).strict(),
    annotations: readOnly,
  },
  {
    name: 'projects_get',
    title: 'Get project',
    description: 'Get one local project by opaque project ID.',
    inputSchema: z.object({ projectId: getByIdSchema.shape.id }).strict(),
    annotations: readOnly,
  },
  {
    name: 'jobs_get_status',
    title: 'Get fake job status',
    description:
      'Get durable state, progress, safe errors, runs, and output asset IDs for one job.',
    inputSchema: z.object({ jobId: getByIdSchema.shape.id }).strict(),
    annotations: readOnly,
  },
  {
    name: 'runs_get_status',
    title: 'Get run status',
    description: 'Get retry-lineage and state metadata for one durable run.',
    inputSchema: z.object({ runId: getByIdSchema.shape.id }).strict(),
    annotations: readOnly,
  },
  {
    name: 'assets_list',
    title: 'List managed assets',
    description:
      'List safe managed-asset metadata and opaque resource references; never returns local paths or blobs.',
    inputSchema: listAssetsSchema,
    annotations: readOnly,
  },
  {
    name: 'assets_get',
    title: 'Get managed asset',
    description: 'Get safe metadata and an echoo:// resource reference for one managed asset.',
    inputSchema: z.object({ assetId: getByIdSchema.shape.id }).strict(),
    annotations: readOnly,
  },
  {
    name: 'projects_create',
    title: 'Create project',
    description: 'Create a local project. This is a non-billable local write.',
    inputSchema: createProjectSchema,
    annotations: write,
  },
  {
    name: 'workflows_validate',
    title: 'Validate fake workflow',
    description:
      'Validate and compile a KOC-shaped deterministic fake workflow without enqueueing or external I/O.',
    inputSchema: validateWorkflowSchema,
    annotations: { ...write, idempotentHint: true },
  },
  {
    name: 'fake_jobs_enqueue',
    title: 'Enqueue fake job',
    description:
      'Enqueue only deterministic, free M02a fake work. No real provider or billable submission exists.',
    inputSchema: enqueueFakeJobSchema,
    annotations: write,
  },
  {
    name: 'fake_jobs_cancel',
    title: 'Cancel fake job',
    description: 'Request cooperative cancellation of a local deterministic fake job.',
    inputSchema: cancelJobSchema,
    annotations: cancelWrite,
  },
] as const;

export type McpSuccess = { ok: true; contractVersion: 1; correlationId: string; data: unknown };
export type McpFailure = {
  ok: false;
  contractVersion: 1;
  correlationId: string;
  error: { code: string; message: string; retryable: boolean };
};
export type McpResult = McpSuccess | McpFailure;

export class McpToolRouter {
  private readonly specs = new Map(MCP_TOOL_SPECS.map((spec) => [spec.name, spec]));

  public constructor(private readonly services: ControlPlaneServices) {}

  public async invoke(
    name: string,
    unsafeInput: unknown,
    suppliedCorrelationId?: string,
  ): Promise<McpResult> {
    const requestCorrelationId = suppliedCorrelationId ?? correlationId();
    const spec = this.specs.get(name);
    if (!spec) return this.failure(requestCorrelationId, 'TOOL_NOT_FOUND', 'Unknown tool');
    const parsed = spec.inputSchema.safeParse(unsafeInput);
    if (!parsed.success)
      return this.failure(
        requestCorrelationId,
        'INVALID_INPUT',
        'Tool input failed versioned schema validation',
      );
    try {
      // Every MCP call says so in the durable record. `origin` is stamped by the adapter from what
      // it *is*, never read out of a tool input: a client that could name its own origin would be a
      // client that could claim to be the Studio (D-088). It is not the live gate — that is the
      // route this router cannot reach — but it is what lets a job row state who asked for it.
      const context = { correlationId: requestCorrelationId, origin: 'mcp' as const };
      const input = parsed.data as Record<string, unknown>;
      let data: unknown;
      switch (name) {
        case 'system_status':
          data = await this.services.systemStatus(context);
          break;
        case 'projects_list':
          data = await this.services.projectsList(context);
          break;
        case 'projects_get':
          data = await this.services.projectsGet(String(input.projectId), context);
          break;
        case 'jobs_get_status':
          data = await this.services.jobsGetStatus(String(input.jobId), context);
          break;
        case 'runs_get_status':
          data = await this.services.runsGetStatus(String(input.runId), context);
          break;
        case 'assets_list':
          data = await this.services.assetsList(
            typeof input.projectId === 'string' ? input.projectId : undefined,
            Number(input.limit),
            context,
          );
          break;
        case 'assets_get':
          data = await this.services.assetsGet(String(input.assetId), context);
          break;
        case 'projects_create':
          data = await this.services.projectsCreate(String(input.name), context);
          break;
        case 'workflows_validate':
          data = await this.services.workflowsValidate(input.workflow, context);
          break;
        case 'fake_jobs_enqueue':
          // A fresh client request identity per invocation (KI-107). The frozen tool surface has
          // no field through which ChatGPT could carry an intention across a retry, so this
          // deliberately reproduces today's behaviour — one MCP call, one job — rather than
          // pretending a retry is recognizable here. It is not derived from the payload for the
          // same reason nothing else is: two deliberate identical enqueues must remain two jobs.
          // What it does buy is that the transport requirement is total, so no job-creation path
          // can reach the control plane without an identity at all.
          data = await this.services.fakeJobsEnqueue(input.workflow, {
            ...context,
            clientRequestId: newClientRequestId(),
          });
          break;
        case 'fake_jobs_cancel':
          data = await this.services.fakeJobsCancel(String(input.jobId), context);
          break;
        default:
          return this.failure(requestCorrelationId, 'TOOL_NOT_FOUND', 'Unknown tool');
      }
      if (data === null)
        return this.failure(requestCorrelationId, 'NOT_FOUND', 'Requested resource was not found');
      return { ok: true, contractVersion: 1, correlationId: requestCorrelationId, data };
    } catch (error) {
      if (error instanceof ApplicationError) {
        return this.failure(requestCorrelationId, error.code, error.publicMessage, error.retryable);
      }
      if (error instanceof ControlPlaneTransportError) {
        return this.failure(requestCorrelationId, error.code, error.publicMessage, error.retryable);
      }
      return this.failure(
        requestCorrelationId,
        'REQUEST_REJECTED',
        'The control plane rejected the request',
      );
    }
  }

  private failure(
    correlation: string,
    code: string,
    message: string,
    retryable = false,
  ): McpFailure {
    return {
      ok: false,
      contractVersion: 1,
      correlationId: correlation,
      error: { code, message, retryable },
    };
  }
}
