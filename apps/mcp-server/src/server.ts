import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import type { ControlPlaneServices } from '../../../packages/application/src/index';
import {
  cancelJobSchema,
  createProjectSchema,
  enqueueFakeJobSchema,
  idSchema,
  listAssetsSchema,
  validateWorkflowSchema,
} from '../../../packages/contracts/src/index';
import {
  McpToolRouter,
  MCP_TOOL_SPECS,
  type McpResult,
} from '../../../packages/mcp-contracts/src/index';

const outputSchema = z
  .object({
    ok: z.boolean(),
    contractVersion: z.literal(1),
    correlationId: z.string(),
  })
  .loose();

function sdkResult(result: McpResult): {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: Record<string, unknown>;
  isError?: boolean;
} {
  const structuredContent = result as unknown as Record<string, unknown>;
  return {
    content: [{ type: 'text', text: JSON.stringify(result) }],
    structuredContent,
    ...(result.ok ? {} : { isError: true }),
  };
}

export function createMcpServer(services: ControlPlaneServices): McpServer {
  const router = new McpToolRouter(services);
  const server = new McpServer(
    { name: 'echoo-studio-m02a', version: '0.2.0' },
    {
      instructions:
        'Echoo Studio M02a supports deterministic, non-billable fake work only through the local control plane. It has no approval, real provider, browser, credential, generation, publishing, or paid-submission capability.',
    },
  );
  const spec = (name: string) => {
    const found = MCP_TOOL_SPECS.find((item) => item.name === name);
    if (!found) throw new Error(`Missing MCP tool specification: ${name}`);
    return found;
  };
  const register = (name: string, schema: z.ZodObject<z.ZodRawShape>): void => {
    const definition = spec(name);
    server.registerTool(
      name,
      {
        title: definition.title,
        description: definition.description,
        inputSchema: schema,
        outputSchema,
        annotations: definition.annotations,
      },
      async (input) => sdkResult(await router.invoke(name, input)),
    );
  };
  register('system_status', z.object({}).strict());
  register('projects_list', z.object({}).strict());
  register('projects_get', z.object({ projectId: idSchema }).strict());
  register('jobs_get_status', z.object({ jobId: idSchema }).strict());
  register('runs_get_status', z.object({ runId: idSchema }).strict());
  register('assets_list', listAssetsSchema);
  register('assets_get', z.object({ assetId: idSchema }).strict());
  register('projects_create', createProjectSchema);
  register('workflows_validate', validateWorkflowSchema);
  register('fake_jobs_enqueue', enqueueFakeJobSchema);
  register('fake_jobs_cancel', cancelJobSchema);
  return server;
}

export async function connectStdio(server: McpServer): Promise<void> {
  await server.connect(new StdioServerTransport());
}
